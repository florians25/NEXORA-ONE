import type { FastifyInstance } from "fastify";
import { addDays, addMonths, compare, contractTerm, marginPercent, multiply, NOTIFICATION_EVENTS, periodsUntil, subtract, sumOf, daysBetween, divide } from "@nexora/domain";
import type { Client, Database } from "../../db.ts";
import { systemPrincipal, type Job } from "../communication/jobs.ts";
import { facts } from "../controlling/facts.ts";
import { planContracts } from "./billing.ts";
import { COLUMNS, internalPrincipal, refreshContract, termRule, todayOf, type ContractRow, type ItemRow } from "./store.ts";

export interface Alert { kind: string; key: string; severity: "high" | "medium"; contractId: string; number: string; partner: string; title: string; data: Record<string, string | null> }

const ACCOUNTS = `SELECT a.id, a.name, a.unit, a.contract_id AS "contractId", a.low_balance AS low, a.planned_amount AS planned, k.number, k.title, b.name AS partner,
    coalesce(s.balance, 0)::numeric(14,2) AS balance, coalesce(s.reserved, 0)::numeric(14,2) AS reserved, (coalesce(s.balance, 0) - coalesce(s.reserved, 0))::numeric(14,2) AS free, coalesce(s.moved, false) AS moved
  FROM contract_account a JOIN contract k ON k.id = a.contract_id JOIN business_partner b ON b.id = a.partner_id
  LEFT JOIN LATERAL (SELECT sum(amount) AS balance, sum(reserved) AS reserved, count(*) > 0 AS moved FROM contract_entry e WHERE e.account_id = a.id) s ON true
  WHERE a.active AND k.status IN ('active', 'paused', 'terminated')`;

type PlannedItem = Omit<ItemRow, "versions" | "planned_cost"> & { planned_cost: string };
/** Positionen mit geplanten Fremdkosten je Vertrag, ohne Preisfassungen */
export const plannedItems = async (c: Client, contracts: string[]): Promise<Map<string, PlannedItem[]>> => Map.groupBy((await c.query(
  "SELECT i.*, i.valid_from::text AS valid_from, i.valid_to::text AS valid_to FROM contract_item i WHERE contract_id = ANY($1::uuid[]) AND planned_cost > 0 ORDER BY position, created_at", [contracts])).rows as PlannedItem[], (i) => i.contract_id);

/** Fehlende und auffällige Lieferantenrechnungen: je Position mit geplanten Kosten die abgeschlossenen Perioden der letzten zwölf Monate. */
export async function plannedCosts(c: Client, contractId: string | null, today: string) {
  const contracts = (await c.query(`SELECT ${COLUMNS}, b.name AS partner FROM contract k JOIN business_partner b ON b.id = k.partner_id WHERE k.status NOT IN ('draft', 'cancelled') AND ($1::uuid IS NULL OR k.id = $1)
    AND EXISTS (SELECT 1 FROM contract_item i WHERE i.contract_id = k.id AND i.planned_cost > 0)`, [contractId])).rows as (ContractRow & { partner: string })[];
  const out: { contract: ContractRow & { partner: string }; itemId: string; name: string; supplierId: string | null; period: string; from: string; to: string; planned: string; actual: string; received: boolean }[] = [];
  const ids = contracts.map((k) => k.id), items = await plannedItems(c, ids), actuals = Map.groupBy((await c.query(
    `SELECT l.contract_item_id AS item, l.service_from::text AS day, l.amount FROM cost_allocation_line l JOIN cost_allocation a ON a.id = l.allocation_id AND a.status = 'approved' WHERE l.contract_id = ANY($1::uuid[]) AND l.contract_item_id IS NOT NULL`, [ids])).rows, (r) => r.item as string);
  for (const k of contracts) {
    for (const i of items.get(k.id) ?? []) {
      const end = [k.effective_end, i.valid_to].filter((d): d is string => !!d).sort()[0] ?? null;
      if (end && end < k.start_date) continue;
      const open = i.valid_from > k.billing_from ? i.valid_from : k.billing_from;
      for (const x of periodsUntil({ start: k.start_date, end, intervalMonths: i.interval_months, alignment: i.alignment }, today)) {
        if (x.to >= today || x.to < open || x.fullTo < addMonths(today, -12)) continue;
        const own = (actuals.get(i.id) ?? []).filter((a) => a.day >= x.fullFrom && a.day <= x.fullTo).map((a) => a.amount as string);
        out.push({ contract: k, itemId: i.id, name: i.name, supplierId: i.supplier_id, period: x.key, from: x.from, to: x.to, planned: i.planned_cost, actual: sumOf(own), received: own.length > 0 });
      }
    }
  }
  return out;
}

/** Alle offenen Warnungen aus echten Daten; dieselbe Quelle für Auswertung und Benachrichtigung. */
export async function alerts(c: Client, today: string): Promise<Alert[]> {
  const out: Alert[] = [];
  const contracts = (await c.query(`SELECT ${COLUMNS}, b.name AS partner FROM contract k JOIN business_partner b ON b.id = k.partner_id WHERE k.status IN ('active', 'paused', 'terminated') ORDER BY k.number`)).rows as (ContractRow & { partner: string })[];
  const about = (k: { id: string; number: string; partner: string; title: string }) => ({ contractId: k.id, number: k.number, partner: k.partner, title: k.title });
  for (const k of contracts) {
    const term = contractTerm(termRule(k), today);
    const end = k.effective_end ?? null;
    if (end && end <= addDays(today, 60)) out.push({ kind: "expiring", key: `expiring:${k.id}:${end}`, severity: end <= addDays(today, 14) ? "high" : "medium", ...about(k), data: { day: end } });
    else if (term.noticeBy && term.renewsOn && term.noticeBy >= today && term.noticeBy <= addDays(today, 45)) out.push({ kind: "notice", key: `notice:${k.id}:${term.noticeBy}`, severity: "medium", ...about(k), data: { day: term.noticeBy, renewsOn: term.renewsOn } });
  }
  const month = today.slice(0, 7);
  for (const a of (await c.query(ACCOUNTS)).rows) {
    const k = { id: a.contractId, number: a.number, partner: a.partner, title: a.title }, data = { account: a.name, unit: a.unit, free: a.free, limit: a.low };
    if (compare(a.free, "0") < 0) out.push({ kind: "overdrawn", key: `overdrawn:${a.id}:${month}`, severity: "high", ...about(k), data });
    else if (a.moved && a.low !== null && compare(a.free, a.low) <= 0) out.push({ kind: "low_balance", key: `low:${a.id}:${month}`, severity: "medium", ...about(k), data });
  }
  for (const x of (await c.query(
    `SELECT k.id, k.number, k.title, b.name AS partner, count(*)::int AS n, sum(s.billed_amount)::numeric(14,2) AS amount FROM service_settlement s JOIN contract k ON k.id = s.contract_id JOIN business_partner b ON b.id = k.partner_id
     WHERE s.status = 'active' AND s.state = 'over_quota' AND s.day >= date_trunc('month', $1::date) GROUP BY k.id, k.number, k.title, b.name`, [today])).rows)
    out.push({ kind: "overuse", key: `overuse:${x.id}:${month}`, severity: "medium", ...about(x), data: { count: String(x.n), amount: x.amount } });
  for (const x of await plannedCosts(c, null, today)) {
    const data = { item: x.name, from: x.from, to: x.to, planned: x.planned, actual: x.actual };
    // Zwei Wochen Karenz nach Periodenende
    if (!x.received && x.supplierId && x.to < addDays(today, -14)) out.push({ kind: "missing_invoice", key: `missing:${x.itemId}:${x.period}`, severity: "medium", ...about(x.contract), data });
    else if (x.received && compare(x.actual, multiply([x.planned, "1.2"])) > 0) out.push({ kind: "cost_increase", key: `cost:${x.itemId}:${x.period}`, severity: "high", ...about(x.contract), data });
  }
  return out;
}

/** Aufgabe "contract.watch": Status und Fristen fortschreiben, Hinweise ins Benachrichtigungszentrum. */
export async function watchContracts(c: Client, job: Job) {
  const p = systemPrincipal(job.tenant_id), today = await todayOf(c, p);
  const ids: string[] = [];
  for (const { id } of (await c.query("SELECT id FROM contract WHERE status IN ('active', 'paused', 'terminated') ORDER BY id")).rows) {
    await refreshContract(c, id, today);
    ids.push(id);
  }
  const due = (await planContracts(c, ids, today)).filter((x) => x.lines.length).length;
  const event = NOTIFICATION_EVENTS.find((e) => e.key === "contract_alert")!;
  const people = (await c.query(
    `SELECT m.user_id FROM membership m LEFT JOIN notification_preference n ON n.user_id = m.user_id AND n.event = 'contract_alert'
     WHERE m.active AND m.partner_id IS NULL AND coalesce(n.in_app, $1) AND EXISTS (SELECT 1 FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id AND r.permissions && '{contract.write,billing.run}')`, [event.app])).rows;
  const notify = (key: string, data: object) => c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, data) SELECT $1, unnest($2::uuid[]), 'contract_alert', $3, $4 ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`, [job.tenant_id, people.map((m) => m.user_id), `contract:${key}`, JSON.stringify(data)]);
  for (const a of await alerts(c, today)) await notify(a.key, { alert: a.kind, contractId: a.contractId, number: a.number, title: a.partner, ...a.data });
  if (due) await notify(`due:${today.slice(0, 7)}`, { alert: "billing_due", count: String(due) });
}

/** Umsatz und Kosten je Vertrag und Monat. Umsatz: abgerechnete Perioden einschließlich Kontoverbrauch; Kosten: freigegebene Aufteilungen. */
export async function marginRows(c: Client, contractId: string | null, from: string) {
  // Wie bei den Controllingfakten ohne verschachtelte Schleifen: Der Planer unterschätzt die Mengen unter Row Level Security
  return facts<{ id: string; number: string; title: string; partner: string; month: string; revenue: string; cost: string }>(c,
    `SELECT k.id, k.number, k.title, b.name AS partner, x.month, sum(x.revenue)::numeric(14,2) AS revenue, sum(x.cost)::numeric(14,2) AS cost FROM (
       SELECT contract_id, to_char(section_from, 'YYYY-MM') AS month, amount AS revenue, 0 AS cost FROM billing_run_line WHERE status = 'done' AND withdrawn_at IS NULL AND item_id IS NOT NULL AND section_from >= $2
       UNION ALL SELECT l.contract_id, to_char(l.service_from, 'YYYY-MM'), 0, l.amount FROM cost_allocation_line l JOIN cost_allocation a ON a.id = l.allocation_id AND a.status = 'approved' WHERE l.contract_id IS NOT NULL AND l.service_from >= $2) x
     JOIN contract k ON k.id = x.contract_id JOIN business_partner b ON b.id = k.partner_id WHERE $1::uuid IS NULL OR k.id = $1 GROUP BY k.id, k.number, k.title, b.name, x.month ORDER BY x.month, k.number`, [contractId, from]);
}
export const withMargin = (revenue: string, cost: string) => ({ revenue, cost, margin: subtract(revenue, cost), marginPercent: marginPercent(revenue, cost) });

export function analyticsRoutes(app: FastifyInstance, db: Database) {
  app.get("/api/v1/contracts/analytics", {
    config: { permission: "contract.read" }, schema: { tags: ["contracts"], summary: "Vertragskennzahlen aus gebuchten Daten; Kosten und Margen nur mit contract.internal" },
  }, async (req) => {
    const p = internalPrincipal(req);
    const internal = p.permissions.has("contract.internal");
    return db.asPrincipal(p, async (c) => {
      const today = await todayOf(c, p), yearAgo = addMonths(today, -12);
      const contracts = (await c.query(`SELECT ${COLUMNS}, b.name AS partner FROM contract k JOIN business_partner b ON b.id = k.partner_id WHERE k.status NOT IN ('draft', 'cancelled') ORDER BY k.number`)).rows as (ContractRow & { partner: string })[];
      const running = contracts.filter((k) => k.status !== "ended" && k.start_date <= today);
      const mrr = sumOf(running.map((k) => k.monthly_value));
      // Vertragswert: bis zum Ende der laufenden Bindung, unbefristet bis zum nächstmöglichen Ende
      let value = "0.00";
      const byKind = new Map<string, string[]>();
      for (const k of running) {
        const term = contractTerm(termRule(k), today), end = term.termEnd ?? term.earliestEnd;
        if (end >= today) value = sumOf([value, divide(multiply([k.monthly_value, String(daysBetween(today, end)), "12"], 2), "365", 2)]);
        byKind.set(k.kind, [...(byKind.get(k.kind) ?? []), k.monthly_value]);
      }
      const atStart = contracts.filter((k) => k.start_date <= yearAgo && (!k.effective_end || k.effective_end >= yearAgo));
      const lost = atStart.filter((k) => k.effective_end && k.effective_end < today);
      const margins = internal ? await marginRows(c, null, `${yearAgo.slice(0, 7)}-01`) : [];
      const perContract = Map.groupBy(margins, (m) => m.id), perMonth = Map.groupBy(margins, (m) => m.month);
      const total = (rows: typeof margins) => withMargin(sumOf(rows.map((r) => r.revenue)), sumOf(rows.map((r) => r.cost)));
      const list = await alerts(c, today);
      return {
        today, active: running.length, mrr, arr: multiply([mrr, "12"]), contractValue: value,
        churn: { base: atStart.length, lost: lost.length, percent: atStart.length ? divide(String(lost.length * 100), String(atStart.length), 1) : null },
        byKind: [...byKind].map(([kind, values]) => ({ kind, count: values.length, mrr: sumOf(values) })).sort((a, b) => compare(b.mrr, a.mrr)),
        accounts: (await c.query(`${ACCOUNTS} ORDER BY b.name, k.number`)).rows,
        alerts: internal ? list : list.filter((a) => !["missing_invoice", "cost_increase"].includes(a.kind)),
        margin: internal ? {
          total: total(margins), months: [...perMonth].map(([month, rows]) => ({ month, ...total(rows) })),
          contracts: [...perContract.values()].map((rows) => ({ id: rows[0]!.id, number: rows[0]!.number, title: rows[0]!.title, partner: rows[0]!.partner, ...total(rows) })).sort((a, b) => compare(a.margin, b.margin)),
          planned: (await plannedCosts(c, null, today)).map(({ contract, ...x }) => ({ ...x, contractId: contract.id, number: contract.number, partner: contract.partner, difference: subtract(x.actual, x.planned) })),
        } : null,
        // Zahlungen ohne verknüpften Finanzbeleg: Abgleich mit dem Finanzjournal steht aus
        unreconciled: internal ? (await c.query(
          `SELECT e.id, e.contract_id AS "contractId", k.number, b.name AS partner, e.amount, e.document_label AS document, e.booked_on::text AS "bookedOn" FROM contract_entry e JOIN contract k ON k.id = e.contract_id JOIN business_partner b ON b.id = e.partner_id
           WHERE e.type = 'payment' AND e.document_id IS NULL AND NOT EXISTS (SELECT 1 FROM contract_entry r WHERE r.origin_id = e.id AND r.type = 'reversal') ORDER BY e.seq DESC LIMIT 100`)).rows : [],
      };
    });
  });
}
