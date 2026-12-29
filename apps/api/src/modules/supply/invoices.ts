import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import { add, compare, isQuantity, matchLine, multiply, netUnitPrice, percentOf, subtract, type Deviation, type OrderCandidate } from "@nexora/domain";
import type { StorageConfig } from "../../config.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { storeFile } from "../communication/attachments.ts";
import { dropDrafts, invoiceCosts } from "../contracts/costs.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "../communication/jobs.ts";
import { scan, type Stores } from "../communication/storage.ts";
import { createSupplierInvoice, linkDocuments, type SupplierInvoiceInput } from "../erp.ts";
import { flag } from "../fields.ts";
import { assertVersion, day as daySchema, idOf, idParams, uuid } from "../rest.ts";
import { actorName, amountSchema, at, day, guid, invalid, listSet, money, noteSchema, nullableDay, nullableUuid, percentSchema, quantitySchema, str } from "./core.ts";

export const invoiceModel: Model = {
  SupplierInvoices: listSet("SupplierInvoices", "SupplierInvoice", "supplier_invoice_list", "purchase.read", ["Number", "SupplierNumber", "SupplierName"], "CreatedAt desc", {
    Number: str("number", 20), Kind: str("kind", 20), SupplierID: guid("supplier_id"), SupplierName: str("supplier_name"), SupplierNumber: str("supplier_number", 100), InvoiceDate: day("invoice_date"), ReceivedOn: day("received_on"), DueOn: day("due_on"),
    NetTotal: money("net_total"), GrossTotal: money("gross_total"), Currency: str("currency", 3), Status: str("status", 20), Channel: str("channel", 20), HasFile: flag("has_file"), Overdue: flag("overdue"), CreatedAt: at("created_at"),
  }),
};

interface Input extends Omit<SupplierInvoiceInput, "channel"> { correctsId?: string | null }
interface Invoice { id: string; version: number; number: string; kind: string; status: string; supplier_id: string; created_by: string | null; net_total: string; tax_total: string }
async function lockInvoice(c: Client, invoiceId: string, ifMatch: string | undefined): Promise<Invoice> {
  const { rows } = await c.query("SELECT id, version, number, kind, status, supplier_id, created_by, net_total::text, tax_total::text FROM supplier_invoice WHERE id = $1 FOR UPDATE", [invoiceId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, rows[0].version);
  return rows[0];
}

/** Drei-Wege-Abgleich: Bestellung, Wareneingang abzüglich Rücksendungen, andere nicht verworfene Rechnungen */
async function match(c: Client, invoice: Pick<Invoice, "id" | "kind" | "supplier_id" | "net_total" | "tax_total">) {
  const settings = (await c.query("SELECT price_tolerance_percent::text AS percent, price_tolerance_amount::text AS amount FROM supply_settings")).rows[0];
  const rows = (await c.query(
    `SELECT x.id, x.position, x.category, x.product_id AS "productId", x.cost_center_id AS "costCenterId", k.name AS "costCenter", x.name, x.description, x.quantity::text, x.unit, x.unit_price::text AS "unitPrice", x.net_amount::text AS "netAmount", x.tax_rate::text AS "taxRate",
            x.service_from::text AS "serviceFrom", x.service_to::text AS "serviceTo", x.order_item_id AS "orderItemId", i.order_id AS "orderId", o.number AS "orderNumber", i.position AS "orderPosition", o.supplier_id, i.quantity::text AS ordered, i.unit_price::text AS price,
            i.discount_percent::text AS discount, (g.received - g.returned)::text AS received, coalesce(p.stocked, false) AS stocked,
            (SELECT coalesce(sum(y.quantity), 0)::text FROM supplier_invoice_item y JOIN supplier_invoice v ON v.id = y.invoice_id WHERE y.order_item_id = i.id AND v.id <> x.invoice_id AND v.kind = 'invoice' AND v.status NOT IN ('rejected', 'cancelled')) AS invoiced,
            (SELECT coalesce(sum(y.quantity), 0)::text FROM supplier_invoice_item y JOIN supplier_invoice v ON v.id = y.invoice_id WHERE y.order_item_id = i.id AND v.id <> x.invoice_id AND v.kind = 'credit_note' AND v.status NOT IN ('rejected', 'cancelled')) AS credited
     FROM supplier_invoice_item x LEFT JOIN purchase_order_item i ON i.id = x.order_item_id LEFT JOIN purchase_order o ON o.id = i.order_id LEFT JOIN purchase_order_item_progress g ON g.id = i.id LEFT JOIN product p ON p.id = i.product_id LEFT JOIN cost_center k ON k.id = x.cost_center_id
     WHERE x.invoice_id = $1 ORDER BY x.position`, [invoice.id])).rows;
  const taxes = new Map<string, string>();
  const items = rows.map(({ supplier_id: supplierId, price, discount, stocked: _stocked, ...x }, index) => {
    // Teilen sich mehrere Zeilen eine Bestellposition, zählen die vorangehenden mit
    const earlier = rows.slice(0, index).filter((r) => r.orderItemId && r.orderItemId === x.orderItemId).reduce((sum, r) => add(sum, r.quantity), "0");
    taxes.set(x.taxRate, add(taxes.get(x.taxRate) ?? "0", x.netAmount));
    const credit = invoice.kind === "credit_note", expectedPrice = price ? netUnitPrice(price, discount) : null;
    return { ...x, expectedPrice, deviations: matchLine({
      credit, category: x.category, quantity: x.quantity, netAmount: x.netAmount, costCenter: Boolean(x.costCenterId),
      order: x.orderItemId ? { sameSupplier: supplierId === invoice.supplier_id, unitPrice: expectedPrice!, received: x.received, invoiced: credit ? x.invoiced : add(x.invoiced, earlier), credited: credit ? add(x.credited, earlier) : x.credited } : null,
    }, settings) };
  });
  const head: Deviation[] = [];
  if (compare(items.reduce((sum, i) => add(sum, i.netAmount), "0"), invoice.net_total) !== 0) head.push("NET_TOTAL");
  // Rundung je Position beim Lieferanten kann vom Steuerbetrag je Satz um wenige Cent abweichen
  const tax = [...taxes].reduce((sum, [rate, net]) => add(sum, percentOf(net, rate)), "0");
  if (compare(subtract(tax, invoice.tax_total).replace("-", ""), multiply(["0.01", String(items.length + 1)])) > 0) head.push("TAX_TOTAL");
  return { items, deviations: head };
}
const allDeviations = (m: Awaited<ReturnType<typeof match>>) => [...m.deviations.map((code) => ({ code, position: null as number | null })), ...m.items.flatMap((i) => (i.deviations as Deviation[]).map((code) => ({ code, position: i.position as number | null })))];

function checkInput(b: Input) {
  if (!b.supplierNumber.trim()) throw invalid("supplierNumber", "REQUIRED");
  if (compare(add(b.netTotal, b.taxTotal), b.grossTotal) !== 0) throw invalid("grossTotal");
  if (b.dueOn && b.dueOn < b.invoiceDate) throw invalid("dueOn");
  for (const [i, x] of b.items.entries()) {
    if (!isQuantity(x.quantity)) throw invalid(`items/${i}/quantity`);
    if (!x.name.trim()) throw invalid(`items/${i}/name`, "REQUIRED");
    if (x.category === "goods" && x.serviceFrom) throw invalid(`items/${i}/serviceFrom`);
  }
}
export async function afterWrite(c: Client, p: Principal, invoiceId: string, correctsId: string | null | undefined) {
  if (correctsId) {
    const done = await c.query("UPDATE supplier_invoice v SET corrects_id = o.id FROM supplier_invoice o WHERE v.id = $1 AND o.id = $2 AND o.supplier_id = v.supplier_id AND o.kind = 'invoice' AND v.kind = 'credit_note'", [invoiceId, correctsId]);
    if (!done.rowCount) throw invalid("correctsId", "REFERENCE_INVALID");
    await linkDocuments(c, p, { type: "supplier_invoice", id: correctsId }, { type: "supplier_invoice", id: invoiceId });
  }
  for (const { order_id } of (await c.query("SELECT DISTINCT i.order_id FROM supplier_invoice_item x JOIN purchase_order_item i ON i.id = x.order_item_id WHERE x.invoice_id = $1", [invoiceId])).rows)
    await linkDocuments(c, p, { type: "purchase_order", id: order_id }, { type: "supplier_invoice", id: invoiceId });
}

/** Bestellpositionen eines Lieferanten, die noch zu berechnen sind, samt ihren Artikelnummern */
export const openOrderLines = async (c: Client, supplierId: string) => (await c.query(
  `SELECT i.id, o.number AS "orderNumber", i.supplier_number AS "supplierNumber", coalesce(p.number, '') AS "productNumber", coalesce(nullif(i.manufacturer_number, ''), p.manufacturer_number, '') AS "manufacturerNumber", coalesce(p.gtin, '') AS gtin, i.name,
     i.product_id AS "productId", i.cost_center_id AS "costCenterId", coalesce(p.stocked, false) AS stocked
   FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id LEFT JOIN product p ON p.id = i.product_id JOIN purchase_order_item_progress g ON g.id = i.id CROSS JOIN LATERAL (
     SELECT coalesce(sum(CASE v.kind WHEN 'invoice' THEN y.quantity ELSE -y.quantity END), 0) AS invoiced FROM supplier_invoice_item y JOIN supplier_invoice v ON v.id = y.invoice_id WHERE y.order_item_id = i.id AND v.status NOT IN ('rejected', 'cancelled')) x
   WHERE o.supplier_id = $1 AND o.status IN ('ordered', 'completed') AND (g.received - g.returned > x.invoiced OR g.open > 0) ORDER BY o.number, i.position LIMIT 2000`, [supplierId])).rows as (OrderCandidate & { productId: string | null; costCenterId: string | null; stocked: boolean })[];

/** Virenprüfung der Originaldatei, sofern ein Scanner eingerichtet ist */
export async function scanInvoiceFile(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const file = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM supplier_invoice_file WHERE id = $1 AND scan_status = 'pending'", [id]))).rows[0];
  if (!file || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(file.storage).get(file.storage_key));
  await db.asPrincipal(system, (c) => c.query("UPDATE supplier_invoice_file SET scan_status = $2, scan_detail = $3 WHERE id = $1", [id, result.clean ? "clean" : "infected", result.detail]));
}

const signedPrice = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,4})?$" } as const;
const bodySchema = {
  type: "object", additionalProperties: false, required: ["supplierId", "supplierNumber", "invoiceDate", "receivedOn", "netTotal", "taxTotal", "grossTotal", "items"], properties: {
    kind: { type: "string", enum: ["invoice", "credit_note"] }, supplierId: uuid, supplierNumber: { type: "string", maxLength: 100 }, invoiceDate: daySchema, receivedOn: daySchema, dueOn: nullableDay, serviceFrom: nullableDay, serviceTo: nullableDay, netTotal: amountSchema, taxTotal: amountSchema,
    grossTotal: amountSchema, correctsId: nullableUuid, items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["name", "quantity", "unitPrice", "netAmount", "taxRate"], properties: {
      name: { type: "string", maxLength: 200 }, description: noteSchema, category: { type: "string", enum: ["goods", "service", "freight"] }, orderItemId: nullableUuid, productId: nullableUuid, costCenterId: nullableUuid, quantity: quantitySchema, unit: { type: "string", maxLength: 20 }, unitPrice: signedPrice,
      netAmount: amountSchema, taxRate: percentSchema, serviceFrom: nullableDay, serviceTo: nullableDay } } } },
} as const;

export async function supplierInvoicesPlugin(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" }, approve = { permission: "purchase.approve" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["supplier-invoices"], summary, ...more });
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

  app.get("/api/v1/purchase/billable-items", {
    config: read, schema: meta("Bestellpositionen eines Lieferanten mit noch nicht berechneter Menge", { querystring: { type: "object", additionalProperties: false, required: ["supplierId"], properties: { supplierId: uuid } } }),
  }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT i.id, o.number AS "orderNumber", i.position, i.product_id AS "productId", i.name, i.unit, i.unit_price::text AS "unitPrice", i.discount_percent::text AS "discountPercent", i.tax_class AS "taxClass", coalesce(p.stocked, false) AS stocked, i.cost_center_id AS "costCenterId", (g.received - g.returned)::text AS received, x.invoiced::text,
              greatest(g.received - g.returned - x.invoiced, 0)::text AS open
       FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id JOIN purchase_order_item_progress g ON g.id = i.id LEFT JOIN product p ON p.id = i.product_id CROSS JOIN LATERAL (
         SELECT coalesce(sum(CASE v.kind WHEN 'invoice' THEN y.quantity ELSE -y.quantity END), 0) AS invoiced FROM supplier_invoice_item y JOIN supplier_invoice v ON v.id = y.invoice_id WHERE y.order_item_id = i.id AND v.status NOT IN ('rejected', 'cancelled')) x
       WHERE o.supplier_id = $1 AND o.status IN ('ordered', 'completed') AND (g.received - g.returned > x.invoiced OR g.open > 0) ORDER BY o.number, i.position LIMIT 500`, [(req.query as { supplierId: string }).supplierId]));
    return { value: rows.map((r) => ({ ...r, netPrice: netUnitPrice(r.unitPrice, r.discountPercent) })) };
  });
  app.post("/api/v1/supplier-invoices", { config: write, schema: meta("Eingangsrechnung oder Gutschrift erfassen", { body: bodySchema }) }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as unknown as Input;
    checkInput(b);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const created = await createSupplierInvoice(c, p, { ...b, channel: "manual" });
      await afterWrite(c, p, created.id, b.correctsId);
      return created;
    }));
  });
  app.put("/api/v1/supplier-invoices/:id", { config: write, schema: meta("Erfasste Rechnung vor der Entscheidung ändern; verlangt If-Match", { params: idParams, body: bodySchema }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as unknown as Input;
    checkInput(b);
    return db.asPrincipal(p, async (c) => {
      const v = await lockInvoice(c, idOf(req), req.headers["if-match"]);
      if (!["received", "review"].includes(v.status)) throw new AppError(409, "DOCUMENT_FINAL");
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [b.supplierId])).rowCount) throw invalid("supplierId", "REFERENCE_INVALID");
      // Neue Positionen haben neue Beträge; ein Entwurf der Kostenaufteilung verlöre seinen Bezug
      if ((await invoiceCosts(c, v.id)).some((i) => i.drafts.length)) throw new AppError(409, "ALLOCATION_DRAFT");
      // Kontierung der Buchhaltung behalten, wo die Position dieselbe blieb
      const accounts = (await c.query("SELECT i.position, i.name, x.account_id FROM supplier_invoice_account x JOIN supplier_invoice_item i ON i.id = x.invoice_item_id WHERE i.invoice_id = $1", [v.id])).rows;
      await c.query("DELETE FROM supplier_invoice_item WHERE invoice_id = $1", [v.id]);
      await c.query(
        `UPDATE supplier_invoice SET kind = $2, supplier_id = $3, supplier_number = $4, invoice_date = $5, received_on = $6, due_on = $7, service_from = $8, service_to = $9, net_total = $10, tax_total = $11, gross_total = $12, corrects_id = NULL, recipient_tax = CASE WHEN $11::numeric = 0 THEN recipient_tax ELSE '' END WHERE id = $1`,
        [v.id, b.kind ?? "invoice", b.supplierId, b.supplierNumber.trim(), b.invoiceDate, b.receivedOn, b.dueOn ?? null, b.serviceFrom ?? null, b.serviceTo ?? null, b.netTotal, b.taxTotal, b.grossTotal]);
      for (const [index, x] of b.items.entries()) await c.query(
        `INSERT INTO supplier_invoice_item (tenant_id, invoice_id, position, product_id, cost_center_id, name, description, quantity, unit, unit_price, net_amount, tax_rate, service_from, service_to, category, order_item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [p.tenantId, v.id, index + 1, x.productId ?? null, x.costCenterId ?? null, x.name, x.description ?? "", x.quantity, x.unit ?? "Stück", x.unitPrice, x.netAmount, x.taxRate, x.serviceFrom ?? null, x.serviceTo ?? null, x.category ?? "service", x.orderItemId ?? null]);
      for (const a of accounts) await c.query("INSERT INTO supplier_invoice_account (tenant_id, invoice_item_id, account_id) SELECT $1, id, $5 FROM supplier_invoice_item WHERE invoice_id = $2 AND position = $3 AND name = $4", [p.tenantId, v.id, a.position, a.name, a.account_id]);
      await afterWrite(c, p, v.id, b.correctsId);
      return (await c.query("SELECT version FROM supplier_invoice WHERE id = $1", [v.id])).rows[0];
    });
  });
  app.get("/api/v1/supplier-invoices/:id", { config: read, schema: meta("Eingangsrechnung mit Abgleich gegen Bestellung und Wareneingang", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const v = (await c.query(
      `SELECT v.*, v.net_total::text AS net_total, v.tax_total::text AS tax_total, v.gross_total::text AS gross_total, v.invoice_date::text AS "invoiceDate", v.received_on::text AS "receivedOn", v.due_on::text AS "dueOn", v.service_from::text AS "serviceFrom", v.service_to::text AS "serviceTo",
              b.name AS supplier, o.number AS corrects FROM supplier_invoice v JOIN business_partner b ON b.id = v.supplier_id LEFT JOIN supplier_invoice o ON o.id = v.corrects_id WHERE v.id = $1`, [idOf(req)])).rows[0];
    if (!v) throw new AppError(404, "NOT_FOUND");
    const m = await match(c, v), decided = ["approved", "rejected", "cancelled"].includes(v.status);
    return {
      id: v.id, number: v.number, version: v.version, kind: v.kind, status: v.status, statusNote: v.status_note, channel: v.channel, supplierId: v.supplier_id, supplierName: v.supplier, supplierNumber: v.supplier_number, invoiceDate: v.invoiceDate, receivedOn: v.receivedOn, dueOn: v.dueOn,
      serviceFrom: v.serviceFrom, serviceTo: v.serviceTo, currency: v.currency, netTotal: v.net_total, taxTotal: v.tax_total, grossTotal: v.gross_total, recipientTax: v.recipient_tax, correctsId: v.corrects_id, correctsNumber: v.corrects, createdBy: v.created_by_name, createdAt: v.created_at,
      approvedBy: v.approved_by_name, approvedAt: v.approved_at, approvalKind: v.approval_kind, items: m.items,
      // Was noch zu zahlen ist; vor der Freigabe gibt es keinen offenen Posten
      openAmount: requirePrincipal(req).permissions.has("finance.read") ? (await c.query("SELECT open_amount::text AS open FROM open_item WHERE supplier_invoice_id = $1 AND kind = 'document'", [v.id])).rows[0]?.open ?? null : null,
      costs: ["rejected", "cancelled"].includes(v.status) ? [] : await invoiceCosts(c, v.id),
      // Nach der Entscheidung gilt der Stand, der ihr zugrunde lag
      deviations: decided ? v.deviations : allDeviations(m),
      files: (await c.query(`SELECT id, file_name AS "fileName", mime_type AS "mimeType", size_bytes::int AS size, sha256, scan_status AS "scanStatus", created_by_name AS "createdBy", created_at AS "createdAt" FROM supplier_invoice_file WHERE invoice_id = $1 ORDER BY created_at`, [v.id])).rows,
      corrections: (await c.query("SELECT id, number, status FROM supplier_invoice WHERE corrects_id = $1 ORDER BY number", [v.id])).rows, maxBytes: storage.maxBytes,
    };
  }));

  const decide = (path: string, config: { permission: string }, summary: string, required: boolean, run: (c: Client, p: Principal, v: Invoice, note: string) => Promise<void>) =>
    app.post(`/api/v1/supplier-invoices/:id/${path}`, {
      config, schema: meta(`${summary}; verlangt If-Match`, { params: idParams, body: { type: "object", additionalProperties: false, ...(required ? { required: ["note"] } : {}), properties: { note: noteSchema } } }),
    }, async (req) => {
      const p = requirePrincipal(req), note = ((req.body as { note?: string } | null)?.note ?? "").trim();
      if (required && !note) throw invalid("note", "REASON_REQUIRED");
      return db.asPrincipal(p, async (c) => {
        const v = await lockInvoice(c, idOf(req), req.headers["if-match"]);
        if (!["received", "review"].includes(v.status)) throw new AppError(409, "DOCUMENT_FINAL");
        await run(c, p, v, note);
        return (await c.query("SELECT status, version FROM supplier_invoice WHERE id = $1", [v.id])).rows[0];
      });
    });
  decide("review", write, "In Klärung geben", true, async (c, _p, v, note) => { await c.query("UPDATE supplier_invoice SET status = 'review', status_note = $2 WHERE id = $1", [v.id, note]); });
  decide("reject", approve, "Rechnung zurückweisen", true, async (c, p, v, note) => {
    await c.query("UPDATE supplier_invoice SET status = 'rejected', status_note = $2, approved_by_name = $3, approved_at = now(), deviations = $4 WHERE id = $1", [v.id, note, await actorName(c, p), JSON.stringify(allDeviations(await match(c, v)))]);
    await dropDrafts(c, v.id);
  });
  decide("cancel", write, "Fehlerfassung verwerfen", true, async (c, _p, v, note) => { await c.query("UPDATE supplier_invoice SET status = 'cancelled', status_note = $2 WHERE id = $1", [v.id, note]); await dropDrafts(c, v.id); });
  // Übergabepunkt an die Finanzbuchhaltung: der Status "approved" macht die Rechnung zahlbar. Dieses Modul löst keine Zahlung aus.
  decide("approve", approve, "Rechnung sachlich und rechnerisch freigeben; Abweichungen verlangen eine Begründung", false, async (c, p, v, note) => {
    // Rechnungen derselben Bestellung nacheinander prüfen, sonst sähe jede nur sich selbst
    await c.query("SELECT 1 FROM purchase_order WHERE id IN (SELECT i.order_id FROM supplier_invoice_item x JOIN purchase_order_item i ON i.id = x.order_item_id WHERE x.invoice_id = $1) ORDER BY id FOR UPDATE", [v.id]);
    const found = allDeviations(await match(c, v));
    if (found.some((d) => d.code === "NET_TOTAL")) throw new AppError(422, "VALIDATION", { issues: [{ field: "netTotal", code: "INVALID_VALUE" }] });
    if (found.length && !note) throw new AppError(422, "DEVIATION_REASON");
    const own = v.created_by === p.userId;
    await c.query("UPDATE supplier_invoice SET status = 'approved', status_note = $2, approved_by_name = $3, approved_at = now(), approval_kind = $4, deviations = $5 WHERE id = $1", [v.id, note, await actorName(c, p), own ? "self" : "other", JSON.stringify(found)]);
    if (own) await audit(c, p.tenantId, p.userId, "self_approval", "supplier_invoice", v.id, { number: v.number, deviations: found.length });
  });

  // ── Originaldatei ──
  app.post("/api/v1/supplier-invoices/:id/files", {
    bodyLimit: Number.MAX_SAFE_INTEGER, config: { ...write, rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: meta("Originaldatei hinterlegen (application/octet-stream, Größe über Content-Length)", { params: idParams, querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 500 } } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), size = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    await db.asPrincipal(p, async (c) => { if (!(await c.query("SELECT 1 FROM supplier_invoice WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND"); });
    const file = await storeFile(stores, storage, p.tenantId, (req.query as { fileName: string }).fileName, req.body as Readable, size);
    try {
      return await reply.code(201).send(await db.asPrincipal(p, async (c) => {
        const { rows } = await c.query(
          `INSERT INTO supplier_invoice_file (tenant_id, invoice_id, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, invoice_id, sha256) DO NOTHING RETURNING id`,
          [p.tenantId, idOf(req), file.fileName, file.mimeType, file.size, file.sha256, file.storage, file.key, storage.clamd ? "pending" : "unscanned"]);
        if (!rows[0]) throw new AppError(409, "FILE_DUPLICATE");
        if (storage.clamd) await enqueue(c, p.tenantId, "supplier_file.scan", `supplier_file.scan:${rows[0].id}`, null, { id: rows[0].id });
        // Dieselbe Datei an einer anderen Rechnung deutet auf eine doppelte Erfassung hin
        const twin = (await c.query("SELECT v.id, v.number FROM supplier_invoice_file f JOIN supplier_invoice v ON v.id = f.invoice_id WHERE f.sha256 = $1 AND f.invoice_id <> $2 LIMIT 1", [file.sha256, idOf(req)])).rows[0];
        return { id: rows[0].id, duplicateOf: twin ?? null };
      }));
    } catch (e) {
      await stores.at(file.storage).remove(file.key).catch(() => {});
      throw e;
    }
  });
  app.get("/api/v1/supplier-invoice-files/:id/content", { config: read, schema: meta("Originaldatei herunterladen", { params: idParams }) }, async (req, reply) => {
    const file = (await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT file_name, mime_type, size_bytes, storage, storage_key, scan_status FROM supplier_invoice_file WHERE id = $1", [idOf(req)]))).rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    if (file.scan_status === "infected") throw new AppError(403, "FILE_INFECTED");
    if (file.scan_status === "pending") throw new AppError(409, "FILE_PENDING");
    let content: Readable;
    try { content = await stores.at(file.storage).get(file.storage_key); }
    catch (e) { req.log.error({ err: e }, "Datei nicht lesbar"); throw new AppError(503, "STORAGE_UNAVAILABLE"); }
    const ascii = file.file_name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]|["\\%]/g, "_");
    const encoded = encodeURIComponent(file.file_name).replace(/['()*]/g, (ch: string) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    return reply.header("content-type", file.mime_type).header("content-length", file.size_bytes).header("content-disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`)
      .header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox").header("cache-control", "private, no-store").send(content);
  });
}
