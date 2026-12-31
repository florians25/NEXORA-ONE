import { checkRepairChange } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { systemPrincipal, type Job, type JobHandler } from "../communication/jobs.ts";
import { changeStatus, facts, lockRepair, logEvent, touch } from "./core.ts";
import { coverPart } from "./parts.ts";

// Sobald alle Teile da sind, geht eine wartende Reparatur von selbst weiter.

const MISSING = "quantity > issued + reserved";
export const partsMissing = async (c: Client, orderId: string): Promise<boolean> => !!(await c.query(`SELECT 1 FROM repair_part_state WHERE order_id = $1 AND ${MISSING} LIMIT 1`, [orderId])).rowCount;

/** „Wartet auf Teile“ → „In Reparatur“, wenn nichts mehr fehlt. Liefert die neue Fassung oder null; fehlt noch etwas anderes, etwa eine Freigabe, bleibt der Status stehen. */
export async function continueRepair(c: Client, p: Principal, orderId: string): Promise<number | null> {
  const o = await lockRepair(c, orderId, null);
  if (o.status !== "parts" || !(await c.query("SELECT 1 FROM repair_part WHERE order_id = $1 AND quantity > 0 LIMIT 1", [orderId])).rowCount || (await partsMissing(c, orderId))) return null;
  const change = { status: "in_repair", note: "Alle Teile sind da" } as const;
  if (checkRepairChange(await facts(c, o), change).length) return null;
  // Wer Ware bucht, braucht dafür kein Recht an der Werkstatt: Den Folgeschritt führt der Server aus
  return changeStatus(c, { ...p, permissions: new Set(["repair.write"]) }, o, change);
}
/** Nach einer Änderung an den Teilen: neue Fassung und, wenn es passt, der nächste Status */
export const partsChanged = async (c: Client, p: Principal, orderId: string): Promise<number> => { const version = await touch(c, orderId); return (await continueRepair(c, p, orderId)) ?? version; };

/** Legt freien Bestand für eine wartende Reparatur zurück. Offener Bedarf an den Einkauf entfällt, soweit er damit gedeckt ist. */
async function supplyRepair(c: Client, p: Principal, orderId: string, products: string[] | null): Promise<void> {
  const o = await lockRepair(c, orderId, null);
  if (o.status !== "parts") return;
  let changed = false;
  for (const x of (await c.query(`SELECT id, product_id, name, unit FROM repair_part_state WHERE order_id = $1 AND ${MISSING} AND ($2::uuid[] IS NULL OR product_id = ANY($2)) ORDER BY name, id`, [orderId, products])).rows) {
    const { reserved } = await coverPart(c, p, o, x.id);
    if (Number(reserved) <= 0) continue;
    changed = true;
    await logEvent(c, p, orderId, "part", `Aus dem Lager zurückgelegt: ${Number(reserved).toLocaleString("de-DE")} ${x.unit} ${x.name}`);
    const missing = (await c.query("SELECT greatest(quantity - issued - reserved, 0)::text AS n FROM repair_part_state WHERE id = $1", [x.id])).rows[0].n as string;
    await c.query("UPDATE purchase_request SET status = CASE WHEN $3::numeric = 0 THEN 'cancelled' ELSE status END, quantity = CASE WHEN $3::numeric = 0 THEN quantity ELSE least(quantity, $3::numeric) END WHERE repair_order_id = $1 AND product_id = $2 AND status = 'open'", [orderId, x.product_id, missing]);
  }
  if (changed) await touch(c, orderId);
}

/** Nach einem Wareneingang: Reparaturen, für die bestellt war, gehen weiter; freie Ware geht an wartende Reparaturen, die älteste Zusage zuerst. */
export async function repairsAfterReceipt(c: Client, p: Principal, products: string[]): Promise<void> {
  if (!products.length) return;
  const { rows } = await c.query(
    `SELECT o.id FROM repair_order o WHERE o.status = 'parts' AND EXISTS (SELECT 1 FROM repair_part x WHERE x.order_id = o.id AND x.product_id = ANY($1::uuid[]) AND x.quantity > 0) ORDER BY o.promised_on NULLS LAST, o.created_at, o.id`, [products]);
  for (const o of rows) { await supplyRepair(c, p, o.id, products); await continueRepair(c, p, o.id); }
}

async function catchUp(c: Client, job: Job) {
  const p = systemPrincipal(job.tenant_id);
  if (!(await c.query("SELECT 1 FROM repair_order WHERE id = $1 AND status = 'parts'", [job.ref_id])).rowCount) return;
  await supplyRepair(c, p, job.ref_id!, null);
  await continueRepair(c, p, job.ref_id!);
}
export const repairJobs: Record<string, JobHandler> = { "repair.parts": { tx: catchUp } };
