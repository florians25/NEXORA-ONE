import type { FastifyInstance } from "fastify";
import { add, compare, isPrice, isQuantity, lineAmount } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { nextNumber } from "../fields.ts";
import { UNTAXED } from "../form.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, at, day, guid, int, invalid, listSet, loadProduct, money, noteSchema, nullableDay, nullableUuid, once, priceSchema, quantitySchema, str } from "./core.ts";
import { confirmSchema, mailText, mailToSupplier, supplierAddress, supplyMails } from "./mail.ts";
import { loadReplies } from "./replies.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, storedPaper, storePaper, type PaperContent } from "./pdf.ts";
import { createPurchaseOrder } from "./purchasing.ts";

export const agreementModel: Model = {
  PurchaseAgreements: listSet("PurchaseAgreements", "PurchaseAgreement", "purchase_agreement_list", "purchase.read", ["Number", "SupplierName", "SupplierReference", "Contents"], "CreatedAt desc", {
    Number: str("number", 20), State: str("state", 20), SupplierID: guid("supplier_id"), SupplierName: str("supplier_name"), SupplierReference: str("supplier_reference"), Contents: str("contents"), Items: int("items"), ValidFrom: day("valid_from"), ValidTo: day("valid_to"),
    Total: money("total"), OpenTotal: money("open_total"), CalledPercent: int("called_percent"), NewReplies: int("new_replies"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

interface Agreement { id: string; number: string; status: string; version: number; supplier_id: string }
interface ItemInput { id?: string; productId?: string | null; name?: string; description?: string; manufacturerNumber?: string; quantity: string; unit?: string; unitPrice?: string }
interface Head { supplierId: string; validFrom: string; validTo?: string | null; supplierReference?: string; note?: string; internalNote?: string }

async function lockAgreement(c: Client, id: string, ifMatch: string | undefined, ...states: string[]): Promise<Agreement> {
  const { rows } = await c.query("SELECT id, number, status, version, supplier_id FROM purchase_agreement WHERE id = $1 FOR UPDATE", [id]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, rows[0].version);
  if (!states.includes(rows[0].status)) throw new AppError(409, rows[0].status === "draft" ? "STATE_INVALID" : "DOCUMENT_FINAL");
  return rows[0];
}
async function checkHead(c: Client, b: Head): Promise<(string | null)[]> {
  if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [b.supplierId])).rowCount) throw invalid("supplierId", "REFERENCE_INVALID");
  if (b.validTo && b.validTo < b.validFrom) throw invalid("validTo");
  return [b.supplierId, b.validFrom, b.validTo ?? null, b.supplierReference?.trim() ?? "", b.note?.trim() ?? "", b.internalNote?.trim() ?? ""];
}
/** Schreibt die Positionen eines Entwurfs in der übergebenen Reihenfolge; nicht genannte entfallen. */
async function writeItems(c: Client, p: Principal, a: { id: string; supplier_id: string }, items: ItemInput[]) {
  const known = new Set((await c.query("SELECT id FROM purchase_agreement_item WHERE agreement_id = $1", [a.id])).rows.map((r) => r.id as string)), kept = items.flatMap((x) => x.id ?? []);
  for (const [index, x] of items.entries()) if (x.id && (!known.has(x.id) || kept.indexOf(x.id) !== kept.lastIndexOf(x.id))) throw invalid(`items/${index}/id`, "REFERENCE_INVALID");
  await c.query("DELETE FROM purchase_agreement_item WHERE agreement_id = $1 AND id <> ALL($2::uuid[])", [a.id, kept]);
  for (const [index, x] of items.entries()) {
    if (!isQuantity(x.quantity)) throw invalid(`items/${index}/quantity`);
    if (x.unitPrice !== undefined && !isPrice(x.unitPrice)) throw invalid(`items/${index}/unitPrice`);
    if (x.id) {
      // Der Artikel einer Position steht fest; ein anderer ist eine neue Position
      await c.query("UPDATE purchase_agreement_item SET position = $2, quantity = $3, unit_price = coalesce($4, unit_price), name = coalesce(nullif($5, ''), name), description = coalesce($6, description), unit = coalesce(nullif($7, ''), unit), manufacturer_number = coalesce($8, manufacturer_number) WHERE id = $1",
        [x.id, index + 1, x.quantity, x.unitPrice ?? null, x.name?.trim() ?? "", x.description?.trim() ?? null, x.unit?.trim() ?? "", x.manufacturerNumber?.trim() ?? null]);
      continue;
    }
    const product = x.productId ? await loadProduct(c, x.productId) : null, name = x.name?.trim() || product?.name;
    if (!name) throw invalid(`items/${index}/name`, "REQUIRED");
    const offer = product ? (await c.query("SELECT supplier_price(id, $3)::text AS price FROM product_supplier WHERE product_id = $1 AND supplier_id = $2", [product.id, a.supplier_id, x.quantity])).rows[0] : null;
    await c.query("INSERT INTO purchase_agreement_item (tenant_id, agreement_id, position, product_id, name, description, manufacturer_number, quantity, unit, unit_price) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [p.tenantId, a.id, index + 1, product?.id ?? null, name.slice(0, 200), x.description?.trim() || product?.purchase_text || "", (x.manufacturerNumber ?? product?.manufacturer_number ?? "").trim(), x.quantity, x.unit?.trim() || product?.unit || "Stück", x.unitPrice ?? offer?.price ?? product?.purchase_price ?? "0"]);
  }
}
export async function createAgreement(c: Client, p: Principal, b: Head & { items?: ItemInput[] }): Promise<{ id: string; number: string }> {
  const head = await checkHead(c, b), number = await nextNumber(c, "purchase_agreement");
  const id = (await c.query("INSERT INTO purchase_agreement (tenant_id, number, supplier_id, valid_from, valid_to, supplier_reference, note, internal_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [p.tenantId, number, ...head])).rows[0].id as string;
  await writeItems(c, p, { id, supplier_id: b.supplierId }, b.items ?? []);
  return { id, number };
}
const totalOf = (items: { quantity: string; price: string }[]) => add("0.00", ...items.map((i) => lineAmount(i.quantity, i.price)));

async function paper(c: Client, p: Principal, id: string, draft: boolean): Promise<PaperContent> {
  const a = (await c.query(
    `SELECT a.number, a.note, a.valid_from::text AS start, a.valid_to::text AS until, a.supplier_reference, a.supplier_id, a.created_by_name, b.name AS supplier, b.name_addition, b.supplier_number, s.street, s.postal_code, s.city
     FROM purchase_agreement a JOIN business_partner b ON b.id = a.supplier_id LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id ORDER BY s.is_primary DESC, s.created_at LIMIT 1) s ON true WHERE a.id = $1`, [id])).rows[0];
  const items = (await c.query(
    `SELECT i.position, i.name, i.description, i.quantity::text, i.unit, i.unit_price::text AS price, i.manufacturer_number AS maker, p.number AS own, o.supplier_number AS theirs FROM purchase_agreement_item i LEFT JOIN product p ON p.id = i.product_id
     LEFT JOIN product_supplier o ON o.product_id = i.product_id AND o.supplier_id = $2 WHERE i.agreement_id = $1 ORDER BY i.position`, [id, a.supplier_id])).rows;
  const nets = items.map((i) => lineAmount(i.quantity, i.price));
  return {
    title: "Rahmenvereinbarung", number: a.number, draft, createdAt: new Date(), createdBy: draft ? "" : await actorName(c, p), tenant: await paperTenant(c, p),
    recipient: [a.supplier, a.name_addition, a.street, `${a.postal_code ?? ""} ${a.city ?? ""}`.trim()].filter(Boolean).join("\n"),
    facts: [["Gültig ab", germanDay(a.start)], ["Gültig bis", a.until ? germanDay(a.until) : "unbefristet"], ["Ihr Zeichen", a.supplier_reference], ["Lieferanten-Nummer", a.supplier_number ?? ""], ["Bearbeiter", a.created_by_name]],
    intro: a.note || "Wir vereinbaren mit Ihnen die folgenden Gesamtmengen und Preise.",
    columns: UNTAXED, carry: nets,
    rows: items.map((i, k) => [String(i.position), `${germanNumber(i.quantity)} ${i.unit}`, i.theirs || i.own || "", [i.name, i.maker && `Herstellerteilenummer: ${i.maker}`, i.theirs && i.own && `Unsere Nummer: ${i.own}`, i.description].filter(Boolean).join("\n"), germanNumber(i.price, 2), germanNumber(nets[k]!, 2)]),
    totals: [["Gesamtwert Netto", `${germanNumber(totalOf(items), 2)} €`]],
    closing: ["Alle Preise verstehen sich netto zuzüglich Umsatzsteuer.", `Wir rufen die Mengen in Teilen ab. Jeder Abruf ist eine eigene Bestellung und nennt die Nummer ${a.number}. Diese Rahmenvereinbarung allein löst keine Lieferung aus.`],
  };
}
/** Schließt die Vereinbarung ab: Mengen und Preise stehen fest, das PDF ebenso. */
export async function activateAgreement(c: Client, p: Principal, id: string): Promise<{ status: string; version: number }> {
  const items = (await c.query("SELECT quantity::text, unit_price::text AS price FROM purchase_agreement_item WHERE agreement_id = $1", [id])).rows;
  if (!items.length) throw new AppError(409, "AGREEMENT_INCOMPLETE");
  const limit = (await c.query("SELECT approval_limit::text AS value FROM supply_settings")).rows[0]?.value as string | null;
  if (limit && compare(totalOf(items), limit) >= 0 && !p.permissions.has("purchase.approve")) throw new AppError(403, "AGREEMENT_APPROVAL");
  await storePaper(c, p, "purchase_agreement", id, 1, await paper(c, p, id, false));
  return (await c.query("UPDATE purchase_agreement SET status = 'active', activated_at = now(), activated_by_name = $2 WHERE id = $1 RETURNING status, version", [id, await actorName(c, p)])).rows[0];
}
export interface CallOff { expectedOn?: string | null; note?: string; items: { itemId: string; quantity: string }[] }
/** Abruf: Bestellentwurf zu den vereinbarten Preisen */
export async function callOff(c: Client, p: Principal, agreementId: string, b: CallOff): Promise<{ id: string; number: string }> {
  const a = (await c.query("SELECT supplier_id FROM purchase_agreement WHERE id = $1", [agreementId])).rows[0];
  if (!a) throw new AppError(404, "NOT_FOUND");
  const known = new Map((await c.query("SELECT id, product_id, name, description, manufacturer_number, unit FROM purchase_agreement_item WHERE agreement_id = $1", [agreementId])).rows.map((r) => [r.id as string, r]));
  return createPurchaseOrder(c, p, {
    supplierId: a.supplier_id, expectedOn: b.expectedOn ?? null, note: b.note?.trim() ?? "", items: b.items.map((x, index) => {
      const i = known.get(x.itemId);
      if (!i) throw invalid(`items/${index}/itemId`, "REFERENCE_INVALID");
      return { productId: i.product_id, name: i.name, description: i.description, manufacturerNumber: i.manufacturer_number, unit: i.unit, quantity: x.quantity, agreementItemId: i.id };
    }),
  });
}
async function loadAgreement(c: Client, id: string) {
  const q = async (sql: string) => (await c.query(sql, [id])).rows;
  const [head] = await q(
    `SELECT l.id, l.version, l.number, l.status, l.state AS phase, l.supplier_id AS "supplierId", l.supplier_name AS "supplierName", l.supplier_reference AS "supplierReference", l.valid_from::text AS "validFrom", l.valid_to::text AS "validTo", h.note, h.internal_note AS "internalNote", h.close_reason AS "closeReason",
            l.total::text, l.open_total::text AS "openTotal", l.called_percent AS "calledPercent", l.created_by_name AS "createdBy", l.created_at AS "createdAt", h.activated_by_name AS "activatedBy", h.activated_at AS "activatedAt", (SELECT approval_limit::text FROM supply_settings) AS "approvalLimit", ${supplierAddress("l.supplier_id")} AS "supplierEmail"
     FROM purchase_agreement_list l JOIN purchase_agreement h ON h.id = l.id WHERE l.id = $1`);
  if (!head) throw new AppError(404, "NOT_FOUND");
  return {
    ...head, mails: (await supplyMails(c, "agreement_id", [id])).map(({ ref: _, ...x }) => x), ...(await loadReplies(c, "agreement_id", [id])), callable: ["active", "expiring"].includes(head.phase),
    items: await q(
      `SELECT i.id, i.position, i.product_id AS "productId", p.number AS "productNumber", i.name, i.description, i.manufacturer_number AS "manufacturerNumber", i.quantity::text, i.unit, i.unit_price::text AS "unitPrice", round(i.quantity * i.unit_price, 2)::text AS "netAmount", g.called::text, g.delivered::text, g.open::text
       FROM purchase_agreement_item i JOIN purchase_agreement_progress g ON g.id = i.id LEFT JOIN product p ON p.id = i.product_id WHERE i.agreement_id = $1 ORDER BY i.position`),
    orders: await q(
      `SELECT o.id, o.number, o.status, o.order_date::text AS "orderDate", sum(k.net_amount)::text AS "netTotal", string_agg(k.name, ', ' ORDER BY k.position) AS contents FROM purchase_order o JOIN purchase_order_item k ON k.order_id = o.id JOIN purchase_agreement_item i ON i.id = k.agreement_item_id
       WHERE i.agreement_id = $1 GROUP BY o.id ORDER BY o.created_at DESC`),
  };
}

const itemsSchema = { type: "array", maxItems: 200, items: { type: "object", additionalProperties: false, required: ["quantity"], properties: { id: uuid, productId: nullableUuid, name: { type: "string", maxLength: 200 }, description: noteSchema, manufacturerNumber: { type: "string", maxLength: 100 }, quantity: quantitySchema, unit: { type: "string", maxLength: 20 }, unitPrice: priceSchema } } } as const;
const headProperties = { supplierId: uuid, validFrom: { type: "string", format: "date" }, validTo: nullableDay, supplierReference: { type: "string", maxLength: 100 }, note: noteSchema, internalNote: noteSchema } as const;

export async function agreementPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" }, path = "/api/v1/purchase/agreements";
  const meta = (summary: string, more: object = {}) => ({ tags: ["purchasing"], summary, ...more });
  const body = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties });

  app.post(path, { config: write, schema: meta("Rahmenvereinbarung mit einem Lieferanten als Entwurf anlegen", { body: body(["supplierId", "validFrom"], { ...headProperties, items: itemsSchema }) }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => createAgreement(c, p, req.body as Head & { items?: ItemInput[] })));
  });
  app.get(`${path}/:id`, { config: read, schema: meta("Rahmenvereinbarung mit vereinbarter, abgerufener, gelieferter und offener Menge je Position und allen Abrufen", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => loadAgreement(c, idOf(req))));
  app.put(`${path}/:id`, { config: write, schema: meta("Kopf ändern. Nach dem Abschluss nur noch Laufzeitende, Zeichen des Lieferanten und interne Notiz; ein anderes Laufzeitende schreibt eine neue Fassung des PDF fest. Verlangt If-Match", { params: idParams, body: body(["supplierId", "validFrom"], headProperties) }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const p = requirePrincipal(req);
    const a = await lockAgreement(c, idOf(req), req.headers["if-match"], "draft", "active"), head = await checkHead(c, req.body as Head);
    const until = (await c.query("SELECT valid_to::text AS day FROM purchase_agreement WHERE id = $1", [a.id])).rows[0].day as string | null;
    const saved = (await c.query("UPDATE purchase_agreement SET supplier_id = $2, valid_from = $3, valid_to = $4, supplier_reference = $5, note = $6, internal_note = $7 WHERE id = $1 RETURNING version, valid_to::text AS day", [a.id, ...head])).rows[0];
    // Der Lieferant soll die geltende Laufzeit in der Hand haben; die früheren Fassungen bleiben erhalten
    if (a.status === "active" && saved.day !== until) {
      const { last } = (await c.query("SELECT max(revision) AS last FROM supply_pdf WHERE document_type = 'purchase_agreement' AND document_id = $1", [a.id])).rows[0];
      await storePaper(c, p, "purchase_agreement", a.id, Number(last) + 1, await paper(c, p, a.id, false));
    }
    return { version: saved.version };
  }));
  app.put(`${path}/:id/items`, { config: write, schema: meta("Alle Positionen eines Entwurfs in der übergebenen Reihenfolge sichern; ohne Preis gilt der des Lieferanten. Verlangt If-Match", { params: idParams, body: body(["items"], { items: itemsSchema }) }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const a = await lockAgreement(c, idOf(req), req.headers["if-match"], "draft");
      await writeItems(c, p, a, (req.body as { items: ItemInput[] }).items);
      return (await c.query("UPDATE purchase_agreement SET updated_at = now() WHERE id = $1 RETURNING version", [a.id])).rows[0];
    });
  });
  app.post(`${path}/:id/activate`, { config: write, schema: meta("Abschließen: Mengen und Preise stehen fest, das PDF wird festgeschrieben. Ab der Freigabegrenze nur mit dem Recht purchase.approve. Verlangt If-Match", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => activateAgreement(c, p, (await lockAgreement(c, idOf(req), req.headers["if-match"], "draft")).id));
  });
  app.post(`${path}/:id/mail`, {
    config: write, schema: meta("Abgeschlossene Rahmenvereinbarung mit PDF per E-Mail an den Lieferanten; ob wirklich gesendet wird, bestimmt der Versandmodus des Mandanten. Verlangt If-Match", { params: idParams, body: body(["operationId", "recipient"], {
      operationId: uuid, recipient: { type: "string", maxLength: 254 }, message: mailText, confirmUndeliverable: confirmSchema }) }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { operationId: string; recipient: string; message?: string; confirmUndeliverable?: boolean };
    return db.asPrincipal(p, async (c) => {
      const a = await lockAgreement(c, idOf(req), req.headers["if-match"], "active");
      const { name, day } = (await c.query("SELECT b.name, (a.activated_at AT TIME ZONE 'Europe/Berlin')::date::text AS day FROM purchase_agreement a JOIN business_partner b ON b.id = a.supplier_id WHERE a.id = $1", [a.id])).rows[0];
      return mailToSupplier(c, p, config, { ...b, template: "purchase_agreement_sent", type: "purchase_agreement", documentId: a.id, supplierId: a.supplier_id, field: "recipient", name, values: { "document.type": "Rahmenvereinbarung", "document.number": a.number, "document.date": germanDay(day) } });
    });
  });
  app.post(`${path}/:id/close`, { config: write, schema: meta("Beenden oder einen Entwurf verwerfen, mit Begründung; bestehende Abrufe laufen weiter. Verlangt If-Match", { params: idParams, body: body(["reason"], { reason: { ...noteSchema, minLength: 1 } }) }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const reason = (req.body as { reason: string }).reason.trim();
    if (!reason) throw invalid("reason", "REASON_REQUIRED");
    const a = await lockAgreement(c, idOf(req), req.headers["if-match"], "draft", "active");
    return (await c.query("UPDATE purchase_agreement SET status = 'closed', close_reason = $2 WHERE id = $1 RETURNING status, version", [a.id, reason])).rows[0];
  }));
  app.post(`${path}/:id/call-offs`, {
    config: write, schema: meta("Teilmenge abrufen: legt einen Bestellentwurf zu den vereinbarten Preisen an und verringert die offene Rahmenmenge", { params: idParams, body: body(["operationId", "items"], {
      operationId: uuid, expectedOn: nullableDay, note: noteSchema, items: { type: "array", minItems: 1, maxItems: 200, items: body(["itemId", "quantity"], { itemId: uuid, quantity: quantitySchema }) } }) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as CallOff & { operationId: string };
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "purchase.calloff", { ...b, id: idOf(req) }, () => callOff(c, p, idOf(req), b))));
  });
  app.get(`${path}/:id/pdf`, { config: read, schema: meta("Festgeschriebene Rahmenvereinbarung, vorher als Entwurf", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM purchase_agreement WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      const stored = await storedPaper(c, "purchase_agreement", idOf(req));
      if (stored) return stored;
      const content = await paper(c, p, idOf(req), true);
      return { number: `${content.number}-Entwurf`, file: await renderPaper(content) };
    });
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${file.number}.pdf"`).header("x-content-type-options", "nosniff").send(file.file);
  });
}
