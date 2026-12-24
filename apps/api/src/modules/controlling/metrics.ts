import { add, addMonths, compare, CTL_METRICS, ctlChange, ctlCompareRange, isZero, monthEnd, monthsOf, subtract, sumOf, type CtlBasis, type CtlFigures, type CtlRange } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { alerts, marginRows, withMargin } from "../contracts/analytics.ts";
import { overview as financeOverview } from "../finance/overview.ts";
import { projectBudget } from "../projects/budget.ts";
import { PROJECT, type ProjectRow } from "../projects/store.ts";
import { unbilled } from "./cash.ts";
import { factGroups, factPeriods, facts, factTotal, labelsOf, type FactQuery } from "./facts.ts";
import { utilisation } from "./people.ts";
import { planFigures } from "./plans.ts";
import { recurring } from "./recurring.ts";

export interface MetricQuery extends CtlRange { basis: CtlBasis; compare: "previous" | "year" }
const changes = (now: CtlFigures, before: CtlFigures) => Object.fromEntries(CTL_METRICS.map((m) => [m.key, ctlChange(m.key, now[m.key], before[m.key])]));
const monthRange = (month: string): CtlRange => ({ from: `${month}-01`, to: monthEnd(`${month}-01`) });
type Period = Awaited<ReturnType<typeof factPeriods>>[number];
/** Kennzahlen des Zeitraums mit Vergleich, Plan und zwölf Monaten Verlauf in einem Durchgang. Der Plan gilt nur ohne Filter oder für eine Kostenstelle. */
export async function headline(c: Client, q: FactQuery, mode: "previous" | "year", group?: "partner") {
  const range = ctlCompareRange(q, mode), end = monthEnd(q.to), months = monthsOf({ from: addMonths(`${end.slice(0, 7)}-01`, -11), to: end });
  const [current, before, ...past] = await factPeriods(c, q, [q, range, ...months.map(monthRange)], group) as [Period, Period, ...Period[]];
  const filters = Object.keys(q.filters), plan = filters.every((f) => f === "costCenterId") ? await planFigures(c, q, q.filters.costCenterId) : null;
  return {
    groups: { now: current.groups, before: before.groups },
    head: {
      figures: current.figures, issues: current.issues, compared: { ...range, figures: before.figures, changes: changes(current.figures, before.figures) },
      plan: plan && { figures: plan, changes: Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, ctlChange(k, current.figures[k as keyof CtlFigures], v)])) },
      months: months.map((month, i) => ({ month, ...past[i]!.figures })),
    },
  };
}

/** Laufende Projekte mit überschrittenem oder fast verbrauchtem Budget; Bewertung aus dem Projektmodul */
async function riskyProjects(c: Client) {
  const out = [];
  for (const j of (await c.query(`SELECT ${PROJECT} FROM project j WHERE j.status = 'active' AND NOT j.template ORDER BY j.updated_at DESC LIMIT 60`)).rows as ProjectRow[]) {
    const { total } = await projectBudget(c, j);
    if (total.state === "over" || total.state === "warn") out.push({ id: j.id, number: j.number, title: j.title, state: total.state, usedPercent: total.usedPercent, plan: total.plan, forecast: total.forecast });
  }
  return out;
}

export interface Action { key: string; severity: "high" | "medium" | "low"; count: number; amount: string | null; route: string; query: Record<string, string> }
export async function cockpit(c: Client, p: Principal, q: MetricQuery, today: string) {
  const base: FactQuery = { ...q, filters: {} }, { head, groups: { now, before } } = await headline(c, base, q.compare, "partner");
  const names = await labelsOf(c, "partner", [...now.keys(), ...before.keys()].map((k) => k ?? null));
  const partners = [...new Set([...now.keys(), ...before.keys()])].map((id) => {
    const [a, b] = [before.get(id)?.contribution ?? "0.00", now.get(id)?.contribution ?? "0.00"];
    return { id: id ?? null, name: names.get(id ?? null) ?? "", revenue: now.get(id)?.revenue ?? "0.00", contribution: b, before: a, difference: subtract(b, a) };
  });
  const size = (v: string) => v.replace("-", "");
  const finance = await financeOverview(c), open = await unbilled(c, today), mrr = await recurring(c, today, 12, null), projects = await riskyProjects(c), warnings = await alerts(c, today);
  const margins = [...Map.groupBy(await marginRows(c, null, `${addMonths(today, -12).slice(0, 7)}-01`), (m) => m.id).values()].map((rows) => withMargin(sumOf(rows.map((r) => r.revenue)), sumOf(rows.map((r) => r.cost)))).filter((m) => compare(m.margin, "0") < 0);
  const actions: Action[] = [
    { key: "overdue", severity: "high", count: finance.buckets.filter((b) => b.side === "receivable" && b.bucket !== "current").reduce((n, b) => n + (b.count as number), 0), amount: finance.receivable.overdue, route: "finOpenItems", query: { due: "overdue" } },
    { key: "project_over", severity: "high", count: projects.filter((x) => x.state === "over").length, amount: null, route: "projects", query: {} },
    { key: "project_warn", severity: "medium", count: projects.filter((x) => x.state === "warn").length, amount: null, route: "projects", query: {} },
    { key: "contract_loss", severity: "high", count: margins.length, amount: sumOf(margins.map((m) => m.margin)), route: "contractAnalytics", query: {} },
    { key: "unbilled_old", severity: "medium", count: open.total.old, amount: null, route: "ctlUnbilled", query: {} },
    { key: "periods", severity: "medium", count: open.periods.length, amount: open.total.periods, route: "billingRuns", query: {} },
    { key: "times", severity: "low", count: open.times.reduce((n, t) => n + t.count, 0), amount: null, route: "ctlUnbilled", query: {} },
    { key: "contract_alerts", severity: "medium", count: warnings.length, amount: null, route: "contractAnalytics", query: {} },
    { key: "unrated", severity: "medium", count: head.issues.unrated, amount: null, route: "projectSettings", query: {} },
    { key: "uncosted", severity: "low", count: head.issues.uncosted, amount: null, route: "stockMovements", query: {} },
    { key: "plan_missing", severity: "low", count: (await c.query("SELECT 1 FROM ctl_plan WHERE status = 'active' AND year = $1", [Number(today.slice(0, 4))])).rowCount ? 0 : 1, amount: null, route: "ctlPlanning", query: {} },
  ];
  return {
    today, range: { from: q.from, to: q.to }, basis: q.basis, ...head,
    top: [...partners].filter((x) => !isZero(x.revenue) || !isZero(x.contribution)).sort((a, b) => compare(b.contribution, a.contribution)).slice(0, 8),
    deviations: partners.filter((x) => !isZero(x.difference)).sort((a, b) => compare(size(b.difference), size(a.difference))).slice(0, 6),
    utilisation: await utilisation(c, p, q, today, null), recurring: { mrr: mrr.mrr, arr: mrr.arr, change: subtract(mrr.months.at(-1)!.end, mrr.months.at(-1)!.start) },
    receivable: finance.receivable, unbilled: open.total, bank: finance.bank.total, projects, actions: actions.filter((a) => a.count > 0),
  };
}

export type EntityType = "partner" | "contract" | "project" | "user";
const FILTER = { partner: "partnerId", contract: "contractId", project: "projectId", user: "userId" } as const;
export async function entity(c: Client, p: Principal, type: EntityType, id: string, q: MetricQuery, today: string) {
  const name = (await labelsOf(c, type, [id])).get(id);
  if (name === undefined) throw new AppError(404, "NOT_FOUND");
  const base: FactQuery = { ...q, filters: { [FILTER[type]]: id } };
  const groups = async (dimension: "contract" | "project" | "partner") => {
    const rows = await factGroups(c, base, [dimension]), names = await labelsOf(c, dimension, rows.map((r) => r.keys[0]!));
    return rows.map((r) => ({ id: r.keys[0], name: names.get(r.keys[0]!) ?? "", ...r.figures })).sort((a, b) => compare(b.contribution!, a.contribution!));
  };
  const out = { today, type, id, name, partnerId: null as string | null, range: { from: q.from, to: q.to }, basis: q.basis, ...(await headline(c, base, q.compare)).head };
  if (type === "partner") {
    const open = (await unbilled(c, today)).billables.find((b) => b.partnerId === id), receivable = (await c.query("SELECT coalesce(sum(open_amount), 0)::numeric(14,2) AS open, coalesce(sum(open_amount) FILTER (WHERE due_on < $2), 0)::numeric(14,2) AS overdue FROM open_item WHERE side = 'receivable' AND partner_id = $1", [id, today])).rows[0];
    return { ...out, contracts: await groups("contract"), projects: await groups("project"), receivable, unbilled: open ?? null, mrr: (await recurring(c, today, 1, id)).mrr };
  }
  if (type === "contract") {
    // Vertragsmarge aus der Vertragsauswertung; zusätzlich nach eigener Zeit, die dem Vertrag zugeordnet ist
    const from = `${addMonths(today, -12).slice(0, 7)}-01`, rows = await marginRows(c, id, from), labour = (await factTotal(c, { ...base, basis: "service", from, to: today })).figures.labour!;
    const margin = withMargin(sumOf(rows.map((r) => r.revenue)), sumOf(rows.map((r) => r.cost))), k = (await c.query("SELECT partner_id, monthly_value, status FROM contract WHERE id = $1", [id])).rows[0];
    return { ...out, partnerId: k.partner_id as string, margin: { from, to: today, ...margin, labour, afterLabour: withMargin(margin.revenue, add(margin.cost, labour)) }, monthlyValue: k.monthly_value as string };
  }
  if (type === "project") {
    const j = (await c.query(`SELECT ${PROJECT} FROM project j WHERE j.id = $1`, [id])).rows[0] as ProjectRow, budget = await projectBudget(c, j);
    return { ...out, partnerId: j.partner_id, budget: { total: budget.total, rows: budget.rows.map(({ etag: _, ...r }) => r) } };
  }
  return { ...out, partners: await groups("partner"), utilisation: await utilisation(c, p, q, today, id) };
}

// ── Abgleich ──
export interface Check { key: string; left: string; right: string; explained: string; difference: string; scope: "range" | "all"; available: boolean }
/** Stellt die Kennzahlen den Zahlen der Fachmodule gegenüber. Jede Differenz ungleich null ist ein Fehler, keine Ermessensfrage. */
export async function reconcile(c: Client, range: CtlRange): Promise<Check[]> {
  const one = async (sql: string, values: unknown[] = [range.from, range.to]) => (await facts<{ v: string }>(c, sql, values))[0]!.v;
  const check = (key: string, left: string, right: string, scope: Check["scope"] = "range", explained = "0.00", available = true): Check => ({ key, left, right, explained, difference: subtract(add(left, explained), right), scope, available });
  const booking = (await factTotal(c, { ...range, basis: "booking", filters: {} })).figures, start = (await c.query("SELECT ledger_from::text AS day FROM finance_settings")).rows[0]?.day as string | null;
  const out = [
    check("invoices", booking.revenue!, await one("SELECT coalesce(sum(net_total), 0)::numeric(14,2) AS v FROM invoice WHERE status = 'issued' AND invoice_date BETWEEN $1 AND $2")),
    check("journal", subtract(booking.revenue!, booking.advance!), await one(
      `SELECT coalesce(sum(l.credit - l.debit), 0)::numeric(14,2) AS v FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id JOIN invoice i ON e.source_type = 'invoice' AND i.id = e.source_id
       WHERE a.type = 'revenue' AND i.invoice_date BETWEEN $1 AND $2`), "range", "0.00", !!start && start <= range.from),
    check("purchases", await one("SELECT coalesce(sum(amount), 0)::numeric(14,2) AS v FROM ctl_fact WHERE doc_type = 'supplier_invoice' AND day BETWEEN $1 AND $2"),
      await one("SELECT coalesce(sum(supplier_item_cost(h.kind, i.net_amount)), 0)::numeric(14,2) AS v FROM supplier_invoice_item i JOIN supplier_invoice h ON h.id = i.invoice_id WHERE h.status = 'approved' AND h.invoice_date BETWEEN $1 AND $2"), "range",
      await one(`SELECT coalesce(sum(supplier_item_cost(h.kind, i.net_amount)), 0)::numeric(14,2) AS v FROM supplier_invoice_item i JOIN supplier_invoice h ON h.id = i.invoice_id JOIN product a ON a.id = i.product_id
        WHERE h.status = 'approved' AND h.invoice_date BETWEEN $1 AND $2 AND i.category = 'goods' AND a.stocked AND NOT EXISTS (SELECT 1 FROM cost_allocation x WHERE x.invoice_item_id = i.id AND x.status = 'approved')`)),
    check("contracts", await one("SELECT coalesce(sum(amount), 0)::numeric(14,2) AS v FROM ctl_fact WHERE doc_type = 'supplier_invoice' AND contract_id IS NOT NULL", []), sumOf((await marginRows(c, null, "0001-01-01")).map((r) => r.cost)), "all"),
  ];
  let expected = "0.00";
  for (const j of (await c.query(`SELECT ${PROJECT} FROM project j WHERE NOT j.template`)).rows as ProjectRow[]) expected = add(expected, (await projectBudget(c, j)).total.actual);
  out.push(check("projects", await one("SELECT coalesce(sum(amount), 0)::numeric(14,2) AS v FROM ctl_fact WHERE project_id IS NOT NULL AND measure IN ('material', 'external', 'labour')", []), expected, "all"));
  return out;
}
