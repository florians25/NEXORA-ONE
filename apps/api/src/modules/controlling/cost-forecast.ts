import {
  add, addDays, addMonths, CTL_COST_KINDS, CTL_COST_SOURCES, ctlAccrued, ctlCostClass, ctlCostGaps, ctlMonthShares, ctlWeighCost, divide, isZero, monthEnd, multiply, periodsUntil, subtract, sumOf,
  type CtlCostKind, type CtlCostSource, type CtlFigures, type CtlResult, type CtlScenario,
} from "@nexora/domain";
import type { Client } from "../../db.ts";
import { plannedItems } from "../contracts/analytics.ts";
import { COLUMNS, type ContractRow } from "../contracts/store.ts";
import { projectBudget } from "../projects/budget.ts";
import { PROJECT, type ProjectRow } from "../projects/store.ts";

// Kostenseite der Prognose. Jede Zeile nennt Quelle und Beleg und zählt genau einmal; was sich nicht eindeutig zuordnen lässt, steht unter `excluded`.

export interface CostItem { source: Exclude<CtlCostSource, "booked" | "plan">; kind: CtlCostKind; id: string | null; docType: string; number: string; label: string; partner: string; from: string; to: string; amount: string }
interface Excluded { key: string; count: number; amount: string }
const later = (a: string, b: string) => (a > b ? a : b);
/** Art wie in der Faktensicht: ohne Kunde und Projekt Gemeinkosten, Waren Material, sonst Fremdkosten */
const KIND = (assigned: string, goods: string) => `CASE WHEN NOT (${assigned}) THEN 'overhead' WHEN ${goods} THEN 'material' ELSE 'external' END AS kind`;

export async function collectCosts(c: Client, year: number, today: string): Promise<{ items: CostItem[]; wages: { day: string; amount: string }[]; excluded: Excluded[] }> {
  const items: CostItem[] = [], start = `${year}-01-01`, end = `${year}-12-31`, list = async (sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows;
  const skipped: Record<"stock_order" | "covered" | "unclassified", string[]> = { stock_order: [], covered: [], unclassified: [] };

  // Eingegangene, noch nicht freigegebene Rechnungen; mit der Freigabe wechseln sie zu den gebuchten Kosten. Lagerware wird erst bei der Ausgabe zu Kosten.
  for (const r of await list(
    `SELECT h.id, h.number, i.name AS label, b.name AS partner, coalesce(i.service_from, h.service_from, h.invoice_date)::text AS "from", coalesce(i.service_to, h.service_to, i.service_from, h.service_from, h.invoice_date)::text AS "to",
            supplier_item_cost(h.kind, i.net_amount)::numeric(14,2) AS amount, i.category = 'goods' AND coalesce(a.stocked, false) AS stock, ${KIND("s.partner_id IS NOT NULL", "i.category = 'goods'")}
     FROM supplier_invoice h JOIN supplier_invoice_item i ON i.invoice_id = h.id JOIN business_partner b ON b.id = h.supplier_id LEFT JOIN product a ON a.id = i.product_id
       LEFT JOIN purchase_order_item q ON q.id = i.order_item_id LEFT JOIN sales_item s ON s.id = q.sales_item_id
     WHERE h.status IN ('received', 'review') ORDER BY h.invoice_date, h.number, i.position`)) {
    const { stock, ...x } = r;
    if (stock) skipped.stock_order.push(r.amount); else items.push({ ...x, source: "invoice", docType: "supplier_invoice" });
  }
  // Offene Bestellungen nach nicht berechneter Menge; geprüfte und ungeprüfte Rechnungen zur Position mindern sie
  for (const r of await list(
    `SELECT h.id, h.number, i.name AS label, b.name AS partner, coalesce(i.confirmed_on, h.confirmed_on, i.expected_on, h.expected_on, $1::date)::text AS day, coalesce(a.stocked, false) AS stock,
            greatest(0, round(i.net_amount * (i.quantity - i.closed_quantity - coalesce(x.invoiced, 0)) / i.quantity, 2))::numeric(14,2) AS amount,
            ${KIND("s.partner_id IS NOT NULL OR EXISTS (SELECT 1 FROM project_commitment m WHERE m.order_item_id = i.id)", "a.kind = 'goods'")}
     FROM purchase_order h JOIN purchase_order_item i ON i.order_id = h.id JOIN business_partner b ON b.id = h.supplier_id LEFT JOIN product a ON a.id = i.product_id LEFT JOIN sales_item s ON s.id = i.sales_item_id
       LEFT JOIN LATERAL (SELECT sum(CASE WHEN s.kind = 'credit_note' THEN -abs(y.quantity) ELSE y.quantity END) AS invoiced FROM supplier_invoice_item y JOIN supplier_invoice s ON s.id = y.invoice_id WHERE y.order_item_id = i.id AND s.status IN ('received', 'review', 'approved')) x ON true
     WHERE h.status IN ('approved', 'ordered') ORDER BY h.number, i.position`, [today])) {
    if (isZero(r.amount)) continue;
    const { stock, day, ...x } = r, on = later(day, today);
    if (stock) skipped.stock_order.push(r.amount); else items.push({ ...x, source: "purchase_order", docType: "purchase_order", from: on, to: on });
  }

  // Rechnungen je Lieferant, die einen erwarteten Betrag schon belegen; `loose`: noch nicht über eine Aufteilung einem Ziel zugeordnet
  const costs = await list(`SELECT r.*, r.first_on::text AS first, r.last_on::text AS last, b.name AS partner FROM ctl_recurring_cost r LEFT JOIN business_partner b ON b.id = r.supplier_id ORDER BY r.name`);
  const contracts = (await list(`SELECT ${COLUMNS}, b.name AS partner FROM contract k JOIN business_partner b ON b.id = k.partner_id WHERE k.status NOT IN ('draft', 'cancelled') AND (k.effective_end IS NULL OR k.effective_end >= $1)
    AND EXISTS (SELECT 1 FROM contract_item i WHERE i.contract_id = k.id AND i.planned_cost > 0) ORDER BY k.number`, [start])) as (ContractRow & { partner: string })[];
  const bills = await list(
    `SELECT h.supplier_id AS supplier, coalesce(i.service_from, h.service_from, h.invoice_date)::text AS "from", coalesce(i.service_to, h.service_to, i.service_from, h.service_from, h.invoice_date)::text AS "to",
            NOT EXISTS (SELECT 1 FROM cost_allocation a WHERE a.invoice_item_id = i.id AND a.status = 'approved') AS loose
     FROM supplier_invoice h JOIN supplier_invoice_item i ON i.invoice_id = h.id WHERE h.status IN ('received', 'review', 'approved') AND h.kind <> 'credit_note' AND h.supplier_id IN (SELECT supplier_id FROM ctl_recurring_cost UNION SELECT supplier_id FROM contract_item WHERE planned_cost > 0)
       AND coalesce(i.service_to, h.service_to, i.service_from, h.service_from, h.invoice_date) >= $1::date - 366`, [start]) as { supplier: string; from: string; to: string; loose: boolean }[];
  const billed = (supplier: string | null, from: string, to: string, loose: boolean) => !!supplier && bills.some((x) => x.supplier === supplier && x.from <= to && x.to >= from && (!loose || x.loose));

  // Vereinbarte Fremdkosten je Vertragsposition und Periode, bis eine Eingangsrechnung zugeordnet ist
  const done = new Map<string, string[]>();
  if (contracts.length) for (const r of await list("SELECT l.contract_item_id AS item, l.service_from::text AS day FROM cost_allocation_line l JOIN cost_allocation a ON a.id = l.allocation_id AND a.status = 'approved' WHERE l.contract_item_id IS NOT NULL AND l.contract_id = ANY($1::uuid[])", [contracts.map((k) => k.id)])) done.set(r.item, [...(done.get(r.item) ?? []), r.day]);
  const planned = await plannedItems(c, contracts.map((k) => k.id));
  for (const k of contracts) for (const i of planned.get(k.id) ?? []) {
    const stop = [k.effective_end, i.valid_to].filter((d): d is string => !!d).sort()[0] ?? null, open = later(i.valid_from, k.billing_from);
    if (stop && stop < k.start_date) continue;
    for (const x of periodsUntil({ start: k.start_date, end: stop, intervalMonths: i.interval_months, alignment: i.alignment }, end)) {
      const from = later(x.from, open);
      if (x.to < start || x.to < from || done.get(i.id)?.some((d) => d >= x.fullFrom && d <= x.fullTo)) continue;
      const amount = subtract(ctlAccrued(i.planned_cost, x.fullFrom, x.fullTo, x.to), ctlAccrued(i.planned_cost, x.fullFrom, x.fullTo, addDays(from, -1)));
      // Eine Rechnung des Lieferanten ohne Zuordnung zählt bereits als Kosten: im Zweifel nicht doppelt
      if (billed(i.supplier_id, from, x.to, true)) { skipped.covered.push(amount); continue; }
      items.push({ source: "contract", kind: "external", id: k.id, docType: "contract", number: k.number, label: i.name, partner: k.partner, from, to: x.to, amount });
    }
  }

  const wages: { day: string; amount: string }[] = [], month = `${today.slice(0, 7)}-01`;
  for (const r of costs) {
    if (r.cost_type === "none") continue;
    const net = divide(multiply([r.amount, "100"], 2), add("100", r.tax_percent)), missing: string[] = [];
    for (let n = 0, day = r.first as string; day <= end && (!r.last || day <= r.last); day = addMonths(r.first, ++n * r.interval_months)) {
      // Monatliches zählt im Monat der Zahlung, längere Rhythmen verteilen sich auf ihren Zeitraum
      const monthly = r.interval_months === 1 || r.cost_type === "personnel", from = monthly ? `${day.slice(0, 7)}-01` : day, to = monthly ? monthEnd(day) : addDays(addMonths(day, r.interval_months), -1);
      if (to < start) continue;
      if (r.cost_type === "open") { if (day >= later(today, start)) missing.push(net); continue; }
      if (r.cost_type === "personnel") { if (day >= month) wages.push({ day, amount: net }); continue; }
      if (r.supplier_id && billed(r.supplier_id, `${from.slice(0, 7)}-01`, to, false)) { if (day >= today) skipped.covered.push(net); continue; }
      // Ohne Lieferant gilt eine vergangene Zahlung als gebucht
      if (day < today && !r.supplier_id) continue;
      items.push({ source: "recurring", kind: "overhead", id: null, docType: "", number: "", label: r.name, partner: r.partner ?? "", from: monthly ? day : from, to: monthly ? day : to, amount: net });
    }
    if (missing.length) skipped.unclassified.push(sumOf(missing));
  }
  return { items, wages, excluded: Object.entries(skipped).map(([key, list]) => ({ key, count: list.length, amount: sumOf(list) })) };
}

/** Kosten je Szenario, Quelle und Monat. Gebuchtes kommt aus der Faktensicht, offene Beträge aus `list`, Löhne und Plan füllen nur Lücken. */
export function costForecast(months: string[], today: string, booked: CtlFigures[], plan: ReadonlyMap<string | null, CtlResult> | null, list: CostItem[], wages: { day: string; amount: string }[]) {
  const by = (of: (kind: CtlCostKind, m: number) => string) => Object.fromEntries(CTL_COST_KINDS.map((k) => [k, months.map((_, m) => of(k, m))])) as Record<CtlCostKind, string[]>;
  const past = by((k, m) => (k === "personnel" ? add(booked[m]!.labour!, booked[m]!.labour_internal!) : booked[m]![k]!));
  const target = plan && by((k, m) => { const x = plan.get(months[m]!); return x ? (k === "personnel" ? add(x.labour, x.labour_internal) : x[k]) : "0.00"; });
  const open = months.map((m) => m >= today.slice(0, 7)), pay = months.map((m) => sumOf(wages.filter((w) => w.day.slice(0, 7) === m).map((w) => w.amount)));
  return (s: CtlScenario) => {
    const rows = list.map((i) => { const weighted = ctlWeighCost(i.source, i.amount, s); return { ...i, weighted, shares: ctlMonthShares(weighted, i.from, i.to, months) }; });
    const sum = (m: number, pick: (r: (typeof rows)[number]) => boolean) => sumOf(rows.filter(pick).map((r) => r.shares[m]!));
    const gaps = ctlCostGaps(open, by((k, m) => add(past[k][m]!, sum(m, (r) => r.kind === k))), pay, target);
    const grid = months.map((_, m) => Object.fromEntries(CTL_COST_SOURCES.map((k) => [k, k === "booked" ? sumOf(CTL_COST_KINDS.map((x) => past[x][m]!)) : k === "plan" ? sumOf(CTL_COST_KINDS.map((x) => gaps.plan[x][m]!)) : add(sum(m, (r) => r.source === k), ...(k === "recurring" ? [gaps.wages[m]!] : []))])) as Record<CtlCostSource, string>);
    const sources = Object.fromEntries(CTL_COST_SOURCES.map((k) => [k, sumOf(grid.map((x) => x[k]))])) as Record<CtlCostSource, string>;
    const view = (x: Omit<CostItem, "source"> & { source: CtlCostSource; year: string }) => ({ ...x, class: ctlCostClass(x.source) });
    const rest = (source: "recurring" | "plan", kind: CtlCostKind, values: string[]) => (values.every(isZero) ? [] : [view({ source, kind, id: null, docType: "", number: "", label: "", partner: "", from: `${months[values.findIndex((v) => !isZero(v))]}-01`, to: monthEnd(`${months[values.findLastIndex((v) => !isZero(v))]}-01`), amount: sumOf(values), year: sumOf(values) })]);
    return {
      months: grid, sources, total: sumOf(Object.values(sources)),
      items: [...rows.map(({ shares, weighted: _, ...r }) => view({ ...r, year: sumOf(shares) })).filter((r) => !isZero(r.year)), ...rest("recurring", "personnel", gaps.wages), ...CTL_COST_KINDS.flatMap((k) => rest("plan", k, gaps.plan[k]))].sort((a, b) => a.from.localeCompare(b.from)),
      // Künftige Monate ganz ohne Personalkosten: Das Ergebnis wäre zu gut
      personnelMissing: months.some((m, i) => m > today.slice(0, 7) && isZero(sumOf([past.personnel[i]!, gaps.wages[i]!, gaps.plan.personnel[i]!]))),
    };
  };
}

/** Laufende Projekte bis Projektende; dieselben Zahlen wie im Projektbudget */
export async function projectForecasts(c: Client) {
  const value = [];
  for (const j of (await c.query(`SELECT ${PROJECT}, coalesce(j.planned_end, j.due_date)::text AS "endsOn" FROM project j WHERE j.status IN ('active', 'on_hold') AND NOT j.template ORDER BY coalesce(j.planned_end, j.due_date) NULLS LAST, j.number LIMIT 100`)).rows as (ProjectRow & { endsOn: string | null })[]) {
    const { total } = await projectBudget(c, j);
    value.push({ id: j.id, number: j.number, title: j.title, endsOn: j.endsOn, booked: total.actual, ordered: total.committed, assumed: subtract(subtract(total.forecast, total.actual), total.committed), costs: total.forecast, revenue: total.revenue, result: isZero(total.revenue) ? null : total.margin, state: total.state });
  }
  return { value };
}
