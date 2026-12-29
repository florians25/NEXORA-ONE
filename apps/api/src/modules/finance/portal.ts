import { add } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams, paged, pageQuery, pageSql } from "../rest.ts";
import { createForm } from "../form.ts";
import { loadIssuer, loadStyle } from "../letterhead.ts";
import { loadBlob, sendBlob, today } from "./base.ts";
import { day, euro, postal } from "./documents.ts";
import { loadPartner } from "./invoices.ts";

// Kundensicht auf Rechnungen und offene Posten: nur eigene festgeschriebene Belege, feste Spalten.
// Mahnstufen, Mahnvermerke, Sperren, Ausbuchungen, interne Notizen und Kostenstellen gehören nie hinein.

/** $1 = Kunde, $2 = heute. Der Stand folgt dem offenen Betrag und der Fälligkeit; wer mit Karte bezahlt hat, ist nie überfällig. */
const INVOICE = `SELECT i.id, i.number, i.kind, i.title, i.invoice_date::text AS date, i.due_on::text AS "dueOn", i.service_from::text AS "serviceFrom", i.service_to::text AS "serviceTo", i.net_total AS net, i.tax_total AS tax, i.gross_total AS gross, i.currency, i.format,
  coalesce(o.open_amount, 0)::text AS open, i.pdf_file_id IS NOT NULL AS "hasPdf", i.xml_file_id IS NOT NULL AS "hasXml",
  CASE WHEN coalesce(o.open_amount, 0) = 0 THEN 'settled' WHEN o.open_amount < 0 THEN 'credit' WHEN o.due_on < $2::date AND i.payment_method NOT IN ('card', 'cash') THEN 'overdue' WHEN o.open_amount < o.amount THEN 'partial' ELSE 'open' END AS state,
  i.corrects_id AS "correctsId", (SELECT x.number FROM invoice x WHERE x.id = i.corrects_id) AS corrects
  FROM invoice i LEFT JOIN open_item o ON o.invoice_id = i.id WHERE i.partner_id = $1 AND i.status = 'issued'`;

/** Offene Posten eines Kunden mit Summen. Läuft mit internem Zugriff: der Kunde kommt immer aus der Sitzung. */
export async function customerOpenItems(c: Client, partnerId: string, limit?: number) {
  const now = today();
  const rows = (await c.query(
    `SELECT o.id, o.number, o.invoice_id AS "invoiceId", o.document_date::text AS date, o.due_on::text AS "dueOn", CASE WHEN o.discount_on >= $2::date THEN o.discount_on::text END AS "discountOn", o.discount_percent AS "discountPercent", o.amount, o.open_amount AS open,
            CASE WHEN o.open_amount < 0 THEN 'credit' WHEN o.due_on < $2::date AND coalesce(i.payment_method, '') NOT IN ('card', 'cash') THEN 'overdue' WHEN o.open_amount < o.amount THEN 'partial' ELSE 'open' END AS state
     FROM open_item o LEFT JOIN invoice i ON i.id = o.invoice_id WHERE o.partner_id = $1 AND o.side = 'receivable' AND o.open_amount <> 0 ORDER BY o.due_on, o.number`, [partnerId, now])).rows as { open: string; state: string }[];
  const sum = (list: { open: string }[]) => add("0", ...list.map((r) => r.open));
  return { total: sum(rows), overdue: sum(rows.filter((r) => r.state === "overdue")), count: rows.length, value: limit ? rows.slice(0, limit) : rows };
}

/** Kontoauszug zum heutigen Tag mit denselben festen Spalten wie die Liste; Mahnvermerke und interne Hinweise fehlen auch hier. */
async function statementPdf(c: Client, p: Principal, partnerId: string) {
  const { buyer } = await loadPartner(c, partnerId), seller = await loadIssuer(c, p), open = await customerOpenItems(c, partnerId), now = today(), right = "right" as const;
  const rows = open.value as { number: string; date: string; dueOn: string; amount: string; open: string; state: string }[];
  const form = createForm({ title: "Kontoauszug", issuer: seller, style: await loadStyle(c), created: new Date() });
  form.letterhead({ recipient: postal(buyer), facts: [["Stand", day(now)], ["Kunden-Nummer", buyer.number], ["Offene Belege", String(open.count)]] });
  form.paragraph(rows.length ? `Guten Tag,\n\ndiese Belege sind am ${day(now)} noch nicht ausgeglichen. Beträge mit Minus sind Guthaben zu Ihren Gunsten.` : `Guten Tag,\n\nam ${day(now)} sind alle Belege ausgeglichen.`);
  form.gap(12);
  if (rows.length) {
    form.table([{ title: "Beleg", width: 0.24 }, { title: "Datum", width: 0.14 }, { title: "Fällig", width: 0.14 }, { title: "Stand", width: 0.16 }, { title: "Betrag", width: 0.16, align: right }, { title: "Offen", width: 0.16, align: right }],
      rows.map((i) => ({ cells: [i.number, day(i.date), i.state === "credit" ? "" : day(i.dueOn), STATE[i.state] ?? "", i.state === "credit" ? "" : euro(i.amount), euro(i.open)], carry: i.open })));
    form.gap(8);
  }
  form.totals([...(open.overdue === "0.00" ? [] : [["Davon überfällig", euro(open.overdue)]] as [string, string][]), [open.total.startsWith("-") ? "Guthaben" : "Offen gesamt", euro(open.total.startsWith("-") ? open.total.slice(1) : open.total)]]);
  if (!open.total.startsWith("-") && open.total !== "0.00" && seller.iban) form.terms([["Bankverbindung", [seller.holder, `IBAN ${seller.iban.replace(/(.{4})(?=.)/g, "$1 ")}`, [seller.bic && `BIC ${seller.bic}`, seller.bankName].filter(Boolean).join(", ")].filter(Boolean).join("\n")], ["Verwendungszweck", "Bitte die Rechnungsnummern angeben."]]);
  form.paragraph("Zahlungen der letzten Tage können noch fehlen.");
  return { name: `Kontoauszug ${buyer.number} ${now}.pdf`, mime: "application/pdf", content: await form.finish(null) };
}
const STATE: Record<string, string> = { credit: "Guthaben", overdue: "überfällig", partial: "teilweise bezahlt", open: "offen" };

export function portalInvoiceRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const config = { permission: "invoice.read" }, tags = ["portal"];
  /** Die Tabellen sind für Kunden gesperrt. Jede Abfrage bindet deshalb den Kunden aus der Sitzung, nie einen Wert der Anfrage. */
  const customer = <T>(p: Principal, fn: (c: Client, partnerId: string) => Promise<T>) => db.asPrincipal(p, async (c) => {
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    return elevated(c, p, () => fn(c, p.partnerId!));
  });

  app.get("/api/v1/portal/invoices", { config, schema: { tags, summary: "Eigene Rechnungen mit Zahlungsstand, neueste zuerst", querystring: pageQuery } }, async (req) =>
    customer(requirePrincipal(req), async (c, partner) => paged((await c.query(`${INVOICE} ORDER BY i.invoice_date DESC, i.number DESC ${pageSql(req)}`, [partner, today()])).rows)));

  app.get("/api/v1/portal/invoices/:id", { config, schema: { tags, summary: "Eigene Rechnung mit Positionen, Zahlungen und Zahlungsweg", params: idParams } }, async (req) => customer(requirePrincipal(req), async (c, partner) => {
    const invoice = (await c.query(`${INVOICE} AND i.id = $3`, [partner, today(), idOf(req)])).rows[0];
    if (!invoice) throw new AppError(404, "NOT_FOUND");
    const list = async (sql: string, ...more: string[]) => (await c.query(sql, [invoice.id, ...more])).rows;
    // Bankverbindung wie auf dem Beleg: beim Festschreiben gemerkt, spätere Änderungen wirken nicht zurück
    const [terms] = await list(
      `SELECT i.payment_method AS "paymentMethod", i.discount_total AS "discountTotal", i.line_total AS "lineTotal", CASE WHEN o.open_amount > 0 AND o.discount_on >= $2::date AND o.discount_percent > 0 THEN o.discount_on::text END AS "discountOn", o.discount_percent AS "discountPercent",
              CASE WHEN i.seller ->> 'iban' <> '' THEN json_build_object('holder', i.seller ->> 'holder', 'iban', i.seller ->> 'iban', 'bic', i.seller ->> 'bic', 'bankName', i.seller ->> 'bankName') END AS bank
       FROM invoice i LEFT JOIN open_item o ON o.invoice_id = i.id WHERE i.id = $1`, today());
    return {
      ...invoice, ...terms,
      items: await list(`SELECT position, name, description, quantity, unit, unit_price AS "unitPrice", discount_percent AS "discountPercent", net_amount AS net, tax_rate AS "taxRate", tax_note AS "taxNote", service_from::text AS "serviceFrom", service_to::text AS "serviceTo" FROM invoice_item WHERE invoice_id = $1 ORDER BY position`),
      taxes: await list("SELECT rate, base, tax FROM invoice_tax WHERE invoice_id = $1 ORDER BY rate DESC, category"),
      // Reine Ausbuchungen sind eine interne Entscheidung und erscheinen nicht als Zahlung
      payments: await list(`SELECT p.paid_on::text AS "paidOn", p.kind, a.amount, a.discount FROM payment_allocation a JOIN payment p ON p.id = a.payment_id JOIN open_item o ON o.id = a.open_item_id WHERE o.invoice_id = $1 AND (a.amount <> 0 OR a.discount <> 0) ORDER BY a.created_at`),
      corrections: await list("SELECT id, number, kind FROM invoice WHERE corrects_id = $1 AND status = 'issued' ORDER BY invoice_date, number"),
    };
  }));

  for (const [kind, column] of [["pdf", "pdf_file_id"], ["xml", "xml_file_id"]] as const)
    app.get(`/api/v1/portal/invoices/:id/${kind}`, { config, schema: { tags, summary: kind === "pdf" ? "Eigene Rechnung als PDF" : "Eigene E-Rechnung als XML", params: idParams } }, async (req, reply) =>
      sendBlob(reply, await customer(requirePrincipal(req), async (c, partner) => loadBlob(c, (await c.query(`SELECT ${column} AS file FROM invoice WHERE id = $1 AND partner_id = $2 AND status = 'issued'`, [idOf(req), partner])).rows[0]?.file ?? null))));

  app.get("/api/v1/portal/open-items", { config, schema: { tags, summary: "Eigene offene Posten mit Summe und Überfälligem; ohne Mahnvermerke und interne Hinweise" } }, async (req) =>
    customer(requirePrincipal(req), (c, partner) => customerOpenItems(c, partner)));
  app.get("/api/v1/portal/open-items/pdf", { config, schema: { tags, summary: "Eigener Kontoauszug zum heutigen Tag als PDF" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return sendBlob(reply, await customer(p, (c, partner) => statementPdf(c, p, partner)));
  });
  app.get("/api/v1/finance/partners/:id/statement", { config: { permission: "finance.read" }, schema: { tags: ["finance"], summary: "Kontoauszug eines Kunden zum heutigen Tag als PDF, wie im Kundenportal", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return sendBlob(reply, await db.asPrincipal(p, (c) => statementPdf(c, p, idOf(req))));
  });
}
