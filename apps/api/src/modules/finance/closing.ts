import { isZero, monthEnd, subtract } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { reverseChargeChecks, templates } from "./accounting.ts";
import { actorName, oneOf, string, today } from "./base.ts";
import { openDepreciation } from "./fixedassets.ts";
import { taxPeriodOn } from "./invoices.ts";
import { ledgerStart } from "./ledger.ts";

// Buchungsmonate mit Prüfliste. Die Liste sperrt nichts von sich aus: Wer trotz offener Punkte abschließt, begründet es.

export interface CloseCheck { key: string; count: number; amount?: string; severity: "error" | "warning" | "info"; route: string; query?: Record<string, string> }
/** Offene Punkte eines Monats; nur Einträge mit Befund zählen. */
export async function closeChecks(c: Client, month: string): Promise<CloseCheck[]> {
  const to = monthEnd(month), start = await ledgerStart(c), params = [month, to];
  const n = async (sql: string, values: unknown[] = params) => (await c.query(sql, values)).rows[0].n as number;
  const diff = async (side: string, role: string, sign: 1 | -1) => {
    // Posten und Sammelkonto müssen am heutigen Tag übereinstimmen; ein Stichtag in der Vergangenheit ist aus offenen Posten nicht ableitbar
    // Ältere und übernommene Posten zählen mit: Ihre Eröffnungswerte gehören aufs Sammelkonto, sonst weicht es bei jeder Zahlung ab
    const open = (await c.query("SELECT coalesce(sum(open_amount), 0)::text AS v FROM open_item WHERE side = $1", [side])).rows[0].v as string;
    const account = (await c.query("SELECT coalesce(sum(l.debit - l.credit), 0)::text AS v FROM journal_line l JOIN ledger_account a ON a.id = l.account_id AND a.role = $1", [role])).rows[0].v as string;
    return sign === 1 ? subtract(account, open) : subtract(open, account.startsWith("-") ? account.slice(1) : `-${account}`);
  };
  const receivable = await diff("receivable", "receivable", 1), payable = await diff("payable", "payable", -1);
  const transit = (await c.query("SELECT coalesce(sum(l.debit - l.credit), 0)::text AS v FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id AND a.role = 'transit' WHERE e.posted_on <= $1", [to])).rows[0].v as string;
  const due = (await templates(c)).filter((t) => t.nextOn && t.nextOn <= to).length;
  const vat = (await taxPeriodOn(c, to))?.scheme === "regular" && !(await c.query("SELECT 1 FROM vat_return WHERE period_from <= $1 AND period_to >= $2", params)).rowCount;
  const span = { from: month, to };
  return [
    { key: "unposted", count: await n("SELECT count(*)::int AS n FROM supplier_invoice v WHERE v.status = 'approved' AND v.invoice_date BETWEEN $1 AND $2 AND v.invoice_date >= $3 AND NOT EXISTS (SELECT 1 FROM journal_entry e WHERE e.source_type = 'supplier_invoice' AND e.source_id = v.id AND e.source_key NOT LIKE 'tax/%')", [...params, start]), severity: "error", route: "supplierInvoices" },
    { key: "undecided", count: await n("SELECT count(*)::int AS n FROM supplier_invoice WHERE status IN ('received', 'review') AND invoice_date BETWEEN $1 AND $2"), severity: "warning", route: "supplierInvoices" },
    { key: "unassigned", count: await n("SELECT count(DISTINCT e.id)::int AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id AND a.role = 'purchase' WHERE e.source_type = 'supplier_invoice' AND e.posted_on BETWEEN $1 AND $2 AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.reverses_id = e.id)"), severity: "warning", route: "finCoding", query: span },
    { key: "recipientTax", count: (await reverseChargeChecks(c, month, to)).length, severity: "warning", route: "finReports", query: { tab: "vat", ...span } },
    { key: "drafts", count: await n("SELECT count(*)::int AS n FROM invoice WHERE status = 'draft' AND coalesce(invoice_date, (created_at AT TIME ZONE 'Europe/Berlin')::date) BETWEEN $1 AND $2"), severity: "warning", route: "finInvoices", query: { status: "draft" } },
    { key: "bank", count: await n("SELECT count(*)::int AS n FROM bank_transaction WHERE status = 'open' AND booked_on BETWEEN $1 AND $2"), severity: "error", route: "finBank" },
    { key: "transit", count: isZero(transit) ? 0 : 1, amount: transit, severity: "warning", route: "finLedger", query: { tab: "balances", ...span } },
    { key: "receivables", count: isZero(receivable) ? 0 : 1, amount: receivable, severity: "error", route: "finOpenItems" },
    { key: "payables", count: isZero(payable) ? 0 : 1, amount: payable, severity: "error", route: "finOpenItems", query: { side: "payable" } },
    { key: "recurring", count: due, severity: "warning", route: "finTemplates" },
    { key: "depreciation", count: await openDepreciation(c, month), severity: "warning", route: "finAssets" },
    { key: "vat", count: vat ? 1 : 0, severity: "info", route: "finReports", query: { tab: "vat", ...span } },
  ];
}

export function closingRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"];
  const period = async (c: Client, id: string, lock = "") => {
    const x = (await c.query(`SELECT id, version, month::text, status, closed_by_name AS "closedBy", closed_at AS "closedAt", close_note AS "closeNote" FROM posting_period WHERE id = $1 ${lock}`, [id])).rows[0];
    if (!x) throw new AppError(404, "NOT_FOUND");
    return x as { id: string; version: number; month: string; status: string };
  };
  app.get("/api/v1/finance/ledger/periods", { config: read, schema: { tags, summary: "Buchungsmonate mit Stand" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT p.id, p.month::text, p.status, p.closed_by_name AS "closedBy", p.closed_at AS "closedAt", p.close_note AS "closeNote", p.version, (SELECT count(*)::int FROM journal_entry e WHERE date_trunc('month', e.posted_on) = p.month) AS entries FROM posting_period p ORDER BY p.month DESC`)).rows,
  })));
  app.get("/api/v1/finance/ledger/periods/:id", { config: read, schema: { tags, summary: "Buchungsmonat mit Prüfliste zum Abschluss", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const x = await period(c, idOf(req));
    return { ...x, to: monthEnd(x.month), checks: await closeChecks(c, x.month) };
  }));
  app.put("/api/v1/finance/ledger/periods/:id", { config: write, schema: { tags, summary: "Buchungsmonat abschließen oder wieder öffnen; offene Fehler verlangen eine Begründung. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["status"], properties: { status: oneOf(["open", "closed"]), note: string(1000) } } } }, async (req, reply) => {
    const p = requirePrincipal(req), { status, note = "" } = req.body as { status: string; note?: string };
    await db.asPrincipal(p, async (c) => {
      const x = await period(c, idOf(req), "FOR UPDATE");
      assertVersion(req.headers["if-match"], x.version);
      if (status === "closed") {
        if (x.month.slice(0, 7) > today().slice(0, 7)) throw new AppError(409, "STATE_INVALID");
        if (!note.trim() && (await closeChecks(c, x.month)).some((k) => k.severity === "error" && k.count)) throw new AppError(409, "CLOSE_REASON");
      }
      await c.query("UPDATE posting_period SET status = $2, closed_by_name = CASE WHEN $2 = 'closed' THEN $3 ELSE '' END, closed_at = CASE WHEN $2 = 'closed' THEN now() END, close_note = $4 WHERE id = $1", [x.id, status, await actorName(c, p), note.trim()]);
    });
    return reply.code(204).send();
  });
  // Arbeitsliste: Eingangsrechnungen mit Positionen auf dem Sammelkonto
  app.get("/api/v1/finance/ledger/coding", { config: read, schema: { tags, summary: "Eingangsrechnungen, die noch auf dem Sammelkonto stehen, höchstens 500", querystring: { type: "object", additionalProperties: false, properties: { from: { type: "string", format: "date" }, to: { type: "string", format: "date" } } } } }, async (req) => {
    const q = req.query as { from?: string; to?: string };
    return db.asPrincipal(requirePrincipal(req), async (c) => ({
      value: (await c.query(
        `SELECT v.id, v.number, v.supplier_number AS "supplierNumber", b.name AS supplier, v.invoice_date::text AS "invoiceDate", v.status, v.net_total::text AS "netTotal", count(*)::int AS open, min(i.name) AS "firstItem" FROM supplier_invoice v JOIN supplier_invoice_item i ON i.invoice_id = v.id JOIN business_partner b ON b.id = v.supplier_id
         LEFT JOIN supplier_invoice_account x ON x.invoice_item_id = i.id LEFT JOIN product a ON a.id = i.product_id LEFT JOIN product_group g ON g.id = a.group_id LEFT JOIN product_group h ON h.id = g.parent_id LEFT JOIN partner_finance f ON f.partner_id = v.supplier_id
         LEFT JOIN ledger_account z ON z.id = coalesce(x.account_id, g.expense_account_id, h.expense_account_id, f.expense_account_id)
         WHERE v.status IN ('received', 'review', 'approved') AND (z.id IS NULL OR z.role = 'purchase') AND v.invoice_date BETWEEN coalesce($1::date, '0001-01-01') AND coalesce($2::date, '9999-12-31') GROUP BY v.id, b.name ORDER BY v.invoice_date DESC, v.number LIMIT 500`, [q.from ?? null, q.to ?? null])).rows,
    }));
  });
}
