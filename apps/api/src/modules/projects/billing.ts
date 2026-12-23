import { compare, countsInTotal, isZero, sumOf, type Issue } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { cancelBillables } from "../contracts/billing.ts";
import { userName } from "../contracts/store.ts";
import { addBillable, linkDocuments } from "../erp.ts";
import { loadItems, lockDocument, toLine, transferItems } from "../sales/documents.ts";
import { withdrawProjectTransfer } from "./settle.ts";
import { accepted, todayOf, type ItemRow, type ProjectRow } from "./store.ts";

// Raten für Festpreise. Aus einem Kundenauftrag zählt jede Rate gegen dessen Positionen, sonst geht der Betrag direkt in den Fakturavorrat.

export interface RateInput { itemId: string; name?: string; percent?: string; amount?: string; salesItemIds?: string[] }
interface RateRow { id: string; item_id: string; name: string; sales_item_id: string | null; percent: string | null; amount: string | null; status: string; generation: number; billable_id: string | null; transfer_id: string | null; version: number }

export async function addRate(c: Client, p: Principal, project: ProjectRow, x: RateInput): Promise<string[]> {
  if (project.billing_type !== "fixed" || project.template || project.status === "cancelled") throw new AppError(409, "STATE_INVALID");
  const milestone = (await c.query("SELECT name, kind, status FROM project_item WHERE id = $1 AND project_id = $2", [x.itemId, project.id])).rows[0];
  if (milestone?.kind !== "milestone" || milestone.status === "cancelled") throw new AppError(409, "REFERENCE_INVALID");
  const name = x.name?.trim() || milestone.name;
  const insert = async (salesItemId: string | null) => (await c.query(
    "INSERT INTO project_billing (tenant_id, project_id, partner_id, item_id, name, sales_item_id, percent, amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    [p.tenantId, project.id, project.partner_id, x.itemId, name.slice(0, 200), salesItemId, salesItemId ? x.percent : null, salesItemId ? null : x.amount])).rows[0].id as string;
  const issues: Issue[] = [];
  if (!project.source_document_id) {
    if (!x.amount || compare(x.amount, "0") <= 0) issues.push({ field: "amount", code: "REQUIRED" });
    if (x.percent !== undefined) issues.push({ field: "percent", code: "INVALID_VALUE" });
    assertValid(issues);
    return [await insert(null)];
  }
  if (!x.percent || compare(x.percent, "0") <= 0 || compare(x.percent, "100") > 0) issues.push({ field: "percent", code: x.percent ? "INVALID_VALUE" : "REQUIRED" });
  if (x.amount !== undefined) issues.push({ field: "amount", code: "INVALID_VALUE" });
  assertValid(issues);
  if ((await c.query("SELECT kind FROM sales_document WHERE id = $1", [project.source_document_id])).rows[0].kind !== "order") throw new AppError(409, "PROJECT_ORDER_MISSING");
  const items = (await loadItems(c, project.source_document_id)).filter((i) => i.kind === "item" && !i.stocked && countsInTotal(toLine(i)) && (!x.salesItemIds?.length || x.salesItemIds.includes(i.id)));
  if (!items.length || (x.salesItemIds?.length && items.length !== new Set(x.salesItemIds).size)) throw new AppError(409, "REFERENCE_INVALID");
  const ids: string[] = [];
  for (const i of items) {
    const planned = (await c.query("SELECT percent FROM project_billing WHERE sales_item_id = $1 AND status = 'planned'", [i.id])).rows.map((r) => r.percent as string);
    if (compare(sumOf([...planned, i.billed_percent, x.percent!]), "100") > 0 || !isZero(i.billed_quantity)) throw new AppError(409, "SALES_QUANTITY");
    ids.push(await insert(i.id));
  }
  return ids;
}

export async function lockRate(c: Client, id: string): Promise<RateRow & { project_id: string }> {
  const row = (await c.query("SELECT * FROM project_billing WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  return row;
}

/** Übergibt eine Rate, sobald der Meilenstein erreicht und, falls verlangt, vom Kunden abgenommen ist. */
export async function billRate(c: Client, p: Principal, project: ProjectRow, rate: RateRow, period: { from?: string | undefined; to?: string | undefined }) {
  if (rate.status !== "planned") throw new AppError(409, "PROJECT_BILLED");
  if (!["active", "on_hold", "completed"].includes(project.status)) throw new AppError(409, "STATE_INVALID");
  const milestone = (await c.query("SELECT id, name, status, acceptance_required, end_date::text AS end_date FROM project_item WHERE id = $1", [rate.item_id])).rows[0] as ItemRow;
  if (milestone.status !== "done") throw new AppError(409, "PROJECT_MILESTONE_OPEN");
  if (milestone.acceptance_required && !(await accepted(c, project.id, milestone.id))) throw new AppError(409, "PROJECT_NOT_ACCEPTED");
  const to = period.to ?? milestone.end_date ?? await todayOf(c, p), from = period.from ?? (project.start_date < to ? project.start_date : to);
  assertValid(to < from ? [{ field: "serviceTo", code: "INVALID_VALUE" }] : []);
  const generation = rate.generation + 1;
  let billableId: string | null = null, transferId: string | null = null;
  if (rate.sales_item_id) {
    [transferId = null] = await transferItems(c, p, await lockDocument(c, project.source_document_id!, "order"), [{ id: rate.sales_item_id, percent: rate.percent! }], from, to);
  } else
    billableId = (await addBillable(c, p, {
      partnerId: project.partner_id!, source: { type: "project_billing", id: rate.id, key: `g${generation}` }, reference: { type: "project", id: project.id, label: project.number }, name: rate.name, description: `${project.number} ${project.title}\nMeilenstein: ${milestone.name}`,
      serviceFrom: from, serviceTo: to, quantity: "1", unit: "pauschal", unitCode: "LS", unitPrice: rate.amount!,
    })).id;
  await c.query("UPDATE project_billing SET status = 'billed', generation = $2, billable_id = $3, transfer_id = $4, billed_by_name = $5, billed_at = now() WHERE id = $1", [rate.id, generation, billableId, transferId, await userName(c, p)]);
  if (project.source_document_id) await linkDocuments(c, p, { type: "order", id: project.source_document_id }, { type: "project", id: project.id });
}

export async function withdrawRate(c: Client, p: Principal, rate: RateRow) {
  if (rate.status !== "billed") throw new AppError(409, "STATE_INVALID");
  if (rate.transfer_id) await withdrawProjectTransfer(c, p, rate.transfer_id);
  else await cancelBillables(c, [rate.billable_id!]);
  await c.query("UPDATE project_billing SET status = 'planned', billable_id = NULL, transfer_id = NULL, billed_by_name = '', billed_at = NULL WHERE id = $1", [rate.id]);
}
