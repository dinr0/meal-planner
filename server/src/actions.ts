import { and, asc, eq, gte, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db.js";
import { blobs } from "./blobs.js";
import { ai } from "./ai.js";
import { fetchMealPhoto, readVideoFrames } from "./privileged.js";
import * as schema from "./schema.js";
import { ownedDeviceId, type DeviceContext } from "./device.js";
import { WORLD_COOKBOOK_NAME, WORLD_RECIPES } from "./world-recipes.js";

// Standalone replacement for the runtime SDK's defineAction: keeps the
// same action names + zod request/response shapes so the client and the
// daily addrecipe cron keep working against POST /actions unchanged.
type ActionHandler<Req, Res> = (
  args: Req,
  ctx: DeviceContext,
) => Promise<Res>;
interface ActionDef<Req extends z.ZodTypeAny, Res extends z.ZodTypeAny> {
  description: string;
  request: Req;
  response: Res;
  handler: ActionHandler<z.infer<Req>, z.infer<Res>>;
}
function defineAction<Req extends z.ZodTypeAny, Res extends z.ZodTypeAny>(
  def: ActionDef<Req, Res>,
): ActionDef<Req, Res> {
  return def;
}

const slotEnum = z.enum(["breakfast", "lunch", "dinner", "snack"]);
type Slot = z.infer<typeof slotEnum>;

const recipeShape = z.object({
  id: z.number(),
  name: z.string(),
  notes: z.string(),
  ingredients: z.array(z.string()),
  steps: z.array(z.string()),
  servings: z.number().nullable(),
  timeMinutes: z.number().nullable(),
  mealType: z.string(),
  cuisine: z.string(),
  diet: z.string(),
  sourceUrl: z.string(),
  cookbookId: z.number().nullable(),
  calories: z.number().nullable(),
  protein: z.number().nullable(),
  carbs: z.number().nullable(),
  fat: z.number().nullable(),
  // URL of the photo of the cooked dish, once one has been fetched or
  // generated and stored as an owned blob; null while the recipe has none.
  photoUrl: z.string().nullable(),
});
type RecipeOut = z.infer<typeof recipeShape>;

const recipeDraftShape = z.object({
  name: z.string(),
  notes: z.string(),
  ingredients: z.array(z.string()),
  steps: z.array(z.string()),
  servings: z.number().nullable(),
  timeMinutes: z.number().nullable(),
  mealType: z.string(),
  cuisine: z.string(),
  diet: z.string(),
  sourceUrl: z.string(),
});
type RecipeDraft = z.infer<typeof recipeDraftShape>;

// What the model is asked to extract from pasted text, a photo, or a web page.
const draftInferenceSchema = z.object({
  name: z.string(),
  ingredients: z.array(z.string()),
  steps: z.array(z.string()),
  servings: z.number().nullable(),
  timeMinutes: z.number().nullable(),
  mealType: z.string(),
  cuisine: z.string(),
  diet: z.string(),
  notes: z.string(),
});

const nutritionShape = z.object({
  calories: z.number().nullable(),
  protein: z.number().nullable(),
  carbs: z.number().nullable(),
  fat: z.number().nullable(),
});

const planEntryShape = z.object({
  id: z.number(),
  date: z.string(),
  slot: slotEnum,
  recipeId: z.number().nullable(),
  customName: z.string().nullable(),
  recipeName: z.string().nullable(),
  recipePhotoUrl: z.string().nullable(),
});

const groceryItemShape = z.object({
  id: z.number(),
  name: z.string(),
  checked: z.boolean(),
  source: z.enum(["auto", "manual"]),
  planKey: z.string().nullable(),
});

const okResponse = z.object({ ok: z.literal(true) });

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function weekEnd(weekStart: string): string {
  const end = new Date(`${weekStart}T00:00:00`);
  end.setDate(end.getDate() + 6);
  return fmtDate(end);
}

// Accepts a jsonb array (new storage) or a legacy JSON string.
function parseStringList(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((x): x is string => typeof x === "string");
  }
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // fall through to empty list
  }
  return [];
}

type RecipeRow = typeof schema.recipes.$inferSelect;

function toRecipe(r: RecipeRow, photoUrl: string | null = null): RecipeOut {
  return {
    id: r.id,
    name: r.name,
    notes: r.notes,
    ingredients: parseStringList(r.ingredients),
    steps: parseStringList(r.steps),
    servings: r.servings,
    timeMinutes: r.timeMinutes,
    mealType: r.mealType,
    cuisine: r.cuisine,
    diet: r.diet,
    sourceUrl: r.sourceUrl,
    cookbookId: r.cookbookId,
    calories: r.calories,
    protein: r.protein,
    carbs: r.carbs,
    fat: r.fat,
    photoUrl,
  };
}

async function photoUrlFor(blobKey: string | null): Promise<string | null> {
  if (!blobKey) return null;
  try {
    return await blobs.getUrl(blobKey);
  } catch {
    return null;
  }
}

async function toRecipesWithPhotos(rows: RecipeRow[]): Promise<RecipeOut[]> {
  return await Promise.all(
    rows.map(async (r) => toRecipe(r, await photoUrlFor(r.imageBlobKey))),
  );
}

/* ---------- recipe photos ---------- */

const WORLD_RECIPE_NAMES = new Set(
  WORLD_RECIPES.map((r) => r.name.trim().toLowerCase()),
);

function isWorldRecipe(row: RecipeRow): boolean {
  return WORLD_RECIPE_NAMES.has(row.name.trim().toLowerCase());
}

// Gives one recipe its photo of the finished dish and stores the blob key
// on the row. World Top 100 dishes (and any dish TheMealDB knows by the
// exact same name) get the real photo of that dish from TheMealDB; a dish
// TheMealDB doesn't have gets an illustration generated from its own name
// and ingredients. Returns true when a photo was stored.
async function fillRecipePhoto(row: RecipeRow,
  opts: { skipMealDb?: boolean } = {},
): Promise<boolean> {
  if (!opts.skipMealDb) {
    try {
      const res = await fetchMealPhoto(row.name);
      if (res.ok && res.dataBase64) {
        const binary = atob(res.dataBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const key = `recipe-photos/${row.id}.jpg`;
        await blobs.put(key, bytes, {
          contentType: res.mimeType || "image/jpeg",
        });
        await db
          .update(schema.recipes)
          .set({ imageBlobKey: key })
          .where(eq(schema.recipes.id, row.id));
        return true;
      }
    } catch {
      // fall through to a generated picture
    }
  }
  // World recipes must show the real dish — never a generated stand-in —
  // so a failed TheMealDB fetch leaves them for a later retry instead.
  if (isWorldRecipe(row)) return false;
  try {
    const ingredients = parseStringList(row.ingredients)
      .slice(0, 6)
      .join(", ");
    const image = await ai.generateImage(
      [
        `A plated serving of ${row.name}, the finished cooked dish, shown whole so a home cook can see exactly what it should look like.`,
        row.cuisine ? `Cuisine: ${row.cuisine}.` : "",
        ingredients ? `Made with: ${ingredients}.` : "",
        "Warm, appetizing food illustration in a rich painted style, overhead three-quarter view, on a simple plate with a plain table background, no text, no people, no hands.",
      ]
        .filter(Boolean)
        .join(" "),
    );
    // Without an image key the AI adapter throws AI_NOT_CONFIGURED, which
    // this try/catch turns into a graceful "no photo yet" (false).
    const key = `recipe-photos/generated-${row.id}-${Date.now()}.jpg`;
    await blobs.put(key, image.data, { contentType: image.mimeType });
    await db
      .update(schema.recipes)
      .set({ imageBlobKey: key })
      .where(eq(schema.recipes.id, row.id));
    return true;
  } catch {
    return false;
  }
}

// Supermarket aisle for an ingredient line, matched on the ingredient's own
// words. Used only to group the grocery list; never changes the item itself.
function aisleFor(name: string): string {
  const n = ` ${name.toLowerCase()} `;
  const has = (...words: string[]) => words.some((w) => n.includes(w));
  if (has("frozen", "ice cream")) return "Frozen";
  if (
    has(
      "rice", "pasta", "noodle", "spaghetti", "olive oil", "vegetable oil",
      "sunflower oil", "coconut oil", "sesame oil", "broth", "stock", "beans", "lentil",
      "chickpea", "oats", "cereal", "sugar", "salt", "pepper flakes",
      "vinegar", "soy sauce", "hot sauce", "honey", "peanut butter",
      "canned", "tomato paste", "tomato sauce", "flour", "cornstarch",
      "baking", "spice", "cumin", "paprika", "oregano", "cinnamon",
    )
  )
    return "Pantry";
  if (
    has(
      "chicken", "beef", "pork", "bacon", "sausage", "salmon", "shrimp",
      "fish", "turkey", "ham", "steak", "ground", "lamb", "tofu", "tuna",
      "tilapia", "cod", "crab", "meat",
    )
  )
    return "Meat & Seafood";
  if (
    has(
      "milk", "cheese", "yogurt", "butter", "cream", "egg", "mozzarella",
      "parmesan", "cheddar", "ricotta", "feta", "sour cream",
    )
  )
    return "Dairy & Eggs";
  if (
    has(
      "apple", "banana", "onion", "garlic", "bell pepper", "tomato",
      "potato", "lettuce", "spinach", "carrot", "lemon", "lime", "avocado",
      "basil", "cilantro", "parsley", "ginger", "cucumber", "zucchini",
      "broccoli", "mushroom", "celery", "berries", "orange", "scallion",
      "green onion", "kale", "corn", "jalapeno", "jalapeño", "herb",
    )
  )
    return "Produce";
  if (has("bread", "bun", "tortilla", "roll", "bagel", "pita", "naan", "wrap"))
    return "Bakery & Bread";
  if (has("juice", "soda", "coffee", "tea", "wine", "beer")) return "Drinks";
  return "Other";
}

const recipeInput = {
  name: z.string().trim().min(1, "Give the recipe a name").max(120),
  notes: z.string().max(2000).default(""),
  ingredients: z.array(z.string().trim().min(1).max(200)).max(60).default([]),
  steps: z.array(z.string().trim().min(1).max(1000)).max(60).default([]),
  servings: z.number().int().min(1).max(100).nullable().default(null),
  timeMinutes: z.number().int().min(1).max(10080).nullable().default(null),
  mealType: z.string().trim().max(40).default(""),
  cuisine: z.string().trim().max(60).default(""),
  diet: z.string().trim().max(120).default(""),
  sourceUrl: z.string().trim().max(500).default(""),
  cookbookId: z.number().int().positive().nullable().default(null),
  calories: z.number().int().min(0).max(20000).nullable().default(null),
  protein: z.number().min(0).max(2000).nullable().default(null),
  carbs: z.number().min(0).max(2000).nullable().default(null),
  fat: z.number().min(0).max(2000).nullable().default(null),
};

async function extractDraft(sourceText: string, sourceUrl: string): Promise<RecipeDraft> {
  const parsed = await ai.complete(
    [
      "Extract one recipe from the source below into structured fields.",
      "name: the recipe title. ingredients: one entry per ingredient line, keeping quantities and units exactly as written. steps: the method steps in order, one entry per step, without step numbers. servings and timeMinutes: numbers when the source states them, otherwise null. mealType: breakfast, lunch, dinner, snack, or dessert when clear, otherwise an empty string. cuisine and diet: only when the source states them, otherwise empty strings. notes: anything useful that does not fit elsewhere (substitutions, storage, the cook's tips), otherwise an empty string.",
      "",
      "SOURCE:",
      sourceText.slice(0, 16000),
    ].join("\n"),
    { schema: draftInferenceSchema },
  );
  return {
    name: parsed.name.trim(),
    notes: parsed.notes,
    ingredients: parsed.ingredients,
    steps: parsed.steps,
    servings: parsed.servings,
    timeMinutes: parsed.timeMinutes,
    mealType: parsed.mealType,
    cuisine: parsed.cuisine,
    diet: parsed.diet,
    sourceUrl,
  };
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/* ---------- account / subscription state ---------- */

const SOCIAL_IMPORT_LIMIT = 3;
const PHOTO_IMPORT_LIMIT = 3;
const TRIAL_DAYS = 7;

const subscriptionShape = z.object({
  tier: z.enum(["free", "trial", "premium"]),
  plan: z.string().nullable(),
  trialEndsAt: z.string().nullable(),
  trialDaysLeft: z.number().nullable(),
  socialImportsUsed: z.number(),
  photoImportsUsed: z.number(),
  socialImportLimit: z.number(),
  photoImportLimit: z.number(),
});
type SubscriptionOut = z.infer<typeof subscriptionShape>;

type AccountRow = typeof schema.accountState.$inferSelect;

// One account_state row per device (X-Device-Id), created on first use.
// A trial that has run out is folded back to free here so every reader
// sees the effective tier.
async function getAccount(deviceId: string): Promise<AccountRow> {
  const rows = await db
    .select()
    .from(schema.accountState)
    .where(eq(schema.accountState.deviceId, deviceId))
    .limit(1);
  let row = rows[0];
  if (!row) {
    // onConflictDoNothing + reselect: two concurrent first-reads for the
    // same device must not violate the per-device UNIQUE index.
    await db
      .insert(schema.accountState)
      .values({ deviceId, tier: "free" })
      .onConflictDoNothing();
    const again = await db
      .select()
      .from(schema.accountState)
      .where(eq(schema.accountState.deviceId, deviceId))
      .limit(1);
    row = again[0];
    if (!row) throw new Error("getAccount: insert returned no rows");
  }
  if (
    row.tier === "trial" &&
    (row.trialEndsAt == null || row.trialEndsAt.getTime() <= Date.now())
  ) {
    await db
      .update(schema.accountState)
      .set({ tier: "free", plan: null, trialEndsAt: null })
      .where(eq(schema.accountState.id, row.id));
    row = { ...row, tier: "free", plan: null, trialEndsAt: null };
  }
  return row;
}

function toSubscription(row: AccountRow): SubscriptionOut {
  const trialEndsAt =
    row.tier === "trial" && row.trialEndsAt ? row.trialEndsAt : null;
  return {
    tier:
      row.tier === "trial" || row.tier === "premium" ? row.tier : "free",
    plan: row.tier === "premium" ? row.plan : null,
    trialEndsAt: trialEndsAt ? trialEndsAt.toISOString() : null,
    trialDaysLeft: trialEndsAt
      ? Math.max(
          0,
          Math.ceil((trialEndsAt.getTime() - Date.now()) / 86_400_000),
        )
      : null,
    socialImportsUsed: row.socialImportsUsed,
    photoImportsUsed: row.photoImportsUsed,
    socialImportLimit: SOCIAL_IMPORT_LIMIT,
    photoImportLimit: PHOTO_IMPORT_LIMIT,
  };
}

// Rows visible to a device: shared catalog rows (device_id NULL) plus
// the device's own rows. Used for recipes and cookbooks.
function visibleTo(deviceId: string) {
  return or(
    isNull(schema.recipes.deviceId),
    eq(schema.recipes.deviceId, deviceId),
  );
}

function visibleCookbookTo(deviceId: string) {
  return or(
    isNull(schema.cookbooks.deviceId),
    eq(schema.cookbooks.deviceId, deviceId),
  );
}

// Loads a recipe by id and enforces ownership: a recipe owned by another
// device is never returned (its existence is not even confirmed beyond
// the generic error). Shared catalog rows (device_id NULL) load fine.
async function loadRecipe(id: number, ctx: DeviceContext): Promise<RecipeRow> {
  const rows = await db
    .select()
    .from(schema.recipes)
    .where(eq(schema.recipes.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("That recipe no longer exists.");
  if (row.deviceId != null && row.deviceId !== ctx.deviceId) {
    throw new Error("That recipe isn't available on this device.");
  }
  return row;
}

// Same as loadRecipe, but shared catalog recipes (World Top 100) are
// rejected: they belong to every install, so one device editing or
// deleting them would change them for everyone.
async function loadEditableRecipe(
  id: number,
  ctx: DeviceContext,
): Promise<RecipeRow> {
  const row = await loadRecipe(id, ctx);
  if (row.deviceId == null) {
    throw new Error(
      "World Top 100 recipes are shared with every install, so they can't be edited or deleted here. Add your own recipe to change it.",
    );
  }
  return row;
}

// Loads a cookbook by id and enforces ownership. The shared World Top 100
// cookbook (device_id NULL) loads fine for reading, but `editable` rejects
// it for rename/delete, like loadEditableRecipe does for recipes.
async function loadCookbook(
  id: number,
  ctx: DeviceContext,
  editable = false,
): Promise<typeof schema.cookbooks.$inferSelect> {
  const rows = await db
    .select()
    .from(schema.cookbooks)
    .where(eq(schema.cookbooks.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error("That cookbook no longer exists.");
  if (row.deviceId != null && row.deviceId !== ctx.deviceId) {
    throw new Error("That cookbook isn't available on this device.");
  }
  if (editable && row.deviceId == null) {
    throw new Error(
      "The World Top 100 cookbook is shared with every install, so it can't be renamed or deleted.",
    );
  }
  return row;
}

function isPremiumTier(row: AccountRow): boolean {
  return row.tier === "trial" || row.tier === "premium";
}

async function bumpImportCounter(row: AccountRow, kind: "social" | "photo"): Promise<void> {
  // Counters only move on the free tier — they exist to enforce free limits.
  if (row.tier !== "free") return;
  await db
    .update(schema.accountState)
    .set(
      kind === "social"
        ? { socialImportsUsed: row.socialImportsUsed + 1 }
        : { photoImportsUsed: row.photoImportsUsed + 1 },
    )
    .where(eq(schema.accountState.id, row.id));
}

/* ---------- link import: per-platform extraction ---------- */

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

type FetchResult = { html: string; finalUrl: string };

async function fetchPage(url: string): Promise<FetchResult | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": BROWSER_UA },
      redirect: "follow",
    });
    if (!res.ok) return null;
    return { html: await res.text(), finalUrl: res.url || url };
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

type SocialPlatform = "TikTok" | "YouTube" | "Instagram" | "Facebook" | "Pinterest";

function socialPlatformFor(url: string): SocialPlatform | null {
  const host = hostOf(url);
  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return "TikTok";
  if (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be" ||
    host === "youtube-nocookie.com"
  )
    return "YouTube";
  if (host === "instagram.com" || host.endsWith(".instagram.com"))
    return "Instagram";
  if (
    host === "facebook.com" ||
    host.endsWith(".facebook.com") ||
    host === "fb.watch" ||
    host === "fb.com"
  )
    return "Facebook";
  if (host === "pin.it" || host.includes("pinterest.")) return "Pinterest";
  return null;
}

// TikTok video pages carry the full caption in the embedded rehydration
// JSON: __DEFAULT_SCOPE__["webapp.video-detail"].itemInfo.itemStruct.desc.
function tiktokCaption(html: string): string | null {
  const m = html.match(
    /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">([\s\S]*?)<\/script>/,
  );
  if (m?.[1]) {
    try {
      const data: unknown = JSON.parse(m[1]);
      const scope = (data as Record<string, unknown>)["__DEFAULT_SCOPE__"];
      const detail = (scope as Record<string, unknown> | undefined)?.[
        "webapp.video-detail"
      ];
      const itemInfo = (detail as Record<string, unknown> | undefined)
        ?.itemInfo;
      const itemStruct = (itemInfo as Record<string, unknown> | undefined)
        ?.itemStruct;
      const desc = (itemStruct as Record<string, unknown> | undefined)?.desc;
      if (typeof desc === "string" && desc.trim()) return desc;
    } catch {
      // fall through to the regex scan
    }
  }
  // Fallback: the first "desc":"…" string after the itemStruct marker.
  const marker = html.indexOf("itemStruct");
  const dm = html
    .slice(marker >= 0 ? marker : 0)
    .match(/"desc":"((?:[^"\\]|\\.)*)"/);
  if (dm?.[1]) {
    try {
      const desc: unknown = JSON.parse(`"${dm[1]}"`);
      if (typeof desc === "string" && desc.trim()) return desc;
    } catch {
      // no usable caption
    }
  }
  return null;
}

// Extracts a balanced {...} JSON object starting at `start` (which must be
// the index of "{"), honouring string literals and escapes.
function balancedJson(html: string, start: number): string | null {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return null;
}

// YouTube watch pages embed ytInitialPlayerResponse; the recipe, when the
// creator posted it, is in videoDetails.shortDescription.
function youtubeDescription(
  html: string,
): { title: string; description: string } | null {
  const idx = html.indexOf("ytInitialPlayerResponse");
  if (idx < 0) return null;
  const start = html.indexOf("{", idx);
  if (start < 0) return null;
  const json = balancedJson(html, start);
  if (!json) return null;
  try {
    const pr: unknown = JSON.parse(json);
    const vd = (pr as Record<string, unknown>).videoDetails;
    const details = vd as Record<string, unknown> | undefined;
    const description = details?.shortDescription;
    if (typeof description !== "string" || !description.trim()) return null;
    const title = details?.title;
    return {
      title: typeof title === "string" ? title : "",
      description,
    };
  } catch {
    return null;
  }
}

function looksLikeRecipeText(text: string): boolean {
  if (/ingredient/i.test(text)) return true;
  // Quantities with units plus a bit of length reads as a recipe even when
  // the creator never wrote the word "ingredients".
  return (
    text.length > 200 &&
    /\d\s*(cups?|tbsp|tsp|oz|ml|grams?|lbs?|cloves?|cans?)\b/i.test(text)
  );
}

/* ---------- video reading: recipes that live inside the video ---------- */

// What the vision model returns for a batch of video frames: every word of
// on-screen text it can read, transcribed verbatim.
const frameTextSchema = z.object({ visibleText: z.string() });

// Many recipe videos (this is the norm on TikTok) keep the whole recipe in
// on-screen text and the voiceover — the caption is only a title and
// hashtags, so caption extraction can never find it. This path downloads
// the video via the privileged handler (frames across the full duration +
// the platform's ASR transcript), reads the frames with the vision model,
// and builds the draft from everything the video itself says and shows.
// Returns null when the video can't be read or nothing recipe-like is in
// it, so the caller can land on the screenshot fallback instead.
async function readVideoDraft(pageUrl: string): Promise<RecipeDraft | null> {
  // One retry: TikTok's CDN is occasionally slow or refuses a first
  // download, and a single fresh page fetch (new signed URLs + cookies)
  // usually clears it.
  let video = await readVideoFrames(pageUrl).catch(() => null);
  if (!video || !video.ok || video.frames.length === 0) {
    video = await readVideoFrames(pageUrl).catch(() => null);
  }
  if (!video || !video.ok || video.frames.length === 0) return null;

  const chunks: string[] = [];
  if (video.caption.trim()) {
    chunks.push(`Video title/caption: ${video.caption.trim()}`);
  }
  if (video.transcript.trim()) {
    chunks.push(`What the cook says in the video (voiceover transcript):\n${video.transcript.trim()}`);
  }

  // Read the frames in batches; the model transcribes on-screen text only.
  for (let i = 0; i < video.frames.length; i += 6) {
    const batch = video.frames.slice(i, i + 6);
    try {
      const res = await ai.complete(
        [
          "These are frames from a cooking video, in order. Transcribe ALL text visible on screen in these frames — ingredient lists, quantities, amounts, cooking steps, titles, captions — exactly as written, one line per line of text.",
          "If the same text appears in more than one frame, write it only once. If a frame has no readable text, skip it. Do not describe the food or the scene, do not add commentary, and do not invent text that is not visible. If none of the frames contain any text, return an empty string.",
        ].join("\n"),
        {
          schema: frameTextSchema,
          images: batch.map((f, j) => ({
            dataBase64: f.dataBase64,
            mimeType: "image/jpeg" as const,
            caption: `Video frame ${i + j + 1} of ${video.frames.length}`,
          })),
        },
      );
      if (res.visibleText.trim()) {
        chunks.push(
          `Text shown on screen in the video:\n${res.visibleText.trim()}`,
        );
      }
    } catch {
      // A failed batch shouldn't sink the whole read — other frames and
      // the transcript may still carry the recipe.
    }
  }

  const combined = chunks.join("\n\n");
  // Guard against a "successful" read that found nothing recipe-like
  // (talking-head video, no text card, silent voiceover).
  const quantityLines = combined
    .split("\n")
    .filter((l) =>
      /\d\s*(cups?|tbsp|tsp|oz|ml|grams?|lbs?|cloves?|cans?|tbsp|tsp)\b/i.test(l),
    ).length;
  if (!looksLikeRecipeText(combined) && quantityLines < 3) return null;

  const draft = await extractDraft(combined, pageUrl);
  if (draft.ingredients.length === 0) return null;
  return draft;
}

// Pinterest pins rarely hold the recipe — the pin's outbound link does.
// The public widget endpoint returns the pin's data, including its link.
async function pinterestSourceLink(
  pinUrl: string,
): Promise<{ sourceUrl: string; description: string } | null> {
  let id = pinUrl.match(/\/pin\/(\d+)/)?.[1] ?? null;
  if (!id) {
    // Short links (pin.it) and board URLs: resolve to the pin page first.
    const page = await fetchPage(pinUrl);
    if (!page) return null;
    id = page.finalUrl.match(/\/pin\/(\d+)/)?.[1] ?? null;
    if (!id) return null;
  }
  try {
    const res = await fetch(
      `https://widgets.pinterest.com/v3/pidgets/pins/info/?pin_ids=${id}`,
      { headers: { "user-agent": BROWSER_UA } },
    );
    if (!res.ok) return null;
    const data: unknown = await res.json();
    const pin = (data as Record<string, unknown>)?.data;
    const first = Array.isArray(pin) ? pin[0] : undefined;
    const rec = first as Record<string, unknown> | undefined;
    const link = rec?.link;
    const description = rec?.description;
    return {
      sourceUrl:
        typeof link === "string"
          ? link.replace(/&amp;/g, "&").trim()
          : "",
      description: typeof description === "string" ? description : "",
    };
  } catch {
    return null;
  }
}

const ActionsValue = {
  listRecipes: defineAction({
    description: "Lists all saved recipes with ingredients, steps, organization tags, and nutrition.",
    request: z.object({}),
    response: z.object({ recipes: z.array(recipeShape) }),
    async handler(_args, ctx) {
      const rows = await db
        .select()
        .from(schema.recipes)
        .where(visibleTo(ctx.deviceId))
        .orderBy(asc(schema.recipes.name));
      return { recipes: await toRecipesWithPhotos(rows) };
    },
  }),

  addRecipe: defineAction({
    description: "Adds a new recipe with name, ingredients, steps, tags, and optional nutrition.",
    request: z.object(recipeInput),
    response: z.object({ id: z.number() }),
    async handler(args, ctx) {
      const inserted = await db
        .insert(schema.recipes)
        .values({
          name: args.name,
          notes: args.notes,
          ingredients: args.ingredients,
          steps: args.steps,
          servings: args.servings,
          timeMinutes: args.timeMinutes,
          mealType: args.mealType,
          cuisine: args.cuisine,
          diet: args.diet,
          sourceUrl: args.sourceUrl,
          cookbookId: args.cookbookId,
          calories: args.calories,
          protein: args.protein,
          carbs: args.carbs,
          fat: args.fat,
          // The daily addrecipe cron sends the "system" identity, which
          // writes a shared catalog row (device_id NULL); every other
          // caller writes a row owned by its own device.
          deviceId: ownedDeviceId(ctx),
        })
        .returning({ id: schema.recipes.id });
      const row = inserted[0];
      if (!row) throw new Error("addRecipe: insert returned no rows");
      return { id: row.id };
    },
  }),

  updateRecipe: defineAction({
    description: "Updates an existing recipe's details, ingredients, steps, tags, and nutrition.",
    request: z.object({ id: z.number().int().positive(), ...recipeInput }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      await loadEditableRecipe(args.id, ctx);
      await db
        .update(schema.recipes)
        .set({
          name: args.name,
          notes: args.notes,
          ingredients: args.ingredients,
          steps: args.steps,
          servings: args.servings,
          timeMinutes: args.timeMinutes,
          mealType: args.mealType,
          cuisine: args.cuisine,
          diet: args.diet,
          sourceUrl: args.sourceUrl,
          cookbookId: args.cookbookId,
          calories: args.calories,
          protein: args.protein,
          carbs: args.carbs,
          fat: args.fat,
        })
        .where(
          and(
            eq(schema.recipes.id, args.id),
            eq(schema.recipes.deviceId, ctx.deviceId),
          ),
        );
      return { ok: true };
    },
  }),

  deleteRecipe: defineAction({
    description: "Deletes a recipe and removes it from any planned meals.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      // Shared catalog recipes can't be deleted (see loadEditableRecipe);
      // this only ever removes the caller's own recipe and its photo.
      const existing = await loadEditableRecipe(args.id, ctx);
      await db
        .delete(schema.planEntries)
        .where(
          and(
            eq(schema.planEntries.recipeId, args.id),
            eq(schema.planEntries.deviceId, ctx.deviceId),
          ),
        );
      await db
        .delete(schema.recipes)
        .where(
          and(
            eq(schema.recipes.id, args.id),
            eq(schema.recipes.deviceId, ctx.deviceId),
          ),
        );
      const key = existing.imageBlobKey;
      if (key) {
        await blobs.delete(key).catch(() => {});
      }
      return { ok: true };
    },
  }),

  importRecipeFromText: defineAction({
    description:
      "Parses pasted recipe text (copied from Notes, Docs, a social post caption, anywhere) into a recipe draft the user reviews before saving.",
    request: z.object({
      text: z.string().trim().min(10, "Paste a bit more of the recipe first").max(20000),
    }),
    response: z.object({ draft: recipeDraftShape }),
    async handler(args) {
      return { draft: await extractDraft(args.text, "") };
    },
  }),

  importRecipeFromUrl: defineAction({
    description:
      "Imports a recipe from a link: TikTok captions and YouTube descriptions are read from the page's embedded data; when the caption/description holds no recipe (hashtag-only captions are common), the video itself is read — frames across its full duration are OCR'd for on-screen ingredient lists and the voiceover transcript is used — and if the video still can't be read, status \"video\" returns screenshot-import guidance. Pinterest pins are followed to their source page, blogs are read as page text, and Instagram/Facebook links return copy-the-caption guidance (status \"paste\") because those sites serve a login wall to outside readers. Social-platform imports count against the free tier's limit; hitting it returns status \"paywall\". Every successful import returns a draft the user reviews before saving.",
    request: z.object({ url: z.string().trim().url("That doesn't look like a link").max(2000) }),
    response: z.object({
      status: z.enum(["ok", "paste", "paywall", "video"]),
      draft: recipeDraftShape.nullable(),
      platform: z.string(),
      message: z.string(),
    }),
    async handler(args, ctx) {
      const url = args.url;
      const platform = socialPlatformFor(url);
      const paste = (message: string) => ({
        status: "paste" as const,
        draft: null,
        platform: platform ?? "",
        message,
      });

      // Instagram and Facebook serve a login wall with no caption text to
      // anonymous fetches (verified) — go straight to the guided fallback.
      if (platform === "Instagram" || platform === "Facebook") {
        return paste(
          `${platform} doesn't let other apps read post captions directly — but the caption is the recipe. Copy it and paste it below; it takes a few seconds and always works.`,
        );
      }

      // Free-tier limit on social imports that can actually read the link.
      const account = await getAccount(ctx.deviceId);
      if (
        platform != null &&
        !isPremiumTier(account) &&
        account.socialImportsUsed >= SOCIAL_IMPORT_LIMIT
      ) {
        return {
          status: "paywall" as const,
          draft: null,
          platform,
          message: `You've used your ${SOCIAL_IMPORT_LIMIT} free social imports. Go Premium for unlimited imports from TikTok, YouTube, Pinterest, and more.`,
        };
      }

      const counted = async (draft: RecipeDraft) => {
        if (platform != null) await bumpImportCounter(account, "social");
        return {
          status: "ok" as const,
          draft,
          platform: platform ?? "",
          message: "",
        };
      };

      // The recipe lives inside the video itself (on-screen text /
      // voiceover), not in any text the page hands over. The import screen
      // shows the screenshot path for these — it always works.
      const videoFallback = (message: string) => ({
        status: "video" as const,
        draft: null,
        platform: platform ?? "",
        message,
      });

      if (platform === "TikTok") {
        const page = await fetchPage(url);
        const caption = page ? tiktokCaption(page.html) : null;
        if (caption && looksLikeRecipeText(caption)) {
          return counted(await extractDraft(caption, url));
        }
        // Hashtag-only or missing caption: read the video itself.
        const draft = await readVideoDraft(url);
        if (draft) return counted(draft);
        return videoFallback(
          "This video keeps its recipe on screen instead of in the caption, and the video couldn't be read automatically this time. You can still get it in with a screenshot — here's exactly how:",
        );
      }

      if (platform === "YouTube") {
        const page = await fetchPage(url);
        const video = page ? youtubeDescription(page.html) : null;
        if (video && looksLikeRecipeText(video.description)) {
          const source = video.title
            ? `${video.title}\n\n${video.description}`
            : video.description;
          return counted(await extractDraft(source, url));
        }
        // No recipe in the description: try reading the video itself.
        const draft = await readVideoDraft(url);
        if (draft) return counted(draft);
        return videoFallback(
          "That video's description doesn't include the recipe, and the video couldn't be read automatically this time. If the recipe is shown on screen, you can still get it in with a screenshot — here's exactly how:",
        );
      }

      if (platform === "Pinterest") {
        const pin = await pinterestSourceLink(url);
        if (!pin || !pin.sourceUrl) {
          return paste(
            "That pin doesn't link out to a recipe page we can read. Open the pin, tap through to the recipe website, and copy the recipe text — then paste it below.",
          );
        }
        const page = await fetchPage(pin.sourceUrl);
        const text = page ? htmlToText(page.html) : "";
        if (text.length < 80) {
          return paste(
            "The page this pin links to didn't contain a readable recipe. Copy the recipe text from that page and paste it below.",
          );
        }
        return counted(await extractDraft(text, pin.sourceUrl));
      }

      // Blogs and other web pages.
      const page = await fetchPage(url);
      if (!page) {
        return paste(
          "Couldn't open that link — some sites block outside readers. Copy the recipe text from the page and paste it below instead.",
        );
      }
      const text = htmlToText(page.html);
      if (text.length < 80) {
        return paste(
          "That page didn't contain a readable recipe. Copy the recipe text from the page and paste it below instead.",
        );
      }
      return {
        status: "ok" as const,
        draft: await extractDraft(text, url),
        platform: "",
        message: "",
      };
    },
  }),

  importRecipeFromPhoto: defineAction({
    description:
      "Reads a photo of a recipe (cookbook page, handwritten card, screenshot) into a recipe draft the user reviews before saving. Counts against the free tier's photo-import limit; hitting it returns status \"paywall\".",
    request: z.object({
      dataBase64: z.string().min(1).max(14_000_000),
      mimeType: z.string().max(60),
    }),
    response: z.object({
      status: z.enum(["ok", "paywall"]),
      draft: recipeDraftShape.nullable(),
    }),
    async handler(args, ctx) {
      if (args.mimeType !== "image/jpeg" && args.mimeType !== "image/png") {
        throw new Error("Please use a JPG or PNG photo of the recipe.");
      }
      const account = await getAccount(ctx.deviceId);
      if (
        !isPremiumTier(account) &&
        account.photoImportsUsed >= PHOTO_IMPORT_LIMIT
      ) {
        return { status: "paywall" as const, draft: null };
      }
      const parsed = await ai.complete(
        "Read the recipe in this photo and extract it into structured fields. name: the recipe title. ingredients: one entry per ingredient line, keeping quantities and units exactly as written. steps: the method steps in order, one entry per step, without step numbers. servings and timeMinutes: numbers when the photo states them, otherwise null. mealType: breakfast, lunch, dinner, snack, or dessert when clear, otherwise an empty string. cuisine and diet: only when stated, otherwise empty strings. notes: anything else useful on the page, otherwise an empty string.",
        {
          schema: draftInferenceSchema,
          images: [
            {
              dataBase64: args.dataBase64,
              mimeType: args.mimeType,
              caption: "Photo of a recipe to import",
            },
          ],
        },
      );
      const draft: RecipeDraft = {
        name: parsed.name.trim(),
        notes: parsed.notes,
        ingredients: parsed.ingredients,
        steps: parsed.steps,
        servings: parsed.servings,
        timeMinutes: parsed.timeMinutes,
        mealType: parsed.mealType,
        cuisine: parsed.cuisine,
        diet: parsed.diet,
        sourceUrl: "",
      };
      await bumpImportCounter(account, "photo");
      return { status: "ok" as const, draft };
    },
  }),

  estimateNutrition: defineAction({
    description:
      "Estimates per-serving calories, protein, carbs, and fat for a recipe from its ingredients. Returns an estimate for the user to review, not a lab value. Premium feature: on the free tier it returns paywall: true with null values.",
    request: z.object({
      name: z.string().trim().max(120).default(""),
      ingredients: z.array(z.string().max(200)).max(60),
      servings: z.number().int().min(1).max(100).nullable().default(null),
    }),
    response: nutritionShape.extend({ paywall: z.boolean() }),
    async handler(
      args,
      ctx,
    ): Promise<z.infer<typeof nutritionShape> & { paywall: boolean }> {
      const account = await getAccount(ctx.deviceId);
      if (!isPremiumTier(account)) {
        return {
          paywall: true,
          calories: null,
          protein: null,
          carbs: null,
          fat: null,
        };
      }
      if (args.ingredients.length === 0) {
        throw new Error("Add the ingredients first, then estimate nutrition.");
      }
      const result = await ai.complete(
        [
          `Estimate the nutrition per serving for this recipe${args.name ? ` (${args.name})` : ""}.`,
          `Servings the recipe makes: ${args.servings ?? "unknown — assume 4"}.`,
          "calories in kcal; protein, carbs, and fat in grams. Use typical values for the ingredients and quantities given. If a value truly cannot be estimated, use null.",
          "",
          "INGREDIENTS:",
          ...args.ingredients,
        ].join("\n"),
        { schema: nutritionShape },
      );
      return {
        paywall: false,
        calories: result.calories != null ? Math.round(result.calories) : null,
        protein: result.protein != null ? Math.round(result.protein * 10) / 10 : null,
        carbs: result.carbs != null ? Math.round(result.carbs * 10) / 10 : null,
        fat: result.fat != null ? Math.round(result.fat * 10) / 10 : null,
      };
    },
  }),

  getSubscription: defineAction({
    description:
      "Returns the account's subscription state: tier (free / trial / premium), plan, trial countdown, and free-tier import usage counts.",
    request: z.object({}),
    response: subscriptionShape,
    async handler(_args, ctx): Promise<SubscriptionOut> {
      return toSubscription(await getAccount(ctx.deviceId));
    },
  }),

  startFreeTrial: defineAction({
    description:
      "Starts the 7-day free Premium trial (no card, no charge). No-op if the account is already on a trial or Premium.",
    request: z.object({}),
    response: subscriptionShape,
    async handler(_args, ctx): Promise<SubscriptionOut> {
      const account = await getAccount(ctx.deviceId);
      if (account.tier === "free") {
        const ends = new Date(Date.now() + TRIAL_DAYS * 86_400_000);
        await db
          .update(schema.accountState)
          .set({ tier: "trial", plan: null, trialEndsAt: ends })
          .where(eq(schema.accountState.id, account.id));
        return toSubscription({ ...account, tier: "trial", trialEndsAt: ends });
      }
      return toSubscription(account);
    },
  }),

  subscribe: defineAction({
    description:
      "Records a Premium subscription for the chosen plan (monthly or yearly) and unlocks Premium. Test mode: no payment is processed; store billing connects at app launch.",
    request: z.object({ plan: z.enum(["monthly", "yearly"]) }),
    response: subscriptionShape,
    async handler(args, ctx): Promise<SubscriptionOut> {
      const account = await getAccount(ctx.deviceId);
      await db
        .update(schema.accountState)
        .set({ tier: "premium", plan: args.plan, trialEndsAt: null })
        .where(eq(schema.accountState.id, account.id));
      return toSubscription({
        ...account,
        tier: "premium",
        plan: args.plan,
        trialEndsAt: null,
      });
    },
  }),

  cancelSubscription: defineAction({
    description:
      "Cancels Premium or ends the free trial, returning the account to the free tier. Saved recipes and data are untouched; free-tier import counters keep their counts.",
    request: z.object({}),
    response: subscriptionShape,
    async handler(_args, ctx): Promise<SubscriptionOut> {
      const account = await getAccount(ctx.deviceId);
      await db
        .update(schema.accountState)
        .set({ tier: "free", plan: null, trialEndsAt: null })
        .where(eq(schema.accountState.id, account.id));
      return toSubscription({
        ...account,
        tier: "free",
        plan: null,
        trialEndsAt: null,
      });
    },
  }),

  deleteAccount: defineAction({
    description:
      "Permanently deletes the account and all of its data: every recipe (including its photo), cookbook, meal-plan entry, grocery item, and the subscription/account state row. Used by the in-app Delete account option in Settings; there is no undo.",
    request: z.object({}),
    response: okResponse,
    async handler(_args, ctx): Promise<z.infer<typeof okResponse>> {
      // Deletes ONLY this device's data. Shared catalog rows (World Top
      // 100 recipes + cookbook, device_id NULL) are untouched — one
      // device deleting its account must not wipe the catalog for
      // everyone else.
      // Remove this device's recipe photo blobs first so no orphaned
      // images survive the rows that point at them. Best-effort: a
      // missing blob must not block the deletion.
      const photoRows = await db
        .select({ imageBlobKey: schema.recipes.imageBlobKey })
        .from(schema.recipes)
        .where(eq(schema.recipes.deviceId, ctx.deviceId));
      for (const row of photoRows) {
        if (row.imageBlobKey) {
          try {
            await blobs.delete(row.imageBlobKey);
          } catch {
            // blob already gone — keep deleting the account
          }
        }
      }
      // Plan entries and grocery rows reference recipes/cookbooks only by
      // plain ids (no foreign keys), so order is for clarity, not safety.
      await db
        .delete(schema.planEntries)
        .where(eq(schema.planEntries.deviceId, ctx.deviceId));
      await db
        .delete(schema.groceryItems)
        .where(eq(schema.groceryItems.deviceId, ctx.deviceId));
      await db
        .delete(schema.recipes)
        .where(eq(schema.recipes.deviceId, ctx.deviceId));
      await db
        .delete(schema.cookbooks)
        .where(eq(schema.cookbooks.deviceId, ctx.deviceId));
      await db
        .delete(schema.accountState)
        .where(eq(schema.accountState.deviceId, ctx.deviceId));
      return { ok: true };
    },
  }),

  listCookbooks: defineAction({
    description: "Lists the user's cookbooks with how many recipes each one holds.",
    request: z.object({}),
    response: z.object({
      cookbooks: z.array(
        z.object({ id: z.number(), name: z.string(), recipeCount: z.number() }),
      ),
    }),
    async handler(_args, ctx) {
      const books = await db
        .select()
        .from(schema.cookbooks)
        .where(visibleCookbookTo(ctx.deviceId))
        .orderBy(asc(schema.cookbooks.name));
      const recipeRows = await db
        .select({ cookbookId: schema.recipes.cookbookId })
        .from(schema.recipes)
        .where(visibleTo(ctx.deviceId));
      const counts = new Map<number, number>();
      for (const r of recipeRows) {
        if (r.cookbookId != null) {
          counts.set(r.cookbookId, (counts.get(r.cookbookId) ?? 0) + 1);
        }
      }
      return {
        cookbooks: books.map((b) => ({
          id: b.id,
          name: b.name,
          recipeCount: counts.get(b.id) ?? 0,
        })),
      };
    },
  }),

  addCookbook: defineAction({
    description: "Creates a new cookbook for organizing recipes.",
    request: z.object({
      name: z.string().trim().min(1, "Give the cookbook a name").max(80),
    }),
    response: z.object({ id: z.number() }),
    async handler(args, ctx) {
      const inserted = await db
        .insert(schema.cookbooks)
        .values({ name: args.name, deviceId: ownedDeviceId(ctx) })
        .returning({ id: schema.cookbooks.id });
      const row = inserted[0];
      if (!row) throw new Error("addCookbook: insert returned no rows");
      return { id: row.id };
    },
  }),

  renameCookbook: defineAction({
    description: "Renames a cookbook.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1, "Give the cookbook a name").max(80),
    }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      await loadCookbook(args.id, ctx, true);
      await db
        .update(schema.cookbooks)
        .set({ name: args.name })
        .where(
          and(
            eq(schema.cookbooks.id, args.id),
            eq(schema.cookbooks.deviceId, ctx.deviceId),
          ),
        );
      return { ok: true };
    },
  }),

  deleteCookbook: defineAction({
    description: "Deletes a cookbook. Its recipes stay saved, just unfiled.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      await loadCookbook(args.id, ctx, true);
      // Only this device's recipes are unfiled; shared recipes can never
      // sit in a user cookbook (the World cookbook is shared, and user
      // cookbooks only ever hold the owner's recipes).
      await db
        .update(schema.recipes)
        .set({ cookbookId: null })
        .where(
          and(
            eq(schema.recipes.cookbookId, args.id),
            eq(schema.recipes.deviceId, ctx.deviceId),
          ),
        );
      await db
        .delete(schema.cookbooks)
        .where(
          and(
            eq(schema.cookbooks.id, args.id),
            eq(schema.cookbooks.deviceId, ctx.deviceId),
          ),
        );
      return { ok: true };
    },
  }),

  getWeekPlan: defineAction({
    description:
      "Returns the planned meals for the 7 days starting at the given Monday date (YYYY-MM-DD).",
    request: z.object({
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    response: z.object({ entries: z.array(planEntryShape) }),
    async handler(args, ctx) {
      const endStr = weekEnd(args.weekStart);
      const rows = await db
        .select({
          id: schema.planEntries.id,
          date: schema.planEntries.date,
          slot: schema.planEntries.slot,
          recipeId: schema.planEntries.recipeId,
          customName: schema.planEntries.customName,
          recipeName: schema.recipes.name,
          recipeImageBlobKey: schema.recipes.imageBlobKey,
        })
        .from(schema.planEntries)
        .leftJoin(
          schema.recipes,
          and(
            eq(schema.planEntries.recipeId, schema.recipes.id),
            // Never leak another device's recipe name/photo through a
            // plan entry: the joined recipe must be shared or this
            // device's own.
            or(
              isNull(schema.recipes.deviceId),
              eq(schema.recipes.deviceId, ctx.deviceId),
            ),
          ),
        )
        .where(
          and(
            eq(schema.planEntries.deviceId, ctx.deviceId),
            gte(schema.planEntries.date, args.weekStart),
            lte(schema.planEntries.date, endStr),
          ),
        )
        .orderBy(asc(schema.planEntries.date), asc(schema.planEntries.id));
      return {
        entries: await Promise.all(
          rows.map(async (r) => ({
            id: r.id,
            date: r.date,
            slot: r.slot as Slot,
            recipeId: r.recipeId,
            customName: r.customName,
            recipeName: r.recipeName,
            recipePhotoUrl: await photoUrlFor(r.recipeImageBlobKey),
          })),
        ),
      };
    },
  }),

  setPlanEntry: defineAction({
    description:
      "Plans a meal for a date and slot: either a saved recipe or a free-text meal name.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      slot: slotEnum,
      recipeId: z.number().int().positive().nullable().default(null),
      customName: z.string().trim().max(120).nullable().default(null),
    }),
    response: z.object({ id: z.number() }),
    async handler(args, ctx) {
      if (args.recipeId == null && !args.customName) {
        throw new Error("Pick a recipe or type a meal name.");
      }
      // The planned recipe must be shared catalog or this device's own —
      // never another device's recipe.
      if (args.recipeId != null) {
        await loadRecipe(args.recipeId, ctx);
      }
      // One meal per date+slot: replace whatever was there.
      await db
        .delete(schema.planEntries)
        .where(
          and(
            eq(schema.planEntries.deviceId, ctx.deviceId),
            eq(schema.planEntries.date, args.date),
            eq(schema.planEntries.slot, args.slot),
          ),
        );
      const inserted = await db
        .insert(schema.planEntries)
        .values({
          date: args.date,
          slot: args.slot,
          recipeId: args.recipeId,
          customName: args.recipeId != null ? null : args.customName,
          deviceId: ctx.deviceId,
        })
        .returning({ id: schema.planEntries.id });
      const row = inserted[0];
      if (!row) throw new Error("setPlanEntry: insert returned no rows");
      return { id: row.id };
    },
  }),

  clearPlanEntry: defineAction({
    description: "Removes the planned meal for a date and slot.",
    request: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      slot: slotEnum,
    }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      await db
        .delete(schema.planEntries)
        .where(
          and(
            eq(schema.planEntries.deviceId, ctx.deviceId),
            eq(schema.planEntries.date, args.date),
            eq(schema.planEntries.slot, args.slot),
          ),
        );
      return { ok: true };
    },
  }),

  getGroceryList: defineAction({
    description:
      "Builds the grocery list for the week starting at weekStart: ingredients from planned recipes (merged, tagged with supermarket aisle and source recipes, with check-off state) plus the user's manual items.",
    request: z.object({
      weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    response: z.object({
      autoItems: z.array(
        z.object({
          name: z.string(),
          planKey: z.string(),
          checked: z.boolean(),
          category: z.string(),
          sources: z.array(z.string()),
        }),
      ),
      manualItems: z.array(groceryItemShape),
    }),
    async handler(args, ctx) {
      const endStr = weekEnd(args.weekStart);

      const planRows = await db
        .select({
          ingredients: schema.recipes.ingredients,
          recipeName: schema.recipes.name,
        })
        .from(schema.planEntries)
        .innerJoin(
          schema.recipes,
          and(
            eq(schema.planEntries.recipeId, schema.recipes.id),
            or(
              isNull(schema.recipes.deviceId),
              eq(schema.recipes.deviceId, ctx.deviceId),
            ),
          ),
        )
        .where(
          and(
            eq(schema.planEntries.deviceId, ctx.deviceId),
            gte(schema.planEntries.date, args.weekStart),
            lte(schema.planEntries.date, endStr),
          ),
        );

      // Merge duplicates case-insensitively, keeping the first spelling and
      // remembering which recipes each ingredient came from.
      const merged = new Map<string, { name: string; sources: Set<string> }>();
      for (const row of planRows) {
        for (const ing of parseStringList(row.ingredients)) {
          const key = ing.trim().toLowerCase();
          if (!key) continue;
          const existing = merged.get(key);
          if (existing) {
            existing.sources.add(row.recipeName);
          } else {
            merged.set(key, {
              name: ing.trim(),
              sources: new Set([row.recipeName]),
            });
          }
        }
      }

      const stateRows = await db
        .select()
        .from(schema.groceryItems)
        .where(eq(schema.groceryItems.deviceId, ctx.deviceId))
        .orderBy(asc(schema.groceryItems.id));
      const autoState = new Map<string, { checked: boolean }>();
      const manualItems: z.infer<typeof groceryItemShape>[] = [];
      for (const row of stateRows) {
        if (row.source === "auto" && row.planKey) {
          autoState.set(row.planKey, { checked: row.checked });
        } else if (row.source === "manual") {
          manualItems.push({
            id: row.id,
            name: row.name,
            checked: row.checked,
            source: "manual",
            planKey: row.planKey,
          });
        }
      }

      const autoItems = [...merged.entries()].map(([key, info]) => {
        const planKey = `${args.weekStart}|${key}`;
        return {
          name: info.name,
          planKey,
          checked: autoState.get(planKey)?.checked ?? false,
          category: aisleFor(info.name),
          sources: [...info.sources].sort(),
        };
      });
      autoItems.sort((a, b) => a.name.localeCompare(b.name));

      return { autoItems, manualItems };
    },
  }),

  toggleAutoGroceryItem: defineAction({
    description:
      "Checks or unchecks an ingredient on a week's generated grocery list.",
    request: z.object({
      planKey: z.string().min(1).max(300),
      name: z.string().trim().min(1).max(200),
      checked: z.boolean(),
    }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      const existing = await db
        .select()
        .from(schema.groceryItems)
        .where(
          and(
            eq(schema.groceryItems.deviceId, ctx.deviceId),
            eq(schema.groceryItems.planKey, args.planKey),
          ),
        )
        .limit(1);
      if (existing[0]) {
        await db
          .update(schema.groceryItems)
          .set({ checked: args.checked })
          .where(eq(schema.groceryItems.id, existing[0].id));
      } else {
        await db.insert(schema.groceryItems).values({
          name: args.name,
          checked: args.checked,
          source: "auto",
          planKey: args.planKey,
          deviceId: ctx.deviceId,
        });
      }
      return { ok: true };
    },
  }),

  addGroceryItem: defineAction({
    description: "Adds a manual item to the grocery list.",
    request: z.object({
      name: z.string().trim().min(1, "Type an item first").max(200),
    }),
    response: z.object({ id: z.number() }),
    async handler(args, ctx) {
      const inserted = await db
        .insert(schema.groceryItems)
        .values({
          name: args.name,
          checked: false,
          source: "manual",
          deviceId: ctx.deviceId,
        })
        .returning({ id: schema.groceryItems.id });
      const row = inserted[0];
      if (!row) throw new Error("addGroceryItem: insert returned no rows");
      return { id: row.id };
    },
  }),

  toggleGroceryItem: defineAction({
    description: "Checks or unchecks a manual grocery list item.",
    request: z.object({
      id: z.number().int().positive(),
      checked: z.boolean(),
    }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      await db
        .update(schema.groceryItems)
        .set({ checked: args.checked })
        .where(
          and(
            eq(schema.groceryItems.id, args.id),
            eq(schema.groceryItems.deviceId, ctx.deviceId),
          ),
        );
      return { ok: true };
    },
  }),

  deleteGroceryItem: defineAction({
    description: "Removes a manual item from the grocery list.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(args, ctx): Promise<z.infer<typeof okResponse>> {
      await db
        .delete(schema.groceryItems)
        .where(
          and(
            eq(schema.groceryItems.id, args.id),
            eq(schema.groceryItems.deviceId, ctx.deviceId),
          ),
        );
      return { ok: true };
    },
  }),

  clearCheckedGroceries: defineAction({
    description: "Removes all checked-off manual items from the grocery list.",
    request: z.object({}),
    response: okResponse,
    async handler(_args, ctx): Promise<z.infer<typeof okResponse>> {
      await db
        .delete(schema.groceryItems)
        .where(
          and(
            eq(schema.groceryItems.deviceId, ctx.deviceId),
            eq(schema.groceryItems.source, "manual"),
            eq(schema.groceryItems.checked, true),
          ),
        );
      return { ok: true };
    },
  }),

  seedWorldCookbook: defineAction({
    description:
      "Adds the built-in 'World Top 100' cookbook with all 100 classic recipes from around the world (recipe data from TheMealDB, bundled with the app). Idempotent — recipes already in the cookbook are skipped, so re-running only tops up what's missing (including the second 50 for users who added the cookbook when only the first 50 shipped) and never touches the user's own edits or recipes.",
    request: z.object({}),
    response: z.object({
      cookbookId: z.number(),
      added: z.number(),
      total: z.number(),
      photosAdded: z.number(),
      photosRemaining: z.number(),
    }),
    async handler() {
      // Shared catalog, not per-device: the World Top 100 cookbook and
      // its recipes belong to every install (device_id NULL). Any device
      // calling this gets the same cookbook back; nothing is duplicated
      // per device.
      const books = await db
        .select()
        .from(schema.cookbooks)
        .where(
          and(
            eq(schema.cookbooks.name, WORLD_COOKBOOK_NAME),
            isNull(schema.cookbooks.deviceId),
          ),
        )
        .limit(1);
      let book = books[0];
      if (!book) {
        const inserted = await db
          .insert(schema.cookbooks)
          .values({ name: WORLD_COOKBOOK_NAME, deviceId: null })
          .returning();
        book = inserted[0];
        if (!book) throw new Error("seedWorldCookbook: insert returned no rows");
      }
      const existing = await db
        .select({ name: schema.recipes.name })
        .from(schema.recipes)
        .where(eq(schema.recipes.cookbookId, book.id));
      const have = new Set(existing.map((r) => r.name.trim().toLowerCase()));
      let added = 0;
      // The full Top 100: all 100 bundled recipes. Users who added the
      // cookbook during batch 1 (first 50 only) get the remaining 50
      // topped up here; names already present are skipped above.
      for (const r of WORLD_RECIPES) {
        if (have.has(r.name.trim().toLowerCase())) continue;
        await db.insert(schema.recipes).values({
          name: r.name,
          notes: `A classic from ${r.cuisine} — part of the World Top 100 collection. Recipe data via TheMealDB.`,
          ingredients: r.ingredients,
          steps: r.steps,
          servings: r.servings,
          timeMinutes: null,
          mealType: r.mealType,
          cuisine: r.cuisine,
          diet: r.diet,
          sourceUrl: r.sourceUrl,
          cookbookId: book.id,
          calories: null,
          protein: null,
          carbs: null,
          fat: null,
          deviceId: null, // shared catalog
        });
        added++;
      }
      // Photos: every world recipe gets the real photo of its dish from
      // TheMealDB. Bounded per call so seeding stays responsive; the
      // backfill action (which the app also runs on open) finishes the
      // rest, and photosRemaining reports how many are still outstanding.
      const worldRows = await db
        .select()
        .from(schema.recipes)
        .where(eq(schema.recipes.cookbookId, book.id))
        .orderBy(asc(schema.recipes.id));
      let photosAdded = 0;
      for (const row of worldRows) {
        if (photosAdded >= 24) break;
        if (row.imageBlobKey) continue;
        if (await fillRecipePhoto(row)) photosAdded++;
      }
      const stillMissing = worldRows.filter(
        (r) => !r.imageBlobKey,
      ).length - photosAdded;
      return {
        cookbookId: book.id,
        added,
        total: have.size + added,
        photosAdded,
        photosRemaining: Math.max(0, stillMissing),
      };
    },
  }),

  backfillRecipePhotos: defineAction({
    description:
      "Gives photos of the finished dish to recipes that don't have one yet — the real TheMealDB photo for dishes it knows by name (including every World Top 100 recipe), otherwise an illustration generated from the recipe's name and ingredients. Processes a bounded batch per call and reports how many recipes still need a photo, so the app can call it until every recipe has a picture.",
    request: z.object({
      limit: z.number().int().min(1).max(12).default(6),
      excludeIds: z.array(z.number().int().positive()).max(500).default([]),
    }),
    response: z.object({
      processed: z.number(),
      added: z.number(),
      failedIds: z.array(z.number()),
      remaining: z.number(),
    }),
    async handler(args, ctx) {
      const rows = await db
        .select()
        .from(schema.recipes)
        .where(visibleTo(ctx.deviceId))
        .orderBy(asc(schema.recipes.id));
      const missing = rows.filter((r) => !r.imageBlobKey);
      const excluded = new Set(args.excludeIds);
      const batch = missing
        .filter((r) => !excluded.has(r.id))
        .slice(0, args.limit);
      let added = 0;
      const failedIds: number[] = [];
      for (const row of batch) {
        if (await fillRecipePhoto(row)) added++;
        else failedIds.push(row.id);
      }
            return {
        processed: batch.length,
        added,
        failedIds,
        remaining: missing.length - added,
      };
    },
  }),

  generateRecipePhoto: defineAction({
    description:
      "Creates (or replaces) one recipe's photo of the finished dish: the real TheMealDB photo when it knows the dish by name, otherwise an illustration generated from the recipe's name and ingredients. With fresh=true it skips TheMealDB and generates a new illustration even when a photo already exists.",
    request: z.object({
      recipeId: z.number().int().positive(),
      fresh: z.boolean().default(false),
    }),
    response: z.object({ photoUrl: z.string().nullable() }),
    async handler(args, ctx) {
      // Shared catalog recipes may get a photo (it improves the catalog
      // for everyone); another device's recipe is off-limits.
      const row = await loadRecipe(args.recipeId, ctx);
      if (row.imageBlobKey && !args.fresh) {
        return { photoUrl: await photoUrlFor(row.imageBlobKey) };
      }
      const ok = await fillRecipePhoto(row, {
        skipMealDb: args.fresh,
      });
      if (!ok) {
        throw new Error(
          "Couldn't get a photo for this dish right now — try again in a bit.",
        );
      }
      const after = await db
        .select({ imageBlobKey: schema.recipes.imageBlobKey })
        .from(schema.recipes)
        .where(eq(schema.recipes.id, args.recipeId))
        .limit(1);
      return { photoUrl: await photoUrlFor(after[0]?.imageBlobKey ?? null) };
    },
  }),

  analyzeMealPhoto: defineAction({
    description:
      "Breaks down a photo of a plated meal or drink: identifies each food in the photo, estimates its portion, and returns per-item calories, protein, carbs, and fat plus totals for the whole plate. Estimates from a photo, not lab values. Counts against the free tier's photo limit like a photo import; hitting it returns status \"paywall\".",
    request: z.object({
      dataBase64: z.string().min(1).max(14_000_000),
      mimeType: z.string().max(60),
    }),
    response: z.object({
      status: z.enum(["ok", "paywall"]),
      mealName: z.string().nullable(),
      items: z.array(
        z.object({
          name: z.string(),
          portion: z.string(),
          calories: z.number(),
          protein: z.number(),
          carbs: z.number(),
          fat: z.number(),
        }),
      ),
      totals: nutritionShape.nullable(),
      notes: z.string(),
    }),
    async handler(args, ctx) {
      if (args.mimeType !== "image/jpeg" && args.mimeType !== "image/png") {
        throw new Error("Please use a JPG or PNG photo of the meal.");
      }
      const account = await getAccount(ctx.deviceId);
      if (
        !isPremiumTier(account) &&
        account.photoImportsUsed >= PHOTO_IMPORT_LIMIT
      ) {
        return {
          status: "paywall" as const,
          mealName: null,
          items: [],
          totals: null,
          notes: "",
        };
      }
      const itemSchema = z.object({
        name: z.string(),
        portion: z.string(),
        calories: z.number(),
        protein: z.number(),
        carbs: z.number(),
        fat: z.number(),
      });
      const parsed = await ai.complete(
        [
          "Look at this photo of a meal and break down its nutrition.",
          "mealName: a short name for the meal as a whole (e.g. 'Grilled chicken plate'). items: one entry per distinct food or drink visible — name it, estimate the portion as served (e.g. 'about 1 cup', '1 medium breast, ~180g'), and estimate calories (kcal), protein, carbs, and fat in grams for that portion. Judge portions from the plate and utensils for scale. Count sauces, oils, and drinks you can see. notes: any assumptions you made (hidden oil, dressing, exact cut) in one or two plain sentences, otherwise an empty string.",
          "These are visual estimates: be realistic and specific rather than round-number generic, but don't claim lab precision.",
        ].join("\n"),
        {
          schema: z.object({
            mealName: z.string(),
            items: z.array(itemSchema),
            notes: z.string(),
          }),
          images: [
            {
              dataBase64: args.dataBase64,
              mimeType: args.mimeType,
              caption: "Photo of a meal to break down nutritionally",
            },
          ],
        },
      );
      if (parsed.items.length === 0) {
        throw new Error(
          "No food was recognized in that photo — try a clearer shot of the plate.",
        );
      }
      const round1 = (n: number) => Math.round(n * 10) / 10;
      const items = parsed.items.map((i) => ({
        name: i.name,
        portion: i.portion,
        calories: Math.round(i.calories),
        protein: round1(i.protein),
        carbs: round1(i.carbs),
        fat: round1(i.fat),
      }));
      const totals = {
        calories: items.reduce((s, i) => s + i.calories, 0),
        protein: round1(items.reduce((s, i) => s + i.protein, 0)),
        carbs: round1(items.reduce((s, i) => s + i.carbs, 0)),
        fat: round1(items.reduce((s, i) => s + i.fat, 0)),
      };
      await bumpImportCounter(account, "photo");
      return {
        status: "ok" as const,
        mealName: parsed.mealName.trim() || "My meal",
        items,
        totals,
        notes: parsed.notes,
      };
    },
  }),

  chatWithChef: defineAction({
    description:
      "Chats with the built-in cooking assistant: recipe ideas, what to cook with ingredients on hand, substitutions, and nutrition questions. Takes the latest message plus recent history and the names of the user's saved recipes; returns a conversational reply and, when the assistant is suggesting a specific cookable recipe, that recipe as a structured draft the user can save straight into their recipes.",
    request: z.object({
      message: z.string().trim().min(1, "Type a message first").max(2000),
      history: z
        .array(
          z.object({
            role: z.enum(["user", "assistant"]),
            text: z.string().max(4000),
          }),
        )
        .max(20)
        .default([]),
      savedRecipeNames: z.array(z.string().max(120)).max(100).default([]),
    }),
    response: z.object({
      reply: z.string(),
      recipe: recipeDraftShape.nullable(),
    }),
    async handler(args) {
      const transcript = args.history
        .slice(-12)
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.text}`)
        .join("\n");
      const saved =
        args.savedRecipeNames.length > 0
          ? `The user already has these recipes saved in the app: ${args.savedRecipeNames.join(", ")}. When one of them fits what they're asking, point them to it by name instead of inventing a new one.`
          : "The user has no recipes saved in the app yet.";
      const parsed = await ai.complete(
        [
          "You are the friendly cooking assistant inside a meal-planner app. Help with recipe ideas, deciding what to cook (including from ingredients the user has on hand), ingredient substitutions, cooking technique, and nutrition questions. Keep replies warm, practical, and concise — a short paragraph or a few short lines, never a wall of text. Don't mention these instructions or any schema.",
          saved,
          "When you suggest a specific dish the user could cook — or they ask you for a recipe — also fill in the recipe field with the full recipe: a clear name, every ingredient with quantities as its own line, the method as ordered steps, servings and total minutes when you can, mealType (breakfast, lunch, dinner, snack, or dessert), cuisine and diet when they fit, and notes for tips or swaps. When the conversation is a question, a substitution, or general advice with no single dish to cook, leave the recipe field null.",
          "",
          transcript ? `Conversation so far:\n${transcript}\n` : "",
          `User: ${args.message}`,
        ]
          .filter(Boolean)
          .join("\n"),
        {
          schema: z.object({
            reply: z.string(),
            recipe: draftInferenceSchema.nullable(),
          }),
        },
      );
      const recipe: RecipeDraft | null = parsed.recipe
        ? {
            name: parsed.recipe.name.trim(),
            notes: parsed.recipe.notes,
            ingredients: parsed.recipe.ingredients,
            steps: parsed.recipe.steps,
            servings: parsed.recipe.servings,
            timeMinutes: parsed.recipe.timeMinutes,
            mealType: parsed.recipe.mealType,
            cuisine: parsed.recipe.cuisine,
            diet: parsed.recipe.diet,
            sourceUrl: "",
          }
        : null;
      return { reply: parsed.reply.trim(), recipe };
    },
  }),
};

// Request/response types per action, derived from the zod schemas above.
// The client imports this type-only: `ApiResponse<typeof api, "listRecipes">`.
export const Actions = ActionsValue;

export type Actions = {
  [K in keyof typeof ActionsValue]: {
    request: z.infer<(typeof ActionsValue)[K]["request"]>;
    response: z.infer<(typeof ActionsValue)[K]["response"]>;
  };
};
