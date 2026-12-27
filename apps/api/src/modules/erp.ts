import { compare, lineAmount, subtract, type TaxClass } from "@nexora/domain";
import type { Client, Principal } from "../db.ts";
import { AppError, validationError } from "../errors.ts";
import { nextNumber } from "./fields.ts";

// Gemeinsame Bausteine der ERP-Module. Alle laufen in der Transaktion des Aufrufers und verlangen internen Zugriff.

export interface DocumentRef { type: string; id: string; itemId?: string | null }

/** Verknüpft Vorgänger und Nachfolger; dieselbe Verknüpfung entsteht nur einmal. */
export async function linkDocuments(c: Client, p: Principal, from: DocumentRef, to: DocumentRef, quantity: string | null = null) {
  await c.query(
    `INSERT INTO document_flow (tenant_id, from_type, from_id, from_item_id, to_type, to_id, to_item_id, quantity) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
    [p.tenantId, from.type, from.id, from.itemId ?? null, to.type, to.id, to.itemId ?? null, quantity]);
}

export interface Billable {
  partnerId: string;
  /** Idempotenzschlüssel: Herkunft und bei wiederkehrenden Leistungen z. B. die Periode. */
  source: { type: string; id: string; key?: string };
  /** Klammer für gemeinsame Abrechnung. */
  reference?: { type: string; id: string; label: string };
  productId?: string | null;
  costCenterId?: string | null;
  name: string;
  description?: string;
  serviceFrom: string;
  serviceTo: string;
  quantity: string;
  unit: string;
  unitCode?: string;
  unitPrice: string;
  discountPercent?: string;
  taxClass?: TaxClass;
  costAmount?: string | null;
  blockReason?: string;
}

/** Übergibt eine Leistung an den Fakturavorrat. Eine Wiederholung liefert die vorhandene Zeile und ändert nichts. */
export async function addBillable(c: Client, p: Principal, b: Billable): Promise<{ id: string; created: boolean }> {
  const key = [b.source.type, b.source.id, b.source.key ?? ""];
  const discount = b.discountPercent ?? "0";
  const { rows } = await c.query(
    `INSERT INTO billable_item (tenant_id, partner_id, source_type, source_id, source_key, reference_type, reference_id, reference_label, product_id, cost_center_id, name, description,
       service_from, service_to, quantity, unit, unit_code, unit_price, discount_percent, net_amount, tax_class, cost_amount, status, block_reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
     ON CONFLICT (tenant_id, source_type, source_id, source_key) DO NOTHING RETURNING id`,
    [p.tenantId, b.partnerId, ...key, b.reference?.type ?? "", b.reference?.id ?? null, b.reference?.label ?? "", b.productId ?? null, b.costCenterId ?? null, b.name, b.description ?? "",
      b.serviceFrom, b.serviceTo, b.quantity, b.unit, b.unitCode ?? "C62", b.unitPrice, discount, lineAmount(b.quantity, b.unitPrice, discount), b.taxClass ?? "standard",
      b.costAmount ?? null, b.blockReason ? "blocked" : "open", b.blockReason ?? ""]);
  if (rows[0]) return { id: rows[0].id, created: true };
  const known = (await c.query("SELECT id FROM billable_item WHERE source_type = $1 AND source_id = $2 AND source_key = $3", key)).rows[0];
  return { id: known.id, created: false };
}

/** Alle Teile einer Vorratszeile, gesperrt; abgeteilte Mengen verweisen auf die ursprüngliche Zeile. */
export const billableParts = async (c: Client, ids: string[]) => (await c.query("SELECT id, status, coalesce(split_from, id) AS root, quantity::text FROM billable_item WHERE id = ANY($1) OR split_from = ANY($1) ORDER BY id FOR UPDATE", [ids])).rows as { id: string; status: string; root: string; quantity: string }[];
/** Teilt eine offene Zeile: sie behält die genannte Menge, der Rest wird eine eigene offene Zeile. Beträge und Kosten gehen ohne Rundungsrest auf. */
export async function splitBillable(c: Client, id: string, quantity: string): Promise<string> {
  const b = (await c.query("SELECT quantity::text, unit_price::text AS price, discount_percent::text AS discount, net_amount::text AS net, cost_amount::text AS cost, status, coalesce(split_from, id) AS root FROM billable_item WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (b.status !== "open") throw new AppError(409, "BILLABLE_TAKEN");
  const rest = subtract(b.quantity, quantity);
  if (compare(quantity, "0") <= 0 || compare(rest, "0") <= 0) throw validationError([{ field: "quantity", code: "BILLABLE_SPLIT" }]);
  const net = lineAmount(quantity, b.price, b.discount), cost = b.cost === null ? null : (await c.query("SELECT round($1::numeric * $2 / $3, 2)::text AS n", [b.cost, quantity, b.quantity])).rows[0].n as string;
  const parts = (await c.query("SELECT count(*)::int AS n FROM billable_item WHERE split_from = $1", [b.root])).rows[0].n as number;
  const made = await c.query(
    `INSERT INTO billable_item (tenant_id, partner_id, source_type, source_id, source_key, reference_type, reference_id, reference_label, product_id, cost_center_id, name, description, service_from, service_to, quantity, unit, unit_code, unit_price, discount_percent, net_amount, tax_class, cost_amount, split_from, created_at)
     SELECT b.tenant_id, b.partner_id, r.source_type, r.source_id, r.source_key || $2, b.reference_type, b.reference_id, b.reference_label, b.product_id, b.cost_center_id, b.name, b.description, b.service_from, b.service_to, $3, b.unit, b.unit_code, b.unit_price, b.discount_percent, $4, b.tax_class, $5, r.id, b.created_at
     FROM billable_item b JOIN billable_item r ON r.id = $6 WHERE b.id = $1 RETURNING id`, [id, `/teil${parts + 1}`, rest, subtract(b.net, net), cost === null ? null : subtract(b.cost, cost), b.root]);
  await c.query("UPDATE billable_item SET quantity = $2, net_amount = $3, cost_amount = $4 WHERE id = $1", [id, quantity, net, cost]);
  return made.rows[0].id;
}
/** Führt alle offenen Teile einer Leistung wieder zusammen; berechnete Teile bleiben. */
export async function joinBillable(c: Client, id: string): Promise<void> {
  const root = (await c.query("SELECT coalesce(split_from, id) AS root FROM billable_item WHERE id = $1", [id])).rows[0].root as string;
  const open = (await billableParts(c, [root])).filter((x) => x.status === "open").map((x) => x.id);
  if (!open.includes(id) || open.length < 2) throw new AppError(409, "BILLABLE_TAKEN");
  // Ist die ursprüngliche Zeile noch offen, bleibt sie bestehen: Aufträge und Verträge verweisen auf sie
  const target = open.includes(root) ? root : id, others = open.filter((x) => x !== target);
  await c.query(
    `UPDATE billable_item b SET quantity = b.quantity + s.quantity, net_amount = b.net_amount + s.net, cost_amount = b.cost_amount + s.cost
     FROM (SELECT sum(quantity) AS quantity, sum(net_amount) AS net, sum(cost_amount) AS cost FROM billable_item WHERE id = ANY($2)) s WHERE b.id = $1`, [target, others]);
  await c.query("UPDATE billable_item SET status = 'cancelled' WHERE id = ANY($1)", [others]);
}

export interface SupplierInvoiceInput {
  kind?: "invoice" | "credit_note";
  supplierId: string;
  supplierNumber: string;
  invoiceDate: string;
  receivedOn: string;
  dueOn?: string | null;
  serviceFrom?: string | null;
  serviceTo?: string | null;
  netTotal: string;
  taxTotal: string;
  grossTotal: string;
  channel: "manual" | "upload" | "email" | "e_invoice";
  items: { name: string; description?: string; productId?: string | null; costCenterId?: string | null; quantity: string; unit?: string; unitPrice: string; netAmount: string; taxRate: string; serviceFrom?: string | null; serviceTo?: string | null; category?: "goods" | "service" | "freight"; orderItemId?: string | null }[];
}

/** Erfasst eine Eingangsrechnung im Status "received". Prüfung, Freigabe und Zahlung folgen in eigenen Schritten. */
export async function createSupplierInvoice(c: Client, p: Principal, i: SupplierInvoiceInput): Promise<{ id: string; number: string }> {
  const supplier = (await c.query("SELECT is_supplier FROM business_partner WHERE id = $1", [i.supplierId])).rows[0];
  if (!supplier?.is_supplier) throw new AppError(409, "REFERENCE_INVALID");
  const number = await nextNumber(c, "supplier_invoice");
  const { rows } = await c.query(
    `INSERT INTO supplier_invoice (tenant_id, number, kind, supplier_id, supplier_number, invoice_date, received_on, due_on, service_from, service_to, net_total, tax_total, gross_total, channel)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [p.tenantId, number, i.kind ?? "invoice", i.supplierId, i.supplierNumber.trim(), i.invoiceDate, i.receivedOn, i.dueOn ?? null, i.serviceFrom ?? null, i.serviceTo ?? null,
      i.netTotal, i.taxTotal, i.grossTotal, i.channel]);
  for (const [index, x] of i.items.entries())
    await c.query(
      `INSERT INTO supplier_invoice_item (tenant_id, invoice_id, position, product_id, cost_center_id, name, description, quantity, unit, unit_price, net_amount, tax_rate, service_from, service_to, category, order_item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [p.tenantId, rows[0].id, index + 1, x.productId ?? null, x.costCenterId ?? null, x.name, x.description ?? "", x.quantity, x.unit ?? "Stück", x.unitPrice, x.netAmount, x.taxRate,
        x.serviceFrom ?? null, x.serviceTo ?? null, x.category ?? "service", x.orderItemId ?? null]);
  return { id: rows[0].id, number };
}
