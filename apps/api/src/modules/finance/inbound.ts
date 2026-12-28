import { inflateSync } from "node:zlib";
import { compare, decodeXml, divide, EInvoiceError, isZero, matchOrderLines, multiply, normalizeIban, normalizeVatId, parseXml, readEInvoice, XmlError, type Issue, type ReceivedInvoice, type XmlNode } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, toAppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue } from "../communication/jobs.ts";
import { parseMail } from "../communication/inbound.ts";
import { loadSettings } from "../communication/mail.ts";
import { notify, withPermission } from "../communication/notify.ts";
import type { Stores } from "../communication/storage.ts";
import { createSupplierInvoice, linkDocuments } from "../erp.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { afterWrite, openOrderLines } from "../supply/invoices.ts";
import { bodyBuffer, hash, loadBlob, oneOf, sendBlob, storeBlob, string, today } from "./base.ts";

// Empfang von E-Rechnungen: Original unverändert ablegen, lesen, prüfen, an die Eingangsrechnungen übergeben

const MAX_FILE = 15 * 1024 * 1024, MAX_XML = 10 * 1024 * 1024, MAX_STREAMS = 3000, MAX_INFLATED = 60 * 1024 * 1024;

/** Sucht das Rechnungs-XML in einem PDF, ohne es darzustellen oder auszuführen. Mengen- und Größengrenzen schützen vor Kompressionsbomben. */
export function extractInvoiceXml(pdf: Buffer): Buffer | null {
  let at = 0, budget = MAX_INFLATED;
  for (let n = 0; n < MAX_STREAMS; n++) {
    const start = pdf.indexOf("stream", at, "latin1");
    if (start < 0) return null;
    const begin = pdf[start + 6] === 0x0d ? start + 8 : start + 7, end = pdf.indexOf("endstream", begin, "latin1");
    if (end < 0) return null;
    at = end + 9;
    const dictionary = pdf.subarray(Math.max(0, start - 600), start).toString("latin1"), own = dictionary.slice(dictionary.lastIndexOf(" obj") + 1);
    if (/\/Subtype\s*\/Image|\/Type\s*\/(XObject|Metadata|ObjStm|XRef)|\/FontFile|\/Length1/.test(own)) continue;
    let data = pdf.subarray(begin, end);
    if (/\/FlateDecode/.test(own)) {
      try { data = inflateSync(data, { maxOutputLength: Math.min(MAX_XML, budget) }); } catch { continue; }
      budget -= data.length;
      if (budget <= 0) return null;
    }
    const head = data.subarray(0, 4000).toString("latin1").replaceAll("\0", "");
    if (/<\??[\w:]/.test(head) && /CrossIndustryInvoice|oasis:names:specification:ubl:schema:xsd:(Invoice|CreditNote)-2/.test(head)) return Buffer.from(data);
  }
  return null;
}

export interface ParsedFile { container: "xml" | "pdf"; invoice: ReceivedInvoice }
export function parseInvoiceFile(content: Buffer): ParsedFile {
  const container = content.subarray(0, 1024).includes("%PDF-") ? "pdf" : "xml", xml = container === "pdf" ? extractInvoiceXml(content) : content;
  if (!xml) throw new AppError(422, "EINVOICE_NONE");
  if (xml.length > MAX_XML) throw new AppError(422, "XML_LIMIT");
  let root: XmlNode;
  try { root = parseXml(decodeXml(xml)); } catch (e) { if (e instanceof XmlError) throw new AppError(422, e.code); throw e; }
  try { return { container, invoice: readEInvoice(root) }; } catch (e) { if (e instanceof EInvoiceError) throw new AppError(422, e.code); throw e; }
}

async function findSupplier(c: Client, r: ReceivedInvoice): Promise<string | null> {
  const vat = r.seller.vatId ? normalizeVatId(r.seller.vatId) : "", iban = normalizeIban(r.iban);
  // Name allein genügt nur bei genau einem Treffer; die Zuordnung bestätigt immer eine Person
  const rows = (await c.query(
    `SELECT b.id, (b.vat_id = $1 AND $1 <> '') AS vat, EXISTS (SELECT 1 FROM partner_bank_account x WHERE x.partner_id = b.id AND x.iban = $2) AS iban FROM business_partner b
     WHERE b.is_supplier AND ((b.vat_id = $1 AND $1 <> '') OR EXISTS (SELECT 1 FROM partner_bank_account x WHERE x.partner_id = b.id AND x.iban = $2) OR lower(b.name) = lower($3))`, [vat, iban, r.seller.name])).rows;
  const best = rows.find((x) => x.vat) ?? rows.find((x) => x.iban) ?? (rows.length === 1 ? rows[0] : undefined);
  return best?.id ?? null;
}
export async function receive(c: Client, p: Principal, config: Config, d: { name: string; content: Buffer; channel: "upload" | "email"; mailId?: string }): Promise<{ id: string; created: boolean }> {
  const sha256 = hash(d.content);
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:${sha256}`]);
  const known = (await c.query("SELECT id FROM einvoice_inbound WHERE sha256 = $1", [sha256])).rows[0];
  if (known) return { id: known.id, created: false };
  const { container, invoice } = parseInvoiceFile(d.content), supplier = await findSupplier(c, invoice);
  const issues: Issue[] = [...invoice.issues];
  const tenant = (await c.query("SELECT vat_id FROM tenant")).rows[0];
  if (invoice.buyer.vatId && tenant.vat_id && normalizeVatId(invoice.buyer.vatId) !== normalizeVatId(tenant.vat_id)) issues.push({ field: "buyer", code: "EINVOICE_BUYER" });
  const file = await storeBlob(c, p, d.name || "rechnung", container === "pdf" ? "application/pdf" : "application/xml", d.content);
  const day = (v: string | null) => v || null;
  const { rows } = await c.query(
    `INSERT INTO einvoice_inbound (tenant_id, channel, mail_id, file_id, sha256, container, syntax, profile, number, invoice_date, due_on, seller_name, seller_vat_id, gross_total, currency, content, issues, supplier_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
    [p.tenantId, d.channel, d.mailId ?? null, file.id, sha256, container, invoice.syntax, invoice.profile.slice(0, 300), invoice.number.slice(0, 100), day(invoice.date), day(invoice.dueOn), invoice.seller.name.slice(0, 200), invoice.seller.vatId.slice(0, 30), invoice.gross,
      invoice.currency.slice(0, 10), JSON.stringify({ ...invoice, issues: undefined }), JSON.stringify(issues), supplier]);
  if (config.einvoiceTools) await enqueue(c, p.tenantId, "finance.check", `finance.check:${rows[0].id}`, rows[0].id, { inbound: true }, 3);
  return { id: rows[0].id, created: true };
}

/** Anhänge einer Nachricht, die lesbare Rechnungen an uns sind. Eigene Belege, die Kunden zurückschicken, gehören nicht dazu. */
export async function mailedInvoices(c: Client, files: { name: string; content: Buffer }[]): Promise<{ name: string; content: Buffer }[]> {
  const own = (await c.query("SELECT vat_id, ARRAY[lower(trim(name)), lower(trim(legal_name))] AS names FROM tenant")).rows[0], vatId = normalizeVatId(own.vat_id ?? "");
  return files.filter((f) => {
    if (!/\.(xml|pdf)$/i.test(f.name) || f.content.length > MAX_FILE) return false;
    try {
      const { seller } = parseInvoiceFile(f.content).invoice;
      return !(vatId && seller.vatId && normalizeVatId(seller.vatId) === vatId) && !own.names.includes(seller.name.trim().toLowerCase());
    } catch (e) { if (toAppError(e as Error).status >= 500) throw e; return false; }
  });
}
/** Legt Rechnungen aus dem Postfach in den Eingang und meldet neue. Übernehmen und freigeben muss immer eine Person. */
export async function receiveMailed(c: Client, p: Principal, config: Config, mailId: string, files: { name: string; content: Buffer }[]) {
  const settings = await loadSettings(c);
  for (const f of files) {
    const { id, created } = await receive(c, p, config, { ...f, channel: "email", mailId });
    const e = (await c.query("SELECT number, seller_name, supplier_id FROM einvoice_inbound WHERE id = $1", [id])).rows[0];
    if (e.supplier_id) await c.query("UPDATE mail_inbound SET partner_id = $2 WHERE id = $1 AND partner_id IS NULL", [mailId, e.supplier_id]);
    if (created) await notify(c, {
      event: "einvoice_received", key: `einvoice:${id}`, tenantId: p.tenantId, people: await withPermission(c, "purchase.write"), settings, config,
      data: { number: e.number, title: e.seller_name, route: `finance/e-invoices?id=${id}` },
    });
  }
}

const LIST = `SELECT e.id, e.version, e.channel, e.container, e.syntax, e.profile, e.number, e.invoice_date::text AS date, e.due_on::text AS "dueOn", e.seller_name AS "sellerName", e.seller_vat_id AS "sellerVatId", e.gross_total AS gross, e.currency, e.supplier_id AS "supplierId", b.name AS "supplierName",
  e.supplier_invoice_id AS "supplierInvoiceId", s.number AS "supplierInvoiceNumber", s.status AS "supplierInvoiceStatus", e.status, e.status_note AS "statusNote", e.received_at AS "receivedAt", e.sha256, f.name AS "fileName", jsonb_array_length(e.issues) AS "issueCount"
  FROM einvoice_inbound e JOIN finance_file f ON f.id = e.file_id LEFT JOIN business_partner b ON b.id = e.supplier_id LEFT JOIN supplier_invoice s ON s.id = e.supplier_invoice_id`;
const DUPLICATE = "SELECT number FROM supplier_invoice WHERE supplier_id = $1 AND lower(regexp_replace(supplier_number, '\\s', '', 'g')) = lower(regexp_replace($2, '\\s', '', 'g')) AND status NOT IN ('rejected', 'cancelled')";
const UNITS: Record<string, string> = { C62: "Stück", H87: "Stück", EA: "Stück", HUR: "Std", MON: "Monat", DAY: "Tag", MIN: "Min", KGM: "kg", MTR: "m", LS: "pauschal", XPP: "Stück" };

export function inboundRoutes(app: FastifyInstance, { db, config, stores }: { db: Database; config: Config; stores: Stores }) {
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" }, tags = ["einvoice"];
  const view = async (c: Client, id: string) => {
    const e = (await c.query(`${LIST} WHERE e.id = $1`, [id])).rows[0];
    if (!e) throw new AppError(404, "NOT_FOUND");
    Object.assign(e, (await c.query("SELECT content, issues FROM einvoice_inbound WHERE id = $1", [id])).rows[0]);
    e.duplicateOf = e.status === "new" && e.supplierId ? (await c.query(DUPLICATE, [e.supplierId, e.number])).rows[0]?.number ?? null : null;
    e.checks = (await c.query(`SELECT target, tool, tool_version AS "toolVersion", rules_version AS "rulesVersion", result, messages, file_sha256 AS "fileSha256", created_at AS "createdAt" FROM einvoice_check WHERE inbound_id = $1 ORDER BY created_at DESC`, [id])).rows;
    return e;
  };
  app.get("/api/v1/finance/einvoices", { config: read, schema: { tags, summary: "Empfangene E-Rechnungen, neueste zuerst", querystring: { type: "object", additionalProperties: false, properties: { status: oneOf(["new", "accepted", "rejected"]) } } } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`${LIST} WHERE $1::text IS NULL OR e.status = $1 ORDER BY e.received_at DESC LIMIT 300`, [(req.query as { status?: string }).status ?? null])).rows,
  })));
  app.get("/api/v1/finance/einvoices/:id", { config: read, schema: { tags, summary: "E-Rechnung in lesbarer Form mit Prüfhinweisen", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => view(c, idOf(req))));
  app.get("/api/v1/finance/einvoices/:id/original", { config: read, schema: { tags, summary: "Unverändertes Original", params: idParams } }, async (req, reply) => sendBlob(reply, await db.asPrincipal(requirePrincipal(req), async (c) => loadBlob(c, (await c.query("SELECT file_id FROM einvoice_inbound WHERE id = $1", [idOf(req)])).rows[0]?.file_id ?? null))));
  app.post("/api/v1/finance/einvoices", {
    config: { ...write, rateLimit: { max: 60, timeWindow: "1 minute" } }, bodyLimit: MAX_FILE, schema: { tags, summary: "E-Rechnung hochladen: XML (CII oder UBL) oder PDF mit eingebettetem XML; dieselbe Datei nur einmal", querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 200 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), content = bodyBuffer(req);
    const result = await db.asPrincipal(p, (c) => receive(c, p, config, { name: (req.query as { fileName: string }).fileName, content, channel: "upload" }));
    return reply.code(result.created ? 201 : 200).send(result);
  });
  app.post("/api/v1/finance/einvoices/from-mail/:id", { config: write, schema: { tags, summary: "E-Rechnungen aus einer Nachricht der Prüfablage übernehmen", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    // Der Inhalt der Prüfablage gehört zum Ticketwesen
    if (!p.permissions.has("ticket.write")) throw new AppError(403, "FORBIDDEN");
    const mail = await db.asPrincipal(p, async (c) => (await c.query("SELECT raw_storage, raw_key FROM mail_inbound WHERE id = $1 AND status = 'review'", [idOf(req)])).rows[0]);
    if (!mail?.raw_key) throw new AppError(404, "NOT_FOUND");
    const chunks: Buffer[] = [];
    for await (const chunk of await stores.at(mail.raw_storage).get(mail.raw_key)) chunks.push(chunk as Buffer);
    const files = (await parseMail(Buffer.concat(chunks))).files.filter((f) => /\.(xml|pdf)$/i.test(f.name) && f.content.length <= MAX_FILE);
    const value: { fileName: string; id?: string; created?: boolean; error?: string }[] = [];
    for (const f of files) {
      const content = Buffer.from(f.content);
      try { value.push({ fileName: f.name, ...(await db.asPrincipal(p, (c) => receive(c, p, config, { name: f.name, content, channel: "email", mailId: idOf(req) }))) }); }
      catch (e) { const x = toAppError(e as Error); if (x.status >= 500) throw e; value.push({ fileName: f.name, error: x.code }); }
    }
    if (!value.some((v) => v.id)) throw new AppError(422, "EINVOICE_NONE");
    return { value };
  });
  const lock = async (c: Client, id: string, ifMatch: string | undefined) => {
    const e = (await c.query("SELECT * FROM einvoice_inbound WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!e) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, e.version);
    if (e.status !== "new") throw new AppError(409, "STATE_INVALID");
    return e;
  };
  app.post("/api/v1/finance/einvoices/:id/accept", {
    config: write, schema: { tags, summary: "Als Eingangsrechnung übernehmen; Prüfung und Freigabe folgen im Einkauf. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["supplierId"], properties: { supplierId: uuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { supplierId } = req.body as { supplierId: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const e = await lock(c, idOf(req), req.headers["if-match"]), r = e.content as ReceivedInvoice;
      const missing = (e.issues as Issue[]).filter((i) => ["EINVOICE_NUMBER", "EINVOICE_DATE", "EINVOICE_CURRENCY", "EINVOICE_LINES", "EINVOICE_AMOUNT"].includes(i.code));
      if (missing.length) throw validationError(missing);
      if ((await c.query(DUPLICATE, [supplierId, r.number])).rowCount) throw new AppError(409, "EINVOICE_DUPLICATE");
      const credit = r.creditNote || r.gross.startsWith("-");
      // Gutschriften beziehen sich auf eine Rechnung, nicht auf offene Mengen einer Bestellung
      const open = credit ? [] : await openOrderLines(c, supplierId), links = matchOrderLines(r, open).map((id) => open.find((x) => x.id === id));
      const invoice = await createSupplierInvoice(c, p, {
        kind: credit ? "credit_note" : "invoice", supplierId, supplierNumber: r.number, invoiceDate: r.date, receivedOn: today(), dueOn: r.dueOn && r.dueOn >= r.date ? r.dueOn : null, serviceFrom: r.serviceFrom, serviceTo: r.serviceTo && (!r.serviceFrom || r.serviceTo >= r.serviceFrom) ? r.serviceTo : r.serviceFrom,
        netTotal: r.net.replace("-", ""), taxTotal: r.tax.replace("-", ""), grossTotal: r.gross.replace("-", ""), channel: "e_invoice",
        items: r.lines.map((l, n) => {
          const quantity = isZero(l.quantity) ? "1.000" : l.quantity;
          // Preis je Mengeneinheit nur, wenn er zum Positionsbetrag passt; sonst zählt der Betrag
          const price = compare(multiply([quantity, l.unitPrice]), l.netAmount) === 0 ? l.unitPrice : divide(l.netAmount, quantity, 4), exact = compare(multiply([quantity, price]), l.netAmount) === 0 && !price.startsWith("-") && !quantity.startsWith("-"), link = exact ? links[n] : undefined;
          return { ...(link ? { orderItemId: link.id, productId: link.productId, costCenterId: link.costCenterId, category: link.stocked ? "goods" as const : "service" as const } : {}), name: (l.name || "Position").slice(0, 200), description: l.description.slice(0, 4000), quantity: exact ? quantity : "1", unit: exact ? UNITS[l.unitCode] ?? (l.unitCode || "Stück") : "pauschal", unitPrice: exact ? price : l.netAmount, netAmount: l.netAmount, taxRate: compare(l.rate, "100") > 0 || l.rate.startsWith("-") ? "0" : l.rate };
        }),
      });
      await c.query("UPDATE einvoice_inbound SET status = 'accepted', supplier_id = $2, supplier_invoice_id = $3 WHERE id = $1", [e.id, supplierId, invoice.id]);
      await linkDocuments(c, p, { type: "einvoice_inbound", id: e.id }, { type: "supplier_invoice", id: invoice.id });
      await afterWrite(c, p, invoice.id, null);
      return { ...invoice, matched: links.filter(Boolean).length, lines: r.lines.length };
    }));
  });
  app.post("/api/v1/finance/einvoices/:id/reject", { config: write, schema: { tags, summary: "E-Rechnung mit Begründung ablehnen; das Original bleibt abgelegt. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { ...string(1000), minLength: 3 } } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => { const e = await lock(c, idOf(req), req.headers["if-match"]); await c.query("UPDATE einvoice_inbound SET status = 'rejected', status_note = $2 WHERE id = $1", [e.id, (req.body as { reason: string }).reason]); });
    return reply.code(204).send();
  });
}
