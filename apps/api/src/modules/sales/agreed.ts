import { randomUUID } from "node:crypto";
import { compare, countsInTotal, isZero, subtract } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { enqueue } from "../communication/jobs.ts";
import { coverOrder } from "../supply/parts-flow.ts";
import { loadItems, lockDocument, orderFromQuote, transferItems } from "./documents.ts";

// Angenommener Kostenvoranschlag im Vertrieb: Auftrag und Bestellvorschlag entstehen von selbst. Die daraus geplanten Serviceaufträge
// rechnen die vereinbarten Leistungen ab; gebuchte Zeit zählt nur dagegen, und nur was darüber liegt, bleibt zur Klärung stehen.

/** Nach der Zusage: Kundenauftrag anlegen, Ware zurücklegen, fehlende als Bedarf melden. null, wenn nichts zu beauftragen ist. */
export async function continueEstimate(c: Client, p: Principal, quoteId: string): Promise<string | null> {
  const d = await lockDocument(c, quoteId, "quote");
  if (!(await loadItems(c, d.id)).some((i) => countsInTotal(i) && compare(i.quantity, i.ordered) > 0)) return null;
  const orderId = await orderFromQuote(c, p, d, {}), order = await lockDocument(c, orderId, "order");
  await coverOrder(c, p, order.id, order.number, order.partner_id, "");
  const count = (await c.query("SELECT count(*)::int AS n FROM purchase_request q JOIN sales_item i ON i.id = q.sales_item_id WHERE i.document_id = $1 AND q.status = 'open'", [order.id])).rows[0].n as number;
  if (count) await enqueue(c, p.tenantId, "repair.parts_to_order", `sales.parts_to_order:${order.id}:${randomUUID()}`, order.id, { count, order: true });
  return order.id;
}

/** Vereinbarte Minuten eines Serviceauftrags; `planned` null ohne Stundenposition. null, wenn er nicht aus einem Voranschlag stammt. */
export async function agreedTime(c: Client, serviceOrderId: string): Promise<{ order: string; planned: number | null } | null> {
  const r = (await c.query(
    `SELECT min(d.number) AS "order", sum(f.quantity) FILTER (WHERE i.unit_code = 'HUR')::text AS hours FROM document_flow f JOIN sales_document d ON d.id = f.from_id AND d.agreed AND d.status <> 'cancelled' JOIN sales_item i ON i.id = f.from_item_id
     WHERE f.from_type = 'order' AND f.to_type = 'service_order' AND f.to_id = $1 HAVING count(*) > 0`, [serviceOrderId])).rows[0] as { order: string; hours: string | null } | undefined;
  return r ? { order: r.order, planned: r.hours === null ? null : Math.round(Number(r.hours) * 60) } : null;
}
/** Wie viel dieser Zeit über den vereinbarten Stunden liegt; ohne Stundenposition deckt der Pauschalpreis alles. */
export async function overAgreed(c: Client, serviceOrderId: string, entryId: string, minutes: number): Promise<{ order: string; excess: number } | null> {
  const a = await agreedTime(c, serviceOrderId);
  if (!a) return null;
  if (a.planned === null) return { order: a.order, excess: 0 };
  // Gleichzeitige Freigaben am selben Auftrag nacheinander zählen
  await c.query("SELECT 1 FROM service_order WHERE id = $1 FOR UPDATE", [serviceOrderId]);
  const used = (await c.query("SELECT coalesce(sum(billable_minutes), 0)::int AS n FROM time_entry WHERE order_id = $1 AND status = 'released' AND id <> $2", [serviceOrderId, entryId])).rows[0].n as number;
  return { order: a.order, excess: Math.min(minutes, Math.max(0, used + minutes - a.planned)) };
}
/** Stunden aller Serviceaufträge eines Kundenauftrags gegen den Voranschlag */
export async function salesTime(c: Client, orderId: string): Promise<{ planned: number; booked: number; excess: number; open: number; openExcess: number } | null> {
  const r = (await c.query(
    `SELECT sum(x.minutes)::int AS planned, coalesce(sum(t.booked), 0)::int AS booked, coalesce(sum(greatest(t.booked - x.minutes, 0)), 0)::int AS excess,
       coalesce(sum(t.open), 0)::int AS open, coalesce(sum(least(t.open, greatest(t.booked - x.minutes, 0))), 0)::int AS "openExcess" FROM (
       SELECT f.to_id, round(sum(f.quantity) * 60) AS minutes FROM document_flow f JOIN sales_document d ON d.id = f.from_id AND d.agreed JOIN sales_item i ON i.id = f.from_item_id AND i.unit_code = 'HUR' JOIN service_order s ON s.id = f.to_id AND s.status <> 'cancelled'
       WHERE f.from_type = 'order' AND f.from_id = $1 AND f.to_type = 'service_order' GROUP BY f.to_id) x
     CROSS JOIN LATERAL (SELECT coalesce(sum(m), 0) AS booked, coalesce(sum(m) FILTER (WHERE status = 'recorded'), 0) AS open FROM (
       SELECT e.status, CASE WHEN e.status = 'released' THEN e.billable_minutes ELSE round((e.work_seconds + e.travel_seconds) / 60.0) END AS m FROM time_entry e WHERE e.order_id = x.to_id AND e.billable AND e.status IN ('recorded', 'released')) y) t`, [orderId])).rows[0];
  return r.planned === null ? null : r;
}
/** Mit dem Serviceauftrag sind seine vereinbarten Leistungen erbracht: ab in den Fakturavorrat. Wiederholen ist unschädlich. */
export async function billAgreed(c: Client, p: Principal, serviceOrderId: string, day: string): Promise<void> {
  const { rows } = await c.query("SELECT DISTINCT d.id FROM document_flow f JOIN sales_document d ON d.id = f.from_id WHERE f.from_type = 'order' AND f.to_type = 'service_order' AND f.to_id = $1 AND d.agreed AND d.status = 'open' ORDER BY d.id", [serviceOrderId]);
  for (const { id } of rows as { id: string }[]) {
    const d = await lockDocument(c, id, "order"), wanted: { id: string; quantity: string }[] = [];
    const done = new Map(((await c.query(
      `SELECT f.from_item_id AS id, least(sum(f.quantity), min(i.quantity))::text AS quantity FROM document_flow f JOIN service_order s ON s.id = f.to_id AND s.status IN ('completed', 'closed') JOIN sales_item i ON i.id = f.from_item_id
       WHERE f.from_type = 'order' AND f.from_id = $1 AND f.to_type = 'service_order' GROUP BY f.from_item_id`, [id])).rows as { id: string; quantity: string }[]).map((x) => [x.id, x.quantity]));
    for (const i of await loadItems(c, id)) {
      const quantity = done.get(i.id);
      if (!quantity || i.stocked || !countsInTotal(i) || !isZero(i.billed_percent) || compare(quantity, i.billed_quantity) <= 0) continue;
      wanted.push({ id: i.id, quantity: subtract(quantity, i.billed_quantity) });
    }
    if (wanted.length) await transferItems(c, p, d, wanted, day, day);
  }
}
