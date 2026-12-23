import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { assertNotNewer, MIGRATIONS_DIR as DIR, migrationFiles } from "../schema.ts";

/** Spielt neue Migrationen einzeln transaktional ein. Bereits eingespielte Dateien dürfen sich nicht ändern. */
export async function migrate(url: string, log: (m: string) => void = () => {}) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("SELECT pg_advisory_lock(727401)");
    await c.query("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    await c.query("GRANT SELECT ON schema_migration TO nexora_app");
    const done = new Map((await c.query("SELECT name, checksum FROM schema_migration")).rows.map((r) => [r.name, r.checksum]));
    const files = await migrationFiles();
    assertNotNewer(done.keys(), files);
    for (const name of files) {
      const sql = await readFile(new URL(name, DIR), "utf8");
      const checksum = createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
      if (done.has(name)) {
        if (done.get(name) !== checksum) throw new Error(`Migration ${name} wurde nach dem Einspielen verändert`);
        continue;
      }
      await c.query("BEGIN");
      await c.query(sql);
      await c.query("INSERT INTO schema_migration (name, checksum) VALUES ($1,$2)", [name, checksum]);
      await c.query("COMMIT");
      log(`eingespielt: ${name}`);
    }
  } finally {
    await c.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL fehlt (Eigentümerrolle nexora_owner)");
  try {
    await migrate(url, console.log);
    console.log("Datenbank ist aktuell.");
  } catch (error) {
    console.error(`Migration abgebrochen: ${(error as Error).message}`);
    process.exit(1);
  }
}
