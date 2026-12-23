import type { FastifyInstance } from "fastify";
import { contractTerm, subtract, sumOf } from "@nexora/domain";
import { elevated, type Client, type Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams } from "../rest.ts";
import { COLUMNS, loadItems, runsOn, termRule, todayOf, versionOn, type ContractRow } from "./store.ts";

// Kundensicht auf Verträge. Die Tabellen sind für Kunden gesperrt; hier entsteht jede Antwort aus einer festen Feldliste.
// Kosten, Lieferanten, Margen, interne Notizen und Namen von Beschäftigten gehören nie hinein.

const VISIBLE = "k.partner_id = $1 AND k.status NOT IN ('draft', 'cancelled')";
const accountsOf = async (c: Client, contractIds: string[]) => (await c.query(
  `SELECT a.id, a.contract_id, a.name, a.unit, a.valid_from::text AS "validFrom", a.valid_to::text AS "validTo", a.planned_amount AS "plannedAmount", a.grant_amount AS "grantAmount", a.grant_interval_months AS "grantIntervalMonths",
          a.overdraft_rule AS "overdraftRule", a.rollover_rule AS "rolloverRule", a.rollover_limit AS "rolloverLimit", a.rollover_clause AS "rolloverClause",
          coalesce(sum(e.amount), 0)::numeric(14,2) AS balance, coalesce(sum(e.reserved), 0)::numeric(14,2) AS reserved
   FROM contract_account a LEFT JOIN contract_entry e ON e.account_id = a.id WHERE a.contract_id = ANY($1) AND a.active GROUP BY a.id ORDER BY a.valid_from, lower(a.name)`, [contractIds])).rows
  .map(({ contract_id, ...a }) => ({ contractId: contract_id as string, view: { ...a, free: subtract(a.balance, a.reserved) } }));

function head(k: ContractRow & { description: string; customer_reference: string }, today: string) {
  const term = contractTerm(termRule(k), today);
  return {
    id: k.id, number: k.number, title: k.title, kind: k.kind, status: k.status, startDate: k.start_date, endDate: k.effective_end, minTermMonths: k.min_term_months, renewalMonths: k.consumer ? 0 : k.renewal_months,
    noticeCount: k.notice_count, noticeUnit: k.notice_unit, termEnd: term.termEnd, noticeBy: term.noticeBy, earliestEnd: term.earliestEnd, renewsOn: term.renewsOn, consumer: k.consumer, monthlyValue: k.monthly_value, currency: "EUR",
  };
}

export function portalRoutes(app: FastifyInstance, db: Database) {
  const config = { permission: "contract.read" };
  const external = (req: Parameters<typeof requirePrincipal>[0]) => {
    const p = requirePrincipal(req);
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    return { p, partnerId: p.partnerId };
  };

  app.get("/api/v1/portal/contracts", { config, schema: { tags: ["portal"], summary: "Eigene Verträge mit Laufzeit und Guthaben; nur für Kunden, ohne Kosten und interne Angaben" } }, async (req) => {
    const { p, partnerId } = external(req);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const today = await todayOf(c, p);
      const rows = (await c.query(`SELECT ${COLUMNS} FROM contract k WHERE ${VISIBLE} ORDER BY k.status = 'ended', k.number`, [partnerId])).rows;
      const accounts = await accountsOf(c, rows.map((k) => k.id));
      return { value: rows.map((k) => ({ ...head(k, today), accounts: accounts.filter((a) => a.contractId === k.id).map((a) => a.view) })) };
    }));
  });

  app.get("/api/v1/portal/contracts/:id", {
    config, schema: { tags: ["portal"], summary: "Eigener Vertrag mit Positionen, Guthaben, Bewegungen und Verbrauch je Periode", params: idParams },
  }, async (req) => {
    const { p, partnerId } = external(req);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const today = await todayOf(c, p);
      const k = (await c.query(`SELECT ${COLUMNS} FROM contract k WHERE ${VISIBLE} AND k.id = $2`, [partnerId, idOf(req)])).rows[0];
      if (!k) throw new AppError(404, "NOT_FOUND");
      const items = (await loadItems(c, k.id)).filter((i) => !i.valid_to || i.valid_to >= i.valid_from).map((i) => {
        const v = versionOn(i.versions, today);
        return {
          id: i.id, name: i.name, description: i.description, unit: i.unit, quantity: v?.quantity ?? "0", minQuantity: v?.minQuantity ?? "0", unitPrice: i.price_model === "agreed" ? v?.unitPrice ?? null : null, discountPercent: v?.discountPercent ?? "0",
          priceModel: i.price_model, intervalMonths: i.interval_months, timing: i.timing, proration: i.proration, settlement: i.settlement, addon: i.addon, validFrom: i.valid_from, validTo: i.valid_to, active: runsOn(i, today),
          changes: i.versions.filter((x) => x.validFrom > today).map((x) => ({ validFrom: x.validFrom, quantity: x.quantity, unitPrice: i.price_model === "agreed" ? x.unitPrice : null })),
        };
      });
      const accounts = (await accountsOf(c, [k.id])).map((a) => a.view);
      const entries = (await c.query(
        `SELECT e.id, e.account_id AS "accountId", e.type, e.amount, e.reserved, e.balance_after AS "balanceAfter", e.booked_on::text AS "bookedOn", e.service_from::text AS "serviceFrom", e.service_to::text AS "serviceTo", e.document_label AS document, e.origin_id AS "originId",
                coalesce(e.detail ->> 'item', e.detail ->> 'activity', '') AS subject
         FROM contract_entry e WHERE e.contract_id = $1 ORDER BY e.seq DESC LIMIT 500`, [k.id])).rows;
      const usage = (await c.query(
        `SELECT account_id AS "accountId", to_char(coalesce(service_from, booked_on), 'YYYY-MM') AS period, (-sum(amount) FILTER (WHERE kind = 'use'))::numeric(14,2) AS consumed, (sum(amount) FILTER (WHERE kind = 'credit'))::numeric(14,2) AS credited FROM (
           -- Storno und Nachberechnung mindern den Verbrauch, zu dem sie gehören
           SELECT e.*, CASE WHEN 'consumption' IN (e.type, o.type) THEN 'use' WHEN e.type IN ('expiry', 'refund') THEN 'other' ELSE 'credit' END AS kind FROM contract_entry e LEFT JOIN contract_entry o ON o.id = e.origin_id
           WHERE e.contract_id = $1 AND e.amount <> 0) x GROUP BY 1, 2 ORDER BY 2 DESC, 1 LIMIT 120`, [k.id])).rows.map((u) => ({ ...u, consumed: u.consumed ?? "0.00", credited: u.credited ?? "0.00" }));
      const periods = (await c.query(
        `SELECT l.item_id AS "itemId", l.section_from::text AS "from", l.section_to::text AS "to", l.name, l.description, l.amount, l.settlement, l.kind FROM billing_run_line l
         WHERE l.contract_id = $1 AND l.status = 'done' AND l.withdrawn_at IS NULL AND l.item_id IS NOT NULL ORDER BY l.section_from DESC, l.name LIMIT 200`, [k.id])).rows;
      const services = (await c.query(
        `SELECT s.day::text AS day, s.state, s.minutes, s.consumed, a.unit, coalesce(o.number, t.number) AS document FROM service_settlement s LEFT JOIN contract_account a ON a.id = s.account_id
         LEFT JOIN service_order o ON o.id = s.order_id LEFT JOIN task t ON t.id = s.task_id
         WHERE s.contract_id = $1 AND s.status = 'active' AND s.source_type = 'time_entry' AND s.state <> 'not_billable' ORDER BY s.day DESC LIMIT 200`, [k.id])).rows;
      return {
        ...head(k, today), description: k.description, customerReference: k.customer_reference, items, accounts, entries, usage, periods, services, periodTotal: sumOf(periods.map((x) => x.amount)),
        // Anfrage statt Selbstbedienung: Aufladen und Verlängern beauftragt der Kunde über ein Ticket
        options: { refill: accounts.some((a) => a.unit === "money"), renewal: !!k.effective_end && k.status !== "ended" },
      };
    }));
  });
}
