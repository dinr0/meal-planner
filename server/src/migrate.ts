// Applies SQL migrations in server/src/migrations/*.sql in filename order,
// tracking applied files in a `migrations` table. Safe to re-run.
import "dotenv/config";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./db.js";

function findMigrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "migrations"),
    join(process.cwd(), "server", "src", "migrations"),
    join(here, "..", "..", "server", "src", "migrations"),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  throw new Error(
    `Migrations directory not found (tried: ${candidates.join(", ")})`,
  );
}

async function main(): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
  );
  const dir = findMigrationsDir();
  const files = (await readdir(dir))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  if (files.length === 0) {
    console.log("No migrations found.");
  }
  for (const file of files) {
    const { rows } = await pool.query(
      "SELECT 1 FROM migrations WHERE filename = $1",
      [file],
    );
    if (rows.length > 0) {
      console.log(`skip ${file} (already applied)`);
      continue;
    }
    const sql = await readFile(join(dir, file), "utf8");
    await pool.query(sql);
    await pool.query("INSERT INTO migrations (filename) VALUES ($1)", [file]);
    console.log(`applied ${file}`);
  }
  await pool.end();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
