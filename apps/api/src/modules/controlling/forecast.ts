import {
  add, addMonths, compare, CTL_FORECAST_SOURCES, CTL_SCENARIOS, ctlChange, ctlForecastClass, ctlMonthShares, ctlWeigh, isZero, monthsOf, multiply, divide, netAfterDiscount, subtract, sumOf,
  type CtlForecastSource, type CtlScenario, type CtlScenarioKey,
} from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { internalPrincipal, todayOf } from "../contracts/store.ts";
import { oneOf, percent } from "../finance/base.ts";
import { toLine, type ItemRow } from "../sales/documents.ts";
import { assertVersion } from "../rest.ts";
import { openPeriods } from "./cash.ts";
import { factPeriods } from "./facts.ts";
import { planResults } from "./plans.ts";
import { rangeOf } from "./centers.ts";

// Umsatzprognose eines Kalenderjahres nach Leistungszeitraum. Jede Zeile zählt genau einmal: gebucht, vereinbart oder angenommen.

interface Item { source: Exclude<CtlForecastSource, "booked">; id: string | null; docType: string; number: string; label: string; partner: string; from: string; to: string; amount: string; probability: number }
interface Scenario extends CtlScenario { key: CtlScenarioKey; etag: string }
const loadScenarios = async (c: Client): Promise<Scenario[]> => {
  const rows = (await c.query(`SELECT key, 'W/"' || version || '"' AS etag, billable_percent AS billable, contract_percent AS contract, backlog_percent AS backlog, pipeline_percent AS pipeline, min_probability AS "minProbability" FROM ctl_scenario`)).rows as Scenario[];
  return CTL_SCENARIOS.map((key) => rows.find((r) => r.key === key)!);
};
const later = (a: string, b: string) => (a > b ? a : b);

/** Offener Auftragswert: bei Lagerartikeln nach nicht gelieferter Menge, sonst Position nach Rabatt abzüglich bereits Übergebenem */
export function openValue(i: ItemRow, discount: string): string {
  if (i.kind === "text" || (i.optional && !i.selected)) return "0.00";
  const net = netAfterDiscount(toLine(i), discount);
  if (i.stocked) return compare(i.delivered, i.quantity) >= 0 ? "0.00" : divide(multiply([net, subtract(i.quantity, i.delivered)], 6), i.quantity);
  if (isZero(i.billed_percent) ? compare(i.billed_quantity, i.quantity) >= 0 : compare(i.billed_percent, "100") >= 0) return "0.00";
  const rest = subtract(net, i.billed_amount);
  return compare(rest, "0") > 0 ? rest : "0.00";
}

async function collect(c: Client, year: number, today: string) {
  const items: Item[] = [], list = async (sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows, end = `${year}-12-31`;
  // Vorhandene Leistungen ohne Rechnung; Gesperrtes ist strittig und zählt nicht
  const billables = await list(
    `SELECT b.id, b.status, b.reference_type AS "docType", b.reference_id AS "docId", b.reference_label AS number, b.name AS label, p.name AS partner, b.service_from::text AS "from", b.service_to::text AS "to", b.net_amount AS amount
     FROM billable_item b JOIN business_partner p ON p.id = b.partner_id WHERE b.status IN ('open', 'drafted', 'blocked') ORDER BY b.service_to, b.id`);
  for (const b of billables) if (b.status !== "blocked") items.push({ source: "billable", id: b.docId, docType: b.docType, number: b.number, label: b.label, partner: b.partner, from: b.from, to: b.to, amount: b.amount, probability: 100 });
  // Nachträgliche Perioden werden erst nach ihrem Ende fällig; ein Jahr Vorlauf erfasst auch Jahresverträge, die über den Jahreswechsel laufen
  for (const l of await openPeriods(c, addMonths(end, 12))) items.push({ source: "contract", id: l.contractId, docType: "contract", number: l.number, label: l.name, partner: l.partner, from: l.from, to: l.to, amount: l.cash, probability: 100 });

  const orders = await list(
    `SELECT d.id, d.number, d.title, d.discount_percent AS discount, d.delivery_date::text AS day, b.name AS partner,
       EXISTS (SELECT 1 FROM document_flow f WHERE f.to_type = 'contract' AND (f.from_type = 'order' AND f.from_id = d.id OR f.from_type = 'quote' AND f.from_id IN (SELECT q.from_id FROM document_flow q WHERE q.from_type = 'quote' AND q.to_type = 'order' AND q.to_id = d.id))) AS contract
     FROM sales_document d JOIN business_partner b ON b.id = d.partner_id WHERE d.kind = 'order' AND d.status = 'open' ORDER BY d.number`);
  const lines = Map.groupBy(await list(
    `SELECT i.*, coalesce(a.stocked, false) AS stocked, p.ordered, p.scheduled, p.delivered, p.billed_quantity, p.billed_percent, p.billed_amount FROM sales_item i JOIN sales_item_progress p ON p.id = i.id LEFT JOIN product a ON a.id = i.product_id WHERE i.document_id = ANY($1::uuid[])`, [orders.map((o) => o.id)]) as (ItemRow & { document_id: string })[], (i) => i.document_id);
  let covered = "0.00", coveredCount = 0;
  for (const o of orders) {
    const amount = sumOf((lines.get(o.id) ?? []).map((i) => openValue(i, o.discount))), day = later(o.day ?? today, today);
    if (isZero(amount)) continue;
    // Aus dem Auftrag ist ein Vertrag entstanden: dessen Perioden stehen bereits in der Prognose
    if (o.contract) { covered = add(covered, amount); coveredCount++; continue; }
    items.push({ source: "backlog", id: o.id, docType: "order", number: o.number, label: o.title, partner: o.partner, from: day, to: day, amount, probability: 100 });
  }
  // Raten mit eigenem Betrag gibt es nur bei Projekten ohne Kundenauftrag; Raten auf Auftragspositionen stecken im Auftragsbestand
  for (const r of await list(
    `SELECT j.id, j.number, x.name AS label, b.name AS partner, coalesce(i.end_date, $1::date)::text AS day, x.amount FROM project_billing x JOIN project j ON j.id = x.project_id JOIN project_item i ON i.id = x.item_id JOIN business_partner b ON b.id = x.partner_id
     WHERE x.status = 'planned' AND x.amount IS NOT NULL AND j.status IN ('draft', 'active', 'paused') AND NOT j.template ORDER BY i.end_date, x.id`, [today]))
    items.push({ source: "project", id: r.id, docType: "project", number: r.number, label: r.label, partner: r.partner, from: later(r.day, today), to: later(r.day, today), amount: r.amount, probability: 100 });

  const chances = await list(
    `SELECT o.id, o.number, o.title AS label, b.name AS partner, o.expected_on::text AS day, o.expected_value AS amount, o.probability,
       EXISTS (SELECT 1 FROM sales_document d WHERE d.kind = 'order' AND d.status <> 'cancelled' AND (d.opportunity_id = o.id OR EXISTS (SELECT 1 FROM document_flow f JOIN sales_document q ON q.id = f.from_id WHERE f.from_type = 'quote' AND f.to_type = 'order' AND f.to_id = d.id AND q.opportunity_id = o.id))) AS ordered
     FROM opportunity o JOIN business_partner b ON b.id = o.partner_id WHERE o.closed_at IS NULL AND o.expected_value > 0 ORDER BY o.expected_on, o.number`);
  const dated = (o: { day: string | null }) => !!o.day && o.day >= today;
  for (const o of chances) if (!o.ordered && dated(o)) items.push({ source: "pipeline", id: o.id, docType: "opportunity", number: o.number, label: o.label, partner: o.partner, from: o.day, to: o.day, amount: o.amount, probability: o.probability });
  const group = (key: string, rows: { amount: string }[]) => ({ key, count: rows.length, amount: sumOf(rows.map((r) => r.amount)) });
  return {
    items, excluded: [group("blocked", billables.filter((b) => b.status === "blocked")), { key: "contract_order", count: coveredCount, amount: covered }, group("ordered", chances.filter((o) => o.ordered)), group("undated", chances.filter((o) => !o.ordered && !dated(o)))].filter((x) => x.count > 0),
  };
}

export async function forecast(c: Client, year: number, key: CtlScenarioKey, today: string) {
  const range = { from: `${year}-01-01`, to: `${year}-12-31` }, months = monthsOf(range), scenarios = await loadScenarios(c), { items, excluded } = await collect(c, year, today);
  const booked = (await factPeriods(c, { basis: "service", filters: {} }, months.map(rangeOf))).map((x) => x.figures.revenue!), plan = await planResults(c, range, "month");
  const compute = (s: Scenario) => {
    const rows = items.map((i) => { const weighted = ctlWeigh(i.source, i.amount, s, i.probability); return { ...i, weighted, shares: ctlMonthShares(weighted, i.from, i.to, months) }; });
    const by = Object.fromEntries(CTL_FORECAST_SOURCES.map((source) => [source, source === "booked" ? booked : months.map((_, m) => sumOf(rows.filter((r) => r.source === source).map((r) => r.shares[m]!)))])) as Record<CtlForecastSource, string[]>;
    return { rows, by, sources: Object.fromEntries(CTL_FORECAST_SOURCES.map((k) => [k, sumOf(by[k])])) as Record<CtlForecastSource, string>, total: sumOf(Object.values(by).flat()) };
  };
  const all = new Map(scenarios.map((s) => [s.key, compute(s)])), now = all.get(key)!, planned = plan && sumOf([...plan.values()].map((x) => x.revenue));
  let sum = "0.00", planSum = "0.00";
  return {
    today, year, scenario: key, plan: planned, excluded,
    scenarios: scenarios.map((s) => { const x = all.get(s.key)!; return { ...s, sources: x.sources, total: x.total, change: ctlChange("revenue", x.total, planned) }; }),
    months: months.map((month, m) => {
      const sources = Object.fromEntries(CTL_FORECAST_SOURCES.map((k) => [k, now.by[k][m]!])) as Record<CtlForecastSource, string>, total = sumOf(Object.values(sources)), own = plan ? plan.get(month)?.revenue ?? "0.00" : null;
      sum = add(sum, total); if (own) planSum = add(planSum, own);
      return { month, past: rangeOf(month).to < today, sources, total, cumulated: sum, plan: own, planCumulated: own && planSum, difference: own && subtract(total, own) };
    }),
    items: now.rows.map(({ shares, ...r }) => ({ ...r, class: ctlForecastClass(r.source), year: sumOf(shares), first: r.from.slice(0, 7) })).filter((r) => !isZero(r.year) || (r.from.slice(0, 4) === String(year) && !isZero(r.amount))),
  };
}

export function forecastRoutes(app: FastifyInstance, db: Database) {
  const tags = ["controlling"];
  app.get("/api/v1/controlling/forecast", {
    config: { permission: "controlling.read" }, schema: { tags, summary: "Umsatzprognose des Jahres: gebucht, vereinbart und angenommen je Monat gegen Plan", querystring: { type: "object", additionalProperties: false, required: ["year"], properties: { year: { type: "string", pattern: "^20\\d\\d$" }, scenario: oneOf(CTL_SCENARIOS) } } },
  }, async (req) => {
    const p = internalPrincipal(req), q = req.query as { year: string; scenario?: CtlScenarioKey };
    return db.asPrincipal(p, async (c) => {
      const today = await todayOf(c, p);
      if (Math.abs(Number(q.year) - Number(today.slice(0, 4))) > 1) throw validationError([{ field: "year", code: "INVALID_VALUE" }]);
      return forecast(c, Number(q.year), q.scenario ?? "expected", today);
    });
  });
  const FIELDS = { billable: "billable_percent", contract: "contract_percent", backlog: "backlog_percent", pipeline: "pipeline_percent" } as const;
  app.put("/api/v1/controlling/forecast/scenarios/:key", {
    config: { permission: "controlling.write" }, schema: {
      tags, summary: "Gewichtung eines Szenarios", params: { type: "object", required: ["key"], properties: { key: oneOf(CTL_SCENARIOS) } },
      body: { type: "object", additionalProperties: false, required: [...Object.keys(FIELDS), "minProbability"], properties: { ...Object.fromEntries(Object.keys(FIELDS).map((k) => [k, percent])), minProbability: { type: "integer", minimum: 0, maximum: 100 } } },
    },
  }, async (req, reply) => {
    const b = req.body as CtlScenario, issues = (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).filter((k) => compare(b[k], k === "pipeline" ? "300" : "100") > 0).map((field) => ({ field, code: "INVALID_VALUE" }));
    if (issues.length) throw validationError(issues);
    await db.asPrincipal(internalPrincipal(req), async (c) => {
      const row = (await c.query("SELECT id, version FROM ctl_scenario WHERE key = $1 FOR UPDATE", [(req.params as { key: string }).key])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("UPDATE ctl_scenario SET billable_percent = $2, contract_percent = $3, backlog_percent = $4, pipeline_percent = $5, min_probability = $6 WHERE id = $1", [row.id, b.billable, b.contract, b.backlog, b.pipeline, b.minProbability]);
    });
    return reply.code(204).send();
  });
}
