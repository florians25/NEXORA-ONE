import { add, subtract } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams } from "../rest.ts";
import { loadBlob, sendBlob, today } from "./base.ts";
import { smallBusinessState } from "./settings.ts";

// Finanzübersicht und Kundenportal

const WEEKS = 12;
async function overview(c: Client) {
  const now = today(), one = async (sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows[0], list = async (sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows;
  const buckets = await list(
    `SELECT side, CASE WHEN due_on >= $1::date THEN 'current' WHEN due_on >= $1::date - 30 THEN 'd30' WHEN due_on >= $1::date - 60 THEN 'd60' WHEN due_on >= $1::date - 90 THEN 'd90' ELSE 'older' END AS bucket, sum(open_amount)::text AS total, count(*)::int AS count
     FROM open_item WHERE open_amount <> 0 GROUP BY 1, 2`, [now]);
  // Kontostand nur aus eingelesenen CAMT-Auszügen; ohne sie beginnt die Vorschau bei null und sagt das dazu
  const balance = await one(
    `SELECT sum(x.closing_balance)::text AS total, count(*)::int AS known, (SELECT count(*)::int FROM bank_account WHERE active) AS accounts, min(x.created_at) AS oldest
     FROM (SELECT DISTINCT ON (bank_account_id) closing_balance, created_at FROM bank_statement WHERE closing_balance IS NOT NULL ORDER BY bank_account_id, created_at DESC) x`);
  const weeks = await list(
    `SELECT (date_trunc('week', $1::date) + make_interval(weeks => n))::date::text AS week, coalesce(sum(o.open_amount) FILTER (WHERE o.side = 'receivable'), 0)::text AS incoming, coalesce(sum(o.open_amount) FILTER (WHERE o.side = 'payable'), 0)::text AS outgoing
     FROM generate_series(0, ${WEEKS - 1}) n LEFT JOIN open_item o ON o.open_amount <> 0 AND greatest(o.due_on, $1::date) >= (date_trunc('week', $1::date) + make_interval(weeks => n))::date AND greatest(o.due_on, $1::date) < (date_trunc('week', $1::date) + make_interval(weeks => n + 1))::date
     GROUP BY n ORDER BY n`, [now]);
  let running = balance.total ?? "0.00";
  for (const w of weeks) { running = subtract(add(running, w.incoming), w.outgoing); w.balance = running; }
  const revenue = await list(
    `SELECT to_char(m, 'YYYY-MM') AS month, coalesce(sum(i.net_total), 0)::text AS net FROM generate_series(date_trunc('month', $1::date) - interval '11 months', date_trunc('month', $1::date), interval '1 month') m
     LEFT JOIN invoice i ON i.status = 'issued' AND date_trunc('month', i.invoice_date) = m GROUP BY m ORDER BY m`, [now]);
  const counts = await one(
    `SELECT (SELECT count(*)::int FROM invoice WHERE status = 'draft') AS drafts, (SELECT count(*)::int FROM billable_item WHERE status = 'open') AS billables, (SELECT coalesce(sum(net_amount), 0)::text FROM billable_item WHERE status = 'open') AS "billableNet",
            (SELECT count(*)::int FROM bank_transaction WHERE status = 'open') AS transactions, (SELECT count(*)::int FROM einvoice_inbound WHERE status = 'new') AS inbound, (SELECT count(*)::int FROM supplier_invoice WHERE status IN ('received', 'review')) AS "supplierInvoices",
            (SELECT count(*)::int FROM invoice_item x JOIN invoice i ON i.id = x.invoice_id WHERE i.status = 'draft' AND x.treatment IS NULL) AS "taxOpen", (SELECT count(*)::int FROM finance_release WHERE revoked_at IS NULL) > 0 AS released`);
  const due = await list(
    `SELECT o.id, o.side, o.number, o.invoice_id AS "invoiceId", b.name AS "partnerName", o.due_on::text AS "dueOn", o.open_amount AS open, $1::date - o.due_on AS days FROM open_item o JOIN business_partner b ON b.id = o.partner_id WHERE o.open_amount > 0 AND o.due_on <= $1::date + 14 ORDER BY o.due_on, o.number LIMIT 12`, [now]);
  const sum = (side: string, late = false) => add("0", ...buckets.filter((b) => b.side === side && (!late || b.bucket !== "current")).map((b) => b.total));
  return {
    day: now, receivable: { open: sum("receivable"), overdue: sum("receivable", true) }, payable: { open: sum("payable"), overdue: sum("payable", true) }, balance: subtract(sum("receivable"), sum("payable")), buckets, bank: balance, weeks, revenue, counts, due, smallBusiness: await smallBusinessState(c),
  };
}

const PORTAL = `SELECT i.id, i.number, i.kind, i.title, i.invoice_date::text AS date, i.due_on::text AS "dueOn", i.service_from::text AS "serviceFrom", i.service_to::text AS "serviceTo", i.net_total AS net, i.tax_total AS tax, i.gross_total AS gross, i.currency, i.format,
  coalesce(o.open_amount, 0)::text AS open, i.xml_file_id IS NOT NULL AS "hasXml", (SELECT x.number FROM invoice x WHERE x.id = i.corrects_id) AS corrects FROM invoice i LEFT JOIN open_item o ON o.invoice_id = i.id`;

export function overviewRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/finance/overview", { config: { permission: "finance.read" }, schema: { tags: ["finance"], summary: "Finanzübersicht: Fälligkeiten, Liquiditätsvorschau und Umsatz aus gebuchten Belegen" } }, async (req) => db.asPrincipal(requirePrincipal(req), overview));

  // ── Kundenportal: nur eigene festgeschriebene Belege, feste Spalten ──
  const config = { permission: "invoice.read" }, tags = ["portal"];
  /** Die Tabellen sind für Kunden gesperrt. Jede Abfrage bindet deshalb den Kunden aus der Sitzung, nie einen Wert der Anfrage. */
  const customer = <T>(p: Principal, fn: (c: Client, partnerId: string) => Promise<T>) => db.asPrincipal(p, async (c) => {
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    return elevated(c, p, () => fn(c, p.partnerId!));
  });
  app.get("/api/v1/portal/invoices", { config, schema: { tags, summary: "Eigene Rechnungen, neueste zuerst" } }, async (req) => customer(requirePrincipal(req), async (c, partner) => ({ value: (await c.query(`${PORTAL} WHERE i.partner_id = $1 AND i.status = 'issued' ORDER BY i.invoice_date DESC, i.number DESC LIMIT 500`, [partner])).rows })));
  app.get("/api/v1/portal/invoices/:id", { config, schema: { tags, summary: "Eigene Rechnung mit Positionen und Zahlungen", params: idParams } }, async (req) => customer(requirePrincipal(req), async (c, partner) => {
    const invoice = (await c.query(`${PORTAL} WHERE i.id = $1 AND i.partner_id = $2 AND i.status = 'issued'`, [idOf(req), partner])).rows[0];
    if (!invoice) throw new AppError(404, "NOT_FOUND");
    invoice.items = (await c.query(`SELECT position, name, description, quantity, unit, unit_price AS "unitPrice", discount_percent AS "discountPercent", net_amount AS net, tax_rate AS "taxRate", tax_note AS "taxNote", service_from::text AS "serviceFrom", service_to::text AS "serviceTo" FROM invoice_item WHERE invoice_id = $1 ORDER BY position`, [invoice.id])).rows;
    invoice.taxes = (await c.query("SELECT rate, base, tax FROM invoice_tax WHERE invoice_id = $1 ORDER BY rate DESC, category", [invoice.id])).rows;
    invoice.payments = (await c.query(`SELECT p.paid_on::text AS "paidOn", p.kind, a.amount, a.discount FROM payment_allocation a JOIN payment p ON p.id = a.payment_id JOIN open_item o ON o.id = a.open_item_id WHERE o.invoice_id = $1 ORDER BY a.created_at`, [invoice.id])).rows;
    return invoice;
  }));
  for (const [kind, column] of [["pdf", "pdf_file_id"], ["xml", "xml_file_id"]] as const)
    app.get(`/api/v1/portal/invoices/:id/${kind}`, { config, schema: { tags, summary: kind === "pdf" ? "Eigene Rechnung als PDF" : "Eigene E-Rechnung als XML", params: idParams } }, async (req, reply) =>
      sendBlob(reply, await customer(requirePrincipal(req), async (c, partner) => loadBlob(c, (await c.query(`SELECT ${column} AS file FROM invoice WHERE id = $1 AND partner_id = $2 AND status = 'issued'`, [idOf(req), partner])).rows[0]?.file ?? null))));
  app.get("/api/v1/portal/open-items", { config, schema: { tags, summary: "Eigene offene Posten; ohne Mahnvermerke und interne Hinweise" } }, async (req) => customer(requirePrincipal(req), async (c, partner) => {
    const value = (await c.query(`SELECT o.id, o.number, o.invoice_id AS "invoiceId", o.document_date::text AS date, o.due_on::text AS "dueOn", o.discount_on::text AS "discountOn", o.discount_percent AS "discountPercent", o.amount, o.open_amount AS open FROM open_item o WHERE o.partner_id = $1 AND o.side = 'receivable' AND o.open_amount <> 0 ORDER BY o.due_on, o.number`, [partner])).rows;
    return { total: add("0", ...value.map((v) => v.open)), value };
  }));
}
