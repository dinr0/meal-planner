-- Meal Planner initial schema (Postgres port of the original SQLite
-- drizzle migrations 0001-0005). Applied by `npm run db:migrate`, which
-- tracks applied files in the `migrations` table.

CREATE TABLE IF NOT EXISTS cookbooks (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recipes (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  ingredients JSONB NOT NULL DEFAULT '[]'::jsonb,
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  servings INTEGER,
  time_minutes INTEGER,
  meal_type TEXT NOT NULL DEFAULT '',
  cuisine TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL DEFAULT '',
  image_blob_key TEXT,
  cookbook_id INTEGER,
  calories INTEGER,
  protein REAL,
  carbs REAL,
  fat REAL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS recipes_cookbook_id_idx ON recipes (cookbook_id);

CREATE TABLE IF NOT EXISTS plan_entries (
  id SERIAL PRIMARY KEY,
  date TEXT NOT NULL,
  slot TEXT NOT NULL,
  recipe_id INTEGER,
  custom_name TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_entries_date_idx ON plan_entries (date);

CREATE TABLE IF NOT EXISTS account_state (
  id SERIAL PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'free',
  plan TEXT,
  trial_ends_at TIMESTAMP,
  social_imports_used INTEGER NOT NULL DEFAULT 0,
  photo_imports_used INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS grocery_items (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  checked BOOLEAN NOT NULL DEFAULT FALSE,
  source TEXT NOT NULL,
  plan_key TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS grocery_items_plan_key_idx ON grocery_items (plan_key);
