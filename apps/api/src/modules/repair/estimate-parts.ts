import { randomUUID } from "node:crypto";
import { compare, isWhole, subtract } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { enqueue, type Job } from "../communication/jobs.ts";
import { loadProduct } from "../supply/core.ts";
import { loadRepair, logEvent, type RepairRow } from "./core.ts";
import { notifyStaff } from "./maintenance.ts";
import { coverPart } from "./parts.ts";

// Voranschlag und Teile gehören zusammen: Was der Voranschlag an lagergeführter Ware nennt, wird zum Teil der Reparatur.

interface Wanted { product_id: string; name: string; quantity: string; unit_price: string; tracking: string; stocked: boolean; since: Date | null }
const WANTED = "x.product_id, sum(x.quantity)::text AS quantity, min(x.unit_price)::text AS unit_price, p.name, p.tracking, p.stocked";

/** Waren der maßgeblichen Fassung: offene oder angenommene, sonst der Arbeitsstand */
async function wanted(c: Client, orderId: string): Promise<Wanted[]> {
  const latest = (await c.query("SELECT id FROM repair_estimate WHERE order_id = $1 AND status IN ('sent', 'accepted') ORDER BY revision DESC LIMIT 1", [orderId])).rows[0]?.id as string | undefined;
  const since = latest ? "(SELECT created_at FROM repair_estimate WHERE id = $1)" : "NULL::timestamptz", from = latest ? "repair_estimate_item x JOIN product p ON p.id = x.product_id WHERE x.estimate_id = $1" : "repair_estimate_draft_item x JOIN repair_estimate_draft d ON d.id = x.draft_id JOIN product p ON p.id = x.product_id WHERE d.order_id = $1";
  return (await c.query(`SELECT ${WANTED}, ${since} AS since FROM ${from} AND p.kind = 'goods' AND p.active AND x.quantity > 0 GROUP BY x.product_id, p.name, p.tracking, p.stocked ORDER BY p.name`, [latest ?? orderId])).rows;
}

/** Ein Teil braucht Bestandsführung, sonst ließe es sich weder reservieren noch einbauen. Steht der Artikel schon ohne Bestand in laufenden Aufträgen oder Bestellungen, bliebe deren Lieferung und Abrechnung sonst hängen. */
const keepStock = async (c: Client, productId: string) => !!(await c.query(
  `UPDATE product p SET stocked = true WHERE id = $1
     AND NOT EXISTS (SELECT 1 FROM sales_item i JOIN sales_document d ON d.id = i.document_id WHERE i.product_id = p.id AND d.kind = 'order' AND d.status NOT IN ('completed', 'cancelled'))
     AND NOT EXISTS (SELECT 1 FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id WHERE i.product_id = p.id AND o.status NOT IN ('completed', 'cancelled'))`, [productId])).rowCount;

/**
 * Plant die Teile des Voranschlags ein: Neue kommen dazu, zu kleine Mengen steigen, mehr Geplantes bleibt. Vorhandenes wird reserviert, der Rest als Bedarf gemeldet.
 * Mit `agreed` gilt außerdem der vereinbarte Preis. Wiederholen ist unschädlich.
 */
export async function planEstimateParts(c: Client, p: Principal, o: RepairRow, agreed: boolean): Promise<number> {
  let changed = 0, toOrder = 0;
  for (const x of await wanted(c, o.id)) {
    // Von Einzelstücken gibt es nur ganze; eine alte Fassung soll daran nicht scheitern
    if (x.tracking === "serial" && !isWhole(x.quantity)) continue;
    const old = (await c.query(// Was erst nach dieser Fassung nicht verwendet wurde, ist erledigt; eine spätere Fassung verlangt es wieder
      "SELECT id, quantity::text, unit_price::text, (CASE WHEN $3::timestamptz IS NULL OR unused_at > $3 THEN unused ELSE 0 END)::text AS unused FROM repair_part WHERE order_id = $1 AND product_id = $2", [o.id, x.product_id, x.since])).rows[0] as { id: string; quantity: string; unit_price: string; unused: string } | undefined;
    const need = old ? subtract(x.quantity, old.unused) : x.quantity, more = !old || compare(need, old.quantity) > 0;
    if (!more && (!agreed || compare(x.unit_price, old.unit_price) === 0)) continue;
    if (!x.stocked && !(await keepStock(c, x.product_id))) {
      await logEvent(c, p, o.id, "part", `Nicht eingeplant: ${x.name} ist nicht lagergeführt und steht noch in anderen laufenden Belegen`);
      continue;
    }
    const product = await loadProduct(c, x.product_id);
    const id = old
      ? (await c.query("UPDATE repair_part SET quantity = greatest(quantity, $2), unused = CASE WHEN $5 THEN 0 ELSE unused END, unused_reason = CASE WHEN $5 THEN '' ELSE unused_reason END, unused_at = CASE WHEN $5 THEN NULL ELSE unused_at END, unit_price = CASE WHEN $4 THEN $3 ELSE unit_price END WHERE id = $1 RETURNING id", [old.id, need, x.unit_price, agreed, more && compare(old.unused, "0") === 0])).rows[0].id as string
      : (await c.query("INSERT INTO repair_part (tenant_id, order_id, product_id, name, unit, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, o.id, product.id, product.name, product.unit, x.quantity, x.unit_price])).rows[0].id as string;
    if (!more) continue;
    const { requested } = await coverPart(c, p, o, id);
    if (compare(requested, "0") > 0) toOrder++;
    await logEvent(c, p, o.id, "part", `Aus dem Voranschlag eingeplant: ${x.quantity.replace(/\.?0+$/, "")} ${product.unit} ${product.name}`);
    changed++;
  }
  // Nach der Zusage erfährt der Einkauf von selbst, was zu bestellen ist
  if (agreed && toOrder) await enqueue(c, p.tenantId, "repair.parts_to_order", `repair.parts_to_order:${o.id}:${randomUUID()}`, o.id, { count: toOrder });
  return changed;
}
/** Hinweise an andere schreibt nur der Hintergrunddienst */
export async function onPartsToOrder(c: Client, job: Job) {
  if (job.payload.order) {
    const d = (await c.query("SELECT number, title FROM sales_document WHERE id = $1", [job.ref_id])).rows[0] as { number: string; title: string };
    return notifyStaff(c, job.tenant_id, null, "purchase.write", "parts_to_order", `parts-to-order:${job.id}`, { ...d, count: job.payload.count, route: `sales-orders/${job.ref_id}` });
  }
  const o = await loadRepair(c, job.ref_id!);
  await notifyStaff(c, job.tenant_id, null, "purchase.write", "parts_to_order", `parts-to-order:${job.id}`, { number: o.number, title: o.device_name, count: job.payload.count, route: `workshop/repairs/${o.id}` });
}
