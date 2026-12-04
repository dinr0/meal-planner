import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, fileToBase64 } from "./lib";
import { actionFields } from "./lib";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  Crown,
  Flame,
  Link2,
  MessageCircle,
  Minus,
  Plus,
  Search,
  Send,
  Settings,
  Share2,
  ShoppingBasket,
  ShoppingCart,
  Sparkles,
  Type,
  Users,
  X,
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Recipe = ApiResponse<typeof api, "listRecipes">["recipes"][number];
type Draft = ApiResponse<typeof api, "importRecipeFromText">["draft"];
type Cookbook = ApiResponse<typeof api, "listCookbooks">["cookbooks"][number];
type PlanEntry = ApiResponse<typeof api, "getWeekPlan">["entries"][number];
type SlotKey = PlanEntry["slot"];
type Subscription = ApiResponse<typeof api, "getSubscription">;
type MealScan = ApiResponse<typeof api, "analyzeMealPhoto">;
type GroceryData = ApiResponse<typeof api, "getGroceryList">;
type AutoItem = GroceryData["autoItems"][number];

const SLOTS: { key: SlotKey; label: string }[] = [
  { key: "breakfast", label: "Breakfast" },
  { key: "lunch", label: "Lunch" },
  { key: "dinner", label: "Dinner" },
  { key: "snack", label: "Snack" },
];

const MEAL_TYPES = ["Breakfast", "Lunch", "Dinner", "Snack", "Dessert"];

const AISLE_ORDER = [
  "Produce",
  "Meat & Seafood",
  "Dairy & Eggs",
  "Bakery & Bread",
  "Pantry",
  "Frozen",
  "Drinks",
  "Other",
];

const AISLE_LABELS: Record<string, string> = {
  Produce: "Fresh produce",
  "Meat & Seafood": "Meat & seafood",
  "Dairy & Eggs": "Dairy & eggs",
  "Bakery & Bread": "Bakery & bread",
  Pantry: "Pantry",
  Frozen: "Frozen",
  Drinks: "Drinks",
  Other: "Other",
};

const AISLE_EMOJI: Record<string, string> = {
  Produce: "🥦",
  "Meat & Seafood": "🍗",
  "Dairy & Eggs": "🧀",
  "Bakery & Bread": "🍞",
  Pantry: "🥫",
  Frozen: "🧊",
  Drinks: "🥤",
  Other: "🛒",
};

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDate(s: string): Date {
  return new Date(`${s}T00:00:00`);
}

function addDays(s: string, n: number): string {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return fmtDate(d);
}

function mondayOf(d: Date): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = copy.getDay(); // 0 = Sunday
  const diff = dow === 0 ? -6 : 1 - dow;
  copy.setDate(copy.getDate() + diff);
  return fmtDate(copy);
}

function todayStr(): string {
  return fmtDate(new Date());
}

function dayLabel(dateStr: string): { weekday: string; short: string } {
  const d = parseDate(dateStr);
  return {
    weekday: d.toLocaleDateString("en-US", { weekday: "long" }),
    short: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
  };
}

function weekRangeLabel(weekStart: string): string {
  const a = parseDate(weekStart);
  const b = parseDate(addDays(weekStart, 6));
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  return `${a.toLocaleDateString("en-US", opts)} – ${b.toLocaleDateString("en-US", opts)}`;
}

/* ---------- ingredient scaling & unit conversion ---------- */

const UNICODE_FRACTIONS: Record<string, number> = {
  "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3,
  "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
};

function parseLeadingQty(line: string): { qty: number; rest: string } | null {
  const s = line.trim();
  // Mixed number: "1 1/2 cups"
  let m = s.match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)\s*(.*)$/);
  if (m) return { qty: Number(m[1]) + Number(m[2]) / Number(m[3]), rest: m[4] ?? "" };
  // Plain fraction: "1/2 cup"
  m = s.match(/^(\d+)\s*\/\s*(\d+)\s*(.*)$/);
  if (m) return { qty: Number(m[1]) / Number(m[2]), rest: m[3] ?? "" };
  // Decimal or integer: "2.5 cups" / "2 cups"
  m = s.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  if (m) return { qty: Number(m[1]), rest: m[2] ?? "" };
  // Unicode fraction, optionally after a whole number: "1½ cups" / "½ cup"
  m = s.match(/^(\d+)?\s*([¼½¾⅓⅔⅛⅜⅝⅞])\s*(.*)$/);
  if (m && m[2]) {
    const whole = m[1] ? Number(m[1]) : 0;
    return { qty: whole + (UNICODE_FRACTIONS[m[2]] ?? 0), rest: m[3] ?? "" };
  }
  return null;
}

function formatQty(q: number): string {
  if (q <= 0) return "0";
  const rounded = Math.round(q * 4) / 4;
  const whole = Math.floor(rounded);
  const frac = rounded - whole;
  const fracStr =
    frac === 0.25 ? "¼" : frac === 0.5 ? "½" : frac === 0.75 ? "¾" : "";
  if (fracStr) return whole > 0 ? `${whole}${fracStr}` : fracStr;
  if (frac === 0) return String(whole);
  return String(Math.round(q * 100) / 100);
}

function scaleLine(line: string, factor: number): string {
  if (factor === 1) return line;
  const parsed = parseLeadingQty(line);
  if (!parsed) return line;
  const rest = parsed.rest ? ` ${parsed.rest}` : "";
  return `${formatQty(parsed.qty * factor)}${rest}`;
}

type UnitSystem = "original" | "us" | "metric";

// Converts the leading quantity's unit in an ingredient line. Lines whose
// unit isn't recognized are returned unchanged.
function convertLine(line: string, system: UnitSystem): string {
  if (system === "original") return line;
  const parsed = parseLeadingQty(line);
  if (!parsed) return line;
  const m = parsed.rest.match(/^([a-zA-Z]+)\.?\s*(.*)$/);
  if (!m) return line;
  const unitRaw = (m[1] ?? "").toLowerCase();
  const tail = m[2] ?? "";
  const qty = parsed.qty;

  const toMetric: Record<string, { factor: number; unit: string }> = {
    cup: { factor: 240, unit: "ml" }, cups: { factor: 240, unit: "ml" },
    tbsp: { factor: 15, unit: "ml" }, tablespoon: { factor: 15, unit: "ml" },
    tablespoons: { factor: 15, unit: "ml" },
    tsp: { factor: 5, unit: "ml" }, teaspoon: { factor: 5, unit: "ml" },
    teaspoons: { factor: 5, unit: "ml" },
    oz: { factor: 28.35, unit: "g" }, ounce: { factor: 28.35, unit: "g" },
    ounces: { factor: 28.35, unit: "g" },
    lb: { factor: 453.6, unit: "g" }, lbs: { factor: 453.6, unit: "g" },
    pound: { factor: 453.6, unit: "g" }, pounds: { factor: 453.6, unit: "g" },
  };
  const toUs: Record<string, { factor: number; unit: string }> = {
    ml: { factor: 1 / 240, unit: "cups" }, milliliter: { factor: 1 / 240, unit: "cups" },
    milliliters: { factor: 1 / 240, unit: "cups" },
    l: { factor: 1000 / 240, unit: "cups" }, liter: { factor: 1000 / 240, unit: "cups" },
    liters: { factor: 1000 / 240, unit: "cups" }, litre: { factor: 1000 / 240, unit: "cups" },
    litres: { factor: 1000 / 240, unit: "cups" },
    g: { factor: 1 / 28.35, unit: "oz" }, gram: { factor: 1 / 28.35, unit: "oz" },
    grams: { factor: 1 / 28.35, unit: "oz" },
    kg: { factor: 1000 / 453.6, unit: "lb" }, kilogram: { factor: 1000 / 453.6, unit: "lb" },
    kilograms: { factor: 1000 / 453.6, unit: "lb" },
  };

  const table = system === "metric" ? toMetric : toUs;
  const conv = table[unitRaw];
  if (!conv) return line;
  const value = qty * conv.factor;
  const display =
    conv.unit === "g" || conv.unit === "ml"
      ? String(Math.round(value))
      : formatQty(Math.round(value * 4) / 4);
  return `${display} ${conv.unit}${tail ? ` ${tail}` : ""}`;
}

// Splits an ingredient line into its leading amount and the item name, for
// the grocery list's "name with amount underneath" rows.
function splitAmount(line: string): { amount: string | null; name: string } {
  const parsed = parseLeadingQty(line);
  if (!parsed) return { amount: null, name: line };
  const m = parsed.rest.match(/^([a-zA-Z]+\.?)\s+(.*)$/);
  if (m && m[2]) {
    return { amount: `${formatQty(parsed.qty)} ${m[1]}`, name: m[2] };
  }
  return { amount: formatQty(parsed.qty), name: parsed.rest || line };
}

function recipeShareText(r: Recipe): string {
  const lines: string[] = [r.name];
  const meta: string[] = [];
  if (r.servings) meta.push(`Serves ${r.servings}`);
  if (r.timeMinutes) meta.push(`${r.timeMinutes} min`);
  if (meta.length) lines.push(meta.join(" · "));
  if (r.ingredients.length) {
    lines.push("", "Ingredients:", ...r.ingredients.map((i) => `• ${i}`));
  }
  if (r.steps.length) {
    lines.push("", "Method:", ...r.steps.map((s, i) => `${i + 1}. ${s}`));
  }
  if (r.notes) lines.push("", r.notes);
  if (r.sourceUrl) lines.push("", `Source: ${r.sourceUrl}`);
  return lines.join("\n");
}

async function shareText(title: string, text: string): Promise<"shared" | "copied"> {
  if (typeof navigator !== "undefined" && "share" in navigator) {
    try {
      await navigator.share({ title, text });
      return "shared";
    } catch {
      // user cancelled or share failed — fall through to copy
    }
  }
  await navigator.clipboard.writeText(text);
  return "copied";
}

/* ---------- visual bits ---------- */

// Playful organic blobs, used only as decoration on headers and empty states.
function Blobs({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      <span className="absolute -top-7 -right-5 h-24 w-24 rounded-[58%_42%_55%_45%/50%_58%_42%_50%] bg-[var(--blob-yellow)] opacity-70" />
      <span className="absolute top-10 -left-8 h-16 w-16 rounded-[45%_55%_48%_52%/55%_45%_55%_45%] bg-[var(--blob-green)] opacity-60" />
      <span className="absolute -bottom-8 right-16 h-14 w-14 rounded-[52%_48%_60%_40%/45%_55%_45%_55%] bg-[var(--warm)] opacity-25" />
    </div>
  );
}

// Warm tile colors for the stand-in shown while a recipe's photo is still
// being fetched or generated — a soft tinted tile with the dish's initial.
const TILE_COLORS = ["#ffe3c2", "#d9f2e2", "#dbeafe", "#fde8ef", "#fff3bf", "#e5dbff", "#d3f9f4", "#ffe8d6"];

function tileColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return TILE_COLORS[h % TILE_COLORS.length] ?? "#ffe3c2";
}

function RecipeThumb({
  name,
  photoUrl,
  size = "md",
  rounded = "rounded-2xl",
}: {
  name: string;
  photoUrl?: string | null;
  size?: "sm" | "md" | "lg";
  rounded?: string;
}) {
  const dims =
    size === "sm" ? "h-11 w-11 text-lg" : size === "lg" ? "h-full w-full text-5xl" : "h-14 w-14 text-2xl";
  if (photoUrl) {
    return (
      <img
        src={photoUrl}
        alt={size === "lg" ? `${name}, cooked and plated` : ""}
        aria-hidden={size === "lg" ? undefined : true}
        loading="lazy"
        className={`shrink-0 object-cover ${dims} ${rounded}`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center font-serif font-bold text-[#5d4028] ${dims} ${rounded}`}
      style={{ backgroundColor: tileColor(name) }}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

function SquareCheck({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border-2 transition-colors ${
        checked
          ? "border-[var(--accent)] bg-[var(--accent)] text-white"
          : "border-[var(--border)] bg-[var(--surface)] text-transparent"
      }`}
    >
      <Check className="h-4 w-4" strokeWidth={3.5} />
    </button>
  );
}

function Wordmark() {
  return (
    <p className="text-[26px] font-extrabold tracking-tight text-[var(--accent)]">
      Meal Planner
    </p>
  );
}

/* ---------- app shell ---------- */

type Tab = "recipes" | "week" | "groceries" | "discover";

type ChatMessage = {
  role: "user" | "assistant";
  text: string;
  recipe?: Draft | null;
  saved?: boolean;
};

const WORLD_BOOK_NAME = "World Top 100";

export function App() {
  const [tab, setTab] = useState<Tab>("recipes");
  const [weekStart, setWeekStart] = useState<string>(() => mondayOf(new Date()));
  const [addOpen, setAddOpen] = useState(false);
  const [addSignal, setAddSignal] = useState(0);
  const [importSignal, setImportSignal] = useState(0);
  const [mealScanSignal, setMealScanSignal] = useState(0);
  const [editRequest, setEditRequest] = useState<Recipe | null>(null);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const queryClient = useQueryClient();

  const subscriptionQuery = useQuery({
    queryKey: ["subscription"],
    queryFn: () => api.getSubscription({}),
  });
  const subscription = subscriptionQuery.data ?? null;
  const openPaywall = () => setPaywallOpen(true);

  const recipesQuery = useQuery({
    queryKey: ["recipes"],
    queryFn: () => api.listRecipes({}),
  });
  const recipes = recipesQuery.data?.recipes ?? [];

  const cookbooksQuery = useQuery({
    queryKey: ["cookbooks"],
    queryFn: () => api.listCookbooks({}),
  });
  const cookbooks = cookbooksQuery.data?.cookbooks ?? [];

  const groceryQuery = useQuery({
    queryKey: ["groceries", weekStart],
    queryFn: () => api.getGroceryList({ weekStart }),
  });
  const uncheckedCount = useMemo(() => {
    if (!groceryQuery.data) return 0;
    const a = groceryQuery.data.autoItems.filter((i) => !i.checked).length;
    const m = groceryQuery.data.manualItems.filter((i) => !i.checked).length;
    return a + m;
  }, [groceryQuery.data]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["recipes"] });
    void queryClient.invalidateQueries({ queryKey: ["cookbooks"] });
    void queryClient.invalidateQueries({ queryKey: ["week-plan"] });
    void queryClient.invalidateQueries({ queryKey: ["groceries"] });
  };

  // Dish photos: every recipe should show what the cooked meal looks like.
  // Whenever the loaded recipes include some without a photo, quietly work
  // through them in small batches (the server fetches the real dish photo
  // where it can, and generates a picture otherwise) until none are left.
  // Recipes whose photo fails twice in a session are skipped until the
  // next visit so a bad fetch can't spin forever.
  const [photoProgress, setPhotoProgress] = useState<{ done: number; total: number } | null>(null);
  const photoRunRef = useRef(false);
  const photoFailedRef = useRef<number[]>([]);
  useEffect(() => {
    const data = recipesQuery.data;
    if (!data || photoRunRef.current) return;
    const missing = data.recipes.filter((r) => !r.photoUrl);
    if (missing.length === 0) return;
    photoRunRef.current = true;
    void (async () => {
      const total = missing.length;
      let remaining = total;
      setPhotoProgress({ done: 0, total });
      try {
        for (let round = 0; round < 40 && remaining > 0; round++) {
          const res = await api.backfillRecipePhotos({
            limit: 6,
            excludeIds: photoFailedRef.current,
          });
          if (res.failedIds.length > 0) {
            photoFailedRef.current = [...photoFailedRef.current, ...res.failedIds];
          }
          remaining = res.remaining;
          setPhotoProgress({ done: Math.max(0, total - remaining), total });
          if (res.added > 0) {
            void queryClient.invalidateQueries({ queryKey: ["recipes"] });
            void queryClient.invalidateQueries({ queryKey: ["week-plan"] });
          }
          if (res.processed === 0) break;
        }
      } catch {
        // A failed batch is retried on the next visit; photos already
        // stored stay stored.
      } finally {
        photoRunRef.current = false;
        setPhotoProgress(null);
      }
    })();
  }, [recipesQuery.data, queryClient]);

  const plannedRecipes = useMemo(() => {
    const names = new Map<string, { name: string; count: number }>();
    for (const item of groceryQuery.data?.autoItems ?? []) {
      for (const s of item.sources) {
        const cur = names.get(s);
        if (cur) cur.count += 1;
        else names.set(s, { name: s, count: 1 });
      }
    }
    return [...names.values()];
  }, [groceryQuery.data]);

  const startAdd = (kind: "new" | "import" | "scan") => {
    setAddOpen(false);
    setTab("recipes");
    if (kind === "new") setAddSignal((n) => n + 1);
    else if (kind === "import") setImportSignal((n) => n + 1);
    else setMealScanSignal((n) => n + 1);
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />

      <main className="mx-auto w-full max-w-2xl px-4 pb-32">
        {tab === "recipes" && (
          <RecipesView
            recipes={recipes}
            cookbooks={cookbooks}
            loading={recipesQuery.isPending}
            onMutated={invalidateAll}
            addSignal={addSignal}
            importSignal={importSignal}
            mealScanSignal={mealScanSignal}
            editRequest={editRequest}
            onEditRequestHandled={() => setEditRequest(null)}
            subscription={subscription}
            onPaywall={openPaywall}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
        {tab === "week" && (
          <WeekView
            weekStart={weekStart}
            setWeekStart={setWeekStart}
            recipes={recipes}
            onMutated={invalidateAll}
            goToRecipes={() => setTab("recipes")}
          />
        )}
        {tab === "groceries" && (
          <GroceriesView
            weekStart={weekStart}
            data={groceryQuery.data}
            loading={groceryQuery.isPending}
            onMutated={invalidateAll}
            plannedRecipes={plannedRecipes}
            recipePhotos={new Map(recipes.map((r) => [r.name, r.photoUrl]))}
          />
        )}
        {tab === "discover" && (
          <DiscoverView
            recipes={recipes}
            cookbooks={cookbooks}
            loading={recipesQuery.isPending}
            onMutated={invalidateAll}
            onBrowseRecipes={() => setTab("recipes")}
            onEditRecipe={(r) => {
              setEditRequest(r);
              setTab("recipes");
            }}
          />
        )}
      </main>

      {photoProgress && (
        <p
          role="status"
          className="fixed inset-x-0 bottom-24 z-10 mx-auto w-fit max-w-[90vw] rounded-full bg-[var(--text)] px-4 py-2 text-sm font-semibold text-[var(--bg)] shadow-[var(--shadow-pop)]"
        >
          Adding a photo to each dish… {photoProgress.done} of {photoProgress.total}
        </p>
      )}

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-10 border-t border-[var(--border)] bg-[var(--surface)] pb-safe shadow-[0_-4px_20px_rgb(93_64_28/0.06)]"
      >
        <div className="relative mx-auto grid w-full max-w-2xl grid-cols-5 items-end px-2">
          <NavButton
            active={tab === "recipes"}
            onClick={() => setTab("recipes")}
            label="Recipes"
            icon={<BookOpen className="h-6 w-6" />}
          />
          <NavButton
            active={tab === "week"}
            onClick={() => setTab("week")}
            label="Meal Plan"
            icon={<CalendarDays className="h-6 w-6" />}
          />
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              aria-label="Add a recipe"
              className="-mt-7 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--warm)] text-white shadow-[var(--shadow-fab)]"
            >
              <Plus className="h-8 w-8" strokeWidth={2.5} />
            </button>
          </div>
          <NavButton
            active={tab === "groceries"}
            onClick={() => setTab("groceries")}
            label="Groceries"
            badge={uncheckedCount}
            icon={<ShoppingBasket className="h-6 w-6" />}
          />
          <NavButton
            active={tab === "discover"}
            onClick={() => setTab("discover")}
            label="Discover"
            icon={<Compass className="h-6 w-6" />}
          />
        </div>
      </nav>

      {addOpen && (
        <div
          className="fixed inset-0 z-20 flex items-end justify-center bg-black/40"
          role="dialog"
          aria-modal="true"
          aria-label="Add a recipe"
          onClick={() => setAddOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-t-3xl bg-[var(--surface)] p-5 pb-safe shadow-[var(--shadow-pop)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-serif text-2xl">Add a recipe</h3>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                aria-label="Close"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4 grid gap-2">
              <button
                type="button"
                onClick={() => startAdd("import")}
                className="flex items-center gap-3 rounded-2xl bg-[var(--accent-soft)] px-4 py-3 text-left"
              >
                <Link2 className="h-6 w-6 shrink-0 text-[var(--accent)]" />
                <span>
                  <span className="block font-semibold">Import a recipe</span>
                  <span className="block text-sm text-[var(--dim)]">
                    From a link, pasted text, or a photo
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => startAdd("new")}
                className="flex items-center gap-3 rounded-2xl bg-[var(--warm-soft)] px-4 py-3 text-left"
              >
                <Type className="h-6 w-6 shrink-0 text-[var(--warm)]" />
                <span>
                  <span className="block font-semibold">Write my own</span>
                  <span className="block text-sm text-[var(--dim)]">
                    Type in a recipe from scratch
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => startAdd("scan")}
                className="flex items-center gap-3 rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-left"
              >
                <Camera className="h-6 w-6 shrink-0 text-[var(--accent)]" />
                <span>
                  <span className="block font-semibold">Snap a meal</span>
                  <span className="block text-sm text-[var(--dim)]">
                    Photo of a plate → full nutrition breakdown
                  </span>
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setChatOpen(true)}
        aria-label="Ask the chef — cooking assistant chat"
        className="fixed right-4 bottom-24 z-10 flex items-center gap-2 rounded-full bg-[var(--accent)] py-3 pr-5 pl-4 font-semibold text-[var(--accent-text)] shadow-[var(--shadow-pop)]"
      >
        <MessageCircle className="h-5 w-5" />
        Ask the chef
      </button>

      {chatOpen && (
        <ChatSheet
          messages={chatMessages}
          setMessages={setChatMessages}
          savedRecipeNames={recipes.map((r) => r.name)}
          onClose={() => setChatOpen(false)}
          onRecipeSaved={invalidateAll}
        />
      )}

      {paywallOpen && (
        <PaywallSheet
          subscription={subscription}
          onClose={() => setPaywallOpen(false)}
        />
      )}

      {settingsOpen && (
        <SettingsSheet
          subscription={subscription}
          onClose={() => setSettingsOpen(false)}
          onPaywall={() => {
            setSettingsOpen(false);
            setPaywallOpen(true);
          }}
        />
      )}
    </div>
  );
}

/* ---------- premium: paywall & settings ---------- */

const PLANS = [
  { key: "monthly" as const, label: "Monthly", price: "$4.99", per: "per month" },
  { key: "yearly" as const, label: "Yearly", price: "$29.99", per: "per year" },
];

function SheetShell({
  label,
  title,
  onClose,
  children,
}: {
  label: string;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/40"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={onClose}
    >
      <div
        className="max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-5 pb-safe shadow-[var(--shadow-pop)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-serif text-2xl">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function PaywallSheet({
  subscription,
  onClose,
}: {
  subscription: Subscription | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [plan, setPlan] = useState<"monthly" | "yearly">("monthly");
  const [notice, setNotice] = useState<string | null>(null);
  const tier = subscription?.tier ?? "free";

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["subscription"] });
  };
  const trial = useMutation({
    mutationFn: async () => await api.startFreeTrial({}),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (e) =>
      setNotice(e instanceof Error ? e.message : "Couldn't start the trial."),
  });
  const subscribe = useMutation({
    mutationFn: async (p: "monthly" | "yearly") => await api.subscribe({ plan: p }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (e) =>
      setNotice(e instanceof Error ? e.message : "Couldn't subscribe."),
  });
  const busy = trial.isPending || subscribe.isPending;

  return (
    <SheetShell label="Go Premium" title="Meal Planner Premium" onClose={onClose}>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Unlimited recipe imports and nutrition for every recipe.
      </p>

      <ul className="mt-4 grid gap-2 text-[15px]">
        {[
          "Unlimited imports from TikTok, YouTube, Pinterest & more",
          "Unlimited photo imports — snap any recipe card or page",
          "Snap a meal, get its nutrition — calories, protein, carbs, fat from one photo",
          "Nutrition for every recipe — calories, protein, carbs, fat",
        ].map((line) => (
          <li key={line} className="flex items-start gap-2.5">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            </span>
            {line}
          </li>
        ))}
      </ul>

      {notice && <p className="mt-3 text-sm font-medium text-[var(--warm)]">{notice}</p>}

      {tier === "trial" && (
        <p className="mt-4 rounded-2xl bg-[var(--accent-soft)] px-4 py-3 text-sm font-semibold text-[var(--accent)]">
          You're on the free trial — {subscription?.trialDaysLeft ?? 0}{" "}
          {subscription?.trialDaysLeft === 1 ? "day" : "days"} left. Subscribe to keep
          Premium when it ends.
        </p>
      )}

      {tier === "free" && (
        <div className="mt-4 rounded-2xl bg-[var(--warm-soft)] p-4">
          <p className="font-semibold">Try Premium free for 7 days</p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Full Premium for a week. No card, no charge — it just ends if you don't
            subscribe.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => trial.mutate()}
            className="mt-3 w-full rounded-full bg-[var(--warm)] px-5 py-3 font-semibold text-white disabled:opacity-50"
          >
            {trial.isPending ? "Starting…" : "Start 7-day free trial"}
          </button>
        </div>
      )}

      {tier === "premium" ? (
        <p className="mt-4 rounded-2xl bg-[var(--accent-soft)] px-4 py-3 text-sm font-semibold text-[var(--accent)]">
          You have Premium
          {subscription?.plan
            ? ` (${subscription.plan === "yearly" ? "Yearly" : "Monthly"} plan)`
            : ""}
          . Manage it any time in Settings.
        </p>
      ) : (
        <>
          <div className="mt-4 grid gap-2" role="radiogroup" aria-label="Choose a plan">
            {PLANS.map((p) => (
              <button
                key={p.key}
                type="button"
                role="radio"
                aria-checked={plan === p.key}
                onClick={() => setPlan(p.key)}
                className={`flex items-center justify-between rounded-2xl border-2 px-4 py-3 text-left ${
                  plan === p.key
                    ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                    : "border-[var(--border)] bg-[var(--surface)]"
                }`}
              >
                <span>
                  <span className="block font-semibold">{p.label}</span>
                  <span className="block text-sm text-[var(--dim)]">{p.per}</span>
                </span>
                <span className="text-lg font-bold">{p.price}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => subscribe.mutate(plan)}
            className="mt-3 w-full rounded-full bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--accent-text)] disabled:opacity-50"
          >
            {subscribe.isPending
              ? "Subscribing…"
              : `Subscribe — ${PLANS.find((p) => p.key === plan)?.price} ${
                  plan === "monthly" ? "/ month" : "/ year"
                }`}
          </button>
          <p className="mt-2 text-center text-sm font-medium text-[var(--dim)]">
            Test mode — no payment is processed. Store billing connects at app launch.
          </p>
          <p className="mt-1 text-center text-xs text-[var(--dim)]">
            The subscription renews automatically until cancelled. Cancel anytime in
            Settings.
          </p>
        </>
      )}
    </SheetShell>
  );
}

function SettingsSheet({
  subscription,
  onClose,
  onPaywall,
}: {
  subscription: Subscription | null;
  onClose: () => void;
  onPaywall: () => void;
}) {
  const queryClient = useQueryClient();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const tier = subscription?.tier ?? "free";

  const cancel = useMutation({
    mutationFn: async () => await api.cancelSubscription({}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["subscription"] });
      setConfirmCancel(false);
      onClose();
    },
    onError: (e) =>
      setNotice(e instanceof Error ? e.message : "Couldn't cancel right now."),
  });

  const deleteAccount = useMutation({
    mutationFn: async () => await api.deleteAccount({}),
    onSuccess: () => {
      // Everything is gone server-side; drop every cached query so the app
      // comes back showing its fresh, empty state.
      void queryClient.invalidateQueries();
      setConfirmDelete(false);
      onClose();
    },
    onError: (e) =>
      setNotice(
        e instanceof Error ? e.message : "Couldn't delete your account right now.",
      ),
  });

  return (
    <SheetShell label="Settings" title="Settings" onClose={onClose}>
      <div className="mt-3 rounded-2xl bg-[var(--bg)] p-4">
        <p className="flex items-center gap-2 font-semibold">
          <Crown className="h-5 w-5 text-[var(--warm)]" />
          {tier === "premium"
            ? "Premium"
            : tier === "trial"
              ? "Premium free trial"
              : "Free plan"}
        </p>
        {tier === "trial" && (
          <p className="mt-1 text-sm text-[var(--dim)]">
            {subscription?.trialDaysLeft ?? 0}{" "}
            {subscription?.trialDaysLeft === 1 ? "day" : "days"} left in your trial.
            When it ends you'll drop back to the free plan unless you subscribe.
          </p>
        )}
        {tier === "premium" && (
          <p className="mt-1 text-sm text-[var(--dim)]">
            {subscription?.plan === "yearly"
              ? "Yearly plan — $29.99 per year."
              : "Monthly plan — $4.99 per month."}{" "}
            Renews automatically until cancelled. Test mode — no payment is being
            processed.
          </p>
        )}
        {tier === "free" && subscription && (
          <p className="mt-1 text-sm text-[var(--dim)]">
            Social imports used: {subscription.socialImportsUsed} of{" "}
            {subscription.socialImportLimit} · Photo imports & meal scans used:{" "}
            {subscription.photoImportsUsed} of {subscription.photoImportLimit} ·
            Nutrition is a Premium feature. Everything else is unlimited.
          </p>
        )}
      </div>

      {notice && <p className="mt-3 text-sm font-medium text-[var(--warm)]">{notice}</p>}

      {tier === "free" && (
        <button
          type="button"
          onClick={onPaywall}
          className="mt-4 w-full rounded-full bg-[var(--accent)] px-5 py-3 font-semibold text-[var(--accent-text)]"
        >
          Go Premium
        </button>
      )}

      {tier !== "free" &&
        (confirmCancel ? (
          <div className="mt-4 rounded-2xl bg-[var(--warm-soft)] p-4">
            <p className="text-sm font-semibold">
              {tier === "trial"
                ? "End your free trial now?"
                : "Cancel your subscription?"}
            </p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              You'll go back to the free plan. Your recipes, plans, and lists stay
              exactly as they are.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
                className="flex-1 rounded-full bg-[var(--warm)] px-4 py-2.5 font-semibold text-white disabled:opacity-50"
              >
                {cancel.isPending
                  ? "Cancelling…"
                  : tier === "trial"
                    ? "End trial"
                    : "Yes, cancel"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmCancel(false)}
                className="flex-1 rounded-full bg-[var(--surface)] px-4 py-2.5 font-semibold"
              >
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmCancel(true)}
            className="mt-4 w-full rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-3 font-semibold text-[var(--warm)]"
          >
            {tier === "trial" ? "End free trial" : "Cancel subscription"}
          </button>
        ))}

      <div className="mt-6 border-t border-[var(--border)] pt-4">
        <p className="font-semibold">Delete account</p>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Permanently deletes your account and everything in it — all recipes,
          cookbooks, meal plans, grocery lists, and your subscription. This
          can't be undone.
        </p>
        {confirmDelete ? (
          <div className="mt-3 rounded-2xl bg-[var(--warm-soft)] p-4">
            <p className="text-sm font-semibold">
              Delete your account and all your data?
            </p>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              Every recipe, cookbook, meal plan, grocery list, and your
              subscription will be erased for good. There is no way to get any
              of it back.
            </p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={deleteAccount.isPending}
                onClick={() => deleteAccount.mutate()}
                className="flex-1 rounded-full bg-[var(--warm)] px-4 py-2.5 font-semibold text-white disabled:opacity-50"
              >
                {deleteAccount.isPending ? "Deleting…" : "Yes, delete everything"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="flex-1 rounded-full bg-[var(--surface)] px-4 py-2.5 font-semibold"
              >
                Keep my account
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="mt-3 w-full rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-3 font-semibold text-[var(--warm)]"
          >
            Delete account
          </button>
        )}
      </div>
    </SheetShell>
  );
}

function NavButton({
  active,
  onClick,
  label,
  icon,
  badge,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  icon: ReactNode;
  badge?: number;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={badge && badge > 0 ? `${label}, ${badge} to buy` : label}
      className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold ${
        active ? "text-[var(--accent)]" : "text-[var(--dim)]"
      }`}
    >
      <span className="relative">
        {icon}
        {badge != null && badge > 0 && (
          <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--warm)] px-1 text-[10px] font-bold text-white">
            {badge}
          </span>
        )}
      </span>
      {label}
    </button>
  );
}

/* ---------------- Meal plan (week) view ---------------- */

function WeekView({
  weekStart,
  setWeekStart,
  recipes,
  onMutated,
  goToRecipes,
}: {
  weekStart: string;
  setWeekStart: (s: string) => void;
  recipes: Recipe[];
  onMutated: () => void;
  goToRecipes: () => void;
}) {
  const planQuery = useQuery({
    queryKey: ["week-plan", weekStart],
    queryFn: () => api.getWeekPlan({ weekStart }),
  });
  const entries = planQuery.data?.entries ?? [];
  const today = todayStr();
  const isCurrentWeek = weekStart === mondayOf(new Date());

  const [picker, setPicker] = useState<{ date: string; slot: SlotKey } | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const todayRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (isCurrentWeek && today !== weekStart && todayRef.current) {
      todayRef.current.scrollIntoView({ block: "start" });
    }
  }, [isCurrentWeek, weekStart, today, planQuery.data]);

  const byKey = useMemo(() => {
    const map = new Map<string, PlanEntry>();
    for (const e of entries) map.set(`${e.date}|${e.slot}`, e);
    return map;
  }, [entries]);

  const days = useMemo(() => {
    const all = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const idx = all.indexOf(today);
    if (idx > 0) return [...all.slice(idx), ...all.slice(0, idx)];
    return all;
  }, [weekStart, today]);

  const pickerEntry = picker ? byKey.get(`${picker.date}|${picker.slot}`) : undefined;
  const detail = detailId != null ? recipes.find((r) => r.id === detailId) : undefined;

  return (
    <div>
      <header className="relative overflow-hidden pt-6 pb-1">
        <Blobs />
        <div className="relative">
          <Wordmark />
          <h2 className="mt-2 font-serif text-3xl leading-tight">
            This week's <span className="text-[var(--accent)]">meal plan</span>
          </h2>
        </div>
      </header>

      <div className="mt-3 flex items-center justify-between gap-2 rounded-full bg-[var(--surface)] p-1.5 shadow-[var(--shadow-card)]">
        <button
          type="button"
          aria-label="Previous week"
          onClick={() => setWeekStart(addDays(weekStart, -7))}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--text)]"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="text-center">
          <p className="font-semibold">{weekRangeLabel(weekStart)}</p>
          {!isCurrentWeek && (
            <button
              type="button"
              onClick={() => setWeekStart(mondayOf(new Date()))}
              className="text-sm font-medium text-[var(--accent)] underline"
            >
              Back to this week
            </button>
          )}
        </div>
        <button
          type="button"
          aria-label="Next week"
          onClick={() => setWeekStart(addDays(weekStart, 7))}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--text)]"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      {planQuery.isPending && <p className="py-8 text-center text-[var(--dim)]">Loading your week…</p>}
      {planQuery.error && (
        <p className="py-8 text-center text-[var(--warm)]">Couldn't load the plan. Pull to retry by switching weeks.</p>
      )}

      {!planQuery.isPending &&
        days.map((date) => {
          const { weekday, short } = dayLabel(date);
          const isToday = date === today;
          return (
            <section
              key={date}
              ref={isToday ? todayRef : undefined}
              className="mt-4 scroll-mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]"
              aria-label={`${weekday} ${short}`}
            >
              <h3 className="flex items-baseline gap-2 font-serif text-2xl">
                {weekday}
                <span className="font-sans text-sm font-medium text-[var(--dim)]">{short}</span>
                {isToday && (
                  <span className="ml-auto rounded-full bg-[var(--warm)] px-2.5 py-0.5 font-sans text-xs font-bold text-white">
                    Today
                  </span>
                )}
              </h3>
              <div className="mt-3 grid gap-2">
                {SLOTS.map(({ key, label }) => {
                  const entry = byKey.get(`${date}|${key}`);
                  const name = entry ? entry.recipeName ?? entry.customName : null;
                  if (!entry || !name) {
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setPicker({ date, slot: key })}
                        aria-label={`${label} on ${weekday}: nothing planned. Tap to add.`}
                        className="flex w-full items-center gap-3 rounded-2xl border-2 border-dashed border-[var(--border)] px-3 py-2.5 text-left"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
                          <Plus className="h-5 w-5" />
                        </span>
                        <span className="text-sm font-medium text-[var(--dim)]">Add {label.toLowerCase()}</span>
                      </button>
                    );
                  }
                  return (
                    <div
                      key={key}
                      className="flex w-full items-center gap-3 rounded-2xl bg-[var(--bg)] px-3 py-2.5"
                    >
                      <RecipeThumb name={name} photoUrl={entry.recipePhotoUrl} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[11px] font-bold tracking-wide text-[var(--dim)] uppercase">
                          {label}
                        </span>
                        {entry.recipeId != null ? (
                          <button
                            type="button"
                            onClick={() => setDetailId(entry.recipeId)}
                            aria-label={`Open ${name}`}
                            className="block max-w-full truncate text-left font-semibold"
                          >
                            {name}
                          </button>
                        ) : (
                          <span className="block truncate font-semibold">{name}</span>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => setPicker({ date, slot: key })}
                        aria-label={`Change ${label} on ${weekday}`}
                        className="shrink-0 rounded-full bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold text-[var(--accent)] shadow-[var(--shadow-card)]"
                      >
                        Change
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}

      {picker && (
        <SlotPicker
          date={picker.date}
          slot={picker.slot}
          existing={pickerEntry}
          recipes={recipes}
          onClose={() => setPicker(null)}
          onMutated={() => {
            onMutated();
            setPicker(null);
          }}
          goToRecipes={() => {
            setPicker(null);
            goToRecipes();
          }}
        />
      )}

      {detail && (
        <RecipeDetail
          recipe={detail}
          cookbookName={undefined}
          onClose={() => setDetailId(null)}
          onEdit={() => setDetailId(null)}
          onMutated={onMutated}
          planMode
        />
      )}
    </div>
  );
}

function SlotPicker({
  date,
  slot,
  existing,
  recipes,
  onClose,
  onMutated,
  goToRecipes,
}: {
  date: string;
  slot: SlotKey;
  existing: PlanEntry | undefined;
  recipes: Recipe[];
  onClose: () => void;
  onMutated: () => void;
  goToRecipes: () => void;
}) {
  const [custom, setCustom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { weekday, short } = dayLabel(date);
  const slotLabel = SLOTS.find((s) => s.key === slot)?.label ?? slot;

  const setEntry = useMutation({
    mutationFn: async (vars: { recipeId: number | null; customName: string | null }) =>
      await api.setPlanEntry({ date, slot, recipeId: vars.recipeId, customName: vars.customName }),
    onSuccess: onMutated,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't save that meal."),
  });
  const clearEntry = useMutation({
    mutationFn: async () => await api.clearPlanEntry({ date, slot }),
    onSuccess: onMutated,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't clear that meal."),
  });

  const saveCustom = () => {
    if (!custom.trim()) {
      setError("Type a meal name first.");
      return;
    }
    setError(null);
    setEntry.mutate({ recipeId: null, customName: custom.trim() });
  };

  return (
    <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/40" role="dialog" aria-modal="true" aria-label={`Plan ${slotLabel} for ${weekday}`}>
      <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-5 pb-safe shadow-[var(--shadow-pop)]">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-serif text-2xl">
            {slotLabel} · {weekday} {short}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close meal picker"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && <p className="mt-2 text-sm font-medium text-[var(--warm)]">{error}</p>}

        {recipes.length > 0 ? (
          <ul className="mt-3 grid gap-2">
            {recipes.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => setEntry.mutate({ recipeId: r.id, customName: null })}
                  aria-label={`Plan ${r.name} for ${slotLabel} on ${weekday}`}
                  className="flex w-full items-center gap-3 rounded-2xl bg-[var(--bg)] px-3 py-2.5 text-left"
                >
                  <RecipeThumb name={r.name} photoUrl={r.photoUrl} size="sm" />
                  <span className="min-w-0 flex-1 truncate font-semibold">{r.name}</span>
                  <span className="shrink-0 text-sm text-[var(--dim)]">
                    {r.ingredients.length} ingredient{r.ingredients.length === 1 ? "" : "s"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">
            No saved recipes yet.{" "}
            <button type="button" onClick={goToRecipes} className="font-semibold text-[var(--accent)] underline">
              Add your first recipe
            </button>{" "}
            or type a one-off meal below.
          </p>
        )}

        <div className="mt-4">
          <label htmlFor="custom-meal" className="text-sm font-semibold">
            Or a one-off meal
          </label>
          <div className="mt-1.5 flex gap-2">
            <input
              id="custom-meal"
              {...FIELDS.setPlanEntry.customName}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="Leftovers, takeout, tacos…"
              className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-2"
            />
            <button
              type="button"
              onClick={saveCustom}
              className="rounded-full bg-[var(--accent)] px-5 font-semibold text-[var(--accent-text)]"
            >
              Save
            </button>
          </div>
        </div>

        {existing && (
          <button
            type="button"
            onClick={() => clearEntry.mutate()}
            className="mt-4 w-full py-2 text-center font-semibold text-[var(--warm)]"
          >
            Clear this meal
          </button>
        )}
      </div>
    </div>
  );
}

/* ---------------- Recipes view ---------------- */

type RecipeSort = "az" | "quick" | "fewest";

const COOKBOOK_EMOJI = ["📕", "📗", "📘", "📙", "📓", "📔"];

function cookbookEmoji(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return COOKBOOK_EMOJI[h % COOKBOOK_EMOJI.length] ?? "📕";
}

// A 2x2 collage of the cookbook's dish photos (initial tiles for any dish
// whose photo hasn't arrived yet).
function CookbookCollage({ members }: { members: Recipe[] }) {
  const cells = members.slice(0, 4);
  return (
    <div className="grid aspect-[4/3] grid-cols-2 grid-rows-2 gap-1 overflow-hidden rounded-2xl bg-[var(--surface-alt)]">
      {[0, 1, 2, 3].map((i) => {
        const r = cells[i];
        if (!r) {
          return <span key={i} aria-hidden="true" className="bg-[var(--surface-alt)]" />;
        }
        return r.photoUrl ? (
          <img
            key={i}
            src={r.photoUrl}
            alt=""
            aria-hidden="true"
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <span
            key={i}
            aria-hidden="true"
            className="flex items-center justify-center font-serif text-2xl font-bold text-[#5d4028]"
            style={{ backgroundColor: tileColor(r.name) }}
          >
            {r.name.trim().charAt(0).toUpperCase()}
          </span>
        );
      })}
    </div>
  );
}

function RecipesView({
  recipes,
  cookbooks,
  loading,
  onMutated,
  addSignal,
  importSignal,
  mealScanSignal,
  editRequest,
  onEditRequestHandled,
  subscription,
  onPaywall,
  onOpenSettings,
}: {
  recipes: Recipe[];
  cookbooks: Cookbook[];
  loading: boolean;
  onMutated: () => void;
  addSignal: number;
  importSignal: number;
  mealScanSignal: number;
  editRequest: Recipe | null;
  onEditRequestHandled: () => void;
  subscription: Subscription | null;
  onPaywall: () => void;
  onOpenSettings: () => void;
}) {
  const [editing, setEditing] = useState<Recipe | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showMealScan, setShowMealScan] = useState(false);
  const [seedNote, setSeedNote] = useState<string | null>(null);
  const [seedError, setSeedError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [cookbookFilter, setCookbookFilter] = useState<number | "all">("all");
  const [mealFilter, setMealFilter] = useState<string>("all");
  const [sort, setSort] = useState<RecipeSort>("az");
  const [newCookbook, setNewCookbook] = useState("");
  const [cookbookError, setCookbookError] = useState<string | null>(null);
  const [manageBooks, setManageBooks] = useState(false);

  const openForm = (recipe: Recipe | null, d: Draft | null) => {
    setEditing(recipe);
    setDraft(d);
    setShowForm(true);
    setShowImport(false);
  };

  // The big + button in the tab bar asks this screen to open the form or the
  // importer; the counters change on every tap, even repeated ones.
  const lastAdd = useRef(0);
  const lastImport = useRef(0);
  useEffect(() => {
    if (addSignal !== lastAdd.current) {
      lastAdd.current = addSignal;
      if (addSignal > 0) openForm(null, null);
    }
  }, [addSignal]);
  useEffect(() => {
    if (importSignal !== lastImport.current) {
      lastImport.current = importSignal;
      if (importSignal > 0) {
        setShowForm(false);
        setShowImport(true);
      }
    }
  }, [importSignal]);
  const lastMealScan = useRef(0);
  useEffect(() => {
    if (mealScanSignal !== lastMealScan.current) {
      lastMealScan.current = mealScanSignal;
      if (mealScanSignal > 0) {
        setShowForm(false);
        setShowImport(false);
        setShowMealScan(true);
      }
    }
  }, [mealScanSignal]);
  useEffect(() => {
    if (editRequest) {
      openForm(editRequest, null);
      onEditRequestHandled();
    }
  }, [editRequest, onEditRequestHandled]);

  const seedWorld = useMutation({
    mutationFn: async () => await api.seedWorldCookbook({}),
    onSuccess: (res) => {
      setSeedError(null);
      const photoNote =
        res.photosRemaining > 0
          ? " Photos of each finished dish are being added now — they'll appear on the cards as they land."
          : " Every dish has its photo, so you can see what each one looks like.";
      setSeedNote(
        (res.added > 0
          ? `Added ${res.added} classic recipes — your ${WORLD_BOOK_NAME} cookbook now has all 100. Find them below.`
          : `Your ${WORLD_BOOK_NAME} cookbook already has all 100 recipes.`) + photoNote,
      );
      onMutated();
    },
    onError: (e) =>
      setSeedError(e instanceof Error ? e.message : "Couldn't add the cookbook."),
  });
  const worldBook = cookbooks.find((c) => c.name === WORLD_BOOK_NAME);
  const hasWorldBook = worldBook != null;
  const worldCount = worldBook
    ? recipes.filter((r) => r.cookbookId === worldBook.id).length
    : 0;
  const worldComplete = hasWorldBook && worldCount >= 100;
  const worldMissing = Math.max(0, 100 - worldCount);

  const addBook = useMutation({
    mutationFn: async (name: string) => await api.addCookbook({ name }),
    onSuccess: () => {
      setNewCookbook("");
      setCookbookError(null);
      onMutated();
    },
    onError: (e) => setCookbookError(e instanceof Error ? e.message : "Couldn't create the cookbook."),
  });
  const deleteBook = useMutation({
    mutationFn: async (id: number) => await api.deleteCookbook({ id }),
    onSuccess: onMutated,
    onError: (e) => setCookbookError(e instanceof Error ? e.message : "Couldn't delete the cookbook."),
  });

  const cookbookName = (id: number | null) =>
    id != null ? cookbooks.find((c) => c.id === id)?.name : undefined;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = recipes.filter((r) => {
      if (cookbookFilter !== "all" && r.cookbookId !== cookbookFilter) return false;
      if (mealFilter !== "all" && r.mealType.toLowerCase() !== mealFilter.toLowerCase()) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.cuisine.toLowerCase().includes(q) ||
        r.diet.toLowerCase().includes(q) ||
        r.ingredients.some((i) => i.toLowerCase().includes(q))
      );
    });
    const sorted = [...list];
    if (sort === "az") sorted.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "quick")
      sorted.sort((a, b) => (a.timeMinutes ?? Number.MAX_SAFE_INTEGER) - (b.timeMinutes ?? Number.MAX_SAFE_INTEGER));
    if (sort === "fewest") sorted.sort((a, b) => a.ingredients.length - b.ingredients.length);
    return sorted;
  }, [recipes, search, cookbookFilter, mealFilter, sort]);

  const detail = detailId != null ? recipes.find((r) => r.id === detailId) : undefined;

  return (
    <div>
      <header className="relative overflow-hidden pt-6 pb-1">
        <Blobs />
        <div className="relative">
          <div className="flex items-start justify-between gap-3">
            <Wordmark />
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Settings"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--dim)] shadow-[var(--shadow-card)]"
            >
              <Settings className="h-5 w-5" />
            </button>
          </div>
          <h2 className="mt-2 font-serif text-3xl leading-tight">
            All your recipes, <span className="text-[var(--accent)]">in one place</span>
          </h2>
          {subscription?.tier === "trial" ? (
            <button
              type="button"
              onClick={onPaywall}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--accent-soft)] px-4 py-2 text-sm font-semibold text-[var(--accent)]"
            >
              <Crown className="h-4 w-4" />
              Free trial — {subscription.trialDaysLeft ?? 0}{" "}
              {subscription.trialDaysLeft === 1 ? "day" : "days"} left
            </button>
          ) : subscription?.tier === "free" ? (
            <button
              type="button"
              onClick={onPaywall}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--warm-soft)] px-4 py-2 text-sm font-semibold text-[var(--warm)]"
            >
              <Crown className="h-4 w-4" />
              Go Premium — unlimited imports & nutrition
            </button>
          ) : subscription?.tier === "premium" ? (
            <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--accent-soft)] px-4 py-2 text-sm font-semibold text-[var(--accent)]">
              <Crown className="h-4 w-4" />
              Premium is on
            </p>
          ) : null}
        </div>
      </header>

      <div className="mt-4 flex gap-2">
        <div className="relative min-w-0 flex-1">
          <label htmlFor="cookbook-filter" className="sr-only">
            Cookbooks
          </label>
          <select
            id="cookbook-filter"
            value={cookbookFilter === "all" ? "all" : String(cookbookFilter)}
            onChange={(e) =>
              setCookbookFilter(e.target.value === "all" ? "all" : Number(e.target.value))
            }
            className="w-full appearance-none truncate rounded-full bg-[var(--surface)] py-2.5 pr-9 pl-4 font-semibold shadow-[var(--shadow-card)]"
          >
            <option value="all">Cookbooks · All</option>
            {cookbooks.map((c) => (
              <option key={c.id} value={c.id}>
                {cookbookEmoji(c.name)} {c.name}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-3 h-5 w-5 -translate-y-1/2 text-[var(--dim)]" />
        </div>
        <div className="relative shrink-0">
          <label htmlFor="recipe-sort" className="sr-only">
            Sort recipes
          </label>
          <select
            id="recipe-sort"
            value={sort}
            onChange={(e) => setSort(e.target.value as RecipeSort)}
            className="appearance-none rounded-full bg-[var(--surface)] py-2.5 pr-9 pl-4 font-semibold shadow-[var(--shadow-card)]"
          >
            <option value="az">Sort · A–Z</option>
            <option value="quick">Sort · Quickest</option>
            <option value="fewest">Sort · Fewest ingredients</option>
          </select>
          <ChevronDown className="pointer-events-none absolute top-1/2 right-3 h-5 w-5 -translate-y-1/2 text-[var(--dim)]" />
        </div>
      </div>

      <div className="relative mt-3">
        <Search className="pointer-events-none absolute top-1/2 left-4 h-5 w-5 -translate-y-1/2 text-[var(--dim)]" />
        <label htmlFor="recipe-search" className="sr-only">
          Search recipes
        </label>
        <input
          id="recipe-search"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name, cuisine, or ingredient…"
          className="w-full rounded-full border-0 bg-[var(--surface)] py-3 pr-4 pl-11 shadow-[var(--shadow-card)]"
        />
      </div>

      {!loading && (!worldComplete || seedNote != null || seedError != null) && (
        <section
          aria-label="World Top 100 cookbook"
          className="relative mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--accent)] p-5 text-white shadow-[var(--shadow-card)]"
        >
          <span
            aria-hidden="true"
            className="absolute -top-6 -right-4 h-20 w-20 rounded-[58%_42%_55%_45%/50%_58%_42%_50%] bg-[var(--blob-green)] opacity-50"
          />
          <div className="relative">
            <p className="font-serif text-2xl leading-snug">
              {worldComplete
                ? "Your World Top 100 is complete"
                : hasWorldBook
                  ? "The full World Top 100 is here"
                  : "The World Top 100 is here"}
            </p>
            <p className="mt-1 text-sm opacity-90">
              {worldComplete
                ? "All 100 classic recipes from around the world are in your cookbook — ready to plan and cook."
                : hasWorldBook
                  ? `You have ${worldCount} of the 100 classics so far. Add the remaining ${worldMissing} — from a full English breakfast and pierogi to poutine, jerk chicken, and duck confit — to complete your cookbook.`
                  : "All 100 classic recipes from around the world — lasagne to sushi, pad thai to beef wellington, pierogi to poutine — ready to add to your cookbook, plan, and cook."}
            </p>
            {seedNote && <p className="mt-2 text-sm font-semibold">{seedNote}</p>}
            {seedError && <p className="mt-2 text-sm font-semibold">{seedError}</p>}
            {!worldComplete && (
              <button
                type="button"
                disabled={seedWorld.isPending}
                onClick={() => seedWorld.mutate()}
                className="mt-3 rounded-full bg-white px-5 py-2.5 font-semibold text-[var(--accent)] disabled:opacity-60"
              >
                {seedWorld.isPending
                  ? "Adding recipes…"
                  : hasWorldBook
                    ? `Add the remaining ${worldMissing} recipes`
                    : "Add the cookbook"}
              </button>
            )}
          </div>
        </section>
      )}

      {showMealScan && (
        <MealScanPanel
          onClose={() => setShowMealScan(false)}
          onPaywall={onPaywall}
          onSaved={onMutated}
        />
      )}

      {showImport && (
        <ImportPanel
          onDraft={(d) => openForm(null, d)}
          onClose={() => setShowImport(false)}
          onPaywall={onPaywall}
        />
      )}

      {showForm && (
        <RecipeForm
          recipe={editing}
          draft={draft}
          cookbooks={cookbooks}
          onPaywall={onPaywall}
          onDone={() => {
            setShowForm(false);
            setEditing(null);
            setDraft(null);
            onMutated();
          }}
          onCancel={() => {
            setShowForm(false);
            setEditing(null);
            setDraft(null);
          }}
        />
      )}

      {loading && <p className="py-8 text-center text-[var(--dim)]">Loading recipes…</p>}

      {!loading && recipes.length === 0 && !showForm && (
        <div className="relative mt-6 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] px-6 py-12 text-center shadow-[var(--shadow-card)]">
          <Blobs />
          <div className="relative">
            <p className="font-serif text-3xl leading-tight">
              Your cookbook starts <span className="text-[var(--accent)]">here</span>
            </p>
            <p className="mx-auto mt-3 max-w-xs text-[var(--dim)]">
              Import a recipe from a link, a photo, or pasted text — or tap the orange + button to write your own.
            </p>
            <button
              type="button"
              onClick={() => setShowImport(true)}
              className="mt-5 rounded-full bg-[var(--accent)] px-6 py-3 font-semibold text-[var(--accent-text)]"
            >
              Import your first recipe
            </button>
          </div>
        </div>
      )}

      {!loading && recipes.length > 0 && (
        <>
          <div className="mt-6 flex items-baseline justify-between gap-2">
            <h3 className="font-serif text-2xl">Cookbooks</h3>
            <button
              type="button"
              onClick={() => setManageBooks((v) => !v)}
              aria-expanded={manageBooks}
              className="text-sm font-semibold text-[var(--accent)]"
            >
              {manageBooks ? "Done" : "Manage"}
            </button>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setCookbookFilter("all")}
              aria-pressed={cookbookFilter === "all"}
              className={`rounded-[var(--radius)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--shadow-card)] ${
                cookbookFilter === "all" ? "ring-2 ring-[var(--accent)]" : ""
              }`}
            >
              <CookbookCollage members={recipes} />
              <span className="mt-2 block truncate font-semibold">🗂️ All recipes</span>
              <span className="block text-sm text-[var(--dim)]">
                {recipes.length} recipe{recipes.length === 1 ? "" : "s"}
              </span>
            </button>
            {cookbooks.map((c) => {
              const members = recipes.filter((r) => r.cookbookId === c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCookbookFilter(c.id)}
                  aria-pressed={cookbookFilter === c.id}
                  className={`rounded-[var(--radius)] bg-[var(--surface)] p-2.5 text-left shadow-[var(--shadow-card)] ${
                    cookbookFilter === c.id ? "ring-2 ring-[var(--accent)]" : ""
                  }`}
                >
                  <CookbookCollage members={members} />
                  <span className="mt-2 block truncate font-semibold">
                    {cookbookEmoji(c.name)} {c.name}
                  </span>
                  <span className="block text-sm text-[var(--dim)]">
                    {c.recipeCount} recipe{c.recipeCount === 1 ? "" : "s"}
                  </span>
                </button>
              );
            })}
          </div>

          {manageBooks && (
            <div className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
              {cookbookError && <p className="mb-2 text-sm font-medium text-[var(--warm)]">{cookbookError}</p>}
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newCookbook.trim()) {
                    setCookbookError("Give the cookbook a name first.");
                    return;
                  }
                  addBook.mutate(newCookbook.trim());
                }}
              >
                <label htmlFor="new-cookbook" className="sr-only">
                  New cookbook name
                </label>
                <input
                  id="new-cookbook"
                  {...FIELDS.addCookbook.name}
                  value={newCookbook}
                  onChange={(e) => setNewCookbook(e.target.value)}
                  placeholder="Weeknight favorites"
                  className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-2"
                />
                <button
                  type="submit"
                  className="rounded-full bg-[var(--accent)] px-5 font-semibold text-[var(--accent-text)]"
                >
                  Create
                </button>
              </form>
              {cookbooks.length > 0 && (
                <ul className="mt-3 divide-y divide-[var(--border)]">
                  {cookbooks.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="font-medium">
                        {cookbookEmoji(c.name)} {c.name}{" "}
                        <span className="text-sm font-normal text-[var(--dim)]">
                          · {c.recipeCount} recipe{c.recipeCount === 1 ? "" : "s"}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => deleteBook.mutate(c.id)}
                        aria-label={`Delete cookbook ${c.name}`}
                        className="px-2 font-semibold text-[var(--warm)]"
                      >
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-[var(--dim)]">
                Deleting a cookbook keeps its recipes — they just become unfiled.
              </p>
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Filter by meal type">
            <FilterChip active={mealFilter === "all"} onClick={() => setMealFilter("all")} label="Any meal" />
            {MEAL_TYPES.map((t) => (
              <FilterChip key={t} active={mealFilter === t} onClick={() => setMealFilter(t)} label={t} />
            ))}
          </div>

          {filtered.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--dim)]">
              Nothing matches that search and filter. Try clearing one of them.
            </p>
          ) : (
            <ul className="mt-4 grid gap-3">
              {filtered.map((r) => {
                const book = cookbookName(r.cookbookId);
                const meta: string[] = [];
                if (r.servings) meta.push(`Serves ${r.servings}`);
                if (r.timeMinutes) meta.push(`${r.timeMinutes} min`);
                if (r.calories != null) meta.push(`${r.calories} cal`);
                const tags = [r.mealType, r.cuisine, r.diet, book].filter(Boolean);
                return (
                  <li
                    key={r.id}
                    className="rounded-[var(--radius)] bg-[var(--surface)] p-3 shadow-[var(--shadow-card)]"
                  >
                    <button
                      type="button"
                      onClick={() => setDetailId(r.id)}
                      aria-label={`Open ${r.name}`}
                      className="flex w-full items-start gap-3 text-left"
                    >
                      <RecipeThumb name={r.name} photoUrl={r.photoUrl} />
                      <span className="min-w-0 flex-1">
                        <span className="block font-serif text-xl leading-snug">{r.name}</span>
                        {meta.length > 0 && (
                          <span className="mt-0.5 block text-sm text-[var(--dim)]">{meta.join(" · ")}</span>
                        )}
                        {tags.length > 0 && (
                          <span className="mt-1.5 flex flex-wrap gap-1">
                            {tags.map((t) => (
                              <span
                                key={t}
                                className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]"
                              >
                                {t}
                              </span>
                            ))}
                          </span>
                        )}
                        {r.ingredients.length > 0 && (
                          <span className="mt-1 line-clamp-2 block text-sm text-[var(--dim)]">
                            {r.ingredients.join(" · ")}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {detail && (
        <RecipeDetail
          recipe={detail}
          cookbookName={cookbookName(detail.cookbookId)}
          onClose={() => setDetailId(null)}
          onEdit={() => {
            setDetailId(null);
            openForm(detail, null);
          }}
          onMutated={onMutated}
        />
      )}
    </div>
  );
}

function FilterChip({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full px-3.5 py-1.5 text-sm font-semibold ${
        active
          ? "bg-[var(--accent)] text-[var(--accent-text)]"
          : "bg-[var(--surface)] text-[var(--dim)] shadow-[var(--shadow-card)]"
      }`}
    >
      {label}
    </button>
  );
}

/* ---------------- Import panel ---------------- */

type ImportMode = "link" | "text" | "photo";

// Copy-the-caption steps per platform, shown when a link can't be read
// directly (Instagram/Facebook login walls, a caption with no recipe in it,
// a page that blocks readers). The paste box sits right under the steps so
// the save finishes without leaving this screen.
function captionSteps(platform: string): string[] {
  switch (platform) {
    case "TikTok":
      return [
        "Open this video on tiktok.com in a web browser.",
        "Click the caption to expand it, then select the recipe text and copy it.",
        "Paste it into the box below.",
      ];
    case "Instagram":
      return [
        "Open this post in Instagram and tap “… more” to expand the full caption.",
        "Instagram doesn't let apps read captions, so either open the post in a web browser and copy the caption text, or screenshot the caption and use the Photo tab above.",
        "Paste the copied text into the box below.",
      ];
    case "Facebook":
      return [
        "Open this post in Facebook and tap the text to see the full post.",
        "Long-press the text and tap Copy (on a computer, just select the text and copy).",
        "Paste it into the box below.",
      ];
    case "YouTube":
      return [
        "Open this video on youtube.com in a web browser.",
        "Expand the description under the video, select the recipe text, and copy it.",
        "Paste it into the box below.",
      ];
    case "Pinterest":
      return [
        "Open this pin in Pinterest and tap through to the recipe website.",
        "On the recipe page, copy the ingredients and steps — or copy that page's link and paste it in the link box above.",
        "Paste the copied text into the box below.",
      ];
    default:
      return [
        "Open the link in your browser.",
        "Select the recipe text — title, ingredients, and steps — and copy it.",
        "Paste it into the box below.",
      ];
  }
}

function platformFromUrl(u: string): string {
  try {
    const host = new URL(u).hostname.toLowerCase().replace(/^www\./, "");
    if (host.endsWith("tiktok.com")) return "TikTok";
    if (host.includes("youtube") || host === "youtu.be") return "YouTube";
    if (host.endsWith("instagram.com")) return "Instagram";
    if (host.endsWith("facebook.com") || host === "fb.watch") return "Facebook";
    if (host.includes("pinterest.") || host === "pin.it") return "Pinterest";
  } catch {
    // not a parseable URL — generic steps
  }
  return "";
}

function ImportPanel({
  onDraft,
  onClose,
  onPaywall,
}: {
  onDraft: (d: Draft) => void;
  onClose: () => void;
  onPaywall: () => void;
}) {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<ImportMode>("link");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fallback, setFallback] = useState<{
    platform: string;
    message: string;
    kind: "caption" | "video";
  } | null>(null);
  const [photoName, setPhotoName] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const refreshSubscription = () => {
    void queryClient.invalidateQueries({ queryKey: ["subscription"] });
  };

  const fromUrl = useMutation({
    mutationFn: async (u: string) => await api.importRecipeFromUrl({ url: u }),
    onSuccess: (res) => {
      if (res.status === "ok" && res.draft) {
        refreshSubscription();
        onDraft(res.draft);
      } else if (res.status === "paywall") {
        onPaywall();
      } else if (res.status === "video") {
        setError(null);
        setFallback({ platform: res.platform, message: res.message, kind: "video" });
      } else {
        setError(null);
        setFallback({ platform: res.platform, message: res.message, kind: "caption" });
      }
    },
    onError: (e, u) => {
      setError(e instanceof Error ? e.message : "Couldn't import from that link.");
      setFallback({
        platform: platformFromUrl(u),
        message: "That link couldn't be read directly. Copy the recipe text instead — here's how:",
        kind: "caption",
      });
    },
  });
  const fromText = useMutation({
    mutationFn: async (t: string) => await api.importRecipeFromText({ text: t }),
    onSuccess: (res) => onDraft(res.draft),
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't read that recipe text."),
  });
  const fromPhoto = useMutation({
    mutationFn: async (file: File) => {
      const { dataBase64, mimeType } = await fileToBase64(file);
      return await api.importRecipeFromPhoto({ dataBase64, mimeType });
    },
    onSuccess: (res) => {
      if (res.status === "paywall") {
        onPaywall();
      } else if (res.draft) {
        refreshSubscription();
        onDraft(res.draft);
      }
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't read that photo."),
  });

  const busy = fromUrl.isPending || fromText.isPending || fromPhoto.isPending;

  return (
    <section
      aria-label="Import a recipe"
      className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-serif text-2xl">Import a recipe</h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close importer"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        From Instagram, TikTok, YouTube, Pinterest, a blog, your notes — however you saved it. You'll review everything before it's added.
      </p>

      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Import method">
        <FilterChip active={mode === "link"} onClick={() => setMode("link")} label="Paste a link" />
        <FilterChip active={mode === "text"} onClick={() => setMode("text")} label="Paste text" />
        <FilterChip active={mode === "photo"} onClick={() => setMode("photo")} label="Photo" />
      </div>

      {error && <p className="mt-3 text-sm font-medium text-[var(--warm)]">{error}</p>}

      {mode === "link" && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!url.trim()) {
              setError("Paste the recipe link first.");
              return;
            }
            setError(null);
            setFallback(null);
            fromUrl.mutate(url.trim());
          }}
        >
          <label htmlFor="import-url" className="sr-only">
            Recipe link
          </label>
          <input
            id="import-url"
            {...FIELDS.importRecipeFromUrl.url}
            type="url"
            inputMode="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…"
            className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-2"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-full bg-[var(--accent)] px-5 font-semibold text-[var(--accent-text)] disabled:opacity-50"
          >
            {fromUrl.isPending ? "Reading…" : "Import"}
          </button>
        </form>
      )}
      {mode === "link" && fromUrl.isPending && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          Reading the link — if the recipe is inside the video itself, the app
          watches the video to find it, which can take up to a minute.
        </p>
      )}

      {mode === "text" && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim().length < 10) {
              setError("Paste the recipe text first — title, ingredients, and steps if you have them.");
              return;
            }
            setError(null);
            fromText.mutate(text.trim());
          }}
        >
          <label htmlFor="import-text" className="sr-only">
            Recipe text
          </label>
          <textarea
            id="import-text"
            {...FIELDS.importRecipeFromText.text}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={7}
            placeholder={"Paste the whole recipe here — from a caption, a note, a doc…"}
            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3"
          />
          <button
            type="submit"
            disabled={busy}
            className="mt-2 rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-[var(--accent-text)] disabled:opacity-50"
          >
            {fromText.isPending ? "Reading…" : "Import"}
          </button>
        </form>
      )}

      {/* Always mounted so the video fallback's "Import photo" button can
          open the same picker without switching tabs first. */}
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png"
        className="hidden"
        aria-label="Choose a photo of a recipe"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            setError(null);
            setPhotoName(file.name);
            fromPhoto.mutate(file);
          }
          e.target.value = "";
        }}
      />

      {mode === "photo" && (
        <div className="mt-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-[var(--accent-text)] disabled:opacity-50"
          >
            {fromPhoto.isPending ? "Reading photo…" : "Choose a photo"}
          </button>
          <p className="mt-2 text-sm text-[var(--dim)]">
            A cookbook page, a handwritten card, or a screenshot — JPG or PNG.
            {photoName && <> Last picked: {photoName}</>}
          </p>
        </div>
      )}

      {fallback && (
        <div className="mt-4 rounded-2xl bg-[var(--bg)] p-4">
          <p className="font-semibold">
            {fallback.kind === "video"
              ? "This video shows the recipe on screen"
              : fallback.platform
                ? `Finish this ${fallback.platform} save by hand`
                : "Finish this save by hand"}
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">{fallback.message}</p>
          <ol className="mt-3 grid list-none gap-1.5 text-sm">
            {(fallback.kind === "video"
              ? [
                  "Open the video and pause it on the frame that lists the ingredients — on many recipe videos that card is at the very start or the very end.",
                  "Take a screenshot of that frame.",
                  "Tap Import photo below and pick the screenshot — the ingredients are read right off it.",
                ]
              : captionSteps(fallback.platform)
            ).map((step, i) => (
              <li key={step} className="flex items-start gap-2.5">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-bold text-[var(--accent-text)]">
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          {fallback.kind === "video" && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-[var(--accent-text)] disabled:opacity-50"
              >
                {fromPhoto.isPending ? "Reading photo…" : "Import photo"}
              </button>
              <p className="mt-3 text-sm text-[var(--dim)]">
                No screenshot handy? Paste the recipe text instead:
              </p>
            </>
          )}
          <form
            className="mt-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (pasteText.trim().length < 10) {
                setError("Paste the recipe text first — title, ingredients, and steps if you have them.");
                return;
              }
              setError(null);
              fromText.mutate(pasteText.trim());
            }}
          >
            <label htmlFor="import-fallback-text" className="sr-only">
              Paste the recipe text
            </label>
            <textarea
              id="import-fallback-text"
              {...FIELDS.importRecipeFromText.text}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              rows={6}
              placeholder="Paste the caption or recipe text here…"
              className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
            />
            <button
              type="submit"
              disabled={busy}
              className="mt-2 rounded-full bg-[var(--accent)] px-5 py-2 font-semibold text-[var(--accent-text)] disabled:opacity-50"
            >
              {fromText.isPending ? "Reading…" : "Import pasted text"}
            </button>
          </form>
        </div>
      )}
    </section>
  );
}

/* ---------------- Meal scan: photo of a plate → nutrition ---------------- */

function MealScanPanel({
  onClose,
  onPaywall,
  onSaved,
}: {
  onClose: () => void;
  onPaywall: () => void;
  onSaved: () => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MealScan | null>(null);
  const [saved, setSaved] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const scan = useMutation({
    mutationFn: async (file: File) => {
      const { dataBase64, mimeType } = await fileToBase64(file);
      return await api.analyzeMealPhoto({ dataBase64, mimeType });
    },
    onSuccess: (res) => {
      if (res.status === "paywall") {
        onPaywall();
        return;
      }
      setResult(res);
      setSaved(false);
      void queryClient.invalidateQueries({ queryKey: ["subscription"] });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Couldn't read that photo."),
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!result || !result.totals) throw new Error("Scan a meal first.");
      return await api.addRecipe({
        name: result.mealName ?? "My meal",
        notes: [
          result.notes,
          "Nutrition estimated from a photo of this meal — portions and totals are estimates, not lab values.",
        ]
          .filter(Boolean)
          .join("\n"),
        ingredients: result.items.map((i) => `${i.name} — ${i.portion}`),
        steps: [],
        servings: 1,
        timeMinutes: null,
        mealType: "",
        cuisine: "",
        diet: "",
        sourceUrl: "",
        cookbookId: null,
        calories: result.totals.calories,
        protein: result.totals.protein,
        carbs: result.totals.carbs,
        fat: result.totals.fat,
      });
    },
    onSuccess: () => {
      setSaved(true);
      onSaved();
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Couldn't save that meal."),
  });

  return (
    <section
      aria-label="Snap a meal for a nutrition breakdown"
      className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-serif text-2xl">Snap a meal</h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close meal scan"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Take a photo of a plate — at home or eating out — and get the full
        breakdown: every item, its portion, and the calories, protein, carbs,
        and fat for the whole meal.
      </p>

      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png"
        className="hidden"
        aria-label="Choose a photo of a meal"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            setError(null);
            scan.mutate(file);
          }
          e.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={scan.isPending}
        onClick={() => fileRef.current?.click()}
        className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 font-semibold text-[var(--accent-text)] disabled:opacity-50"
      >
        <Camera className="h-5 w-5" />
        {scan.isPending ? "Reading your plate…" : result ? "Scan another photo" : "Choose a photo"}
      </button>
      <p className="mt-2 text-sm text-[var(--dim)]">
        On the free plan, meal scans count toward your 3 free photo uses.
      </p>

      {error && <p className="mt-3 text-sm font-medium text-[var(--warm)]">{error}</p>}

      {result && result.totals && (
        <div className="mt-4">
          <h4 className="font-serif text-xl">{result.mealName}</h4>
          <ul className="mt-3 grid gap-2">
            {result.items.map((item, i) => (
              <li
                key={i}
                className="flex items-start justify-between gap-3 rounded-2xl bg-[var(--bg)] px-4 py-3"
              >
                <span className="min-w-0">
                  <span className="block font-semibold">{item.name}</span>
                  <span className="block text-sm text-[var(--dim)]">
                    {item.portion} · P {item.protein}g · C {item.carbs}g · F {item.fat}g
                  </span>
                </span>
                <span className="shrink-0 font-serif text-lg">{item.calories} cal</span>
              </li>
            ))}
          </ul>

          <dl
            aria-label="Meal totals"
            className="mt-3 grid grid-cols-4 gap-2 rounded-[var(--radius)] bg-[var(--accent-soft)] p-4 text-center"
          >
            <div>
              <dt className="flex items-center justify-center gap-1 text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
                <Flame className="h-3.5 w-3.5 text-[var(--warm)]" /> Calories
              </dt>
              <dd className="mt-1 font-serif text-2xl">{result.totals.calories}</dd>
            </div>
            <div>
              <dt className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">Protein</dt>
              <dd className="mt-1 font-serif text-2xl">{result.totals.protein}g</dd>
            </div>
            <div>
              <dt className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">Carbs</dt>
              <dd className="mt-1 font-serif text-2xl">{result.totals.carbs}g</dd>
            </div>
            <div>
              <dt className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">Fat</dt>
              <dd className="mt-1 font-serif text-2xl">{result.totals.fat}g</dd>
            </div>
          </dl>

          {result.notes && (
            <p className="mt-3 text-sm text-[var(--dim)]">{result.notes}</p>
          )}
          <p className="mt-1 text-sm text-[var(--dim)]">
            Estimates from a photo — actual values vary with exact portions and
            preparation.
          </p>

          <button
            type="button"
            disabled={save.isPending || saved}
            onClick={() => save.mutate()}
            className="mt-3 rounded-full bg-[var(--warm)] px-5 py-2.5 font-semibold text-white disabled:opacity-50"
          >
            {saved ? "Saved to your recipes" : save.isPending ? "Saving…" : "Save this meal"}
          </button>
        </div>
      )}
    </section>
  );
}

/* ---------------- Chef chat ---------------- */

const CHAT_CHIPS = [
  "What should I cook tonight?",
  "I have chicken, rice, and broccoli — any ideas?",
  "Healthy high-protein lunch ideas",
  "What can I swap for butter in baking?",
  "A quick low-carb dinner, please",
  "How do I use up spinach before it wilts?",
];

function ChatSheet({
  messages,
  setMessages,
  savedRecipeNames,
  onClose,
  onRecipeSaved,
}: {
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  savedRecipeNames: string[];
  onClose: () => void;
  onRecipeSaved: () => void;
}) {
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const send = useMutation({
    mutationFn: async (text: string) =>
      await api.chatWithChef({
        message: text,
        history: messages.slice(-12).map((m) => ({ role: m.role, text: m.text })),
        savedRecipeNames,
      }),
    onSuccess: (res) => {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", text: res.reply, recipe: res.recipe },
      ]);
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "The chef couldn't answer just now — try again."),
  });

  const saveRecipe = useMutation({
    mutationFn: async (vars: { draft: Draft; index: number }) =>
      await api.addRecipe({
        name: vars.draft.name,
        notes: vars.draft.notes,
        ingredients: vars.draft.ingredients,
        steps: vars.draft.steps,
        servings: vars.draft.servings,
        timeMinutes: vars.draft.timeMinutes,
        mealType: vars.draft.mealType,
        cuisine: vars.draft.cuisine,
        diet: vars.draft.diet,
        sourceUrl: vars.draft.sourceUrl,
        cookbookId: null,
        calories: null,
        protein: null,
        carbs: null,
        fat: null,
      }),
    onSuccess: (_res, vars) => {
      setMessages((prev) =>
        prev.map((m, i) => (i === vars.index ? { ...m, saved: true } : m)),
      );
      onRecipeSaved();
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "Couldn't save that recipe."),
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, send.isPending]);

  const submit = (text: string) => {
    const t = text.trim();
    if (!t || send.isPending) return;
    setError(null);
    setMessages((prev) => [...prev, { role: "user", text: t }]);
    setInput("");
    send.mutate(t);
  };

  return (
    <div
      className="fixed inset-0 z-30 flex flex-col bg-[var(--bg)] text-[var(--text)]"
      role="dialog"
      aria-modal="true"
      aria-label="Chef chat"
    >
      <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col px-4">
        <div className="flex items-center gap-3 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--accent)] shadow-[var(--shadow-card)]"
            aria-label="Back from chef chat"
          >
            <ArrowLeft className="h-5 w-5" /> Back
          </button>
          <div className="min-w-0">
            <h2 className="font-serif text-2xl leading-tight">Chef chat</h2>
            <p className="text-sm text-[var(--dim)]">
              Ideas, swaps, and nutrition answers
            </p>
          </div>
        </div>

        <div ref={scrollRef} className="mt-2 min-h-0 flex-1 overflow-y-auto py-3">
          {messages.length === 0 && (
            <div className="grid gap-3">
              <div className="max-w-[85%] rounded-3xl rounded-bl-lg bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
                <p className="leading-relaxed">
                  Hi! I'm your cooking assistant. Tell me what's in your fridge,
                  ask for a swap, or get a nutrition answer — and when I suggest
                  a recipe, you can save it straight into your recipes.
                </p>
              </div>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Ideas to ask about">
                {CHAT_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => submit(chip)}
                    className="rounded-full bg-[var(--accent-soft)] px-3.5 py-2 text-sm font-semibold text-[var(--accent)]"
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid gap-3">
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-[var(--accent)] px-4 py-3 text-[var(--accent-text)]">
                    <p className="leading-relaxed whitespace-pre-wrap">{m.text}</p>
                  </div>
                </div>
              ) : (
                <div key={i} className="grid max-w-[92%] gap-2">
                  <div className="rounded-3xl rounded-bl-lg bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
                    <p className="leading-relaxed whitespace-pre-wrap">{m.text}</p>
                  </div>
                  {m.recipe && (
                    <div className="rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
                      <p className="font-serif text-xl leading-snug">{m.recipe.name}</p>
                      <p className="mt-0.5 text-sm text-[var(--dim)]">
                        {[
                          m.recipe.timeMinutes ? `${m.recipe.timeMinutes} min` : null,
                          m.recipe.servings ? `serves ${m.recipe.servings}` : null,
                          m.recipe.cuisine || null,
                          `${m.recipe.ingredients.length} ingredients`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      {m.recipe.ingredients.length > 0 && (
                        <p className="mt-1.5 line-clamp-2 text-sm text-[var(--dim)]">
                          {m.recipe.ingredients.join(" · ")}
                        </p>
                      )}
                      <button
                        type="button"
                        disabled={saveRecipe.isPending || m.saved}
                        onClick={() =>
                          m.recipe && saveRecipe.mutate({ draft: m.recipe, index: i })
                        }
                        className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--warm)] px-4 py-2 font-semibold text-white disabled:opacity-60"
                      >
                        {m.saved ? (
                          <>
                            <Check className="h-4 w-4" strokeWidth={3} /> Saved to recipes
                          </>
                        ) : (
                          "Save this recipe"
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ),
            )}
            {send.isPending && (
              <div className="max-w-[85%] rounded-3xl rounded-bl-lg bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
                <p className="text-[var(--dim)]">Thinking…</p>
              </div>
            )}
          </div>
        </div>

        {error && <p className="pb-1 text-sm font-medium text-[var(--warm)]">{error}</p>}

        <form
          className="flex items-end gap-2 pt-1 pb-safe"
          onSubmit={(e) => {
            e.preventDefault();
            submit(input);
          }}
        >
          <label htmlFor="chef-chat-input" className="sr-only">
            Message the chef
          </label>
          <input
            id="chef-chat-input"
            {...FIELDS.chatWithChef.message}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask for ideas, swaps, nutrition…"
            className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-3 shadow-[var(--shadow-card)]"
          />
          <button
            type="submit"
            disabled={send.isPending || !input.trim()}
            aria-label="Send message"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--accent-text)] shadow-[var(--shadow-card)] disabled:opacity-50"
          >
            <Send className="h-5 w-5" />
          </button>
        </form>
      </div>
    </div>
  );
}

/* ---------------- Recipe form ---------------- */

function parseOptionalInt(s: string): number | null {
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseOptionalFloat(s: string): number | null {
  const n = Number.parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function RecipeForm({
  recipe,
  draft,
  cookbooks,
  onDone,
  onCancel,
  onPaywall,
}: {
  recipe: Recipe | null;
  draft: Draft | null;
  cookbooks: Cookbook[];
  onDone: () => void;
  onCancel: () => void;
  onPaywall: () => void;
}) {
  const seed = recipe ?? draft;
  const [name, setName] = useState(seed?.name ?? "");
  const [notes, setNotes] = useState(seed?.notes ?? "");
  const [ingredientsText, setIngredientsText] = useState(
    seed ? seed.ingredients.join("\n") : "",
  );
  const [stepsText, setStepsText] = useState(seed ? seed.steps.join("\n") : "");
  const [servings, setServings] = useState(seed?.servings != null ? String(seed.servings) : "");
  const [timeMinutes, setTimeMinutes] = useState(
    seed?.timeMinutes != null ? String(seed.timeMinutes) : "",
  );
  const [mealType, setMealType] = useState(seed?.mealType ?? "");
  const [cuisine, setCuisine] = useState(seed?.cuisine ?? "");
  const [diet, setDiet] = useState(seed?.diet ?? "");
  const [sourceUrl, setSourceUrl] = useState(seed?.sourceUrl ?? "");
  const [cookbookId, setCookbookId] = useState<string>(
    recipe?.cookbookId != null ? String(recipe.cookbookId) : "",
  );
  const [calories, setCalories] = useState(recipe?.calories != null ? String(recipe.calories) : "");
  const [protein, setProtein] = useState(recipe?.protein != null ? String(recipe.protein) : "");
  const [carbs, setCarbs] = useState(recipe?.carbs != null ? String(recipe.carbs) : "");
  const [fat, setFat] = useState(recipe?.fat != null ? String(recipe.fat) : "");
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const ingredientLines = () =>
    ingredientsText.split("\n").map((s) => s.trim()).filter(Boolean);

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        name: name.trim(),
        notes,
        ingredients: ingredientLines(),
        steps: stepsText.split("\n").map((s) => s.trim()).filter(Boolean),
        servings: parseOptionalInt(servings),
        timeMinutes: parseOptionalInt(timeMinutes),
        mealType: mealType.trim(),
        cuisine: cuisine.trim(),
        diet: diet.trim(),
        sourceUrl: sourceUrl.trim(),
        cookbookId: cookbookId ? Number(cookbookId) : null,
        calories: parseOptionalInt(calories),
        protein: parseOptionalFloat(protein),
        carbs: parseOptionalFloat(carbs),
        fat: parseOptionalFloat(fat),
      };
      return recipe
        ? await api.updateRecipe({ id: recipe.id, ...payload })
        : await api.addRecipe(payload);
    },
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't save the recipe."),
  });

  const remove = useMutation({
    mutationFn: async () => await api.deleteRecipe({ id: recipe?.id ?? 0 }),
    onSuccess: onDone,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't delete the recipe."),
  });

  const estimate = useMutation({
    mutationFn: async () =>
      await api.estimateNutrition({
        name: name.trim(),
        ingredients: ingredientLines(),
        servings: parseOptionalInt(servings),
      }),
    onSuccess: (res) => {
      if (res.paywall) {
        onPaywall();
        return;
      }
      if (res.calories != null) setCalories(String(res.calories));
      if (res.protein != null) setProtein(String(res.protein));
      if (res.carbs != null) setCarbs(String(res.carbs));
      if (res.fat != null) setFat(String(res.fat));
      setError(null);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't estimate nutrition."),
  });

  const submit = () => {
    if (!name.trim()) {
      setError("Give the recipe a name.");
      return;
    }
    setError(null);
    save.mutate();
  };

  const inputCls =
    "mt-1 w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5";
  const labelCls = "mt-4 block text-sm font-semibold";

  return (
    <form
      className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h3 className="font-serif text-2xl">
        {recipe ? "Edit recipe" : draft ? "Review imported recipe" : "New recipe"}
      </h3>
      {draft && (
        <p className="mt-1 text-sm text-[var(--dim)]">
          Check everything over — fix anything the import got wrong, then save.
        </p>
      )}
      {error && <p className="mt-2 text-sm font-medium text-[var(--warm)]">{error}</p>}

      <label htmlFor="recipe-name" className={labelCls}>
        Name
      </label>
      <input
        id="recipe-name"
        {...FIELDS.addRecipe.name}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Chicken stir-fry"
        className={inputCls}
      />

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="recipe-servings" className={labelCls}>
            Servings
          </label>
          <input
            id="recipe-servings"
            {...FIELDS.addRecipe.servings}
            type="number"
            inputMode="numeric"
            value={servings}
            onChange={(e) => setServings(e.target.value)}
            placeholder="4"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="recipe-time" className={labelCls}>
            Total time (minutes)
          </label>
          <input
            id="recipe-time"
            {...FIELDS.addRecipe.timeMinutes}
            type="number"
            inputMode="numeric"
            value={timeMinutes}
            onChange={(e) => setTimeMinutes(e.target.value)}
            placeholder="35"
            className={inputCls}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="recipe-meal-type" className={labelCls}>
            Meal type
          </label>
          <input
            id="recipe-meal-type"
            {...FIELDS.addRecipe.mealType}
            value={mealType}
            onChange={(e) => setMealType(e.target.value)}
            placeholder="Dinner"
            list="meal-type-options"
            className={inputCls}
          />
          <datalist id="meal-type-options">
            {MEAL_TYPES.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </div>
        <div>
          <label htmlFor="recipe-cuisine" className={labelCls}>
            Cuisine
          </label>
          <input
            id="recipe-cuisine"
            {...FIELDS.addRecipe.cuisine}
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            placeholder="Italian, Thai…"
            className={inputCls}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="recipe-diet" className={labelCls}>
            Diet <span className="font-normal text-[var(--dim)]">(optional)</span>
          </label>
          <input
            id="recipe-diet"
            {...FIELDS.addRecipe.diet}
            value={diet}
            onChange={(e) => setDiet(e.target.value)}
            placeholder="Vegetarian, gluten-free…"
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor="recipe-cookbook" className={labelCls}>
            Cookbook
          </label>
          <select
            id="recipe-cookbook"
            value={cookbookId}
            onChange={(e) => setCookbookId(e.target.value)}
            className={inputCls}
          >
            <option value="">No cookbook</option>
            {cookbooks.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <label htmlFor="recipe-ingredients" className={labelCls}>
        Ingredients — one per line
      </label>
      <textarea
        id="recipe-ingredients"
        value={ingredientsText}
        onChange={(e) => setIngredientsText(e.target.value)}
        rows={6}
        maxLength={4000}
        placeholder={"2 chicken breasts\n1 bell pepper\n1 cup rice\nSoy sauce"}
        className={inputCls}
      />
      <p className="mt-1 text-xs text-[var(--dim)]">
        These lines become your grocery list when the recipe is planned.
      </p>

      <label htmlFor="recipe-steps" className={labelCls}>
        Method — one step per line
      </label>
      <textarea
        id="recipe-steps"
        value={stepsText}
        onChange={(e) => setStepsText(e.target.value)}
        rows={6}
        maxLength={8000}
        placeholder={"Cook the rice and set aside.\nSear the chicken until golden…"}
        className={inputCls}
      />

      <fieldset className="mt-5 rounded-2xl bg-[var(--bg)] p-3">
        <legend className="px-1 text-sm font-semibold">Nutrition per serving</legend>
        <div className="grid grid-cols-4 gap-2">
          <div>
            <label htmlFor="nut-cal" className="text-xs font-medium text-[var(--dim)]">
              Calories
            </label>
            <input
              id="nut-cal"
              {...FIELDS.addRecipe.calories}
              type="number"
              inputMode="numeric"
              value={calories}
              onChange={(e) => setCalories(e.target.value)}
              placeholder="—"
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="nut-protein" className="text-xs font-medium text-[var(--dim)]">
              Protein (g)
            </label>
            <input
              id="nut-protein"
              {...FIELDS.addRecipe.protein}
              type="number"
              inputMode="decimal"
              value={protein}
              onChange={(e) => setProtein(e.target.value)}
              placeholder="—"
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="nut-carbs" className="text-xs font-medium text-[var(--dim)]">
              Carbs (g)
            </label>
            <input
              id="nut-carbs"
              {...FIELDS.addRecipe.carbs}
              type="number"
              inputMode="decimal"
              value={carbs}
              onChange={(e) => setCarbs(e.target.value)}
              placeholder="—"
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="nut-fat" className="text-xs font-medium text-[var(--dim)]">
              Fat (g)
            </label>
            <input
              id="nut-fat"
              {...FIELDS.addRecipe.fat}
              type="number"
              inputMode="decimal"
              value={fat}
              onChange={(e) => setFat(e.target.value)}
              placeholder="—"
              className={inputCls}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (ingredientLines().length === 0) {
              setError("Add the ingredients first, then estimate nutrition.");
              return;
            }
            setError(null);
            estimate.mutate();
          }}
          disabled={estimate.isPending}
          className="mt-2 px-2 py-1 text-sm font-semibold text-[var(--accent)] underline disabled:opacity-50"
        >
          {estimate.isPending ? "Estimating…" : "Estimate from ingredients"}
        </button>
        <span className="text-xs text-[var(--dim)]">Estimates — check and adjust before saving.</span>
      </fieldset>

      <label htmlFor="recipe-source" className={labelCls}>
        Source link <span className="font-normal text-[var(--dim)]">(optional)</span>
      </label>
      <input
        id="recipe-source"
        {...FIELDS.addRecipe.sourceUrl}
        type="url"
        inputMode="url"
        value={sourceUrl}
        onChange={(e) => setSourceUrl(e.target.value)}
        placeholder="Where you found it"
        className={inputCls}
      />

      <label htmlFor="recipe-notes" className={labelCls}>
        Notes <span className="font-normal text-[var(--dim)]">(optional)</span>
      </label>
      <textarea
        id="recipe-notes"
        {...FIELDS.addRecipe.notes}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={3}
        placeholder="Marinade, timing, swaps…"
        className={inputCls}
      />

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={save.isPending}
          className="rounded-full bg-[var(--accent)] px-6 py-2.5 font-semibold text-[var(--accent-text)] disabled:opacity-50"
        >
          {recipe ? "Save changes" : "Add recipe"}
        </button>
        <button type="button" onClick={onCancel} className="px-3 py-2 font-medium text-[var(--dim)]">
          Cancel
        </button>
        {recipe &&
          (confirmDelete ? (
            <span className="ml-auto flex items-center gap-2">
              <span className="text-sm font-medium text-[var(--warm)]">Delete it?</span>
              <button
                type="button"
                onClick={() => remove.mutate()}
                className="font-semibold text-[var(--warm)]"
                aria-label={`Confirm delete ${recipe.name}`}
              >
                Yes, delete
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} className="text-[var(--dim)]">
                Keep
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="ml-auto px-2 font-semibold text-[var(--warm)]"
              aria-label={`Delete ${recipe.name}`}
            >
              Delete
            </button>
          ))}
      </div>
    </form>
  );
}

/* ---------------- Recipe detail & cook mode ---------------- */

function RecipeDetail({
  recipe,
  cookbookName,
  onClose,
  onEdit,
  onMutated,
  planMode = false,
}: {
  recipe: Recipe;
  cookbookName: string | undefined;
  onClose: () => void;
  onEdit: () => void;
  onMutated: () => void;
  planMode?: boolean;
}) {
  const baseServings = recipe.servings ?? 4;
  const [targetServings, setTargetServings] = useState(baseServings);
  const [units, setUnits] = useState<UnitSystem>("original");
  const [cooking, setCooking] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [planDate, setPlanDate] = useState(() => todayStr());
  const [planSlot, setPlanSlot] = useState<SlotKey>("dinner");
  const [planNote, setPlanNote] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);

  const factor = recipe.servings ? targetServings / recipe.servings : 1;
  const displayIngredients = recipe.ingredients.map((line) =>
    convertLine(scaleLine(line, factor), units),
  );

  const plan = useMutation({
    mutationFn: async () =>
      await api.setPlanEntry({ date: planDate, slot: planSlot, recipeId: recipe.id, customName: null }),
    onSuccess: () => {
      const { weekday, short } = dayLabel(planDate);
      setPlanNote(`Planned for ${weekday} ${short}, ${planSlot}.`);
      setPlanError(null);
      onMutated();
    },
    onError: (e) => setPlanError(e instanceof Error ? e.message : "Couldn't plan that meal."),
  });

  const doShare = async () => {
    const result = await shareText(recipe.name, recipeShareText(recipe));
    setShareNote(result === "shared" ? "Shared." : "Copied — paste it anywhere.");
  };

  const [photoError, setPhotoError] = useState<string | null>(null);
  const newPhoto = useMutation({
    mutationFn: async () =>
      await api.generateRecipePhoto({ recipeId: recipe.id, fresh: true }),
    onSuccess: () => {
      setPhotoError(null);
      onMutated();
    },
    onError: (e) =>
      setPhotoError(e instanceof Error ? e.message : "Couldn't make a new picture."),
  });
  const getPhoto = useMutation({
    mutationFn: async () =>
      await api.generateRecipePhoto({ recipeId: recipe.id, fresh: false }),
    onSuccess: () => {
      setPhotoError(null);
      onMutated();
    },
    onError: (e) =>
      setPhotoError(e instanceof Error ? e.message : "Couldn't get a photo for this dish."),
  });

  const hasNutrition =
    recipe.calories != null || recipe.protein != null || recipe.carbs != null || recipe.fat != null;

  const dayOptions = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(todayStr(), i)),
    [],
  );

  return (
    <div
      className="fixed inset-0 z-20 overflow-y-auto bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label={recipe.name}
    >
      <div className="mx-auto w-full max-w-2xl px-4 pb-16">
        <div className="flex items-center justify-between gap-2 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--accent)] shadow-[var(--shadow-card)]"
            aria-label="Back"
          >
            <ArrowLeft className="h-5 w-5" /> Back
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={doShare}
              className="flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--accent)] shadow-[var(--shadow-card)]"
              aria-label={`Share ${recipe.name}`}
            >
              <Share2 className="h-4 w-4" /> Share
            </button>
            {!planMode && (
              <button
                type="button"
                onClick={onEdit}
                className="rounded-full bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--accent)] shadow-[var(--shadow-card)]"
                aria-label={`Edit ${recipe.name}`}
              >
                Edit
              </button>
            )}
          </div>
        </div>
        {shareNote && <p className="mt-2 text-right text-sm text-[var(--dim)]">{shareNote}</p>}

        <div className="relative mt-4 h-44 overflow-hidden rounded-[var(--radius)] shadow-[var(--shadow-card)]">
          <RecipeThumb name={recipe.name} photoUrl={recipe.photoUrl} size="lg" rounded="rounded-none" />
        </div>
        <div className="mt-2 flex items-center gap-3">
          <p className="min-w-0 flex-1 text-xs text-[var(--dim)]">
            {recipe.photoUrl
              ? "Here's what the finished dish looks like."
              : "No photo of the finished dish yet — one is on its way."}
          </p>
          {recipe.photoUrl ? (
            <button
              type="button"
              onClick={() => newPhoto.mutate()}
              disabled={newPhoto.isPending}
              aria-label={`Make a new picture for ${recipe.name}`}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold text-[var(--accent)] shadow-[var(--shadow-card)] disabled:opacity-60"
            >
              <Camera className="h-4 w-4" />
              {newPhoto.isPending ? "Making…" : "New picture"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => getPhoto.mutate()}
              disabled={getPhoto.isPending}
              aria-label={`Get a photo of ${recipe.name}`}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-1.5 text-sm font-semibold text-[var(--accent)] shadow-[var(--shadow-card)] disabled:opacity-60"
            >
              <Camera className="h-4 w-4" />
              {getPhoto.isPending ? "Getting photo…" : "Get the photo now"}
            </button>
          )}
        </div>
        {photoError && <p className="mt-1.5 text-sm font-medium text-[var(--warm)]">{photoError}</p>}

        <h2 className="mt-4 font-serif text-3xl leading-tight">{recipe.name}</h2>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium text-[var(--dim)]">
          {recipe.timeMinutes != null && (
            <span className="flex items-center gap-1">
              <Clock className="h-4 w-4" /> {recipe.timeMinutes} min
            </span>
          )}
          {recipe.servings != null && (
            <span className="flex items-center gap-1">
              <Users className="h-4 w-4" /> Serves {recipe.servings}
            </span>
          )}
          {[recipe.mealType, recipe.cuisine, recipe.diet, cookbookName].filter(Boolean).length > 0 && (
            <span>
              {[recipe.mealType, recipe.cuisine, recipe.diet, cookbookName].filter(Boolean).join(" · ")}
            </span>
          )}
        </p>
        {recipe.sourceUrl && (
          <p className="mt-1.5 text-sm">
            <a
              href={recipe.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-[var(--accent)] underline"
            >
              View original source
            </a>
          </p>
        )}

        {hasNutrition && (
          <dl
            aria-label="Nutrition per serving"
            className="mt-4 grid grid-cols-4 gap-2 rounded-[var(--radius)] bg-[var(--surface)] p-4 text-center shadow-[var(--shadow-card)]"
          >
            <div>
              <dt className="flex items-center justify-center gap-1 text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
                <Flame className="h-3.5 w-3.5 text-[var(--warm)]" /> Calories
              </dt>
              <dd className="mt-1 font-serif text-2xl">{recipe.calories ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">Protein</dt>
              <dd className="mt-1 font-serif text-2xl">{recipe.protein != null ? `${recipe.protein}g` : "—"}</dd>
            </div>
            <div>
              <dt className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">Carbs</dt>
              <dd className="mt-1 font-serif text-2xl">{recipe.carbs != null ? `${recipe.carbs}g` : "—"}</dd>
            </div>
            <div>
              <dt className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">Fat</dt>
              <dd className="mt-1 font-serif text-2xl">{recipe.fat != null ? `${recipe.fat}g` : "—"}</dd>
            </div>
          </dl>
        )}

        {/* Plan it */}
        <div className="mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
          <p className="font-semibold">Add to the week</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <label className="sr-only" htmlFor="plan-day">
              Day
            </label>
            <select
              id="plan-day"
              value={planDate}
              onChange={(e) => setPlanDate(e.target.value)}
              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
            >
              {dayOptions.map((d) => {
                const { weekday, short } = dayLabel(d);
                return (
                  <option key={d} value={d}>
                    {d === todayStr() ? "Today" : weekday} · {short}
                  </option>
                );
              })}
            </select>
            <label className="sr-only" htmlFor="plan-slot">
              Meal
            </label>
            <select
              id="plan-slot"
              value={planSlot}
              onChange={(e) => setPlanSlot(e.target.value as SlotKey)}
              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
            >
              {SLOTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => plan.mutate()}
              disabled={plan.isPending}
              className="rounded-full bg-[var(--accent)] px-5 font-semibold text-[var(--accent-text)] disabled:opacity-50"
            >
              Plan it
            </button>
          </div>
          {planNote && <p className="mt-2 text-sm text-[var(--dim)]">{planNote}</p>}
          {planError && <p className="mt-2 text-sm font-medium text-[var(--warm)]">{planError}</p>}
        </div>

        {/* Ingredients with scaler + unit toggle */}
        <div className="mt-7 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-serif text-2xl">Ingredients</h3>
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-[var(--dim)]" id="servings-label">
              Servings
            </span>
            <button
              type="button"
              aria-label="One fewer serving"
              onClick={() => setTargetServings((s) => Math.max(1, s - 1))}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] shadow-[var(--shadow-card)]"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span aria-labelledby="servings-label" className="min-w-6 text-center font-bold">
              {targetServings}
            </span>
            <button
              type="button"
              aria-label="One more serving"
              onClick={() => setTargetServings((s) => Math.min(100, s + 1))}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] shadow-[var(--shadow-card)]"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
        </div>
        {!recipe.servings && (
          <p className="mt-1 text-xs text-[var(--dim)]">
            This recipe has no serving count saved, so amounts are scaled as if it served 4 — edit the recipe to set the real number.
          </p>
        )}
        <div className="mt-3 flex gap-2" role="group" aria-label="Measurement units">
          <FilterChip active={units === "original"} onClick={() => setUnits("original")} label="As written" />
          <FilterChip active={units === "us"} onClick={() => setUnits("us")} label="US" />
          <FilterChip active={units === "metric"} onClick={() => setUnits("metric")} label="Metric" />
        </div>
        {displayIngredients.length > 0 ? (
          <ul className="mt-3 grid gap-2">
            {displayIngredients.map((line, i) => (
              <li
                key={i}
                className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] px-4 py-3 shadow-[var(--shadow-card)]"
              >
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[var(--warm)]" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">No ingredients saved yet — add them with Edit.</p>
        )}

        {/* Method */}
        <h3 className="mt-8 font-serif text-2xl">Method</h3>
        {recipe.steps.length > 0 ? (
          <>
            <ol className="mt-3 grid gap-3">
              {recipe.steps.map((step, i) => (
                <li
                  key={i}
                  className="flex gap-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--warm-soft)] font-serif text-lg font-bold text-[var(--warm)]">
                    {i + 1}
                  </span>
                  <p className="flex-1 leading-relaxed">{step}</p>
                </li>
              ))}
            </ol>
            <button
              type="button"
              onClick={() => setCooking(true)}
              className="mt-6 w-full rounded-full bg-[var(--warm)] py-3.5 text-lg font-bold text-white shadow-[var(--shadow-fab)]"
            >
              Start cooking
            </button>
          </>
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">
            No method steps saved yet — add them with Edit and you'll get a step-by-step cook mode here.
          </p>
        )}

        {recipe.notes && (
          <>
            <h3 className="mt-8 font-serif text-2xl">Notes</h3>
            <div className="mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 shadow-[var(--shadow-card)]">
              <p className="whitespace-pre-wrap leading-relaxed">{recipe.notes}</p>
            </div>
          </>
        )}
      </div>

      {cooking && (
        <CookMode
          recipeName={recipe.name}
          steps={recipe.steps}
          onExit={() => setCooking(false)}
        />
      )}
    </div>
  );
}

function CookMode({
  recipeName,
  steps,
  onExit,
}: {
  recipeName: string;
  steps: string[];
  onExit: () => void;
}) {
  const [index, setIndex] = useState(0);
  const step = steps[index] ?? "";

  // Keep the screen awake while cooking, where the device supports it.
  useEffect(() => {
    let lock: { release: () => void } | null = null;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: string) => Promise<{ release: () => void }> };
    };
    nav.wakeLock
      ?.request("screen")
      .then((l) => {
        lock = l;
      })
      .catch(() => {});
    return () => {
      lock?.release();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-30 flex flex-col bg-[var(--bg)]"
      role="dialog"
      aria-modal="true"
      aria-label={`Cooking ${recipeName}`}
    >
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-5 py-5">
        <div className="flex items-center justify-between gap-3">
          <p className="truncate font-semibold text-[var(--dim)]">{recipeName}</p>
          <button
            type="button"
            onClick={onExit}
            aria-label="Exit cook mode"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--dim)] shadow-[var(--shadow-card)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="mt-6 text-sm font-bold tracking-wide text-[var(--warm)] uppercase">
          Step {index + 1} of {steps.length}
        </p>
        <div
          className="mt-2 h-2 rounded-full bg-[var(--border)]"
          role="progressbar"
          aria-valuenow={index + 1}
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-label="Cooking progress"
        >
          <div
            className="h-full rounded-full bg-[var(--warm)]"
            style={{ width: `${((index + 1) / steps.length) * 100}%` }}
          />
        </div>
        <div className="mt-6 flex-1 rounded-[var(--radius)] bg-[var(--surface)] p-6 shadow-[var(--shadow-card)]">
          <p className="font-serif text-2xl leading-relaxed">{step}</p>
        </div>
        <div className="mt-4 flex gap-2 pb-safe">
          <button
            type="button"
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
            disabled={index === 0}
            className="flex flex-1 items-center justify-center gap-1 rounded-full bg-[var(--surface)] py-3.5 font-semibold shadow-[var(--shadow-card)] disabled:opacity-40"
          >
            <ArrowLeft className="h-5 w-5" /> Back
          </button>
          {index < steps.length - 1 ? (
            <button
              type="button"
              onClick={() => setIndex((i) => Math.min(steps.length - 1, i + 1))}
              className="flex flex-1 items-center justify-center gap-1 rounded-full bg-[var(--accent)] py-3.5 font-semibold text-[var(--accent-text)]"
            >
              Next step <ArrowRight className="h-5 w-5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onExit}
              className="flex flex-1 items-center justify-center rounded-full bg-[var(--warm)] py-3.5 font-bold text-white"
            >
              Done — enjoy!
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- Groceries view ---------------- */

type GrocerySort = "aisle" | "recipe" | "az";

const SORT_LABELS: Record<GrocerySort, string> = {
  aisle: "Aisle",
  recipe: "Recipe",
  az: "A–Z",
};

/* ---------------- Order-online stores ---------------- */
// The stores don't expose a public "add these items to my cart" link, so
// picking one copies the list and opens the store — the user searches for
// the items there and adds them to the store's own cart. (True one-tap cart
// transfer needs each store's partner API; Instacart is the one built for it.)
type StoreOption = {
  id: string;
  name: string;
  tagline: string;
  url: string;
  tile: string;
};

const STORE_OPTIONS: StoreOption[] = [
  {
    id: "amazon",
    name: "Amazon Fresh",
    tagline: "Groceries, pantry + household",
    url: "https://www.amazon.com/fresh",
    tile: "bg-[#FFF1D6] text-[#B25E00]",
  },
  {
    id: "walmart",
    name: "Walmart",
    tagline: "Groceries + everyday essentials",
    url: "https://www.walmart.com",
    tile: "bg-[#DCEBFF] text-[#0058B5]",
  },
  {
    id: "target",
    name: "Target",
    tagline: "Groceries, home + more",
    url: "https://www.target.com",
    tile: "bg-[#FFE1E1] text-[#C00]",
  },
  {
    id: "instacart",
    name: "Instacart",
    tagline: "Delivery from stores near you",
    url: "https://www.instacart.com",
    tile: "bg-[#DFF5D8] text-[#2E7D1E]",
  },
];

function GroceriesView({
  weekStart,
  data,
  loading,
  onMutated,
  plannedRecipes,
  recipePhotos,
}: {
  weekStart: string;
  data: GroceryData | undefined;
  loading: boolean;
  onMutated: () => void;
  plannedRecipes: { name: string; count: number }[];
  recipePhotos: Map<string, string | null>;
}) {
  const [newItem, setNewItem] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<GrocerySort>("aisle");
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [showStores, setShowStores] = useState(false);
  const [hiddenRecipes, setHiddenRecipes] = useState<string[]>([]);
  const addInputRef = useRef<HTMLInputElement | null>(null);

  const toggleAuto = useMutation({
    mutationFn: async (vars: { planKey: string; name: string; checked: boolean }) =>
      await api.toggleAutoGroceryItem(vars),
    onSuccess: onMutated,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't update the list."),
  });
  const toggleManual = useMutation({
    mutationFn: async (vars: { id: number; checked: boolean }) =>
      await api.toggleGroceryItem(vars),
    onSuccess: onMutated,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't update the list."),
  });
  const addManual = useMutation({
    mutationFn: async (name: string) => await api.addGroceryItem({ name }),
    onSuccess: () => {
      setNewItem("");
      onMutated();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't add that item."),
  });
  const deleteManual = useMutation({
    mutationFn: async (id: number) => await api.deleteGroceryItem({ id }),
    onSuccess: onMutated,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't remove that item."),
  });
  const clearChecked = useMutation({
    mutationFn: async () => await api.clearCheckedGroceries({}),
    onSuccess: onMutated,
    onError: (e) => setError(e instanceof Error ? e.message : "Couldn't clear the list."),
  });

  const allAutoItems = data?.autoItems ?? [];
  const manualItems = data?.manualItems ?? [];
  const visibleRecipes = plannedRecipes.filter((r) => !hiddenRecipes.includes(r.name));
  const autoItems = allAutoItems.filter((i) => i.sources.some((s) => !hiddenRecipes.includes(s)));
  const hasCheckedManual = manualItems.some((i) => i.checked);
  const totalCount = autoItems.length + manualItems.length;

  const groups = useMemo(() => {
    if (sort === "az") return [{ title: null as string | null, items: autoItems }];
    const map = new Map<string, AutoItem[]>();
    for (const item of autoItems) {
      const key =
        sort === "aisle" ? item.category : item.sources[0] ?? "Other recipes";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    const keys = [...map.keys()];
    keys.sort((a, b) =>
      sort === "aisle"
        ? AISLE_ORDER.indexOf(a) - AISLE_ORDER.indexOf(b)
        : a.localeCompare(b),
    );
    return keys.map((k) => ({ title: k as string | null, items: map.get(k) ?? [] }));
  }, [autoItems, sort]);

  const submitNew = () => {
    if (!newItem.trim()) {
      setError("Type an item first.");
      return;
    }
    setError(null);
    addManual.mutate(newItem.trim());
  };

  const listText = () => {
    const lines = [`Grocery list — week of ${weekRangeLabel(weekStart)}`, ""];
    const toBuy = [
      ...autoItems.filter((i) => !i.checked).map((i) => i.name),
      ...manualItems.filter((i) => !i.checked).map((i) => i.name),
    ];
    lines.push(...(toBuy.length ? toBuy.map((n) => `• ${n}`) : ["(everything's checked off)"]));
    return lines.join("\n");
  };

  const doShareList = async () => {
    const result = await shareText("Grocery list", listText());
    setShareNote(
      result === "shared"
        ? "Shared — send it to your store or delivery app to place the order."
        : "Copied — paste it into your store or delivery app to place the order.",
    );
  };

  // Open the store in a new tab (synchronously, so popup blockers allow it),
  // then copy the list so the user can search for the items there and add
  // them to the store's own cart.
  const orderFromStore = (store: StoreOption) => {
    window.open(store.url, "_blank", "noopener,noreferrer");
    setShowStores(false);
    setShareNote(
      `List copied — search for your items at ${store.name} and add them to your cart. Stores don't let apps put items straight into their carts yet.`,
    );
    navigator.clipboard.writeText(listText()).catch(() => undefined);
  };

  const renderAutoItem = (item: AutoItem, showSource: boolean) => {
    const { amount, name } = splitAmount(item.name);
    return (
      <li key={item.planKey} className="flex items-center gap-3 px-4 py-3">
        <span aria-hidden="true" className="text-xl leading-none">
          {AISLE_EMOJI[item.category] ?? "🛒"}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block font-medium ${item.checked ? "text-[var(--dim)] line-through" : ""}`}>
            {name}
          </span>
          {(amount || (showSource && item.sources.length > 0)) && (
            <span className="block text-sm text-[var(--dim)]">
              {[
                amount,
                showSource && item.sources.length > 0 ? `for ${item.sources.join(", ")}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
        </span>
        <SquareCheck
          checked={item.checked}
          onChange={(next) =>
            toggleAuto.mutate({ planKey: item.planKey, name: item.name, checked: next })
          }
          label={`Got ${item.name}`}
        />
      </li>
    );
  };

  return (
    <div className="relative">
      <header className="relative overflow-hidden pt-6 pb-1">
        <Blobs />
        <div className="relative">
          <Wordmark />
          <h2 className="mt-2 font-serif text-3xl leading-tight">
            Grocery list, <span className="text-[var(--accent)]">sorted for the store</span>
          </h2>
          <p className="mt-1 text-sm font-medium text-[var(--dim)]">
            Week of {weekRangeLabel(weekStart)}
          </p>
        </div>
      </header>

      {error && <p className="mt-2 text-sm font-medium text-[var(--warm)]">{error}</p>}
      {loading && <p className="py-8 text-center text-[var(--dim)]">Loading your list…</p>}

      {!loading && (
        <>
          {visibleRecipes.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2" aria-label="Recipes on this list">
              {visibleRecipes.map((r) => (
                <span
                  key={r.name}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface)] py-1 pr-1.5 pl-1.5 shadow-[var(--shadow-card)]"
                >
                  <RecipeThumb name={r.name} photoUrl={recipePhotos.get(r.name) ?? null} size="sm" rounded="rounded-full" />
                  <span className="max-w-36 truncate text-sm font-semibold">{r.name}</span>
                  <button
                    type="button"
                    onClick={() => setHiddenRecipes((h) => [...h, r.name])}
                    aria-label={`Hide ${r.name} from this list`}
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {hiddenRecipes.length > 0 && (
            <button
              type="button"
              onClick={() => setHiddenRecipes([])}
              className="mt-2 text-sm font-semibold text-[var(--accent)] underline"
            >
              Show hidden recipes again
            </button>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <p className="font-semibold">
              {totalCount} item{totalCount === 1 ? "" : "s"}
            </p>
            <div className="relative ml-auto shrink-0">
              <label htmlFor="grocery-sort" className="sr-only">
                Sort grocery list
              </label>
              <select
                id="grocery-sort"
                value={sort}
                onChange={(e) => setSort(e.target.value as GrocerySort)}
                className="appearance-none rounded-full bg-[var(--surface)] py-2 pr-8 pl-4 font-semibold shadow-[var(--shadow-card)]"
              >
                {(Object.keys(SORT_LABELS) as GrocerySort[]).map((k) => (
                  <option key={k} value={k}>
                    {SORT_LABELS[k]}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2 text-[var(--dim)]" />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowStores(true)}
            disabled={totalCount === 0}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full border-2 border-[var(--accent)] bg-[var(--surface)] py-3 font-bold text-[var(--accent)] disabled:opacity-50"
          >
            <ShoppingCart className="h-5 w-5" /> Order online
          </button>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <p className="text-xs text-[var(--dim)]">
              Pick a store — your list is copied so you can add the items to their cart. There's no
              checkout inside this app.
            </p>
            <a
              href={`mailto:?subject=${encodeURIComponent("Grocery list")}&body=${encodeURIComponent(listText())}`}
              className="shrink-0 text-sm font-semibold text-[var(--accent)] underline"
            >
              Email it
            </a>
          </div>
          {shareNote && <p className="mt-1 text-sm text-[var(--dim)]">{shareNote}</p>}

          {showStores && (
            <div
              className="fixed inset-0 z-20 flex items-end justify-center bg-black/40"
              role="dialog"
              aria-modal="true"
              aria-label="Choose a store to order from"
              onClick={() => setShowStores(false)}
            >
              <div
                className="w-full max-w-2xl rounded-t-3xl bg-[var(--surface)] p-5 pb-safe shadow-[var(--shadow-pop)]"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-serif text-2xl">Where do you want to order?</h3>
                    <p className="mt-1 text-sm text-[var(--dim)]">
                      Your list is copied, then the store opens — search for your items there and
                      add them to their cart.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowStores(false)}
                    aria-label="Close"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
                <ul className="mt-4 space-y-2">
                  {STORE_OPTIONS.map((store) => (
                    <li key={store.id}>
                      <button
                        type="button"
                        onClick={() => orderFromStore(store)}
                        className="flex w-full items-center gap-3 rounded-2xl bg-[var(--surface-alt)] px-4 py-3 text-left"
                      >
                        <span
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-xl font-bold ${store.tile}`}
                        >
                          {store.name[0]}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-bold">{store.name}</span>
                          <span className="block text-sm text-[var(--dim)]">{store.tagline}</span>
                        </span>
                        <ChevronRight className="h-5 w-5 shrink-0 text-[var(--dim)]" />
                      </button>
                    </li>
                  ))}
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        setShowStores(false);
                        void doShareList();
                      }}
                      className="flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-alt)] text-[var(--accent)]">
                        <Share2 className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-bold">Just share the list</span>
                        <span className="block text-sm text-[var(--dim)]">
                          Send it to any app instead
                        </span>
                      </span>
                      <ChevronRight className="h-5 w-5 shrink-0 text-[var(--dim)]" />
                    </button>
                  </li>
                </ul>
              </div>
            </div>
          )}

          {autoItems.length === 0 ? (
            <div className="relative mt-5 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] px-6 py-10 text-center shadow-[var(--shadow-card)]">
              <Blobs />
              <div className="relative">
                <p className="font-serif text-2xl leading-tight">
                  Nothing from recipes <span className="text-[var(--accent)]">yet</span>
                </p>
                <p className="mx-auto mt-2 max-w-xs text-sm text-[var(--dim)]">
                  Plan some saved recipes this week and their ingredients will land here, sorted by aisle.
                </p>
              </div>
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.title ?? "all"}>
                {g.title && (
                  <h3 className="mt-6 mb-2 text-xs font-bold tracking-[0.14em] text-[var(--dim)] uppercase">
                    {sort === "aisle" ? (AISLE_LABELS[g.title] ?? g.title) : g.title}
                  </h3>
                )}
                <ul className="divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)] shadow-[var(--shadow-card)]">
                  {g.items.map((item) => renderAutoItem(item, sort !== "recipe"))}
                </ul>
              </div>
            ))
          )}

          <h3 className="mt-6 mb-2 text-xs font-bold tracking-[0.14em] text-[var(--dim)] uppercase">
            Everything else
          </h3>
          {manualItems.length > 0 ? (
            <ul className="divide-y divide-[var(--border)] rounded-[var(--radius)] bg-[var(--surface)] shadow-[var(--shadow-card)]">
              {manualItems.map((item) => (
                <li key={item.id} className="flex items-center gap-3 px-4 py-3">
                  <span aria-hidden="true" className="text-xl leading-none">
                    🧺
                  </span>
                  <span
                    className={`min-w-0 flex-1 font-medium ${item.checked ? "text-[var(--dim)] line-through" : ""}`}
                  >
                    {item.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => deleteManual.mutate(item.id)}
                    aria-label={`Remove ${item.name}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[var(--dim)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                  <SquareCheck
                    checked={item.checked}
                    onChange={(next) => toggleManual.mutate({ id: item.id, checked: next })}
                    label={`Got ${item.name}`}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--dim)]">No extra items — add one below.</p>
          )}

          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              submitNew();
            }}
          >
            <label htmlFor="new-grocery" className="sr-only">
              Add a grocery item
            </label>
            <input
              ref={addInputRef}
              id="new-grocery"
              {...FIELDS.addGroceryItem.name}
              value={newItem}
              onChange={(e) => setNewItem(e.target.value)}
              placeholder="Milk, paper towels…"
              className="min-w-0 flex-1 rounded-full border-0 bg-[var(--surface)] px-4 py-3 shadow-[var(--shadow-card)]"
            />
            <button
              type="submit"
              className="rounded-full bg-[var(--accent)] px-5 font-semibold text-[var(--accent-text)]"
            >
              Add
            </button>
          </form>

          {hasCheckedManual && (
            <button
              type="button"
              onClick={() => clearChecked.mutate()}
              className="mt-4 py-2 font-semibold text-[var(--warm)]"
            >
              Clear checked items
            </button>
          )}

          <button
            type="button"
            onClick={() => addInputRef.current?.focus()}
            aria-label="Add a grocery item"
            className="fixed right-4 bottom-24 z-10 flex h-14 w-14 items-center justify-center rounded-full bg-[var(--warm)] text-white shadow-[var(--shadow-fab)]"
          >
            <Plus className="h-8 w-8" strokeWidth={2.5} />
          </button>
        </>
      )}
    </div>
  );
}

/* ---------------- Discover view ---------------- */

function DiscoverView({
  recipes,
  cookbooks,
  loading,
  onMutated,
  onBrowseRecipes,
  onEditRecipe,
}: {
  recipes: Recipe[];
  cookbooks: Cookbook[];
  loading: boolean;
  onMutated: () => void;
  onBrowseRecipes: () => void;
  onEditRecipe: (r: Recipe) => void;
}) {
  const [pick, setPick] = useState<Recipe | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);

  const quick = useMemo(
    () => recipes.filter((r) => r.timeMinutes != null && r.timeMinutes <= 30),
    [recipes],
  );
  const light = useMemo(
    () => recipes.filter((r) => r.calories != null && r.calories <= 500),
    [recipes],
  );
  const fewIngredients = useMemo(
    () => recipes.filter((r) => r.ingredients.length > 0 && r.ingredients.length <= 5),
    [recipes],
  );

  const surprise = () => {
    if (recipes.length === 0) return;
    const next = recipes[Math.floor(Math.random() * recipes.length)] ?? null;
    setPick(next);
  };

  const detail = detailId != null ? recipes.find((r) => r.id === detailId) : undefined;

  const rail = (title: string, items: Recipe[]) =>
    items.length === 0 ? null : (
      <section className="mt-7" aria-label={title}>
        <h3 className="font-serif text-2xl">{title}</h3>
        <ul className="mt-3 grid gap-3">
          {items.slice(0, 4).map((r) => (
            <li
              key={r.id}
              className="rounded-[var(--radius)] bg-[var(--surface)] p-3 shadow-[var(--shadow-card)]"
            >
              <button
                type="button"
                onClick={() => setDetailId(r.id)}
                aria-label={`Open ${r.name}`}
                className="flex w-full items-center gap-3 text-left"
              >
                <RecipeThumb name={r.name} photoUrl={r.photoUrl} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-serif text-lg">{r.name}</span>
                  <span className="block text-sm text-[var(--dim)]">
                    {[
                      r.timeMinutes ? `${r.timeMinutes} min` : null,
                      r.calories != null ? `${r.calories} cal` : null,
                      `${r.ingredients.length} ingredients`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <div>
      <header className="relative overflow-hidden pt-6 pb-1">
        <Blobs />
        <div className="relative">
          <Wordmark />
          <h2 className="mt-2 font-serif text-3xl leading-tight">
            Find tonight's <span className="text-[var(--accent)]">dinner</span>
          </h2>
          <p className="mt-1 text-sm font-medium text-[var(--dim)]">
            Fresh picks from the recipes and cookbooks you've saved.
          </p>
        </div>
      </header>

      {loading && <p className="py-8 text-center text-[var(--dim)]">Loading…</p>}

      {!loading && recipes.length === 0 && (
        <div className="relative mt-6 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] px-6 py-12 text-center shadow-[var(--shadow-card)]">
          <Blobs />
          <div className="relative">
            <p className="font-serif text-3xl leading-tight">
              Nothing to discover <span className="text-[var(--accent)]">yet</span>
            </p>
            <p className="mx-auto mt-3 max-w-xs text-[var(--dim)]">
              Save a few recipes first — then this page picks out the quick ones, the light ones, and a surprise for tonight.
            </p>
            <button
              type="button"
              onClick={onBrowseRecipes}
              className="mt-5 rounded-full bg-[var(--accent)] px-6 py-3 font-semibold text-[var(--accent-text)]"
            >
              Go to your recipes
            </button>
          </div>
        </div>
      )}

      {!loading && recipes.length > 0 && (
        <>
          <div className="relative mt-5 overflow-hidden rounded-[var(--radius)] bg-[var(--accent)] p-5 text-white shadow-[var(--shadow-card)]">
            <span
              aria-hidden="true"
              className="absolute -top-6 -right-4 h-20 w-20 rounded-[58%_42%_55%_45%/50%_58%_42%_50%] bg-[var(--blob-yellow)] opacity-50"
            />
            <div className="relative">
              <p className="flex items-center gap-1.5 text-sm font-bold tracking-wide uppercase">
                <Sparkles className="h-4 w-4" /> Can't decide?
              </p>
              {pick ? (
                <>
                  <p className="mt-2 font-serif text-2xl leading-snug">{pick.name}</p>
                  <p className="mt-0.5 text-sm opacity-85">
                    {[
                      pick.timeMinutes ? `${pick.timeMinutes} min` : null,
                      pick.servings ? `serves ${pick.servings}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "From your collection"}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setDetailId(pick.id)}
                      className="rounded-full bg-white px-4 py-2 font-semibold text-[var(--accent)]"
                    >
                      Cook this
                    </button>
                    <button
                      type="button"
                      onClick={surprise}
                      className="rounded-full border-2 border-white/70 px-4 py-2 font-semibold text-white"
                    >
                      Pick another
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="mt-2 font-serif text-2xl leading-snug">
                    Let the app pick from your {recipes.length} saved recipe{recipes.length === 1 ? "" : "s"}.
                  </p>
                  <button
                    type="button"
                    onClick={surprise}
                    className="mt-3 rounded-full bg-white px-4 py-2 font-semibold text-[var(--accent)]"
                  >
                    Surprise me
                  </button>
                </>
              )}
            </div>
          </div>

          {rail("Quick — 30 minutes or less", quick)}
          {rail("Light — 500 calories or less", light)}
          {rail("Five ingredients or fewer", fewIngredients)}

          {cookbooks.length > 0 && (
            <section className="mt-7" aria-label="Your cookbooks">
              <h3 className="font-serif text-2xl">Your cookbooks</h3>
              <div className="mt-3 grid grid-cols-2 gap-3">
                {cookbooks.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-[var(--radius)] bg-[var(--surface)] p-2.5 shadow-[var(--shadow-card)]"
                  >
                    <CookbookCollage members={recipes.filter((r) => r.cookbookId === c.id)} />
                    <p className="mt-2 truncate font-semibold">
                      {cookbookEmoji(c.name)} {c.name}
                    </p>
                    <p className="text-sm text-[var(--dim)]">
                      {c.recipeCount} recipe{c.recipeCount === 1 ? "" : "s"}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {detail && (
        <RecipeDetail
          recipe={detail}
          cookbookName={cookbooks.find((c) => c.id === detail.cookbookId)?.name}
          onClose={() => setDetailId(null)}
          onEdit={() => {
            setDetailId(null);
            onEditRecipe(detail);
          }}
          onMutated={onMutated}
        />
      )}
    </div>
  );
}
