// Idempotent seed: the World Top 100 cookbook + 100 recipes + their photos.
// Source: server/data/seed/meal-planner-recipes.json (the verified export of
// 2026-12-01: 100 recipes, 568 steps) and server/data/seed/blobs/ (the 100
// dish photos, keyed recipe-photos/<id>.jpg).
// A second run adds 0: recipes are skipped by case-insensitive name within
// the cookbook, and existing rows are never overwritten (user edits survive).
import "dotenv/config";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, pool } from "./db.js";
import { blobs } from "./blobs.js";
import * as schema from "./schema.js";
import { WORLD_COOKBOOK_NAME } from "./world-recipes.js";

interface SeedRecipe {
  id: number;
  name: string;
  notes?: string;
  ingredients?: string[];
  steps?: string[];
  servings?: number | null;
  timeMinutes?: number | null;
  mealType?: string;
  cuisine?: string;
  diet?: string;
  sourceUrl?: string;
  calories?: number | null;
  protein?: number | null;
  carbs?: number | null;
  fat?: number | null;
  photoUrl?: string | null;
}

function findSeedDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(process.cwd(), "server", "data", "seed"),
    join(here, "..", "..", "server", "data", "seed"),
    join(here, "..", "data", "seed"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "meal-planner-recipes.json"))) return dir;
  }
  throw new Error(
    `Seed data not found (tried: ${candidates.join(", ")}). Run from the repo root.`,
  );
}

function decodeBlobKey(photoUrl: string): string | null {
  const prefix = "./blobs/";
  if (!photoUrl.startsWith(prefix)) return null;
  const b64 = photoUrl.slice(prefix.length);
  try {
    return Buffer.from(b64 + "=".repeat(((-b64.length % 4) + 4) % 4), "base64url").toString("utf8");
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const seedDir = findSeedDir();
  const raw = await readFile(join(seedDir, "meal-planner-recipes.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  const recipes: SeedRecipe[] = Array.isArray(parsed)
    ? (parsed as SeedRecipe[])
    : ((parsed as { recipes?: SeedRecipe[] }).recipes ?? []);
  if (recipes.length === 0) throw new Error("Seed file has no recipes.");

  // Cookbook (id 1, matching the original live rows). Shared catalog:
  // device_id NULL, visible to every device (ARCHITECTURE.md §9).
  let books = await db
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
      .values({ id: 1, name: WORLD_COOKBOOK_NAME, deviceId: null })
      .returning();
    book = inserted[0];
    if (!book) throw new Error("seed: cookbook insert returned no rows");
  }

  const existing = await db
    .select()
    .from(schema.recipes)
    .where(eq(schema.recipes.cookbookId, book.id));
  const have = new Map(
    existing.map((r) => [r.name.trim().toLowerCase(), r]),
  );

  let added = 0;
  let skipped = 0;
  let photos = 0;
  let photoFilesMissing = 0;

  for (const r of recipes) {
    const key = r.name.trim().toLowerCase();
    const photoKey = r.photoUrl ? decodeBlobKey(r.photoUrl) : null;
    // Store the seed photo in the blob store (idempotent: overwrite is fine,
    // the bytes are identical).
    let storedPhotoKey: string | null = null;
    if (photoKey) {
      const seedPhoto = join(seedDir, "blobs", photoKey);
      if (existsSync(seedPhoto)) {
        const bytes = await readFile(seedPhoto);
        await blobs.put(photoKey, new Uint8Array(bytes), {
          contentType: "image/jpeg",
        });
        storedPhotoKey = photoKey;
        photos++;
      } else {
        photoFilesMissing++;
      }
    }

    const row = have.get(key);
    if (row) {
      skipped++;
      // Top up a photo that a previous seed run missed.
      if (!row.imageBlobKey && storedPhotoKey) {
        await db
          .update(schema.recipes)
          .set({ imageBlobKey: storedPhotoKey })
          .where(eq(schema.recipes.id, row.id));
      }
      continue;
    }

    await db.insert(schema.recipes).values({
      id: r.id,
      name: r.name,
      notes: r.notes ?? "",
      ingredients: r.ingredients ?? [],
      steps: r.steps ?? [],
      servings: r.servings ?? null,
      timeMinutes: r.timeMinutes ?? null,
      mealType: r.mealType ?? "",
      cuisine: r.cuisine ?? "",
      diet: r.diet ?? "",
      sourceUrl: r.sourceUrl ?? "",
      imageBlobKey: storedPhotoKey,
      cookbookId: book.id,
      calories: r.calories ?? null,
      protein: r.protein ?? null,
      carbs: r.carbs ?? null,
      fat: r.fat ?? null,
      deviceId: null, // shared catalog — visible to every device
    });
    added++;
  }

  // Keep serial sequences ahead of the explicit ids we just inserted.
  await pool.query(
    `SELECT setval(pg_get_serial_sequence('recipes','id'), (SELECT MAX(id) FROM recipes))`,
  );
  await pool.query(
    `SELECT setval(pg_get_serial_sequence('cookbooks','id'), (SELECT MAX(id) FROM cookbooks))`,
  );

  const total = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.recipes)
    .where(eq(schema.recipes.cookbookId, book.id));
  const steps = recipes.reduce((s, r) => s + (r.steps?.length ?? 0), 0);
  console.log(
    JSON.stringify({
      cookbookId: book.id,
      cookbook: WORLD_COOKBOOK_NAME,
      added,
      skipped,
      totalInCookbook: Number(total[0]?.n ?? 0),
      seedRecipes: recipes.length,
      seedSteps: steps,
      photosStored: photos,
      photoFilesMissing,
    }),
  );
  await pool.end();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
