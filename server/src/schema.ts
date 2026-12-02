// Postgres (Drizzle pg-core) port of the original SQLite schema.
// Conversions per ARCHITECTURE.md §5: integer PK autoincrement -> serial,
// timestamp_ms -> timestamp, boolean mode -> boolean, JSON text -> jsonb.
import {
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const cookbooks = pgTable("cookbooks", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  // Owner device (X-Device-Id). NULL = shared catalog — the seeded World
  // Top 100 cookbook. Every user-created cookbook has a device_id.
  deviceId: text("device_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const recipes = pgTable("recipes", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  notes: text("notes").notNull().default(""),
  // JSON array of ingredient strings, e.g. ["2 chicken breasts", "1 cup rice"]
  ingredients: jsonb("ingredients").$type<string[]>().notNull().default([]),
  // JSON array of method step strings, in cooking order
  steps: jsonb("steps").$type<string[]>().notNull().default([]),
  servings: integer("servings"),
  timeMinutes: integer("time_minutes"),
  // Free-text organization: meal type (breakfast/lunch/dinner…), cuisine, diet tags
  mealType: text("meal_type").notNull().default(""),
  cuisine: text("cuisine").notNull().default(""),
  diet: text("diet").notNull().default(""),
  // Where the recipe was imported from, when the user provided a link
  sourceUrl: text("source_url").notNull().default(""),
  // Blob key of the recipe's photo of the finished dish, when one has been
  // fetched (World Top 100 dishes use their real TheMealDB photo) or
  // generated. Null until the photo backfill has run for this recipe.
  imageBlobKey: text("image_blob_key"),
  cookbookId: integer("cookbook_id"),
  // Nutrition per serving, when entered or estimated
  calories: integer("calories"),
  protein: real("protein"),
  carbs: real("carbs"),
  fat: real("fat"),
  // Owner device (X-Device-Id). NULL = shared catalog — the seeded World
  // Top 100 recipes. Every user-added / imported recipe has a device_id.
  // The daily addrecipe cron sends the "system" identity, which also
  // writes shared (NULL) rows.
  deviceId: text("device_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export const planEntries = pgTable("plan_entries", {
  id: serial("id").primaryKey(),
  // Calendar date of the planned meal, YYYY-MM-DD
  date: text("date").notNull(),
  slot: text("slot").notNull(),
  recipeId: integer("recipe_id"),
  customName: text("custom_name"),
  // Owner device (X-Device-Id). Always set for new rows; legacy NULL
  // rows (pre-isolation) belong to no device and are invisible to all.
  deviceId: text("device_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Per-device account state: one row per device (X-Device-Id), created
// lazily on first read. A trial that has run out is folded back to free
// here so every reader sees the effective tier. Legacy rows with
// device_id NULL (the single shared row from before isolation) belong to
// no device and are never read — see migration 0002.
export const accountState = pgTable("account_state", {
  id: serial("id").primaryKey(),
  // Owner device (X-Device-Id). Unique per device; NULL only on legacy
  // pre-isolation rows.
  deviceId: text("device_id"),
  // "free" | "trial" | "premium" — a trial whose end has passed reads as free.
  tier: text("tier").notNull().default("free"),
  // "monthly" | "yearly" while premium, otherwise null.
  plan: text("plan"),
  trialEndsAt: timestamp("trial_ends_at"),
  socialImportsUsed: integer("social_imports_used").notNull().default(0),
  photoImportsUsed: integer("photo_imports_used").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const groceryItems = pgTable("grocery_items", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  checked: boolean("checked").notNull().default(false),
  // "auto" rows are the user's check-off state for ingredients generated
  // from a week's plan; "manual" rows are items the user typed in.
  source: text("source").notNull(),
  // For auto rows: "<weekStart>|<lowercased ingredient name>" identity key.
  planKey: text("plan_key"),
  // Owner device (X-Device-Id). Always set for new rows; legacy NULL
  // rows (pre-isolation) belong to no device and are invisible to all.
  deviceId: text("device_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
