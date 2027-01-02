import { createHash } from "node:crypto";
import {
  add, addDays, compare, countsInTotal, discountedUnitPrice, germanNumber, isZero, lineAmount, lineNet, multiply, netAfterDiscount, percentHandover, percentOf, quoteCanBecome, salesOrderCanBecome, salesTotals, subtract, validateSalesLine,
  type Issue, type QuoteStatus, type SalesLine, type SalesOrderStatus, type TaxClass,
} from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { addBillable, billableParts, linkDocuments } from "../erp.ts";
import { nextNumber } from "../fields.ts";
import { paperTenant, paperText } from "../letterhead.ts";
import { assertVersion } from "../rest.ts";
import { assertOnlineContract, isConsumer } from "../consumer.ts";
import { continueEstimate, salesTime } from "./agreed.ts";
import { salesOverrun } from "../repair/overrun.ts";
import { signatureState } from "../signature-state.ts";
import { renderSalesDocument, type SalesPdf } from "./pdf.ts";
import { loadProduct, today, unitCost } from "./pricing.ts";

/** Zeile aus sales_document; Datumsangaben als Text. */
export interface DocumentRow {
  small_business: boolean; auto_completed: boolean;
  id: string; tenant_id: string; kind: "quote" | "order"; /** Kostenvoranschlag statt Angebot */ estimate: boolean; source_id: string | null; number: string; revision: number; root_id: string | null; partner_id: string; contact_id: string | null; site_id: string | null; status: string; status_note: string; title: string;
  intro: string; closing: string; internal_note: string; customer_reference: string; document_date: string; valid_until: string | null; delivery_date: string | null; payment_term_id: string | null; owner_id: string | null; opportunity_id: string | null;
  currency: string; discount_percent: string; net_total: string; sent_at: Date | null; decided_at: Date | null; follow_up_on: string | null; created_by_name: string; created_at: Date; version: number;
  /** Nummer im Altsystem und Lauf der Datenübernahme */ previous_number: string; import_id: string | null;
}
/** stock: erst aus dem Bestand, den Rest bestellen; order: immer für diesen Auftrag bestellen */
export type Sourcing = "stock" | "order";
export interface ItemRow {
  id: string; position: number; kind: "item" | "text"; product_id: string | null; name: string; description: string; quantity: string; unit: string; unit_code: string; unit_price: string; discount_percent: string; net_amount: string; tax_class: TaxClass;
  unit_cost: string | null; cost_fixed: boolean; supplier_id: string | null; supplier_name: string | null; sourcing: Sourcing; needed_on: string | null; internal_note: string; optional: boolean; selected: boolean; price_source: string; bundle_name: string; product_number: string | null; stocked: boolean;
  ordered: string; scheduled: string; delivered: string; billed_quantity: string; billed_percent: string; billed_amount: string;
}
/** Datumsspalten und Besteuerungsform am Leistungstag */
export const DATES = `${["document_date", "valid_until", "delivery_date", "follow_up_on"].map((d) => `d.${d}::text AS ${d}`).join(", ")},
  coalesce((SELECT z.scheme FROM tax_period z WHERE z.valid_from <= coalesce(d.delivery_date, d.document_date) ORDER BY z.valid_from DESC LIMIT 1) = 'small_business', false) AS small_business`;

/** Lädt den Beleg und sperrt ihn bis zum Ende der Transaktion, damit sich gleichzeitige Schritte aufreihen. */
export async function lockDocument(c: Client, id: string, kind?: "quote" | "order"): Promise<DocumentRow> {
  const { rows } = await c.query(`SELECT d.*, ${DATES} FROM sales_document d WHERE d.id = $1 AND ($2::text IS NULL OR d.kind = $2) FOR UPDATE`, [id, kind ?? null]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  return rows[0];
}
export async function lockVersion(c: Client, id: string, ifMatch: string | undefined, kind?: "quote" | "order") {
  const d = await lockDocument(c, id, kind);
  assertVersion(ifMatch, d.version);
  return d;
}
/** Neue Fassungsnummer der Zeile, damit ältere If-Match-Werte nach jedem Teilschritt ungültig sind. */
export const touch = (c: Client, id: string) => c.query("UPDATE sales_document SET updated_at = now() WHERE id = $1", [id]);

export const loadItems = async (c: Client, documentId: string): Promise<ItemRow[]> => (await c.query(
  `SELECT i.*, i.needed_on::text AS needed_on, (SELECT name FROM business_partner b WHERE b.id = i.supplier_id) AS supplier_name, a.number AS product_number, coalesce(a.stocked, false) AS stocked, p.ordered, p.scheduled, p.delivered, p.billed_quantity, p.billed_percent, p.billed_amount
   FROM sales_item i JOIN sales_item_progress p ON p.id = i.id LEFT JOIN product a ON a.id = i.product_id WHERE i.document_id = $1 ORDER BY i.position, i.created_at, i.id`, [documentId])).rows;

export const toLine = (i: ItemRow): SalesLine => ({
  kind: i.kind, quantity: i.quantity, unitPrice: i.unit_price, discountPercent: i.discount_percent, taxClass: i.tax_class, unitCost: i.unit_cost, optional: i.optional, selected: i.selected,
});
/** Steuersätze der Vorschau richten sich nach dem Leistungstag, sonst nach dem Belegdatum. */
const taxDay = (d: Pick<DocumentRow, "delivery_date" | "document_date">) => d.delivery_date ?? d.document_date;
const totalsOf = (d: DocumentRow, items: ItemRow[]) => salesTotals(items.map(toLine), d.discount_percent, taxDay(d), d.small_business);

export async function updateTotal(c: Client, documentId: string) {
  const d = (await c.query(`SELECT d.*, ${DATES} FROM sales_document d WHERE d.id = $1`, [documentId])).rows[0] as DocumentRow;
  await c.query("UPDATE sales_document SET net_total = $2 WHERE id = $1", [documentId, totalsOf(d, await loadItems(c, documentId)).net]);
}

/** Kosten und Marge verlassen den Dienst nur mit sales.internal. */
function visibleTotals(d: DocumentRow, items: ItemRow[], internal: boolean) {
  const { cost, margin, marginPercent, withoutCost, ...open } = totalsOf(d, items);
  return internal ? { ...open, cost, margin, marginPercent, withoutCost } : open;
}
/** Offene Menge für die nächste Übergabe; bei prozentualer Abrechnung zählt der Anteil. */
const openBilling = (i: ItemRow) => (i.kind === "text" || i.stocked || !countsInTotal(i) ? "0" : !isZero(i.billed_percent) ? (compare(i.billed_percent, "100") < 0 ? "1" : "0") : subtract(i.quantity, i.billed_quantity));

export async function documentView(c: Client, p: Principal, id: string) {
  const d = (await c.query(
    `SELECT d.*, ${DATES}, b.name AS partner_name, b.number AS partner_number, b.email AS partner_email, b.customer_number, b.phone AS partner_phone, b.vat_id, coalesce(nullif(k.phone, ''), k.mobile) AS contact_phone, concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')) AS site_address,
            (SELECT concat_ws(', ', nullif(a.street, ''), nullif(trim(a.postal_code || ' ' || a.city), '')) FROM site a WHERE a.partner_id = b.id ORDER BY a.is_billing DESC, a.is_primary DESC, a.created_at LIMIT 1) AS partner_address, b.status AS partner_status, trim(k.first_name || ' ' || k.last_name) AS contact_name, k.email AS contact_email,
            s.name AS site_name, s.city AS site_city, u.display_name AS owner_name, o.number AS opportunity_number, o.title AS opportunity_title, z.name AS term_name
     FROM sales_document d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN contact k ON k.id = d.contact_id LEFT JOIN site s ON s.id = d.site_id LEFT JOIN agent u ON u.id = d.owner_id
     LEFT JOIN opportunity o ON o.id = d.opportunity_id LEFT JOIN payment_term z ON z.id = d.payment_term_id WHERE d.id = $1`, [id])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  const internal = p.permissions.has("sales.internal");
  const items = await loadItems(c, id);
  const list = async (sql: string, ...values: unknown[]) => (await c.query(sql, values)).rows;
  const root = d.root_id ?? d.id;
  const files = await list("SELECT id, kind, number, sequence, size, sha256, created_by_name AS \"createdBy\", created_at AS \"createdAt\" FROM sales_file WHERE document_id = $1 ORDER BY created_at DESC, sequence DESC", id);
  return {
    id: d.id, version: d.version, kind: d.kind, estimate: d.estimate, number: d.number, previousNumber: d.previous_number, importId: d.import_id, revision: d.revision, status: d.status, title: d.title, intro: d.intro, closing: d.closing, customerReference: d.customer_reference, documentDate: d.document_date,
    validUntil: d.valid_until, deliveryDate: d.delivery_date, currency: d.currency, discountPercent: d.discount_percent, netTotal: d.net_total, sentAt: d.sent_at, decidedAt: d.decided_at, followUpOn: d.follow_up_on, createdBy: d.created_by_name, createdAt: d.created_at,
    partner: { id: d.partner_id, name: d.partner_name, number: d.partner_number, email: d.partner_email, status: d.partner_status, customerNumber: d.customer_number, phone: d.partner_phone, vatId: d.vat_id, address: d.partner_address },
    contact: d.contact_id && { id: d.contact_id, name: d.contact_name, email: d.contact_email, phone: d.contact_phone }, site: d.site_id && { id: d.site_id, name: d.site_name, city: d.site_city, address: d.site_address },
    owner: d.owner_id && { id: d.owner_id, name: d.owner_name }, opportunity: d.opportunity_id && { id: d.opportunity_id, number: d.opportunity_number, title: d.opportunity_title },
    paymentTerm: d.payment_term_id && { id: d.payment_term_id, name: d.term_name }, expired: d.kind === "quote" && d.status === "sent" && d.valid_until < today(),
    ...(internal ? { internalNote: d.internal_note, statusNote: d.status_note } : {}),
    items: items.map((i) => ({
      id: i.id, position: i.position, kind: i.kind, productId: i.product_id, productNumber: i.product_number, stocked: i.stocked, name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, unitCode: i.unit_code, unitPrice: i.unit_price,
      discountPercent: i.discount_percent, netAmount: i.net_amount, taxClass: i.tax_class, optional: i.optional, selected: i.selected, bundleName: i.bundle_name,
      ordered: i.ordered, scheduled: i.scheduled, delivered: i.delivered, billedQuantity: i.billed_quantity, billedPercent: i.billed_percent, billedAmount: i.billed_amount, openBilling: openBilling(i),
      openOrder: i.kind === "item" && d.kind === "quote" ? subtract(i.quantity, i.ordered) : "0", openSchedule: i.kind === "item" && d.kind === "order" && !i.stocked ? subtract(i.quantity, i.scheduled) : "0",
      ...(internal ? { unitCost: i.unit_cost, priceSource: i.price_source, costFixed: i.cost_fixed, supplierId: i.supplier_id, supplierName: i.supplier_name, sourcing: i.sourcing, neededOn: i.needed_on, internalNote: i.internal_note } : {}),
    })),
    totals: visibleTotals(d, items, internal), files,
    decision: (await list(`SELECT decision, name, note, revision, sha256, channel, net_total AS "netTotal", created_by_name AS "recordedBy", created_at AS "at" FROM quote_decision WHERE document_id = $1`, id))[0] ?? null,
    ...(d.kind === "quote" ? { signature: await signatureState(c, "quote", id), remoteSignature: !(await isConsumer(c, d.partner_id)) } : {}),
    revisions: await list(`SELECT id, revision, status, net_total AS "netTotal", sent_at AS "sentAt", created_at AS "createdAt", created_by_name AS "createdBy" FROM sales_document WHERE kind = $2 AND (id = $1 OR root_id = $1) ORDER BY revision DESC`, root, d.kind),
    orders: d.kind === "quote" ? await list(
      `SELECT d.id, d.number, d.title, d.status, d.net_total AS "netTotal", d.document_date::text AS "documentDate" FROM sales_document d
       WHERE d.id IN (SELECT to_id FROM document_flow WHERE from_type = 'quote' AND from_id = $1 AND to_type = 'order') ORDER BY d.created_at`, id) : [],
    quote: d.kind === "order" ? (await list(
      `SELECT d.id, d.number, d.revision, d.title, d.estimate FROM sales_document d WHERE d.id IN (SELECT from_id FROM document_flow WHERE to_type = 'order' AND to_id = $1 AND from_type = 'quote') LIMIT 1`, id))[0] ?? null : null,
    ...(p.permissions.has("sales.read") && !p.partnerId ? { overrun: await salesOverrun(c, id), agreedTime: d.kind === "order" && d.agreed ? await salesTime(c, id) : null } : {}),
    transfers: d.kind === "order" ? await list(
      `SELECT t.id, t.item_id AS "itemId", i.name, i.unit, t.quantity, t.percent, t.net_amount AS "netAmount", t.service_from::text AS "serviceFrom", t.service_to::text AS "serviceTo", t.created_by_name AS "createdBy", t.created_at AS "createdAt",
              t.withdrawn_at AS "withdrawnAt", t.withdrawn_by_name AS "withdrawnBy", billable_state(b.id) AS "billableStatus"
       FROM sales_transfer t JOIN sales_item i ON i.id = t.item_id LEFT JOIN billable_item b ON b.id = t.billable_id WHERE t.document_id = $1 ORDER BY t.created_at DESC, i.position`, id) : [],
  };
}

// ── Positionen ──
export interface ItemInput {
  id?: string; kind: "item" | "text"; productId?: string | null; name: string; description?: string; quantity?: string; unit?: string; unitCode?: string; unitPrice?: string; discountPercent?: string; taxClass?: TaxClass; unitCost?: string | null;
  optional?: boolean; priceSource?: string; bundleName?: string;
  /** Beschaffung, nur mit sales.internal; fehlende Angaben lassen den Stand unverändert */
  costFixed?: boolean; supplierId?: string | null; sourcing?: Sourcing; neededOn?: string | null; internalNote?: string;
}
/** Vollständige Zeile mit Vorgaben; Texte tragen weder Menge noch Preis. */
export const complete = (x: ItemInput) => {
  const base = { kind: x.kind, productId: x.productId ?? null, name: x.name.trim(), description: x.description?.trim() ?? "", priceSource: x.priceSource ?? "", bundleName: x.bundleName ?? "" };
  return x.kind === "text"
    ? { ...base, productId: null, quantity: "1", unit: "Stück", unitCode: "C62", unitPrice: "0", discountPercent: "0", taxClass: "standard" as TaxClass, optional: false }
    : { ...base, quantity: x.quantity ?? "1", unit: x.unit ?? "Stück", unitCode: x.unitCode ?? "C62", unitPrice: x.unitPrice ?? "0", discountPercent: x.discountPercent ?? "0", taxClass: x.taxClass ?? "standard" as TaxClass, optional: x.optional ?? false };
};
export const lineIssues = (items: ItemInput[]): Issue[] =>
  items.flatMap((x, i) => validateSalesLine({ ...complete(x), unitCost: x.unitCost ?? null }).map((issue) => ({ field: `items/${i}/${issue.field}`, code: issue.code })));

/** Ersetzt die Positionen durch die übergebene Reihenfolge. Bekannte Zeilen behalten ihre Kennung und damit ihre Folgebelege. */
export async function saveItems(c: Client, p: Principal, d: DocumentRow, input: ItemInput[]) {
  if (d.status !== (d.kind === "quote" ? "draft" : "open")) throw new AppError(409, "SALES_LOCKED");
  assertValid(lineIssues(input));
  const before = new Map((await loadItems(c, d.id)).map((i) => [i.id, i]));
  const kept = new Set(input.flatMap((x) => x.id ?? []));
  if (kept.size !== input.filter((x) => x.id).length || [...kept].some((id) => !before.has(id))) throw new AppError(409, "REFERENCE_INVALID");
  const removed = [...before.keys()].filter((id) => !kept.has(id));
  if (removed.length) await c.query("DELETE FROM sales_item WHERE id = ANY($1)", [removed]);
  const issues: Issue[] = [];
  for (const [index, x] of input.entries()) {
    const line = complete(x), old = x.id ? before.get(x.id) : undefined;
    const product = line.productId ? await loadProduct(c, line.productId) : null;
    if (d.kind === "order") line.optional = old?.optional ?? false;
    // Kostenvoranschlag nur aus dem Artikelstamm; übernommene freie Positionen bleiben bis zum Versand stehen
    if (d.estimate && line.kind === "item" && !product && (!old || old.product_id)) issues.push({ field: `items/${index}/productId`, code: "ESTIMATE_PRODUCT_REQUIRED" });
    if (product?.kind === "bundle" && (await c.query("SELECT 1 FROM product_component x JOIN product a ON a.id = x.product_id WHERE x.bundle_id = $1 AND a.stocked", [product.id])).rowCount)
      issues.push({ field: `items/${index}/productId`, code: "BUNDLE_RESOLVE" });
    // Ohne Recht auf interne Angaben bleiben die Kosten, wie sie sind
    const cost = line.kind === "text" ? null : p.permissions.has("sales.internal") && x.unitCost !== undefined ? x.unitCost : old && old.product_id === line.productId ? old.unit_cost : product ? await unitCost(c, product) : null;
    const own = line.kind === "item" && p.permissions.has("sales.internal"), same = old && old.product_id === line.productId;
    const source = line.kind === "text" ? NO_SOURCING : {
      supplierId: own && x.supplierId !== undefined ? x.supplierId : same ? old.supplier_id : null, sourcing: (own ? x.sourcing : undefined) ?? old?.sourcing ?? "stock", neededOn: own && x.neededOn !== undefined ? x.neededOn : old?.needed_on ?? null,
      costFixed: ((own ? x.costFixed : undefined) ?? (same ? old.cost_fixed : false)) && cost !== null, internalNote: ((own ? x.internalNote : undefined) ?? old?.internal_note ?? "").trim(),
    };
    if (source.supplierId && source.supplierId !== old?.supplier_id && !(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier AND status = 'active'", [source.supplierId])).rowCount) issues.push({ field: `items/${index}/supplierId`, code: "REFERENCE_INVALID" });
    const values = [index + 1, line.kind, line.productId, line.name, line.description, line.quantity, line.unit.trim(), line.unitCode, line.unitPrice, line.discountPercent, lineNet(line), line.taxClass, cost, line.optional, line.priceSource, line.bundleName,
      source.supplierId, source.sourcing, source.neededOn, source.costFixed, source.internalNote];
    if (old)
      await c.query(
        `UPDATE sales_item SET position=$2, kind=$3, product_id=$4, name=$5, description=$6, quantity=$7, unit=$8, unit_code=$9, unit_price=$10, discount_percent=$11, net_amount=$12, tax_class=$13, unit_cost=$14, optional=$15, price_source=$16, bundle_name=$17, supplier_id=$18, sourcing=$19, needed_on=$20, cost_fixed=$21, internal_note=$22
         WHERE id = $1 AND (position, kind, product_id, name, description, quantity, unit, unit_code, unit_price, discount_percent, net_amount, tax_class, unit_cost, optional, price_source, bundle_name, supplier_id, sourcing, needed_on, cost_fixed, internal_note)
           IS DISTINCT FROM ($2::int, $3::text, $4::uuid, $5::text, $6::text, $7::numeric, $8::text, $9::text, $10::numeric, $11::numeric, $12::numeric, $13::text, $14::numeric, $15::boolean, $16::text, $17::text, $18::uuid, $19::text, $20::date, $21::boolean, $22::text)`, [old.id, ...values]);
    else await insertItem(c, d, values);
  }
  assertValid(issues);
  // Schon gemeldeter, noch nicht bestellter Bedarf folgt der Position
  if (d.kind === "order") await c.query(
    `UPDATE purchase_request q SET supplier_id = coalesce(i.supplier_id, q.supplier_id), needed_on = i.needed_on FROM sales_item i
     WHERE i.document_id = $1 AND q.sales_item_id = i.id AND q.status = 'open' AND (coalesce(i.supplier_id, q.supplier_id), i.needed_on) IS DISTINCT FROM (q.supplier_id, q.needed_on)`, [d.id]);
  await updateTotal(c, d.id);
}
const NO_SOURCING = { supplierId: null, sourcing: "stock" as Sourcing, neededOn: null, costFixed: false, internalNote: "" };
const insertItem = async (c: Client, d: Pick<DocumentRow, "id" | "tenant_id" | "partner_id">, values: unknown[]): Promise<string> => (await c.query(
  `INSERT INTO sales_item (tenant_id, partner_id, document_id, position, kind, product_id, name, description, quantity, unit, unit_code, unit_price, discount_percent, net_amount, tax_class, unit_cost, optional, price_source, bundle_name, supplier_id, sourcing, needed_on, cost_fixed, internal_note)
   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING id`, [d.tenant_id, d.partner_id, d.id, ...values])).rows[0].id;
/** Übernimmt eine vorhandene Position unverändert, nur mit anderer Menge. */
const copyItem = (c: Client, to: Pick<DocumentRow, "id" | "tenant_id" | "partner_id">, i: ItemRow, position: number, quantity: string, optional: boolean) =>
  insertItem(c, to, [position, i.kind, i.product_id, i.name, i.description, quantity, i.unit, i.unit_code, i.unit_price, i.discount_percent, lineNet({ ...toLine(i), quantity }), i.tax_class, i.unit_cost, optional, i.price_source, i.bundle_name,
    i.supplier_id, i.sourcing, i.needed_on, i.cost_fixed, i.internal_note]);

const HEADER = "tenant_id, kind, estimate, partner_id, contact_id, site_id, title, intro, closing, internal_note, customer_reference, payment_term_id, owner_id, opportunity_id, currency, discount_percent";
async function insertDocument(c: Client, from: DocumentRow, more: Record<string, unknown>): Promise<DocumentRow> {
  const row: Record<string, unknown> = { ...Object.fromEntries(HEADER.split(", ").map((k) => [k, (from as unknown as Record<string, unknown>)[k]])), ...more };
  const names = Object.keys(row);
  const { rows } = await c.query(`INSERT INTO sales_document (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, names.map((n) => row[n]));
  return lockDocument(c, rows[0].id);
}

// ── PDF ──
export async function pdfContent(c: Client, p: Principal, d: DocumentRow, number: string, version: number | null): Promise<SalesPdf> {
  const tenant = await paperTenant(c, p);
  const x = (await c.query(
    `SELECT b.name, b.name_addition, b.customer_number, trim(k.salutation || ' ' || k.first_name || ' ' || k.last_name) AS contact, a.street, a.address_addition, a.postal_code, a.city, a.country::text AS country,
            s.name AS site, concat_ws(', ', nullif(s.street, ''), nullif(trim(s.postal_code || ' ' || s.city), '')) AS site_address, z.name AS term, u.display_name AS owner
     FROM business_partner b LEFT JOIN contact k ON k.id = $2 LEFT JOIN site s ON s.id = $3 LEFT JOIN payment_term z ON z.id = $4 LEFT JOIN agent u ON u.id = $5
       LEFT JOIN LATERAL (SELECT * FROM site a WHERE a.partner_id = b.id ORDER BY a.is_billing DESC, a.is_primary DESC, a.created_at LIMIT 1) a ON true WHERE b.id = $1`,
    [d.partner_id, d.contact_id, d.site_id, d.payment_term_id, d.owner_id])).rows[0];
  const items = await loadItems(c, d.id);
  const { cost: _cost, margin: _margin, marginPercent: _percent, withoutCost: _without, ...totals } = totalsOf(d, items);
  return {
    kind: d.kind, estimate: d.estimate, number, draft: version === null, createdAt: new Date(), title: d.title, intro: d.intro, closing: d.closing, customerReference: d.customer_reference, documentDate: d.document_date, validUntil: d.valid_until, deliveryDate: d.delivery_date,
    paymentTerm: x.term ?? "", owner: x.owner ?? "", discountPercent: d.discount_percent, totals, smallBusiness: d.small_business,
    tenant,
    partner: {
      name: x.name, addition: x.name_addition, contact: x.contact ?? "", customerNumber: x.customer_number,
      address: [x.address_addition, x.street, `${x.postal_code ?? ""} ${x.city ?? ""}`.trim(), x.country && x.country !== "DE" ? x.country : ""].filter(Boolean), site: d.site_id ? [x.site, x.site_address].filter(Boolean).join(", ") : "",
    },
    items: items.map((i) => ({
      kind: i.kind, number: i.product_number ?? "", name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unit_price, discountPercent: i.discount_percent, net: i.net_amount, taxClass: i.tax_class, optional: i.optional, selected: i.selected, bundle: i.bundle_name,
    })),
  };
}
export const documentNumber = (d: Pick<DocumentRow, "kind" | "number" | "revision">) => (d.kind === "quote" && d.revision > 1 ? `${d.number}-F${d.revision}` : d.number);

/** Rendert und speichert unveränderlich. */
async function storeFile(c: Client, p: Principal, d: DocumentRow): Promise<{ id: string; sha256: string; number: string }> {
  const kind = d.kind === "quote" ? "quote" : "confirmation";
  const sequence = (await c.query("SELECT coalesce(max(sequence), 0)::int + 1 AS n FROM sales_file WHERE document_id = $1 AND kind = $2", [d.id, kind])).rows[0].n as number;
  const number = kind === "quote" ? documentNumber(d) : `${d.number}-AB${sequence}`;
  const file = await renderSalesDocument(await pdfContent(c, p, d, number, sequence));
  const sha256 = createHash("sha256").update(file).digest("hex");
  const { rows } = await c.query("INSERT INTO sales_file (tenant_id, partner_id, document_id, kind, number, sequence, file, size, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
    [p.tenantId, d.partner_id, d.id, kind, number, sequence, file, file.length, sha256]);
  return { id: rows[0].id, sha256, number };
}
async function assertSendable(c: Client, d: DocumentRow) {
  if (!(await c.query("SELECT 1 FROM sales_item WHERE document_id = $1 AND kind = 'item' LIMIT 1", [d.id])).rowCount) throw new AppError(409, "SALES_EMPTY");
  if ((await c.query("SELECT status FROM business_partner WHERE id = $1", [d.partner_id])).rows[0].status !== "active") throw new AppError(409, "PARTNER_BLOCKED");
}

// ── Angebot ──
const familyOf = (d: DocumentRow) => d.root_id ?? d.id;
/** Sperrt alle Fassungen in fester Reihenfolge. */
const lockFamily = async (c: Client, d: DocumentRow) => (await c.query("SELECT id, status, revision FROM sales_document WHERE id = $1 OR root_id = $1 ORDER BY revision FOR UPDATE", [familyOf(d)])).rows as { id: string; status: QuoteStatus; revision: number }[];

export async function sendQuote(c: Client, p: Principal, d: DocumentRow) {
  if (d.status !== "draft") throw new AppError(409, "TRANSITION_INVALID");
  await assertSendable(c, d);
  if (d.valid_until! < today()) assertValid([{ field: "ValidUntil", code: "INVALID_VALUE" }]);
  if (d.estimate) assertValid((await loadItems(c, d.id)).flatMap((i, n) => (i.kind === "item" && !i.product_id ? [{ field: `items/${n}/productId`, code: "ESTIMATE_PRODUCT_REQUIRED" }] : [])));
  const family = await lockFamily(c, d);
  if (family.some((f) => f.status === "accepted")) throw new AppError(409, "STATE_INVALID");
  const file = await storeFile(c, p, d);
  // Eine neue Fassung löst alle früheren ab; danach ist nur sie annehmbar
  for (const f of family) if (f.id !== d.id && quoteCanBecome(f.status, "superseded")) await c.query("UPDATE sales_document SET status = 'superseded', follow_up_on = NULL WHERE id = $1", [f.id]);
  const follow = [addDays(today(), 7), d.valid_until!].sort()[0];
  await c.query("UPDATE sales_document SET status = 'sent', sent_at = now(), follow_up_on = coalesce(follow_up_on, $2) WHERE id = $1", [d.id, follow]);
  return file;
}

export async function reviseQuote(c: Client, d: DocumentRow): Promise<string> {
  if (!["sent", "rejected", "expired"].includes(d.status)) throw new AppError(409, "TRANSITION_INVALID");
  const family = await lockFamily(c, d);
  if (family.some((f) => f.status === "draft" || f.status === "accepted")) throw new AppError(409, "STATE_INVALID");
  const day = today();
  const copy = await insertDocument(c, d, { number: d.number, revision: Math.max(...family.map((f) => f.revision)) + 1, root_id: familyOf(d), status: "draft", document_date: day, valid_until: addDays(day, 30), delivery_date: d.delivery_date });
  for (const i of await loadItems(c, d.id)) await copyItem(c, copy, i, i.position, i.quantity, i.optional);
  await updateTotal(c, copy.id);
  return copy.id;
}
export const quoteRange = (estimate: boolean) => (estimate ? "estimate" : "quote");
/** Eigenständiger neuer Beleg mit denselben Positionen. Wechselt dabei die Form, z. B. vom Voranschlag zum Angebot, hält der Belegfluss die Herkunft fest. */
export async function copyToQuote(c: Client, d: DocumentRow, estimate = d.estimate): Promise<string> {
  const day = today();
  const copy = await insertDocument(c, d, { kind: "quote", estimate, source_id: d.kind === "quote" && d.estimate !== estimate ? d.id : null, number: await nextNumber(c, quoteRange(estimate)), status: "draft", document_date: day, valid_until: addDays(day, 30), customer_reference: "" });
  for (const i of await loadItems(c, d.id)) await copyItem(c, copy, i, i.position, i.quantity, i.optional);
  await updateTotal(c, copy.id);
  return copy.id;
}
export async function deleteDraft(c: Client, d: DocumentRow) {
  if (d.kind !== "quote" || d.status !== "draft") throw new AppError(409, "SALES_LOCKED");
  if (d.import_id) {
    // Herkunft bleibt nachvollziehbar: Ein übernommener Entwurf verschwindet nicht, er gilt als abgelöst
    await c.query("SELECT set_config('app.import', 'on', true)");
    await c.query("UPDATE sales_document SET status = 'superseded', follow_up_on = NULL WHERE id = $1", [d.id]);
    return;
  }
  await c.query("DELETE FROM sales_item WHERE document_id = $1", [d.id]);
  await c.query("DELETE FROM sales_document WHERE id = $1", [d.id]).catch((e: { code?: string }) => { throw e.code === "23503" ? new AppError(409, "IN_USE") : e; });
}

export interface Decision { decision: "accept" | "reject"; name: string; note?: string; selectedItemIds?: string[]; sha256?: string; channel: "portal" | "link" | "phone" | "email" | "letter" | "on_site" }
/** Hält Annahme oder Ablehnung genau dieser Fassung fest. Läuft mit internem Zugriff; Aufrufer prüfen Rechte und Zugehörigkeit vorher. */
export async function decideQuote(c: Client, p: Principal, d: DocumentRow, x: Decision) {
  if (!x.name.trim()) assertValid([{ field: "name", code: "REQUIRED" }]);
  if (d.status !== "sent") throw new AppError(409, d.status === "expired" ? "QUOTE_EXPIRED" : d.status === "superseded" ? "QUOTE_OUTDATED" : "TRANSITION_INVALID");
  const file = (await c.query("SELECT id, sha256 FROM sales_file WHERE document_id = $1 AND kind = 'quote' ORDER BY sequence DESC LIMIT 1", [d.id])).rows[0];
  const remote = x.channel === "portal" || x.channel === "link";
  if (!file || ((remote || x.sha256 !== undefined) && x.sha256 !== file.sha256)) throw new AppError(409, "QUOTE_OUTDATED");
  const accept = x.decision === "accept";
  if (accept && remote && !(d.estimate && x.channel === "portal")) await assertOnlineContract(c, d.partner_id);
  // Das Team darf eine rechtzeitig mündlich erklärte Annahme nachtragen, der Kunde selbst nach Ablauf nicht mehr
  if (accept && remote && d.valid_until! < today()) throw new AppError(409, "QUOTE_EXPIRED");
  const selected = accept ? [...new Set(x.selectedItemIds ?? [])] : [];
  const items = await loadItems(c, d.id);
  if (selected.some((id) => !items.some((i) => i.id === id && i.optional && i.kind === "item"))) assertValid([{ field: "selectedItemIds", code: "INVALID_VALUE" }]);
  if (selected.length) await c.query("UPDATE sales_item SET selected = true WHERE id = ANY($1)", [selected]);
  const net = accept ? totalsOf(d, items.map((i) => ({ ...i, selected: selected.includes(i.id) }))).net : d.net_total;
  await c.query("INSERT INTO quote_decision (tenant_id, partner_id, document_id, file_id, revision, sha256, decision, name, note, selected_items, net_total, channel) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    [p.tenantId, d.partner_id, d.id, file.id, d.revision, file.sha256, x.decision, x.name.trim(), x.note?.trim() ?? "", selected, net, x.channel]);
  await c.query("UPDATE sales_document SET status = $2, decided_at = now(), follow_up_on = NULL, net_total = $3 WHERE id = $1", [d.id, accept ? "accepted" : "rejected", net]);
  if (accept && d.opportunity_id)
    await c.query(
      `UPDATE opportunity o SET stage_id = s.id, probability = 100, stage_since = now(), closed_at = now() FROM pipeline_stage s WHERE o.id = $1 AND o.closed_at IS NULL AND s.tenant_id = o.tenant_id AND s.kind = 'won'`, [d.opportunity_id]);
  // Ein Kostenvoranschlag geht nach der Zusage von selbst weiter; beim Angebot entscheidet der Vertrieb über Teilmengen und Termin
  if (accept && d.estimate) await continueEstimate(c, p, d.id);
}

// ── Kundenauftrag ──
/** Beauftragt offene Mengen des angenommenen Angebots. Sperren auf Beleg und Position verhindern Überbeauftragung. */
export async function orderFromQuote(c: Client, p: Principal, d: DocumentRow, input: { items?: { id: string; quantity: string }[] | undefined; customerReference?: string | undefined; deliveryDate?: string | null | undefined }): Promise<string> {
  if (d.status !== "accepted") throw new AppError(409, "STATE_INVALID");
  const items = await loadItems(c, d.id);
  const first = items.every((i) => isZero(i.ordered));
  const open = new Map(items.filter((i) => countsInTotal(i)).map((i) => [i.id, subtract(i.quantity, i.ordered)]));
  const wanted = new Map(input.items ? input.items.map((x) => [x.id, x.quantity]) : [...open].filter(([, q]) => compare(q, "0") > 0));
  if (input.items && wanted.size !== input.items.length) throw new AppError(400, "BAD_REQUEST", { hint: "doppelte Position" });
  if (!wanted.size) throw new AppError(409, "SALES_QUANTITY");
  for (const [id, quantity] of wanted) {
    if (!open.has(id)) throw new AppError(409, "REFERENCE_INVALID");
    if (compare(quantity, "0") <= 0) assertValid([{ field: "quantity", code: "INVALID_VALUE" }]);
    if (compare(quantity, open.get(id)!) > 0) throw new AppError(409, "SALES_QUANTITY");
  }
  const order = await insertDocument(c, d, {
    kind: "order", estimate: false, agreed: d.estimate, number: await nextNumber(c, "sales_order"), status: "open", document_date: today(), delivery_date: input.deliveryDate ?? d.delivery_date, ...await paperText(c, "order"), ...(input.customerReference ? { customer_reference: input.customerReference.trim() } : {}),
  });
  let position = 0;
  for (const i of items) {
    const quantity = wanted.get(i.id);
    if (i.kind === "text" ? !first : !quantity) continue;
    const itemId = await copyItem(c, order, i, ++position, quantity ?? i.quantity, false);
    if (quantity) await linkDocuments(c, p, { type: "quote", id: d.id, itemId: i.id }, { type: "order", id: order.id, itemId }, quantity);
  }
  await updateTotal(c, order.id);
  await touch(c, d.id);
  return order.id;
}

export async function confirmOrder(c: Client, p: Principal, d: DocumentRow) {
  if (d.status === "cancelled") throw new AppError(409, "STATE_INVALID");
  await assertSendable(c, d);
  const file = await storeFile(c, p, d);
  await c.query("UPDATE sales_document SET sent_at = now() WHERE id = $1", [d.id]);
  return file;
}

export async function changeOrderStatus(c: Client, d: DocumentRow, status: SalesOrderStatus, reason: string) {
  if (!salesOrderCanBecome(d.status as SalesOrderStatus, status)) throw new AppError(409, "TRANSITION_INVALID");
  if (status !== "completed" && !reason.trim()) assertValid([{ field: "reason", code: "REQUIRED" }]);
  if (status === "completed" && !reason.trim()) {
    const open = (await loadItems(c, d.id)).some((i) => countsInTotal(i) && (i.stocked ? compare(i.delivered, i.quantity) < 0 : compare(openBilling(i), "0") > 0));
    if (open) throw new AppError(409, "SALES_OPEN_ITEMS");
  }
  await c.query("UPDATE sales_document SET status = $2, status_note = $3, auto_completed = false WHERE id = $1", [d.id, status, reason.trim()]);
}
/** Nach einer Lieferung oder Rücknahme: abschließen, sobald nichts mehr zu liefern oder zu übergeben ist; für Ersatz wieder öffnen, was so abgeschlossen wurde. */
export async function settleOrder(c: Client, id: string) {
  const d = await lockDocument(c, id, "order"), items = await loadItems(c, id);
  const open = Boolean((await c.query("SELECT 1 FROM sales_item_supply WHERE document_id = $1 AND open > 0 LIMIT 1", [id])).rowCount);
  if (d.status === "open" && !open && !items.some((i) => compare(openBilling(i), "0") > 0)) await c.query("UPDATE sales_document SET status = 'completed', status_note = '', auto_completed = true WHERE id = $1", [id]);
  if (d.status === "completed" && open && d.auto_completed) await c.query("UPDATE sales_document SET status = 'open', auto_completed = false WHERE id = $1", [id]);
}

/** Offene Leistungen für einen Serviceauftrag; liefert Text und geplante Minuten. */
export async function planService(c: Client, d: DocumentRow, input: { id: string; quantity: string }[]) {
  if (d.status !== "open") throw new AppError(409, "SALES_LOCKED");
  const items = new Map((await loadItems(c, d.id)).map((i) => [i.id, i]));
  const chosen = input.map((x) => {
    const i = items.get(x.id);
    if (!i || i.kind === "text" || i.stocked) throw new AppError(409, "REFERENCE_INVALID");
    if (compare(x.quantity, "0") <= 0) assertValid([{ field: "quantity", code: "INVALID_VALUE" }]);
    if (compare(add(i.scheduled, x.quantity), i.quantity) > 0) throw new AppError(409, "SALES_QUANTITY");
    return { item: i, quantity: x.quantity };
  });
  const hours = add("0", ...chosen.filter((x) => x.item.unit_code === "HUR").map((x) => x.quantity));
  const minutes = Number.parseInt(multiply([hours, "60"], 0), 10);
  return { chosen, minutes: minutes ? Math.min(14_400, Math.max(5, minutes)) : 60, description: chosen.map((x) => `${germanNumber(x.quantity)} ${x.item.unit} ${x.item.name}`).join("\n") };
}

// ── Übergabe an den Fakturavorrat ──
export interface TransferInput { id: string; quantity?: string; percent?: string }
export async function transferItems(c: Client, p: Principal, d: DocumentRow, input: TransferInput[] | "rest", from: string, to: string) {
  if (d.status !== "open") throw new AppError(409, "SALES_LOCKED");
  if (to < from) assertValid([{ field: "serviceTo", code: "INVALID_VALUE" }]);
  const items = await loadItems(c, d.id);
  // Schlussübergabe: der ganze Rest, je Position in der bisherigen Art
  const wanted: TransferInput[] = input !== "rest" ? input : items.filter((i) => compare(openBilling(i), "0") > 0).map((i) =>
    isZero(i.billed_percent) ? { id: i.id, quantity: openBilling(i) } : { id: i.id, percent: subtract("100", i.billed_percent) });
  if (!wanted.length) throw new AppError(409, "SALES_QUANTITY");
  const created: string[] = [];
  for (const x of wanted) {
    const i = items.find((y) => y.id === x.id);
    if (!i || i.kind === "text" || !countsInTotal(i)) throw new AppError(409, "REFERENCE_INVALID");
    if (i.stocked) throw new AppError(409, "SALES_STOCKED");
    if ((x.quantity === undefined) === (x.percent === undefined) || compare(x.quantity ?? x.percent!, "0") <= 0) assertValid([{ field: "quantity", code: "INVALID_VALUE" }]);
    const line = x.percent === undefined ? byQuantity(i, d, x.quantity!) : byPercent(i, d, x.percent);
    if (!line) throw new AppError(409, "SALES_QUANTITY");
    const transferId = (await c.query(
      "INSERT INTO sales_transfer (tenant_id, partner_id, document_id, item_id, quantity, percent, net_amount, service_from, service_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
      [p.tenantId, d.partner_id, d.id, i.id, x.quantity ?? null, x.percent ?? null, line.net, from, to])).rows[0].id as string;
    const { net: _net, ...content } = line;
    const billable = await addBillable(c, p, {
      partnerId: d.partner_id, source: { type: "sales_item", id: i.id, key: transferId }, reference: { type: "order", id: d.id, label: d.number }, productId: i.product_id, description: i.description, serviceFrom: from, serviceTo: to, taxClass: i.tax_class, ...content,
    });
    await c.query("UPDATE sales_transfer SET billable_id = $2 WHERE id = $1", [transferId, billable.id]);
    created.push(transferId);
  }
  await touch(c, d.id);
  return created;
}
function byQuantity(i: ItemRow, d: DocumentRow, quantity: string) {
  if (!isZero(i.billed_percent) || compare(add(i.billed_quantity, quantity), i.quantity) > 0) return null;
  // Der Vorrat kennt keinen Belegrabatt: er steckt im Einzelpreis
  const unitPrice = isZero(d.discount_percent) ? i.unit_price : discountedUnitPrice(i.unit_price, d.discount_percent);
  return { name: i.name, quantity, unit: i.unit, unitCode: i.unit_code, unitPrice, discountPercent: i.discount_percent, costAmount: i.unit_cost === null ? null : multiply([quantity, i.unit_cost]), net: lineAmount(quantity, unitPrice, i.discount_percent) };
}
function byPercent(i: ItemRow, d: DocumentRow, percent: string) {
  if (!isZero(i.billed_quantity)) return null;
  const share = percentHandover({ net: netAfterDiscount(toLine(i), d.discount_percent), percent: i.billed_percent, amount: i.billed_amount }, percent);
  if (!share) return null;
  const label = isZero(i.billed_percent) && share.final ? "" : ` – ${share.final ? "Schlussanteil" : "Anteil"} ${germanNumber(percent)} %`;
  return {
    name: `${i.name.slice(0, 200 - label.length)}${label}`, quantity: "1", unit: "pauschal", unitCode: "LS", unitPrice: share.amount, costAmount: i.unit_cost === null ? null : percentOf(multiply([i.quantity, i.unit_cost]), percent), net: share.amount,
  };
}

/** Nimmt eine Übergabe zurück, solange sie auf keinem Rechnungsentwurf steht. */
export async function withdrawTransfer(c: Client, p: Principal, transferId: string, ifMatch: string | undefined) {
  const known = (await c.query("SELECT document_id FROM sales_transfer WHERE id = $1", [transferId])).rows[0];
  if (!known) throw new AppError(404, "NOT_FOUND");
  const d = await lockVersion(c, known.document_id, ifMatch, "order");
  if (d.status !== "open") throw new AppError(409, "SALES_LOCKED");
  const t = (await c.query("SELECT t.withdrawn_at, b.id, b.status FROM sales_transfer t JOIN billable_item b ON b.id = t.billable_id WHERE t.id = $1 FOR UPDATE", [transferId])).rows[0];
  // Abgeteilte Mengen gehören dazu: Ist nur eine davon berechnet, bleibt die Übergabe
  const parts = t ? await billableParts(c, [t.id]) : [], left = parts.filter((x) => x.status !== "cancelled");
  if (!t || t.withdrawn_at || !left.length || left.some((x) => !["open", "blocked"].includes(x.status))) throw new AppError(409, "STATE_INVALID");
  await c.query("UPDATE billable_item SET status = 'cancelled' WHERE id = ANY($1)", [left.map((x) => x.id)]);
  await c.query("UPDATE sales_transfer SET withdrawn_at = now(), withdrawn_by_name = coalesce((SELECT display_name FROM app_user WHERE id = $2), 'System') WHERE id = $1", [transferId, p.userId]);
  await touch(c, d.id);
}
