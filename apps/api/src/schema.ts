import { readdir } from "node:fs/promises";
import type pg from "pg";

export const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);

export async function migrationFiles() {
  return (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();
}

/** Bricht ab, wenn die Datenbank Migrationen kennt, die dieser Anwendungsstand nicht mitbringt. */
export function assertNotNewer(applied: Iterable<string>, files: string[]) {
  const unknown = [...applied].filter((name) => !files.includes(name)).sort();
  if (unknown.length)
    throw new Error(
      `Die Datenbank ist neuer als diese Anwendung (unbekannte Migrationen: ${unknown.join(", ")}). ` +
      "Bitte die neuere Version starten oder eine Sicherung zurückspielen, die zu dieser Version passt.");
}

/** Vor dem Start der API: Schema und Anwendung müssen zusammenpassen. */
export async function assertSchemaMatches(db: Pick<pg.Pool, "query">) {
  const files = await migrationFiles();
  const applied = new Set<string>(
    (await db.query("SELECT name FROM schema_migration").catch((error: { code?: string }) => {
      if (error.code === "42P01") return { rows: [] };
      throw error;
    })).rows.map((r: { name: string }) => r.name));
  assertNotNewer(applied, files);
  const pending = files.filter((name) => !applied.has(name));
  if (pending.length) throw new Error(`Die Datenbank ist noch nicht migriert (fehlt: ${pending.join(", ")}). Zuerst die Migration ausführen.`);
}
