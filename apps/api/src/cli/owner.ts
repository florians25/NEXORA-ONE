import pg from "pg";
import type { Client } from "../db.ts";

/** Transaktion als Eigentümerrolle – ausschließlich für Betreiberwerkzeuge auf der Kommandozeile. */
export async function asOwner<T>(url: string | undefined, fn: (c: Client) => Promise<T>): Promise<T> {
  if (!url) throw new Error("MIGRATION_DATABASE_URL fehlt (Eigentümerrolle nexora_owner)");
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
}
