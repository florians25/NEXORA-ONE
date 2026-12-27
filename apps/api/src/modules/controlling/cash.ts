import { add, addDays, addMonths, cashWeeks, compare, isZero, monday, negate, percentOf, sumOf, type CashClass } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { planContracts, type PlannedLine } from "../contracts/billing.ts";
import { taxPeriodOn } from "../finance/invoices.ts";
import { overview } from "../finance/overview.ts";

export interface CashRow { source: string; day: string; due: string; amount: string; certainty: CashClass; partner: string; number: string; label: string; type: string; id: string | null }
export interface CashSettings { version: number; weeks: number; opening_balance: string | null; opening_on: string | null; delay_days: number; old_percent: string; invoice_days: number; net_days: number; tax_percent: string; team_minimum: number }
export const loadCashSettings = async (c: Client): Promise<CashSettings> => (await c.query("SELECT *, opening_on::text AS opening_on FROM ctl_settings")).rows[0];
const later = (a: string, b: string) => (a > b ? a : b);

/** Offene Vertragsperioden bis zum Stichtag; dieselbe Rechnung wie der Abrechnungslauf, ohne zu buchen */
export async function openPeriods(c: Client, until: string): Promise<(PlannedLine & { contractId: string; number: string; title: string; partnerId: string; partner: string; cash: string; dueOn: string })[]> {
  const out = [];
  const partners = new Map((await c.query("SELECT k.id, b.name FROM contract k JOIN business_partner b ON b.id = k.partner_id WHERE k.status IN ('active', 'paused', 'terminated', 'ended')")).rows.map((r) => [r.id as string, r.name as string]));
  for (const { contract: k, lines } of await planContracts(c, [...partners.keys()], until))
    for (const l of lines) {
      // Gutschriften auf Kontingente und deren Verfall sind Kontobewegungen, keine Zahlungen
      if (!l.itemId) continue;
      // Perioden gegen ein Kundenkonto bringen nur den nicht gedeckten Teil als Rechnung
      const cash = l.settlement === "account" ? l.excess : l.amount;
      if (isZero(cash)) continue;
      const arrears = l.item && (l.item.price_model === "cost_plus" || l.item.timing === "arrears");
      out.push({ ...l, contractId: k.id, number: k.number, title: k.title, partnerId: k.partner_id, partner: partners.get(k.id)!, cash, dueOn: arrears ? l.to : l.from });
    }
  return out;
}

/**
 * Cashflow-Vorschau in Wochen. Sicherheit: firm = gebuchte offene Posten, planned = vereinbart (Verträge, Bestellungen, wiederkehrende Kosten, ungeprüfte Rechnungen),
 * estimated = angenommen (Fakturavorrat, sehr alte Forderungen).
 */
export async function cashflow(c: Client, today: string) {
  const s = await loadCashSettings(c), end = addDays(monday(today), s.weeks * 7 - 1), rows: CashRow[] = [], list = async (sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows;
  const finance = await overview(c);
  const scheme = (await taxPeriodOn(c, today))?.scheme;
  const gross = (net: string) => (scheme === "small_business" ? net : add(net, percentOf(net, s.tax_percent)));
  const push = (r: Omit<CashRow, "day"> & { day: string }) => { if (!isZero(r.amount) && r.day <= end) rows.push({ ...r, day: later(r.day, today) }); };

  let doubtful = "0.00", blocked = "0.00";
  for (const o of await list(
    `SELECT o.side, o.number, o.open_amount AS open, o.due_on::text AS due, o.due_on < $1::date - 90 AS old, o.payment_blocked, b.name AS partner, CASE WHEN o.invoice_id IS NOT NULL THEN 'invoice' WHEN o.supplier_invoice_id IS NOT NULL THEN 'supplier_invoice' ELSE '' END AS type, coalesce(o.invoice_id, o.supplier_invoice_id) AS id
     FROM open_item o JOIN business_partner b ON b.id = o.partner_id WHERE o.open_amount <> 0 ORDER BY o.due_on, o.number`, [today])) {
    const common = { due: o.due, partner: o.partner, number: o.number, label: "", type: o.type, id: o.id };
    if (o.side === "payable") {
      if (o.payment_blocked) blocked = add(blocked, o.open); else push({ ...common, source: "payable", day: o.due, amount: negate(o.open), certainty: "firm" });
    } else if (compare(o.open, "0") > 0 && o.old) {
      const expected = percentOf(o.open, s.old_percent);
      doubtful = add(doubtful, o.open, negate(expected));
      push({ ...common, source: "receivable_old", day: addDays(today, s.delay_days), amount: expected, certainty: "estimated" });
    } else push({ ...common, source: "receivable", day: compare(o.open, "0") > 0 ? addDays(later(o.due, today), s.delay_days) : o.due, amount: o.open, certainty: "firm" });
  }
  const terms = new Map((await list("SELECT b.id, t.net_days FROM business_partner b JOIN payment_term t ON t.id = b.payment_term_id")).map((r) => [r.id as string, r.net_days as number]));
  const net = (partnerId: string) => terms.get(partnerId) ?? s.net_days;
  // Offene Leistungen: je Kunde zusammengefasst, Rechnung nach der angenommenen Frist
  for (const b of await list(
    `SELECT b.partner_id, p.name AS partner, sum(b.net_amount)::text AS net, count(*)::int AS count FROM billable_item b JOIN business_partner p ON p.id = b.partner_id WHERE b.status IN ('open', 'drafted') GROUP BY 1, 2 ORDER BY 2`)) {
    const day = addDays(today, s.invoice_days + net(b.partner_id));
    push({ source: "billable", due: day, day: addDays(day, s.delay_days), amount: gross(b.net), certainty: "estimated", partner: b.partner, number: "", label: String(b.count), type: "", id: null });
  }
  for (const l of await openPeriods(c, end)) {
    const due = addDays(later(l.dueOn, today), net(l.partnerId));
    push({ source: "contract", due, day: addDays(due, s.delay_days), amount: gross(l.cash), certainty: "planned", partner: l.partner, number: l.number, label: l.name, type: "contract", id: l.contractId });
  }
  for (const i of await list(
    `SELECT h.id, h.number, h.supplier_id, b.name AS partner, h.gross_total AS gross, h.kind, coalesce(h.due_on, h.invoice_date + $1::int)::text AS due FROM supplier_invoice h JOIN business_partner b ON b.id = h.supplier_id WHERE h.status IN ('received', 'review') ORDER BY 7`, [s.net_days]))
    push({ source: "supplier_invoice", due: i.due, day: i.due, amount: i.kind === "credit_note" ? i.gross.replace("-", "") : negate(i.gross), certainty: "planned", partner: i.partner, number: i.number, label: "", type: "supplier_invoice", id: i.id });
  for (const o of await list(
    `SELECT h.id, h.number, h.supplier_id, b.name AS partner, t.net_days, max(coalesce(i.expected_on, h.expected_on, $1::date))::text AS expected,
            sum(greatest(0, round(i.net_amount * (i.quantity - i.closed_quantity - coalesce(x.invoiced, 0)) / i.quantity, 2)))::text AS net
     FROM purchase_order h JOIN purchase_order_item i ON i.order_id = h.id JOIN business_partner b ON b.id = h.supplier_id LEFT JOIN payment_term t ON t.id = h.payment_term_id
       LEFT JOIN LATERAL (SELECT sum(CASE WHEN s.kind = 'credit_note' THEN -abs(y.quantity) ELSE y.quantity END) AS invoiced FROM supplier_invoice_item y JOIN supplier_invoice s ON s.id = y.invoice_id WHERE y.order_item_id = i.id AND s.status IN ('received', 'review', 'approved')) x ON true
     WHERE h.status IN ('approved', 'ordered') GROUP BY h.id, h.number, h.supplier_id, b.name, t.net_days ORDER BY h.number`, [today])) {
    const day = addDays(later(o.expected, today), o.net_days ?? net(o.supplier_id));
    push({ source: "purchase_order", due: day, day, amount: negate(gross(o.net)), certainty: "planned", partner: o.partner, number: o.number, label: "", type: "purchase_order", id: o.id });
  }
  for (const r of await list("SELECT id, name, amount, interval_months, first_on::text AS first, last_on::text AS last FROM ctl_recurring_cost ORDER BY name"))
    for (let n = 0, day = r.first as string; day <= end && (!r.last || day <= r.last); day = addMonths(r.first, ++n * r.interval_months))
      if (day >= today) push({ source: "recurring", due: day, day, amount: negate(r.amount), certainty: "planned", partner: "", number: "", label: r.name, type: "", id: null });

  rows.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.source.localeCompare(b.source)));
  const opening = s.opening_balance ?? finance.bank.total ?? "0.00", weeks = cashWeeks(opening, rows, today, s.weeks);
  const lowest = weeks.reduce((a, w) => (compare(w.balance, a.balance) < 0 ? w : a), weeks[0]!);
  const blockedBillables = (await list("SELECT coalesce(sum(net_amount), 0)::text AS net, count(*)::int AS count FROM billable_item WHERE status = 'blocked'"))[0] as { net: string; count: number };
  return {
    today, opening, openingSource: s.opening_balance !== null ? "manual" : finance.bank.total === null ? "none" : "bank", openingOn: s.opening_on ?? finance.bank.oldest, weeks, lines: rows, lowest: { week: lowest.week, balance: lowest.balance },
    sources: [...Map.groupBy(rows, (r) => r.source)].map(([source, all]) => ({ source, certainty: all[0]!.certainty, count: all.length, amount: sumOf(all.map((r) => r.amount)) })),
    excluded: { doubtful, blockedPayables: blocked, blockedBillables: blockedBillables.net, blockedCount: blockedBillables.count },
    settings: { etag: `W/"${s.version}"`, weeks: s.weeks, openingBalance: s.opening_balance, openingOn: s.opening_on, delayDays: s.delay_days, oldPercent: s.old_percent, invoiceDays: s.invoice_days, netDays: s.net_days, taxPercent: s.tax_percent, teamMinimum: s.team_minimum },
  };
}

/** Nicht fakturierte Leistungen: Fakturavorrat je Kunde, nicht freigegebene abrechenbare Zeit und fällige Vertragsperioden */
export async function unbilled(c: Client, today: string) {
  const rows = (await c.query(
    `SELECT b.partner_id AS "partnerId", p.name AS partner, coalesce(sum(b.net_amount) FILTER (WHERE b.status = 'open'), 0)::numeric(14,2) AS open, coalesce(sum(b.net_amount) FILTER (WHERE b.status = 'drafted'), 0)::numeric(14,2) AS drafted,
            coalesce(sum(b.net_amount) FILTER (WHERE b.status = 'blocked'), 0)::numeric(14,2) AS blocked, count(*)::int AS count, min(b.service_to)::text AS oldest, ($1::date - min(b.service_to)) AS days
     FROM billable_item b JOIN business_partner p ON p.id = b.partner_id WHERE b.status IN ('open', 'blocked', 'drafted') GROUP BY 1, 2 ORDER BY sum(b.net_amount) DESC, 2`, [today])).rows as
    { partnerId: string; partner: string; open: string; drafted: string; blocked: string; count: number; oldest: string; days: number }[];
  const times = (await c.query(
    `SELECT e.partner_id AS "partnerId", p.name AS partner, round(sum(e.work_seconds + e.travel_seconds) / 60.0)::int AS minutes, count(*)::int AS count, min(e.day)::text AS oldest FROM time_entry e JOIN business_partner p ON p.id = e.partner_id
     WHERE e.billable AND e.status = 'recorded' GROUP BY 1, 2 ORDER BY 3 DESC`)).rows as { partnerId: string; partner: string; minutes: number; count: number; oldest: string }[];
  const periods = [...Map.groupBy(await openPeriods(c, today), (l) => l.contractId).values()].map((l) => ({ contractId: l[0]!.contractId, number: l[0]!.number, title: l[0]!.title, partnerId: l[0]!.partnerId, partner: l[0]!.partner, count: l.length, amount: sumOf(l.map((x) => x.cash)), oldest: l.map((x) => x.from).sort()[0]! }));
  const total = (key: "open" | "drafted" | "blocked") => sumOf(rows.map((r) => r[key]));
  return {
    today, billables: rows, times, periods,
    total: { open: total("open"), drafted: total("drafted"), blocked: total("blocked"), periods: sumOf(periods.map((x) => x.amount)), minutes: times.reduce((n, t) => n + t.minutes, 0), old: rows.filter((r) => r.days > 30).length },
  };
}
