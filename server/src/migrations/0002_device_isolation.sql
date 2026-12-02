-- 0002_device_isolation.sql — per-device anonymous isolation
-- (ARCHITECTURE.md §9). Every install sends X-Device-Id; all
-- user-owned data is scoped by device_id.
--
-- device_id semantics per table:
--   recipes, cookbooks: NULL = shared catalog (the seeded World Top 100).
--     User-added/imported rows carry their device's ID.
--   account_state, plan_entries, grocery_items: always set for new rows.
--     Legacy pre-isolation rows keep device_id NULL; NULL rows in these
--     tables belong to NO device, so scoped queries (device_id = $1) never
--     return them — old single-user test data can neither leak to another
--     device nor be read by its original owner after a reinstall. The
--     apps are not deployed yet, so no production user data exists to
--     migrate; the only pre-isolation row in the wild is a local dev
--     account_state row, which becomes an unreachable orphan.
--
-- account_state gets a UNIQUE index on device_id (Postgres unique indexes
-- admit multiple NULLs, so the legacy NULL row does not conflict): one
-- account row per device, enforced by the database, not just by code.

ALTER TABLE cookbooks ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE recipes ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE plan_entries ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE account_state ADD COLUMN IF NOT EXISTS device_id TEXT;
ALTER TABLE grocery_items ADD COLUMN IF NOT EXISTS device_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS account_state_device_id_uidx
  ON account_state (device_id);
CREATE INDEX IF NOT EXISTS recipes_device_id_idx ON recipes (device_id);
CREATE INDEX IF NOT EXISTS cookbooks_device_id_idx ON cookbooks (device_id);
CREATE INDEX IF NOT EXISTS plan_entries_device_id_idx
  ON plan_entries (device_id);
CREATE INDEX IF NOT EXISTS grocery_items_device_id_idx
  ON grocery_items (device_id);
