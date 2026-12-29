import type { FastifyInstance } from "fastify";
import { add, compare, isPrice, isQuantity, lineAmount } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { type DocumentRef, linkDocuments } from "../erp.ts";
import { flag, nextNumber } from "../fields.ts";
import { UNPRICED } from "../form.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, at, day, int, invalid, listSet, loadProduct, noteSchema, nullableDay, nullableUuid, once, priceSchema, quantitySchema, str, today } from "./core.ts";
import { confirmSchema, mailText, mailToSupplier, supplierAddress, supplyMails } from "./mail.ts";
import { loadReplies, markRead } from "./replies.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, storedPaper, storePaper, type PaperContent } from "./pdf.ts";
import { createPurchaseOrder, IN_INQUIRY, purchaseNeeds } from "./purchasing.ts";

export const inquiryModel: Model = {
  SupplierInquiries: listSet("SupplierInquiries", "SupplierInquiry", "supplier_inquiry_list", "purchase.read", ["Number", "SupplierNames", "Reference"], "CreatedAt desc", {
    Number: str("number", 20), Status: str("status", 20), DueOn: day("due_on"), NeededOn: day("needed_on"), Items: int("items"), Suppliers: int("suppliers"), SupplierNames: str("supplier_names"), Quotes: int("quotes"),
    Overdue: flag("overdue"), Reference: str("reference"), NewReplies: int("new_replies"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

interface Inquiry { id: string; number: string; status: string; version: number; needed_on: string | null }
interface ItemInput { id?: string; productId?: string | null; name?: string; description?: string; manufacturerNumber?: string; quantity: string; unit?: string }
interface Head { dueOn?: string | null; neededOn?: string | null; note?: string }
interface NewInquiry extends Head {
  supplierIds: string[]; items?: ItemInput[]; requestIds?: string[];
  /** Kundenauftrag oder Reparatur: Fehlendes wird übernommen */
  source?: { kind: "order" | "repair"; id: string };
}

async function lockInquiry(c: Client, id: string, ifMatch: string | undefined, ...states: string[]): Promise<Inquiry> {
  const { rows } = await c.query("SELECT id, number, status, version, needed_on::text FROM supplier_inquiry WHERE id = $1 FOR UPDATE", [id]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, rows[0].version);
  if (!states.includes(rows[0].status)) throw new AppError(409, ["ordered", "cancelled"].includes(rows[0].status) ? "DOCUMENT_FINAL" : "STATE_INVALID");
  return rows[0];
}
/** Änderungen an Teilen erhöhen die Fassung der Anfrage, damit offene Ansichten den neuen Stand bemerken. */
const touch = async (c: Client, id: string) => (await c.query("UPDATE supplier_inquiry SET updated_at = now() WHERE id = $1 RETURNING version", [id])).rows[0] as { version: number };

async function invite(c: Client, p: Principal, inquiryId: string, supplierIds: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, supplierId] of supplierIds.entries()) {
    if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [supplierId])).rowCount) throw invalid(`supplierIds/${index}`, "REFERENCE_INVALID");
    const { rows } = await c.query("INSERT INTO supplier_inquiry_supplier (tenant_id, inquiry_id, supplier_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [p.tenantId, inquiryId, supplierId]);
    if (rows[0]) ids.push(rows[0].id);
  }
  return ids;
}
async function insertItem(c: Client, p: Principal, inquiryId: string, position: number, x: ItemInput & { salesItemId?: string | null }, target: string): Promise<string> {
  if (!isQuantity(x.quantity)) throw invalid(`${target}/quantity`);
  const product = x.productId ? await loadProduct(c, x.productId) : null, name = x.name?.trim() || product?.name;
  if (!name) throw invalid(`${target}/name`, "REQUIRED");
  return (await c.query("INSERT INTO supplier_inquiry_item (tenant_id, inquiry_id, position, product_id, name, description, quantity, unit, sales_item_id, manufacturer_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
    [p.tenantId, inquiryId, position, product?.id ?? null, name.slice(0, 200), x.description?.trim() || product?.purchase_text || "", x.quantity, x.unit?.trim() || product?.unit || "Stück", x.salesItemId ?? null, (x.manufacturerNumber ?? product?.manufacturer_number ?? "").trim()])).rows[0].id;
}
/** Bedarfe als Positionen; gleiche Artikel ohne Kundenauftrag werden zusammengefasst. */
async function takeRequests(c: Client, p: Principal, inquiryId: string, requestIds: string[], start: number) {
  const requests = (await c.query(`SELECT q.id, q.product_id, q.name, q.unit, q.quantity::text, q.sales_item_id, q.repair_order_id, q.service_order_id, s.document_id, ${IN_INQUIRY} AS asked
    FROM purchase_request q LEFT JOIN sales_item s ON s.id = q.sales_item_id WHERE q.id = ANY($1::uuid[]) AND q.status = 'open' ORDER BY array_position($1::uuid[], q.id) FOR UPDATE OF q`, [requestIds])).rows;
  if (requests.length !== new Set(requestIds).size) throw new AppError(409, "STATE_INVALID");
  if (requests.some((r) => r.asked)) throw new AppError(409, "REQUEST_IN_INQUIRY");
  const groups: { item: ItemInput & { salesItemId: string | null }; ids: string[] }[] = [];
  for (const r of requests) {
    const same = r.product_id ? groups.find((g) => g.item.productId === r.product_id && g.item.salesItemId === r.sales_item_id) : undefined;
    if (same) { same.item.quantity = add(same.item.quantity, r.quantity); same.ids.push(r.id); }
    else groups.push({ item: { productId: r.product_id, name: r.name, unit: r.unit, quantity: r.quantity, salesItemId: r.sales_item_id }, ids: [r.id] });
  }
  for (const [index, g] of groups.entries()) {
    const id = await insertItem(c, p, inquiryId, start + index, g.item, `requestIds/${index}`);
    await c.query("UPDATE purchase_request SET inquiry_item_id = $2 WHERE id = ANY($1::uuid[])", [g.ids, id]);
  }
  const sources = new Map<string, DocumentRef>();
  for (const r of requests) {
    const source: DocumentRef | null = r.document_id ? { type: "order", id: r.document_id } : r.repair_order_id ? { type: "repair", id: r.repair_order_id } : r.service_order_id ? { type: "service_order", id: r.service_order_id } : null;
    if (source) sources.set(source.id, source);
  }
  for (const source of sources.values()) await linkDocuments(c, p, source, { type: "supplier_inquiry", id: inquiryId });
}
export async function createInquiry(c: Client, p: Principal, b: NewInquiry): Promise<{ id: string; number: string }> {
  const requestIds = [...(b.requestIds ?? [])];
  if (b.source) {
    if (b.source.kind === "order") await c.query("SELECT 1 FROM sales_document WHERE id = $1 FOR UPDATE", [b.source.id]);
    for (const need of await purchaseNeeds(c, b.source.kind, b.source.id)) {
      requestIds.push(...need.requestIds);
      // Was noch niemand gemeldet hat, wird jetzt Bedarf: So ist es angefordert und wird nicht ein zweites Mal bestellt
      if (compare(need.uncovered, "0") > 0) requestIds.push((await c.query("INSERT INTO purchase_request (tenant_id, product_id, name, quantity, unit, source, sales_item_id) VALUES ($1,$2,$3,$4,$5,'sales_order',$6) RETURNING id", [p.tenantId, need.productId, need.name, need.uncovered, need.unit, need.salesItemId])).rows[0].id);
    }
    if (!requestIds.length) throw new AppError(409, "NOTHING_TO_ORDER");
  }
  const number = await nextNumber(c, "supplier_inquiry");
  const id = (await c.query("INSERT INTO supplier_inquiry (tenant_id, number, due_on, needed_on, note) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, number, b.dueOn ?? null, b.neededOn ?? null, b.note?.trim() ?? ""])).rows[0].id as string;
  await invite(c, p, id, b.supplierIds);
  for (const [index, x] of (b.items ?? []).entries()) await insertItem(c, p, id, index + 1, x, `items/${index}`);
  if (requestIds.length) await takeRequests(c, p, id, requestIds, (b.items?.length ?? 0) + 1);
  return { id, number };
}

/** Anfrage an einen Lieferanten: weder andere Lieferanten noch der Kunde werden genannt. */
async function paper(c: Client, p: Principal, invitationId: string, draft: boolean): Promise<PaperContent> {
  const q = (await c.query(
    `SELECT q.id, q.number, q.note, q.due_on::text AS due, q.needed_on::text AS needed, q.created_by_name, k.supplier_id, b.name AS supplier, b.name_addition, b.supplier_number, s.street, s.postal_code, s.city
     FROM supplier_inquiry_supplier k JOIN supplier_inquiry q ON q.id = k.inquiry_id JOIN business_partner b ON b.id = k.supplier_id
     LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id ORDER BY s.is_primary DESC, s.created_at LIMIT 1) s ON true WHERE k.id = $1`, [invitationId])).rows[0];
  const items = (await c.query(
    `SELECT i.position, i.name, i.description, i.quantity::text, i.unit, p.number AS own, coalesce(nullif(i.manufacturer_number, ''), p.manufacturer_number) AS maker, o.supplier_number AS theirs FROM supplier_inquiry_item i LEFT JOIN product p ON p.id = i.product_id
     LEFT JOIN product_supplier o ON o.product_id = i.product_id AND o.supplier_id = $2 WHERE i.inquiry_id = $1 ORDER BY i.position`, [q.id, q.supplier_id])).rows;
  return {
    kind: "supplier_inquiry", title: "Anfrage", number: q.number, draft, createdAt: new Date(), createdBy: draft ? "" : await actorName(c, p), tenant: await paperTenant(c, p),
    recipient: [q.supplier, q.name_addition, q.street, `${q.postal_code ?? ""} ${q.city ?? ""}`.trim()].filter(Boolean).join("\n"),
    facts: [["Datum", germanDay(await today(c))], ["Angebot bis", germanDay(q.due)], ["Liefertermin", germanDay(q.needed)], ["Lieferanten-Nummer", q.supplier_number ?? ""], ["Bearbeiter", q.created_by_name]],
    intro: q.note || "Bitte bieten Sie uns die folgenden Artikel an.",
    columns: UNPRICED,
    rows: items.map((i) => [String(i.position), i.theirs || i.own || "", [i.name, i.maker && `Herstellerteilenummer: ${i.maker}`, i.theirs && i.own && `Unsere Nummer: ${i.own}`, i.description].filter(Boolean).join("\n"), `${germanNumber(i.quantity)} ${i.unit}`]),
    totals: [], closing: [`Bitte nennen Sie je Position den Nettopreis nach Rabatt und den Liefertermin, dazu Versandkosten und die Gültigkeit Ihres Angebots. Geben Sie dabei die Nummer ${q.number} an.`, "Diese Anfrage ist keine Bestellung."],
  };
}

/** Hält die Anfrage als gestellt fest und schreibt je Lieferant sein PDF fest. */
export async function sendInquiry(c: Client, p: Principal, inquiryId: string): Promise<{ status: string; version: number }> {
  const invited = (await c.query("SELECT id FROM supplier_inquiry_supplier WHERE inquiry_id = $1", [inquiryId])).rows;
  if (!invited.length || !(await c.query("SELECT 1 FROM supplier_inquiry_item WHERE inquiry_id = $1 LIMIT 1", [inquiryId])).rowCount) throw new AppError(409, "INQUIRY_INCOMPLETE");
  for (const { id } of invited) await storePaper(c, p, "supplier_inquiry", id, 1, await paper(c, p, id, false));
  return (await c.query("UPDATE supplier_inquiry SET status = 'open', sent_at = now() WHERE id = $1 RETURNING status, version", [inquiryId])).rows[0];
}
interface Quote { declined?: boolean; quoteNumber?: string; validUntil?: string | null; shippingCost?: string; note?: string; prices?: { itemId: string; unitPrice: string; availableOn?: string | null }[] }
/** Ersetzt das Angebot eines Lieferanten; eine Absage hat keine Preise. */
export async function writeQuote(c: Client, p: Principal, inquiryId: string, invitation: string, b: Quote): Promise<void> {
  const prices = b.declined ? [] : b.prices ?? [];
  if (!b.declined && !prices.length) throw invalid("prices", "REQUIRED");
  if (new Set(prices.map((x) => x.itemId)).size !== prices.length) throw invalid("prices", "DUPLICATE");
  const done = await c.query("UPDATE supplier_inquiry_supplier SET status = $3, quote_number = $4, valid_until = $5, shipping_cost = $6, note = $7 WHERE inquiry_id = $1 AND id = $2",
    [inquiryId, invitation, b.declined ? "declined" : "quoted", b.declined ? "" : b.quoteNumber?.trim() ?? "", b.declined ? null : b.validUntil ?? null, b.declined ? "0" : b.shippingCost ?? "0", b.note?.trim() ?? ""]);
  if (!done.rowCount) throw new AppError(404, "NOT_FOUND");
  const quantities = new Map((await c.query("SELECT id, quantity::text FROM supplier_inquiry_item WHERE inquiry_id = $1", [inquiryId])).rows.map((r) => [r.id as string, r.quantity as string]));
  await c.query("DELETE FROM supplier_inquiry_price WHERE invitation_id = $1", [invitation]);
  for (const [index, x] of prices.entries()) {
    const quantity = quantities.get(x.itemId);
    if (!quantity) throw invalid(`prices/${index}/itemId`, "REFERENCE_INVALID");
    if (!isPrice(x.unitPrice)) throw invalid(`prices/${index}/unitPrice`);
    await c.query("INSERT INTO supplier_inquiry_price (tenant_id, inquiry_id, invitation_id, item_id, unit_price, net_amount, available_on) VALUES ($1,$2,$3,$4,$5,$6,$7)", [p.tenantId, inquiryId, invitation, x.itemId, x.unitPrice, lineAmount(quantity, x.unitPrice), x.availableOn ?? null]);
  }
}

interface Price { itemId: string; unitPrice: string; net: string; availableOn: string | null; awarded: boolean }
/** Anfrage mit Vergleich: Summe je Lieferant, günstigster Preis je Position, günstigstes vollständiges Angebot */
async function loadInquiry(c: Client, id: string) {
  const q = async (sql: string) => (await c.query(sql, [id])).rows;
  const [head] = await q(
    `SELECT q.id, q.version, q.number, q.status, q.due_on::text AS "dueOn", q.needed_on::text AS "neededOn", h.note, h.award_note AS "awardNote", h.sent_at AS "sentAt", q.overdue, q.quotes, q.reference, q.created_by_name AS "createdBy", q.created_at AS "createdAt"
     FROM supplier_inquiry_list q JOIN supplier_inquiry h ON h.id = q.id WHERE q.id = $1`);
  if (!head) throw new AppError(404, "NOT_FOUND");
  const items = await q(
    `SELECT i.id, i.position, i.product_id AS "productId", p.number AS "productNumber", i.name, i.description, coalesce(nullif(i.manufacturer_number, ''), p.manufacturer_number, '') AS "manufacturerNumber", i.quantity::text, i.unit, i.sales_item_id AS "salesItemId",
            (SELECT coalesce(json_agg(json_build_object('kind', f.kind, 'id', f.document_id, 'number', f.number, 'partner', f.partner_name) ORDER BY f.number), '[]') FROM supplier_inquiry_reference f WHERE f.item_id = i.id) AS "references",
            (SELECT count(*) > 0 AND NOT bool_or(r.status = 'open') FROM purchase_request r WHERE r.inquiry_item_id = i.id) AS settled
     FROM supplier_inquiry_item i LEFT JOIN product p ON p.id = i.product_id WHERE i.inquiry_id = $1 ORDER BY i.position`);
  const prices = await q(`SELECT invitation_id AS invitation, item_id AS "itemId", unit_price::text AS "unitPrice", net_amount::text AS net, available_on::text AS "availableOn", awarded FROM supplier_inquiry_price WHERE inquiry_id = $1`) as (Price & { invitation: string })[];
  const mails = await supplyMails(c, "invitation_id", (await q("SELECT id FROM supplier_inquiry_supplier WHERE inquiry_id = $1")).map((s) => s.id));
  const messages = await loadReplies(c, "invitation_id", (await q("SELECT id FROM supplier_inquiry_supplier WHERE inquiry_id = $1")).map((s) => s.id));
  const suppliers = (await q(
    `SELECT s.id, s.supplier_id AS "supplierId", b.name, ${supplierAddress("s.supplier_id")} AS email, s.status, s.quote_number AS "quoteNumber", s.valid_until::text AS "validUntil", coalesce(s.valid_until < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS expired, s.shipping_cost::text AS "shippingCost", s.note, s.order_id AS "orderId", o.number AS "orderNumber"
     FROM supplier_inquiry_supplier s JOIN business_partner b ON b.id = s.supplier_id LEFT JOIN purchase_order o ON o.id = s.order_id WHERE s.inquiry_id = $1 ORDER BY lower(b.name), s.id`)).map((s) => {
    const own = prices.filter((x) => x.invitation === s.id).map(({ invitation: _, ...x }) => x), goods = add("0.00", ...own.map((x) => x.net));
    return { ...s, mails: mails.filter((m) => m.ref === s.id).map(({ ref: _, ...m }) => m), prices: own, goods, total: add(goods, s.shippingCost), offered: own.length, complete: own.length > 0 && own.length === items.length, best: false };
  });
  const complete = suppliers.filter((s) => s.complete && !s.expired), lowest = complete.reduce<string | null>((min, s) => (min === null || compare(s.total, min) < 0 ? s.total : min), null);
  if (suppliers.filter((s) => s.offered).length > 1) for (const s of complete) s.best = s.total === lowest;
  return {
    ...head, suppliers, ...messages,
    items: items.map((i) => {
      const offers = prices.filter((x) => x.itemId === i.id), min = offers.reduce<string | null>((m, x) => (m === null || compare(x.unitPrice, m) < 0 ? x.unitPrice : m), null);
      return { ...i, cheapest: offers.length > 1 ? offers.filter((x) => compare(x.unitPrice, min!) === 0).map((x) => x.invitation) : [] };
    }),
  };
}

const supplierIds = { type: "array", maxItems: 20, uniqueItems: true, items: uuid } as const;
const itemSchema = { type: "object", additionalProperties: false, required: ["quantity"], properties: { id: uuid, productId: nullableUuid, name: { type: "string", maxLength: 200 }, description: noteSchema, manufacturerNumber: { type: "string", maxLength: 100 }, quantity: quantitySchema, unit: { type: "string", maxLength: 20 } } } as const;
const itemsSchema = { type: "array", maxItems: 200, items: itemSchema } as const;
const headProperties = { dueOn: nullableDay, neededOn: nullableDay, note: noteSchema } as const;
const partParams = { type: "object", required: ["id", "invitationId"], properties: { id: uuid, invitationId: uuid } } as const;

export async function inquiryPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["purchasing"], summary, ...more });
  const body = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties });
  const invitationOf = (req: { params: unknown }) => (req.params as { invitationId: string }).invitationId;
  const path = "/api/v1/purchase/inquiries";

  app.post(path, {
    config: write, schema: meta("Lieferantenanfrage als Entwurf anlegen: frei, aus gemeldetem Bedarf oder für einen Kundenauftrag oder eine Reparatur", { body: body(["supplierIds"], {
      ...headProperties, supplierIds, items: itemsSchema, requestIds: { type: "array", maxItems: 200, items: uuid }, source: { type: "object", additionalProperties: false, required: ["kind", "id"], properties: { kind: { type: "string", enum: ["order", "repair"] }, id: uuid } } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => createInquiry(c, p, req.body as NewInquiry)));
  });
  app.get(`${path}/:id`, { config: read, schema: meta("Anfrage mit Positionen, Lieferanten und Angebotsvergleich", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => loadInquiry(c, idOf(req))));
  app.put(`${path}/:id`, { config: write, schema: meta("Kopf eines Entwurfs ändern; verlangt If-Match", { params: idParams, body: body([], headProperties) }) }, async (req) => {
    const b = req.body as Head;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "draft");
      return (await c.query("UPDATE supplier_inquiry SET due_on = $2, needed_on = $3, note = $4 WHERE id = $1 RETURNING version", [q.id, b.dueOn ?? null, b.neededOn ?? null, b.note?.trim() ?? ""])).rows[0];
    });
  });
  app.put(`${path}/:id/items`, { config: write, schema: meta("Alle Positionen eines Entwurfs in der übergebenen Reihenfolge sichern; verlangt If-Match", { params: idParams, body: body(["items"], { items: itemsSchema }) }) }, async (req) => {
    const p = requirePrincipal(req), { items } = req.body as { items: ItemInput[] };
    return db.asPrincipal(p, async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "draft");
      const known = new Set((await c.query("SELECT id FROM supplier_inquiry_item WHERE inquiry_id = $1", [q.id])).rows.map((r) => r.id as string));
      const kept = items.flatMap((x) => x.id ?? []);
      for (const [index, x] of items.entries()) if (x.id && (!known.has(x.id) || kept.indexOf(x.id) !== kept.lastIndexOf(x.id))) throw invalid(`items/${index}/id`, "REFERENCE_INVALID");
      const gone = [...known].filter((id) => !kept.includes(id));
      await c.query("UPDATE purchase_request SET inquiry_item_id = NULL WHERE inquiry_item_id = ANY($1::uuid[])", [gone]);
      await c.query("DELETE FROM supplier_inquiry_item WHERE id = ANY($1::uuid[])", [gone]);
      for (const [index, x] of items.entries()) {
        if (!x.id) { await insertItem(c, p, q.id, index + 1, x, `items/${index}`); continue; }
        if (!isQuantity(x.quantity)) throw invalid(`items/${index}/quantity`);
        // Der Artikel steht fest: An ihm hängen Bedarf und Auftrag
        await c.query("UPDATE supplier_inquiry_item SET position = $2, quantity = $3, name = coalesce(nullif($4, ''), name), description = coalesce($5, description), unit = coalesce(nullif($6, ''), unit) WHERE id = $1",
          [x.id, index + 1, x.quantity, x.name?.trim() ?? "", x.description?.trim() ?? null, x.unit?.trim() ?? ""]);
      }
      return touch(c, q.id);
    });
  });
  app.post(`${path}/:id/suppliers`, { config: write, schema: meta("Weitere Lieferanten anfragen, auch bei laufender Anfrage; verlangt If-Match", { params: idParams, body: body(["supplierIds"], { supplierIds: { ...supplierIds, minItems: 1 } }) }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "draft", "open");
      const added = await invite(c, p, q.id, (req.body as { supplierIds: string[] }).supplierIds);
      if (q.status === "open") for (const id of added) await storePaper(c, p, "supplier_inquiry", id, 1, await paper(c, p, id, false));
      return touch(c, q.id);
    });
  });
  app.delete(`${path}/:id/suppliers/:invitationId`, { config: write, schema: meta("Lieferanten aus einem Entwurf nehmen; verlangt If-Match", { params: partParams }) }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "draft");
      if (!(await c.query("DELETE FROM supplier_inquiry_supplier WHERE inquiry_id = $1 AND id = $2", [q.id, invitationOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      await touch(c, q.id);
    });
    return reply.code(204).send();
  });
  app.post(`${path}/:id/send`, { config: write, schema: meta("Als angefragt festhalten: Positionen stehen fest, für jeden Lieferanten steht sein PDF fest. Versendet nichts, dafür gibt es …/mail; verlangt If-Match", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "draft");
      return sendInquiry(c, p, q.id);
    });
  });
  app.post(`${path}/:id/mail`, {
    config: write, schema: meta("Anfrage mit PDF per E-Mail, nach dem Verwerfen die Absage dazu ohne Anhang: jeder Lieferant erhält eine eigene Nachricht und erfährt nichts von den anderen. Ob wirklich gesendet wird, bestimmt der Versandmodus des Mandanten; verlangt If-Match", { params: idParams, body: body(["operationId", "recipients"], {
      operationId: uuid, message: mailText, confirmUndeliverable: confirmSchema,
      recipients: { type: "array", minItems: 1, maxItems: 50, items: body(["invitationId", "recipient"], { invitationId: uuid, recipient: { type: "string", maxLength: 254 } }) } }) }),
  }, async (req) => {
    const p = requirePrincipal(req), { recipients, ...b } = req.body as { operationId: string; message?: string; confirmUndeliverable?: boolean; recipients: { invitationId: string; recipient: string }[] };
    return db.asPrincipal(p, async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "open", "cancelled"), cancelled = q.status === "cancelled";
      if (new Set(recipients.map((x) => x.invitationId)).size !== recipients.length) throw invalid("recipients", "DUPLICATE");
      const value: { status: string; recipient: string }[] = [];
      for (const [index, x] of recipients.entries()) {
        const s = (await c.query("SELECT s.id, s.supplier_id, b.name, (h.sent_at AT TIME ZONE 'Europe/Berlin')::date::text AS day FROM supplier_inquiry_supplier s JOIN supplier_inquiry h ON h.id = s.inquiry_id JOIN business_partner b ON b.id = s.supplier_id WHERE s.inquiry_id = $1 AND s.id = $2", [q.id, x.invitationId])).rows[0];
        if (!s) throw invalid(`recipients/${index}/invitationId`, "REFERENCE_INVALID");
        value.push(await mailToSupplier(c, p, config, {
          ...b, template: cancelled ? "supplier_inquiry_cancelled" : "supplier_inquiry_sent", type: "supplier_inquiry", documentId: s.id, supplierId: s.supplier_id, recipient: x.recipient, field: `recipients/${index}/recipient`, name: s.name,
          values: { "document.type": "Anfrage", "document.number": q.number, "document.date": germanDay(s.day) },
        }));
      }
      return { value };
    });
  });
  app.get(`${path}/:id/suppliers/:invitationId/pdf`, { config: read, schema: meta("Anfrage an einen Lieferanten, vorher als Entwurf", { params: partParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM supplier_inquiry_supplier WHERE inquiry_id = $1 AND id = $2", [idOf(req), invitationOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      const stored = await storedPaper(c, "supplier_inquiry", invitationOf(req));
      if (stored) return stored;
      const content = await paper(c, p, invitationOf(req), true);
      return { number: `${content.number}-Entwurf`, file: await renderPaper(content) };
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${file.number}.pdf"`).header("x-content-type-options", "nosniff").send(file.file);
  });
  app.put(`${path}/:id/suppliers/:invitationId/quote`, {
    config: write, schema: meta("Angebot eines Lieferanten erfassen oder ersetzen; Preise netto nach Rabatt, nicht Angebotenes weglassen. declined hält eine Absage fest. Verlangt If-Match", { params: partParams, body: body([], {
      declined: { type: "boolean" }, quoteNumber: { type: "string", maxLength: 100 }, validUntil: nullableDay, shippingCost: { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" }, note: noteSchema,
      prices: { type: "array", maxItems: 200, items: body(["itemId", "unitPrice"], { itemId: uuid, unitPrice: priceSchema, availableOn: nullableDay }) } }) }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Quote;
    return db.asPrincipal(p, async (c) => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "open"), invitation = invitationOf(req);
      await writeQuote(c, p, q.id, invitation, b);
      await markRead(c, p, "invitation_id", invitation);
      return touch(c, q.id);
    });
  });
  app.post(`${path}/:id/order`, {
    config: write, schema: meta("Aus den Angeboten bestellen: je gewähltem Lieferanten ein Bestellentwurf mit angebotenen Preisen und Versandkosten. Nicht genannte Positionen bleiben offener Bedarf. Verlangt If-Match", { params: idParams, body: body(["operationId", "awards"], {
      operationId: uuid, note: noteSchema, awards: { type: "array", minItems: 1, maxItems: 200, items: body(["itemId", "invitationId"], { itemId: uuid, invitationId: uuid }) } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; note?: string; awards: { itemId: string; invitationId: string }[] };
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "purchase.inquiry", { ...b, id: idOf(req) }, async () => {
      const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "open");
      if (new Set(b.awards.map((a) => a.itemId)).size !== b.awards.length) throw invalid("awards", "DUPLICATE");
      const chosen = new Map<string, Parameters<typeof createPurchaseOrder>[2]["items"]>();
      for (const [index, a] of b.awards.entries()) {
        const x = (await c.query(
          `UPDATE supplier_inquiry_price x SET awarded = true FROM supplier_inquiry_item i WHERE i.id = x.item_id AND x.inquiry_id = $1 AND x.item_id = $2 AND x.invitation_id = $3
           RETURNING i.position, i.product_id, i.name, i.description, i.manufacturer_number, i.quantity::text, i.unit, i.sales_item_id, x.unit_price::text, x.available_on::text`, [q.id, a.itemId, a.invitationId])).rows[0];
        if (!x) throw invalid(`awards/${index}/invitationId`, "NOT_OFFERED");
        const requestIds = (await c.query("SELECT id FROM purchase_request WHERE inquiry_item_id = $1 AND status = 'open'", [a.itemId])).rows.map((r) => r.id as string);
        chosen.set(a.invitationId, [...(chosen.get(a.invitationId) ?? []), { productId: x.product_id, name: x.name, description: x.description, ...(x.manufacturer_number ? { manufacturerNumber: x.manufacturer_number } : {}), quantity: x.quantity, unit: x.unit, unitPrice: x.unit_price, salesItemId: x.sales_item_id, expectedOn: x.available_on ?? q.needed_on, requestIds }]);
      }
      const orders: { id: string; number: string }[] = [];
      for (const [invitation, items] of chosen) {
        const s = (await c.query("SELECT supplier_id, quote_number, shipping_cost::text FROM supplier_inquiry_supplier WHERE id = $1", [invitation])).rows[0];
        if (compare(s.shipping_cost, "0") > 0) items.push({ name: "Versandkosten", quantity: "1", unit: "Pauschale", unitPrice: s.shipping_cost });
        const order = await createPurchaseOrder(c, p, { supplierId: s.supplier_id, note: s.quote_number ? `Gemäß Ihrem Angebot ${s.quote_number}.` : "", items });
        await c.query("UPDATE supplier_inquiry_supplier SET order_id = $2 WHERE id = $1", [invitation, order.id]);
        await linkDocuments(c, p, { type: "supplier_inquiry", id: q.id }, { type: "purchase_order", id: order.id });
        orders.push(order);
      }
      await c.query("UPDATE supplier_inquiry SET status = 'ordered', award_note = $2 WHERE id = $1", [q.id, b.note?.trim() ?? ""]);
      return { orders };
    })));
  });
  app.post(`${path}/:id/cancel`, { config: write, schema: meta("Anfrage verwerfen; der Bedarf bleibt offen. Verlangt If-Match", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const q = await lockInquiry(c, idOf(req), req.headers["if-match"], "draft", "open");
    return (await c.query("UPDATE supplier_inquiry SET status = 'cancelled' WHERE id = $1 RETURNING status, version", [q.id])).rows[0];
  }));
}
