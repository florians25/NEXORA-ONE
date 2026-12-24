import type { Database } from "../../db.ts";
import { pulse, systemPrincipal, type Job } from "../communication/jobs.ts";

/** Verlängert die Sperre langer Aufgaben, damit kein zweiter Prozess sie gleichzeitig übernimmt. */
export function lease(db: Database, job: Job): () => Promise<void> {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < 60_000) return;
    last = Date.now();
    const held = await db.asPrincipal(systemPrincipal(job.tenant_id), (c) => c.query("UPDATE job SET locked_until = now() + interval '5 minutes' WHERE id = $1 AND lock_token = $2", [job.id, job.lock_token]));
    if (!held.rowCount) throw new Error("Sperre verloren");
    await pulse(db);
  };
}
