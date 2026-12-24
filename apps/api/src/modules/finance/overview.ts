import { add, subtract } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { requirePrincipal } from "../auth.ts";
import { today } from "./base.ts";
import { smallBusinessState } from "./settings.ts";

// Finanzübersicht

const WEEKS = 12;
/** Auch vom Controlling genutzt, damit offene Posten und Umsatz nach Belegdatum nur einmal gerechnet werden */
export async function overview(c: Client) {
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

export function overviewRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/finance/overview", { config: { permission: "finance.read" }, schema: { tags: ["finance"], summary: "Finanzübersicht: Fälligkeiten, Liquiditätsvorschau und Umsatz aus gebuchten Belegen" } }, async (req) => db.asPrincipal(requirePrincipal(req), overview));
}
