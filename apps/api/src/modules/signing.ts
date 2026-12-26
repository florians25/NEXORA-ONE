import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { germanNumber, salesTotals } from "@nexora/domain";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, type PDFPage } from "pdf-lib";
import PDFKitDocument from "pdfkit";
import type { Config } from "../config.ts";
import { elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { enqueue, systemPrincipal } from "./communication/jobs.ts";
import { loadSettings, queueMail } from "./communication/mail.ts";
import { assertOnlineContract } from "./consumer.ts";
import { FONTS, germanDate, SIGN_WIDTH } from "./form.ts";
import { assertDeliverable } from "./communication/bounce.ts";
import { signatureImage } from "./png.ts";
import { confirmSchema } from "./supply/mail.ts";
import { decideEstimate } from "./repair/estimates.ts";
import { readPaper, sendPdf } from "./repair/papers.ts";
import { idOf, idParams, uuid } from "./rest.ts";
import { DATES, decideQuote, documentNumber, loadItems, lockDocument, toLine, type DocumentRow } from "./sales/documents.ts";
import { requireInternal } from "./sales/crm.ts";
import { today } from "./sales/pricing.ts";
import { strict } from "./security/context.ts";
import { invalid, noteSchema } from "./supply/core.ts";
import { paperTenant, renderPaper } from "./supply/pdf.ts";

// Unterschrift auf Angebot und Kostenvoranschlag: Link aus der Ferne, vor Ort am Gerät oder im Portal.
// Unterschrieben wird genau das PDF mit der genannten Prüfsumme. Es bleibt liegen, wie es ist; daneben entsteht die unterschriebene Fassung.

type Kind = "estimate" | "quote";
type Channel = "link" | "onsite" | "portal";
export interface SignBody { name: string; note?: string; signature: string; sha256: string; selectedItemIds?: string[] }
interface Item { id: string; name: string; description: string; quantity: string; unit: string; net: string; optional: boolean }
interface Subject {
  kind: Kind; id: string; orderId: string; partnerId: string; number: string; name: string; title: string; status: string; validUntil: string; sha256: string; file: Buffer;
  net: string; tax: string; gross: string; items: Item[]; contact: string; email: string; customer: string; decidedAt: Date | null;
}
const column = { estimate: "estimate_id", quote: "quote_id" } as const;
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

async function load(c: Client, kind: Kind, id: string): Promise<Subject> {
  if (kind === "estimate") {
    const e = (await c.query(
      `SELECT e.id, e.order_id, e.revision, e.status, e.valid_until::text AS valid, e.net_total::text AS net, e.tax_total::text AS tax, e.gross_total::text AS gross, o.partner_id, o.number, o.device_name, b.name AS customer, d.created_at AS decided,
              coalesce(nullif(trim(k.first_name || ' ' || k.last_name), ''), b.name) AS contact, coalesce(nullif(k.email, ''), b.email) AS email
       FROM repair_estimate e JOIN repair_order o ON o.id = e.order_id JOIN business_partner b ON b.id = o.partner_id LEFT JOIN contact k ON k.id = o.contact_id LEFT JOIN repair_estimate_decision d ON d.estimate_id = e.id WHERE e.id = $1`, [id])).rows[0];
    const paper = e && await readPaper(c, "estimate", id);
    if (!paper) throw new AppError(404, "NOT_FOUND");
    const items = (await c.query(`SELECT id, name, '' AS description, quantity::text, unit, net_amount::text AS net, false AS optional FROM repair_estimate_item WHERE estimate_id = $1 ORDER BY position`, [id])).rows as Item[];
    return { kind, id, orderId: e.order_id, partnerId: e.partner_id, number: paper.number, name: "Kostenvoranschlag", title: e.device_name, status: e.status, validUntil: e.valid, sha256: paper.sha256, file: paper.file, net: e.net, tax: e.tax, gross: e.gross, items, contact: e.contact, email: e.email, customer: e.customer, decidedAt: e.decided };
  }
  const d = (await c.query(`SELECT d.*, ${DATES} FROM sales_document d WHERE d.id = $1 AND d.kind = 'quote'`, [id])).rows[0] as DocumentRow | undefined;
  const paper = d && (await c.query("SELECT sha256, file FROM sales_file WHERE document_id = $1 AND kind = 'quote' ORDER BY sequence DESC LIMIT 1", [id])).rows[0];
  if (!d || !paper) throw new AppError(404, "NOT_FOUND");
  const who = (await c.query(
    `SELECT b.name AS customer, coalesce(nullif(trim(k.first_name || ' ' || k.last_name), ''), b.name) AS contact, coalesce(nullif(k.email, ''), b.email) AS email FROM business_partner b LEFT JOIN contact k ON k.id = $2 WHERE b.id = $1`, [d.partner_id, d.contact_id])).rows[0];
  const rows = await loadItems(c, d.id), t = salesTotals(rows.map(toLine), d.discount_percent, d.delivery_date ?? d.document_date, d.small_business);
  return {
    kind, id, orderId: id, partnerId: d.partner_id, number: documentNumber(d), name: d.estimate ? "Kostenvoranschlag" : "Angebot", title: d.title, status: d.status, validUntil: d.valid_until!, sha256: paper.sha256, file: paper.file, net: t.net, tax: t.tax, gross: t.gross, ...who, decidedAt: d.decided_at,
    items: rows.filter((i) => i.kind === "item").map((i) => ({ id: i.id, name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, net: i.net_amount, optional: i.optional })),
  };
}

const overlay = (size: [number, number], draw: (doc: PDFKit.PDFDocument) => void) => new Promise<Buffer>((resolve, reject) => {
  const doc = new PDFKitDocument({ size, margin: 0, font: FONTS.regular }), parts: Buffer[] = [];
  doc.on("data", (part: Buffer) => parts.push(part)).on("end", () => { resolve(Buffer.concat(parts)); }).on("error", reject);
  draw(doc);
  doc.end();
});
/** Setzt Unterschrift, Name und Datum in die Felder des Dokuments und hängt die Nachweisseite an. */
async function signedCopy(original: Buffer, proof: Buffer, x: { name: string; day: string; image: Buffer }): Promise<Buffer> {
  const pdf = await PDFDocument.load(original, { updateMetadata: false });
  const dests = pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("Dests"), PDFDict)?.lookupMaybe(PDFName.of("Names"), PDFArray);
  const fields = new Map<string, { page: PDFPage; left: number; line: number }>();
  for (let i = 0; dests && i + 1 < dests.size(); i += 2) {
    const target = dests.lookup(i + 1, PDFArray), page = pdf.getPages().find((p) => p.ref === target.get(0));
    if (page) fields.set(dests.lookup(i, PDFString).decodeText(), { page, left: target.lookup(2, PDFNumber).asNumber(), line: target.lookup(3, PDFNumber).asNumber() });
  }
  const at = fields.get("sign-image");
  if (at) {
    const size = at.page.getSize(), write = (doc: PDFKit.PDFDocument, key: string, text: string) => {
      const field = fields.get(key);
      if (field) doc.fontSize(Math.min(9, 9 * (SIGN_WIDTH - 4) / Math.max(doc.fontSize(9).widthOfString(text), 1))).text(text, field.left + 2, size.height - field.line - 12, { lineBreak: false });
    };
    const [layer] = await pdf.embedPdf(await overlay([size.width, size.height], (doc) => {
      doc.image(x.image, at.left + 4, size.height - at.line - 37.5, { fit: [SIGN_WIDTH - 8, 36], valign: "bottom" });
      write(doc, "sign-date", x.day);
      write(doc, "sign-name", x.name);
    }));
    at.page.drawPage(layer!);
  }
  for (const page of await pdf.copyPages(await PDFDocument.load(proof), [0])) pdf.addPage(page);
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

const WAY: Record<Channel, string> = { link: "Persönlicher Link", onsite: "Vor Ort auf dem Gerät des Betriebs", portal: "Kundenportal mit persönlicher Anmeldung" };
/** Nimmt das Dokument mit Unterschrift an und schreibt die unterschriebene Fassung fest. Läuft mit internem Zugriff. */
export async function sign(c: Client, p: Principal, kind: Kind, id: string, b: SignBody, channel: Channel, request: { id: string; name: string; email: string } | null = null): Promise<{ status: string }> {
  const image = signatureImage(b.signature), name = b.name.trim();
  if (!name) throw invalid("name", "REQUIRED");
  if (!image) throw invalid("signature", "REQUIRED");
  const decision = { decision: "accept" as const, name, sha256: b.sha256, ...(b.note ? { note: b.note } : {}) };
  if (kind === "estimate") await decideEstimate(c, p, id, { ...decision, channel });
  else await decideQuote(c, p, await lockDocument(c, id, "quote"), { ...decision, channel: channel === "onsite" ? "on_site" : channel, selectedItemIds: b.selectedItemIds ?? [] });
  const s = await load(c, kind, id), tenant = await paperTenant(c, p), at = new Date(), staff = channel === "onsite" ? (await c.query("SELECT display_name AS n FROM app_user WHERE id = $1", [p.userId])).rows[0]?.n ?? "" : "";
  const chosen = s.items.filter((i) => b.selectedItemIds?.includes(i.id)).map((i) => i.name).join("\n");
  const proof = await renderPaper({
    title: "Unterschriftsnachweis", number: s.number, draft: false, createdAt: at, createdBy: staff, tenant, recipient: s.customer, facts: [["Datum", germanDate(today())]], codes: [], intro: `${s.name} ${s.number} wurde angenommen und unterschrieben.`,
    columns: [], layout: "fields", totals: [], closing: [],
    rows: [["Dokument", `${s.name} ${s.number}`], ["Betreff", s.title], ["Betrag", `${germanNumber(s.net, 2)} € netto, ${germanNumber(s.gross, 2)} € gesamt`], ["Gewählte Optionen", chosen], ["Weg", WAY[channel]], ["Link ausgestellt für", [request?.name, request?.email].filter(Boolean).join(", ")], ["Aufgenommen von", staff], ["Prüfsumme (SHA-256)", s.sha256]].filter((r) => r[1]) as string[][],
    signature: { heading: "Unterschrift", caption: "Unterschrieben von", name, at: new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "medium", timeZone: tenant.timeZone }).format(at), note: b.note?.trim() ?? "", image, remark: "Einfache elektronische Signatur, keine qualifizierte elektronische Signatur. Die Prüfsumme gehört zum Dokument vor der Unterschrift." },
  });
  const file = await signedCopy(s.file, proof, { name, day: germanDate(today()), image });
  await c.query(`INSERT INTO signature_proof (tenant_id, ${column[kind]}, request_id, channel, name, number, document_sha256, signature, file, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [p.tenantId, id, request?.id ?? null, channel, name, s.number, s.sha256, image, file, sha256(file)]);
  await c.query(`UPDATE signature_request SET status = CASE WHEN id = $2 THEN 'signed' ELSE 'withdrawn' END WHERE ${column[kind]} = $1 AND status = 'open'`, [id, request?.id ?? null]);
  return { status: "accepted" };
}

export const signedFile = async (c: Client, kind: Kind, id: string): Promise<{ number: string; file: Buffer }> => {
  const f = (await c.query(`SELECT number, file FROM signature_proof WHERE ${column[kind]} = $1`, [id])).rows[0];
  if (!f) throw new AppError(404, "NOT_FOUND");
  return { number: `${f.number}-unterschrieben`, file: f.file };
};

/** Summen eines Angebots mit den gewählten Optionen; ändert nichts */
async function optionTotals(c: Client, id: string, chosen: string[]) {
  const d = (await c.query(`SELECT d.*, ${DATES} FROM sales_document d WHERE d.id = $1`, [id])).rows[0] as DocumentRow | undefined;
  if (!d) throw new AppError(404, "NOT_FOUND");
  const t = salesTotals((await loadItems(c, d.id)).map((i) => ({ ...toLine(i), selected: chosen.includes(i.id) })), d.discount_percent, d.delivery_date ?? d.document_date, d.small_business);
  return { net: t.net, tax: t.tax, gross: t.gross };
}

const shaSchema = { type: "string", pattern: "^[0-9a-f]{64}$" } as const, imageSchema = { type: "string", maxLength: 400_000, description: "PNG als Base64" } as const, selection = { type: "array", maxItems: 200, uniqueItems: true, items: uuid } as const;
export const signatureSchema = imageSchema;
const signProps = { name: { type: "string", maxLength: 200 }, note: noteSchema, signature: imageSchema, sha256: shaSchema, selectedItemIds: selection };

export async function signingPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const staff = [["estimate", "repair-estimates", "repair", "repair"], ["quote", "sales/documents", "sales", "sales"]] as const;
  for (const [kind, path, tag, area] of staff) {
    const write = { permission: `${area}.write` }, tags = [tag], base = `/api/v1/${path}/:id`;
    app.post(`${base}/signature-request`, {
      config: write, schema: { tags, summary: "Persönlichen Link zum Ansehen und Unterschreiben erstellen; ein früherer Link wird ungültig. Der Link steht nur in dieser Antwort", params: idParams,
        body: { type: "object", additionalProperties: false, properties: { name: { type: "string", maxLength: 200 }, email: { type: "string", maxLength: 254 }, mail: { type: "boolean", description: "Link per E-Mail senden" }, confirmUndeliverable: confirmSchema } } },
    }, async (req, reply) => {
      const p = requirePrincipal(req), b = (req.body ?? {}) as { name?: string; email?: string; mail?: boolean; confirmUndeliverable?: boolean };
      requireInternal(p);
      return reply.code(201).send(await db.asPrincipal(p, async (c) => {
        const s = await load(c, kind, idOf(req)), email = (b.email ?? s.email ?? "").trim().toLowerCase(), name = (b.name ?? "").trim() || s.contact;
        if (s.status !== "sent") throw new AppError(409, "STATE_INVALID");
        if (s.validUntil < today()) throw new AppError(409, kind === "estimate" ? "ESTIMATE_EXPIRED" : "QUOTE_EXPIRED");
        // Ein Vertragsschluss aus der Ferne braucht bei Verbrauchern Widerrufsbelehrung und Bestellschaltfläche; dafür gibt es die Unterschrift vor Ort
        await assertOnlineContract(c, s.partnerId);
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw invalid("email");
        if (b.mail && !email) throw invalid("email", "REQUIRED");
        if (b.mail) await assertDeliverable(c, email, b.confirmUndeliverable);
        await c.query(`UPDATE signature_request SET status = 'withdrawn' WHERE ${column[kind]} = $1 AND status = 'open'`, [s.id]);
        const token = randomBytes(32).toString("base64url"), url = new URL(`/portal/#/sign/${token}`, config.publicUrl).href;
        const { rows } = await c.query(
          `INSERT INTO signature_request (tenant_id, ${column[kind]}, document_sha256, token_hash, recipient_name, recipient_email, expires_at) VALUES ($1,$2,$3,$4,$5,$6,(($7::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin')) RETURNING id, expires_at`,
          [p.tenantId, s.id, s.sha256, sha256(token), name, email, s.validUntil]);
        const company = (await c.query("SELECT name FROM tenant WHERE id = $1", [p.tenantId])).rows[0].name;
        const mailed = b.mail ? await queueMail(c, await loadSettings(c), config, {
          template: "customer_signature", eventKey: `signature:${rows[0].id}`, recipient: { address: email, name, language: null }, partnerId: s.partnerId, secret: true,
          values: { "company.name": company, "customer.name": s.customer, "document.number": s.number, "document.title": s.title, "document.total": `${germanNumber(s.gross, 2)} €`, "document.valid": germanDate(s.validUntil), "sign.url": url },
        }) : false;
        return { id: rows[0].id, url, expiresAt: rows[0].expires_at.toISOString(), mailed };
      }));
    });
    app.post(`${base}/signature-request/withdraw`, { config: write, schema: { tags, summary: "Offenen Link sofort ungültig machen", params: idParams } }, async (req) => {
      const p = requirePrincipal(req);
      requireInternal(p);
      return db.asPrincipal(p, async (c) => {
        const { rowCount } = await c.query(`UPDATE signature_request SET status = 'withdrawn' WHERE ${column[kind]} = $1 AND status = 'open'`, [idOf(req)]);
        if (!rowCount) throw new AppError(409, "STATE_INVALID");
        return { status: "withdrawn" };
      });
    });
    app.post(`${base}/sign`, {
      config: write, bodyLimit: 600_000, schema: { tags, summary: "Unterschrift des Kunden vor Ort aufnehmen und damit annehmen; sha256 bindet sie an das gezeigte PDF und ersetzt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["name", "signature", "sha256"], properties: signProps } },
    }, async (req) => {
      const p = requirePrincipal(req);
      requireInternal(p);
      return db.asPrincipal(p, (c) => sign(c, p, kind, idOf(req), req.body as SignBody, "onsite"));
    });
    app.get(`${base}/signed.pdf`, { config: { permission: `${area}.read` }, schema: { tags, summary: "Unterschriebene Fassung mit Nachweisseite", params: idParams } }, async (req, reply) => {
      const p = requirePrincipal(req);
      requireInternal(p);
      const f = await db.asPrincipal(p, (c) => signedFile(c, kind, idOf(req)));
      return sendPdf(reply, f.number, f.file);
    });
    app.get(`/api/v1/portal/${kind === "estimate" ? "repair-estimates" : "quotes"}/:id/signed.pdf`, { config: { permission: `${area}.read` }, schema: { tags: ["portal"], summary: "Eigene unterschriebene Fassung", params: idParams } }, async (req, reply) => {
      const p = requirePrincipal(req);
      if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
      const f = await db.asPrincipal(p, (c) => elevated(c, p, async () => {
        if ((await load(c, kind, idOf(req))).partnerId !== p.partnerId) throw new AppError(404, "NOT_FOUND");
        return signedFile(c, kind, idOf(req));
      }));
      return sendPdf(reply, f.number, f.file);
    });
  }

  app.post("/api/v1/sales/documents/:id/sign-total", { config: { permission: "sales.read" }, schema: { tags: ["sales"], summary: "Summen mit den gewählten Optionen vor der Unterschrift; ändert nichts", params: idParams, body: { type: "object", additionalProperties: false, required: ["selectedItemIds"], properties: { selectedItemIds: selection } } } }, async (req) => {
    const p = requirePrincipal(req);
    requireInternal(p);
    return db.asPrincipal(p, (c) => optionTotals(c, idOf(req), (req.body as { selectedItemIds: string[] }).selectedItemIds));
  });

  // ── Persönlicher Link: ohne Anmeldung. Das Geheimnis steht im Rumpf, nie in der Adresse ──
  interface Link { id: string; kind: Kind; documentId: string; status: string; email: string; expired: boolean; name: string; sha256: string }
  const token = { type: "string", pattern: "^[\\w-]{43}$" } as const, open = { public: true, ...strict }, tags = ["signing"];
  async function viaLink<T>(value: string, fn: (c: Client, p: Principal, link: Link) => Promise<T>): Promise<T> {
    const hash = sha256(value), tenantId: string | null = (await db.pool.query("SELECT signature_link_tenant($1) AS id", [hash])).rows[0].id;
    if (!tenantId) throw new AppError(404, "LINK_INVALID");
    const p = systemPrincipal(tenantId);
    return db.asPrincipal(p, async (c) => {
      const r = (await c.query("SELECT *, expires_at < now() AS expired, now() > expires_at + interval '30 days' AS gone FROM signature_request WHERE token_hash = $1 FOR UPDATE", [hash])).rows[0];
      // Zurückgezogen oder lange abgelaufen: dieselbe Antwort wie bei einem falschen Link
      if (r.status === "withdrawn" || r.gone) throw new AppError(404, "LINK_INVALID");
      return fn(c, p, { id: r.id, kind: r.estimate_id ? "estimate" : "quote", documentId: r.estimate_id ?? r.quote_id, status: r.status, email: r.recipient_email, expired: r.expired, name: r.recipient_name, sha256: r.document_sha256 });
    });
  }
  const amount = { type: "string" } as const, str = { type: "string" } as const;
  app.post("/api/v1/sign/open", {
    config: open, schema: { tags, security: [], summary: "Dokument zum persönlichen Link anzeigen", body: { type: "object", additionalProperties: false, required: ["token"], properties: { token } },
      response: { 200: { type: "object", properties: {
        company: str, phone: str, email: str, state: { type: "string", enum: ["open", "signed", "declined", "expired", "closed"] }, name: str, document: str, number: str, title: str, validUntil: str, net: amount, tax: amount, gross: amount, sha256: str, decidedAt: { type: ["string", "null"] },
        items: { type: "array", items: { type: "object", properties: { id: str, name: str, description: str, quantity: amount, unit: str, net: amount, optional: { type: "boolean" } } } } } } } },
  }, async (req) => viaLink((req.body as { token: string }).token, async (c, p, link) => {
    const s = await load(c, link.kind, link.documentId), { issuer } = await paperTenant(c, p);
    await c.query("UPDATE signature_request SET opened_at = now() WHERE id = $1 AND opened_at IS NULL", [link.id]);
    const state = link.status !== "open" ? link.status : s.status !== "sent" || s.sha256 !== link.sha256 ? "closed" : link.expired ? "expired" : "open";
    return { company: issuer.name, phone: issuer.phone, email: issuer.email, state, name: link.name, document: s.name, number: s.number, title: s.title, validUntil: s.validUntil, net: s.net, tax: s.tax, gross: s.gross, sha256: link.sha256, items: s.items, decidedAt: s.decidedAt?.toISOString() ?? null };
  }));
  app.post("/api/v1/sign/document", { config: open, schema: { tags, security: [], summary: "PDF zum persönlichen Link; nach der Unterschrift die unterschriebene Fassung", body: { type: "object", additionalProperties: false, required: ["token"], properties: { token } } } }, async (req, reply) => {
    const f = await viaLink((req.body as { token: string }).token, async (c, _p, link) => {
      if (link.status === "signed") return signedFile(c, link.kind, link.documentId);
      const s = await load(c, link.kind, link.documentId);
      if (s.sha256 !== link.sha256) throw new AppError(409, "QUOTE_OUTDATED");
      return s;
    });
    return sendPdf(reply, f.number, f.file);
  });
  app.post("/api/v1/sign/total", { config: open, schema: { tags, security: [], summary: "Summen mit den gewählten Optionen; ändert nichts", body: { type: "object", additionalProperties: false, required: ["token", "selectedItemIds"], properties: { token, selectedItemIds: selection } } } }, async (req) => {
    const b = req.body as { token: string; selectedItemIds: string[] };
    return viaLink(b.token, async (c, _p, link) => {
      if (link.kind !== "quote") throw new AppError(404, "NOT_FOUND");
      return optionTotals(c, link.documentId, b.selectedItemIds);
    });
  });
  app.post("/api/v1/sign/decision", {
    config: open, bodyLimit: 600_000, schema: { tags, security: [], summary: "Über den persönlichen Link unterschreiben oder ablehnen", description: "Einfache elektronische Signatur. Fehler: 404 LINK_INVALID, 409 ESTIMATE_/QUOTE_ EXPIRED, OUTDATED, CONSUMER_ONLINE.",
      body: { type: "object", additionalProperties: false, required: ["token", "decision", "name", "sha256"], properties: { token, decision: { type: "string", enum: ["accept", "reject"] }, ...signProps } } },
  }, async (req) => {
    const { token: value, decision, ...b } = req.body as SignBody & { token: string; decision: "accept" | "reject" };
    return viaLink(value, async (c, p, link) => {
      const outdated = link.kind === "estimate" ? "ESTIMATE_OUTDATED" : "QUOTE_OUTDATED";
      if (link.status !== "open") throw new AppError(409, "STATE_INVALID");
      if (link.expired) throw new AppError(409, link.kind === "estimate" ? "ESTIMATE_EXPIRED" : "QUOTE_EXPIRED");
      if (b.sha256 !== link.sha256) throw new AppError(409, outdated);
      if (decision === "accept") await sign(c, p, link.kind, link.documentId, { ...b, signature: b.signature ?? "" }, "link", link);
      else {
        const no = { decision, name: b.name, sha256: b.sha256, channel: "link" as const, ...(b.note ? { note: b.note } : {}) };
        if (link.kind === "estimate") await decideEstimate(c, p, link.documentId, no);
        else await decideQuote(c, p, await lockDocument(c, link.documentId, "quote"), no);
        await c.query("UPDATE signature_request SET status = 'declined' WHERE id = $1", [link.id]);
      }
      // Hinweise an das Team schreibt der Hintergrunddienst
      if (link.kind === "estimate") {
        const { orderId } = await load(c, "estimate", link.documentId);
        await enqueue(c, p.tenantId, "repair.decision", `repair.decision:${link.documentId}`, orderId, { accepted: decision === "accept", subject: "estimate" });
      } else await enqueue(c, p.tenantId, "sales.decision", `sales.decision:${link.documentId}`, link.documentId);
      return { status: decision === "accept" ? "signed" : "declined" };
    });
  });
}
