import { add } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams } from "../rest.ts";
import { loadBlob, sendBlob, today } from "./base.ts";

// Kundensicht auf Rechnungen und offene Posten: nur eigene festgeschriebene Belege, feste Spalten.
// Mahnstufen, Mahnvermerke, Sperren, Ausbuchungen, interne Notizen und Kostenstellen gehören nie hinein.

/** $1 = Kunde, $2 = heute. Der Stand folgt allein dem offenen Betrag und der Fälligkeit. */
const INVOICE = `SELECT i.id, i.number, i.kind, i.title, i.invoice_date::text AS date, i.due_on::text AS "dueOn", i.service_from::text AS "serviceFrom", i.service_to::text AS "serviceTo", i.net_total AS net, i.tax_total AS tax, i.gross_total AS gross, i.currency, i.format,
  coalesce(o.open_amount, 0)::text AS open, i.pdf_file_id IS NOT NULL AS "hasPdf", i.xml_file_id IS NOT NULL AS "hasXml",
  CASE WHEN coalesce(o.open_amount, 0) = 0 THEN 'settled' WHEN o.open_amount < 0 THEN 'credit' WHEN o.due_on < $2::date THEN 'overdue' WHEN o.open_amount < o.amount THEN 'partial' ELSE 'open' END AS state,
  i.corrects_id AS "correctsId", (SELECT x.number FROM invoice x WHERE x.id = i.corrects_id) AS corrects
  FROM invoice i LEFT JOIN open_item o ON o.invoice_id = i.id WHERE i.partner_id = $1 AND i.status = 'issued'`;

/** Offene Posten eines Kunden mit Summen. Läuft mit internem Zugriff: der Kunde kommt immer aus der Sitzung. */
export async function customerOpenItems(c: Client, partnerId: string, limit?: number) {
  const now = today();
  const rows = (await c.query(
    `SELECT o.id, o.number, o.invoice_id AS "invoiceId", o.document_date::text AS date, o.due_on::text AS "dueOn", CASE WHEN o.discount_on >= $2::date THEN o.discount_on::text END AS "discountOn", o.discount_percent AS "discountPercent", o.amount, o.open_amount AS open,
            CASE WHEN o.open_amount < 0 THEN 'credit' WHEN o.due_on < $2::date THEN 'overdue' WHEN o.open_amount < o.amount THEN 'partial' ELSE 'open' END AS state
     FROM open_item o WHERE o.partner_id = $1 AND o.side = 'receivable' AND o.open_amount <> 0 ORDER BY o.due_on, o.number`, [partnerId, now])).rows as { open: string; state: string }[];
  const sum = (list: { open: string }[]) => add("0", ...list.map((r) => r.open));
  return { total: sum(rows), overdue: sum(rows.filter((r) => r.state === "overdue")), count: rows.length, value: limit ? rows.slice(0, limit) : rows };
}

export function portalInvoiceRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const config = { permission: "invoice.read" }, tags = ["portal"];
  /** Die Tabellen sind für Kunden gesperrt. Jede Abfrage bindet deshalb den Kunden aus der Sitzung, nie einen Wert der Anfrage. */
  const customer = <T>(p: Principal, fn: (c: Client, partnerId: string) => Promise<T>) => db.asPrincipal(p, async (c) => {
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    return elevated(c, p, () => fn(c, p.partnerId!));
  });

  app.get("/api/v1/portal/invoices", { config, schema: { tags, summary: "Eigene Rechnungen mit Zahlungsstand, neueste zuerst" } }, async (req) =>
    customer(requirePrincipal(req), async (c, partner) => ({ value: (await c.query(`${INVOICE} ORDER BY i.invoice_date DESC, i.number DESC LIMIT 500`, [partner, today()])).rows })));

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
}
