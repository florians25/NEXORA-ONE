import type { FastifyInstance } from "fastify";
import { countsInTotal, salesTotals, type SalesTotals } from "@nexora/domain";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { isConsumer } from "../consumer.ts";
import { enqueue } from "../communication/jobs.ts";
import { idOf, idParams, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import { DATES, decideQuote, documentNumber, loadItems, lockDocument, toLine, type DocumentRow } from "./documents.ts";
import { sign, signatureSchema } from "../signing.ts";
import { today } from "./pricing.ts";

// Kundensicht auf Angebote. Die Tabellen sind für Kunden gesperrt; hier verlässt nur diese feste Spaltenliste den Dienst.
const VISIBLE = ["sent", "accepted", "rejected", "expired", "superseded"];
const str = { type: "string" } as const, nullableText = { type: ["string", "null"] } as const, amount = { type: "string", description: "Dezimalzahl als Zeichenkette" } as const;
const summary = {
  id: str, number: { type: "string", description: "mit Fassung, z. B. 3000001-F2" }, revision: { type: "integer" }, estimate: { type: "boolean", description: "Kostenvoranschlag: geschätzte Kosten statt Festpreis" }, title: str, status: { type: "string", enum: VISIBLE }, documentDate: str, validUntil: str, sentAt: str, decidedAt: nullableText,
  net: amount, tax: amount, gross: amount, currency: str, decidable: { type: "boolean", description: "kann jetzt angenommen oder abgelehnt werden (Status, Gültigkeit und Recht sales.accept)" }, consumer: { type: "boolean", description: "Verbraucher: Die Schaltfläche muss die Zahlungspflicht nennen" }, acceptable: { type: "boolean", description: "false: Angebot an Verbraucher; annehmen nur außerhalb des Portals" }, smallBusiness: { type: "boolean", description: "Aussteller weist keine Umsatzsteuer aus (§ 19 UStG)" },
} as const;
const listSchema = { type: "object", properties: { value: { type: "array", items: { type: "object", properties: summary } }, more: { type: "boolean" } } } as const;
const totalsShape = {
  subtotal: amount, discount: amount, net: amount, tax: amount, gross: amount, optionalNet: { ...amount, description: "Summe nicht gewählter optionaler Positionen" },
  taxes: { type: "array", items: { type: "object", properties: { rate: str, net: amount, tax: amount } } },
} as const;
const selection = { type: "array", maxItems: 200, uniqueItems: true, items: uuid } as const;
/** Ohne Kosten und Marge, die salesTotals mitrechnet */
const openTotals = (t: SalesTotals) => ({ subtotal: t.subtotal, discount: t.discount, net: t.net, tax: t.tax, gross: t.gross, optionalNet: t.optional, taxes: t.taxes.map(({ rate, net, tax }) => ({ rate, net, tax })) });
const detailSchema = {
  type: "object", properties: {
    ...summary, intro: str, closing: str, customerReference: str, deliveryDate: nullableText, contact: str,
    sha256: { type: "string", description: "Prüfsumme des PDF; für die Entscheidung unverändert zurücksenden" },
    ...totalsShape, discountPercent: amount,
    items: {
      type: "array", items: {
        type: "object", properties: {
          id: str, kind: { type: "string", enum: ["item", "text"] }, bundle: str, name: str, description: str, quantity: amount, unit: str, unitPrice: amount, discountPercent: amount, net: amount,
          optional: { type: "boolean" }, selected: { type: "boolean", description: "bei der Annahme gewählt" },
        },
      },
    },
    signed: { type: "boolean", description: "unterschriebene Fassung vorhanden" },
    decision: { type: ["object", "null"], properties: { decision: { type: "string", enum: ["accept", "reject"] }, name: str, note: str, at: str } },
  },
} as const;

/** Nur Angebote des eigenen Unternehmens, nur versendete. Die Bedingung steht hier und nicht in RLS, weil die Zeile interne Spalten trägt. */
const OWN = `d.kind = 'quote' AND d.partner_id = $1 AND d.status = ANY('{${VISIBLE.join(",")}}') AND d.sent_at IS NOT NULL`;

function requireCustomer(p: Principal): string {
  if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
  return p.partnerId;
}
async function ownQuote(c: Client, partnerId: string, id: string): Promise<DocumentRow> {
  const d = (await c.query(
    `SELECT d.*, ${DATES} FROM sales_document d WHERE ${OWN} AND d.id = $2`, [partnerId, id])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  return d;
}
async function head(c: Client, p: Principal, d: DocumentRow) {
  const items = await loadItems(c, d.id);
  const totals = salesTotals(items.map(toLine), d.discount_percent, d.delivery_date ?? d.document_date, d.small_business);
  const consumer = await isConsumer(c, d.partner_id);
  const lapsed = d.status === "sent" && d.valid_until! < today();
  return {
    items, totals, open: {
      id: d.id, number: documentNumber(d), revision: d.revision, estimate: d.estimate, title: d.title, status: lapsed ? "expired" : d.status, documentDate: d.document_date, validUntil: d.valid_until, sentAt: d.sent_at, decidedAt: d.decided_at,
      net: totals.net, tax: totals.tax, gross: totals.gross, currency: d.currency, decidable: d.status === "sent" && !lapsed && p.permissions.has("sales.accept"),
      acceptable: d.estimate || !consumer, consumer, smallBusiness: d.small_business,
    },
  };
}

export function portalQuoteRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/portal/quotes", {
    config: { permission: "sales.read" }, schema: { tags: ["portal"], summary: "Eigene versendete Angebote und Kostenvoranschläge, offene zuerst, dann neueste; abgelöste Fassungen eingeschlossen", querystring: pageQuery, response: { 200: listSchema } },
  }, async (req) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const { rows } = await c.query(
        `SELECT d.*, ${DATES} FROM sales_document d WHERE ${OWN} ORDER BY d.status = 'sent' DESC, d.sent_at DESC, d.id ${pageSql(req)}`, [partnerId]);
      const value = [], page = paged(rows);
      for (const d of page.value) value.push((await head(c, p, d)).open);
      return { value, more: page.more };
    }));
  });

  app.get("/api/v1/portal/quotes/:id", {
    config: { permission: "sales.read" }, schema: { tags: ["portal"], summary: "Eigenes Angebot mit Positionen, Summen und Prüfsumme des PDF", params: idParams, response: { 200: detailSchema } },
  }, async (req) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const d = await ownQuote(c, partnerId, idOf(req));
      const { items, totals, open } = await head(c, p, d);
      const file = (await c.query("SELECT sha256 FROM sales_file WHERE document_id = $1 AND kind = 'quote' ORDER BY sequence DESC LIMIT 1", [d.id])).rows[0];
      const contact = d.contact_id ? (await c.query("SELECT trim(first_name || ' ' || last_name) AS name FROM contact WHERE id = $1", [d.contact_id])).rows[0].name : "";
      return {
        ...open, intro: d.intro, closing: d.closing, customerReference: d.customer_reference, deliveryDate: d.delivery_date, contact, sha256: file.sha256,
        ...openTotals(totals), discountPercent: d.discount_percent,
        items: items.map((i) => ({
          id: i.id, kind: i.kind, bundle: i.bundle_name, name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unit_price, discountPercent: i.discount_percent, net: i.net_amount, optional: i.optional,
          selected: i.optional && countsInTotal(toLine(i)),
        })),
        decision: (await c.query(`SELECT decision, name, note, created_at AS at FROM quote_decision WHERE document_id = $1`, [d.id])).rows[0] ?? null,
        signed: Boolean((await c.query("SELECT 1 FROM signature_proof WHERE quote_id = $1", [d.id])).rowCount),
      };
    }));
  });

  app.post("/api/v1/portal/quotes/:id/totals", {
    config: { permission: "sales.read" },
    schema: {
      tags: ["portal"], summary: "Summen des eigenen Angebots mit den gewählten optionalen Positionen; ändert nichts",
      description: "Rechnet mit derselben Regel wie die Annahme, damit die Anzeige vor der Entscheidung auf den Cent stimmt.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["selectedItemIds"], properties: { selectedItemIds: selection } },
      response: { 200: { type: "object", properties: totalsShape } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p), selected = (req.body as { selectedItemIds: string[] }).selectedItemIds;
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const d = await ownQuote(c, partnerId, idOf(req)), items = await loadItems(c, d.id);
      if (selected.some((id) => !items.some((i) => i.id === id && i.optional && i.kind === "item"))) throw validationError([{ field: "selectedItemIds", code: "INVALID_VALUE" }]);
      return openTotals(salesTotals(items.map((i) => ({ ...toLine(i), selected: selected.includes(i.id) })), d.discount_percent, d.delivery_date ?? d.document_date, d.small_business));
    }));
  });

  app.get("/api/v1/portal/quotes/:id/pdf", {
    config: { permission: "sales.read" }, schema: { tags: ["portal"], summary: "PDF des eigenen Angebots, genau das versendete Dokument", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    const file = await db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const d = await ownQuote(c, partnerId, idOf(req));
      return (await c.query("SELECT number, file FROM sales_file WHERE document_id = $1 AND partner_id = $2 AND kind = 'quote' ORDER BY sequence DESC LIMIT 1", [d.id, partnerId])).rows[0];
    }));
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${file.number}.pdf"`).header("x-content-type-options", "nosniff").send(file.file);
  });

  app.post("/api/v1/portal/quotes/:id/decision", {
    config: { permission: "sales.accept" },
    schema: {
      tags: ["portal"], summary: "Angebot annehmen oder ablehnen",
      description: "Hält Name, Zeitpunkt, gewählte optionale Positionen und die Fassung fest. sha256 bindet die Entscheidung an genau das angesehene PDF und ersetzt If-Match. Das ist keine qualifizierte elektronische Signatur. Fehler: 409 QUOTE_EXPIRED, QUOTE_OUTDATED, TRANSITION_INVALID, CONSUMER_ONLINE.",
      params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["decision", "name", "sha256"],
        properties: {
          decision: { type: "string", enum: ["accept", "reject"] }, name: { type: "string", maxLength: 200 }, note: { type: "string", maxLength: 2000 }, selectedItemIds: selection,
          sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, signature: signatureSchema,
        },
      },
      response: { 200: { type: "object", properties: { status: { type: "string", enum: ["accepted", "rejected"] }, decidedAt: str } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    const body = req.body as { decision: "accept" | "reject"; name: string; note?: string; selectedItemIds?: string[]; sha256: string; signature?: string };
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      await ownQuote(c, partnerId, idOf(req));
      const d = await lockDocument(c, idOf(req), "quote");
      if (body.signature && body.decision === "accept") await sign(c, p, "quote", d.id, { ...body, signature: body.signature }, "portal");
      else await decideQuote(c, p, d, { ...body, channel: "portal" });
      // Hinweise schreibt nur der Hintergrunddienst
      await enqueue(c, p.tenantId, "sales.decision", `sales.decision:${d.id}`, d.id);
      const { rows } = await c.query("SELECT status, decided_at FROM sales_document WHERE id = $1", [d.id]);
      return { status: rows[0].status, decidedAt: rows[0].decided_at.toISOString() };
    }));
  });
}
