import type { Client, Principal } from "../../db.ts";
import { notifyLater } from "../itsm/processes.ts";

// Mit dem Wareneingang kann ein Vorgang vollständig sein. Dann erfährt es, wer daran arbeitet, statt im Lager nachzufragen.

/** Zurück vom Kundenauftrag über Angebote zum Ticket */
const TICKETS = `WITH RECURSIVE f AS (
  SELECT from_type, from_id FROM document_flow WHERE to_type = 'order' AND to_id = $1 AND from_type IN ('ticket', 'quote', 'order')
  UNION SELECT d.from_type, d.from_id FROM document_flow d JOIN f ON d.to_type = f.from_type AND d.to_id = f.from_id AND f.from_type <> 'ticket' AND d.from_type IN ('ticket', 'quote', 'order'))
  SELECT t.id, t.number, t.title, t.assignee_id FROM f JOIN task t ON t.id = f.from_id WHERE f.from_type = 'ticket' AND t.assignee_id IS NOT NULL AND t.status NOT IN ('closed', 'cancelled')`;

export async function announceArrival(c: Client, p: Principal, receiptId: string) {
  const send = async (x: { number: string; title: string; assignee_id: string }, route: string) => {
    if (x.assignee_id === p.userId) return;
    await notifyLater(c, p, "parts_ready", `parts-ready:${route}:${receiptId}`, [x.assignee_id], { number: x.number, title: x.title, route });
  };
  const repairs = await c.query(
    `SELECT o.id, o.number, o.device_name AS title, o.assignee_id FROM repair_order o WHERE o.assignee_id IS NOT NULL AND o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled')
       AND o.id IN (SELECT r.document_id FROM goods_receipt_item i JOIN purchase_item_reference r ON r.order_item_id = i.order_item_id WHERE i.receipt_id = $1 AND r.kind = 'repair')
       AND EXISTS (SELECT 1 FROM repair_part_state s WHERE s.order_id = o.id AND s.reserved > 0) AND NOT EXISTS (SELECT 1 FROM repair_part_state s WHERE s.order_id = o.id AND s.quantity > s.issued + s.reserved)`, [receiptId]);
  for (const r of repairs.rows) await send(r, `workshop/repairs/${r.id}`);
  const orders = await c.query(
    `SELECT DISTINCT s.document_id AS id FROM goods_receipt_item i JOIN purchase_order_item o ON o.id = i.order_item_id JOIN sales_item_supply s ON s.id = o.sales_item_id
     WHERE i.receipt_id = $1 AND NOT EXISTS (SELECT 1 FROM sales_item_supply x WHERE x.document_id = s.document_id AND x.open > x.reserved)
       AND EXISTS (SELECT 1 FROM sales_item_supply x WHERE x.document_id = s.document_id AND x.reserved > 0)`, [receiptId]);
  for (const o of orders.rows) {
    const told = new Set<string>();
    for (const t of (await c.query(TICKETS, [o.id])).rows) { told.add(t.assignee_id); await send(t, `tickets/${t.id}`); }
    // Ohne Ticket erfährt es, wer den Auftrag verantwortet
    const d = (await c.query("SELECT number, title, owner_id AS assignee_id FROM sales_document WHERE id = $1 AND status = 'open' AND owner_id IS NOT NULL", [o.id])).rows[0];
    if (d && !told.has(d.assignee_id)) await send(d, `sales-orders/${o.id}`);
  }
}
