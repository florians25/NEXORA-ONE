import { compare, divide, subtract } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { loadItems, lockDocument, transferItems, withdrawTransfer } from "../sales/documents.ts";

// Bindeglied zwischen Zeitabrechnung und Projekt. Wird aus contracts/settle.ts aufgerufen.

export interface TimeProject { id: string; number: string; billing_type: string; time_item_id: string | null; source_document_id: string | null }

/** Projekt einer Zeitbuchung: direkt, über den Serviceauftrag, das Ticket oder das Ticket des Auftrags. */
export async function projectOf(c: Client, e: { project_id: string | null; order_id: string | null; task_id: string | null }): Promise<TimeProject | null> {
  return (await c.query(
    `SELECT id, number, billing_type, time_item_id, source_document_id FROM project WHERE id = coalesce($1::uuid,
       (SELECT project_id FROM project_link WHERE order_id = $2), (SELECT project_id FROM project_link WHERE task_id = coalesce($3, (SELECT task_id FROM service_order WHERE id = $2))))`,
    [e.project_id, e.order_id, e.task_id])).rows[0] ?? null;
}

/** Übergibt Stunden gegen die vereinbarte Auftragsposition. null: die Menge reicht nicht oder der Auftrag ist zu. */
export async function billTimeToOrder(c: Client, p: Principal, project: TimeProject, minutes: number, day: string) {
  const d = await lockDocument(c, project.source_document_id!, "order");
  const item = (await loadItems(c, d.id)).find((i) => i.id === project.time_item_id);
  const hours = divide(String(minutes), "60", 3);
  if (d.status !== "open" || !item || compare(item.billed_percent, "0") > 0 || compare(subtract(item.quantity, item.billed_quantity), hours) < 0) return null;
  const [transferId] = await transferItems(c, p, d, [{ id: item.id, quantity: hours }], day, day);
  const { rows } = await c.query("SELECT net_amount FROM sales_transfer WHERE id = $1", [transferId]);
  return { transferId: transferId!, net: rows[0].net_amount as string, order: d.number };
}

/** Nimmt eine Übergabe des Projekts zurück; entworfene oder berechnete Leistung verlangt eine Rechnungskorrektur. */
export async function withdrawProjectTransfer(c: Client, p: Principal, transferId: string) {
  const { rows } = await c.query("SELECT b.status FROM sales_transfer t JOIN billable_item b ON b.id = t.billable_id OR b.split_from = t.billable_id WHERE t.id = $1 FOR UPDATE OF b", [transferId]);
  if (rows.some((b) => ["drafted", "invoiced"].includes(b.status))) throw new AppError(409, "ALREADY_INVOICED");
  await withdrawTransfer(c, p, transferId, "*");
}
