import {
  add, addMonths, compare, CTL_RESULT_COLUMNS, CTL_RESULT_ROWS, CTL_SPREADS, ctlCells, ctlCompareRange, ctlFigures, ctlResult, ctlResultSum, ctlSpread, monthEnd, monthsOf,
  type CtlBasis, type CtlCell, type CtlFigures, type CtlRange, type CtlResult, type CtlResultColumn, type CtlResultRow, type CtlSpread,
} from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { validationError } from "../../errors.ts";
import { internalPrincipal } from "../contracts/store.ts";
import { oneOf, sendBlob } from "../finance/base.ts";
import { day } from "../rest.ts";
import { MIME, toCsvFile, toXlsxFile, type Cell, type Sheet } from "./export.ts";
import { factSums, labelsOf } from "./facts.ts";
import { planResults } from "./plans.ts";

// Mehrstufige Deckungsbeitragsrechnung: Umsatz − Material − Fremdkosten = DB I, − Kundenzeit = DB II, − Gemeinkosten, interne Zeit und Umlage = DB III.

export interface ResultQuery extends CtlRange { basis: CtlBasis; compare: "previous" | "year"; column: CtlResultColumn; spread: CtlSpread; top: number }
export const ROW: Record<CtlResultRow, string> = {
  revenue: "Umsatz", material: "Materialeinsatz", external: "Fremdkosten", gross_profit: "Deckungsbeitrag I", labour: "Personalkosten", contribution: "Deckungsbeitrag II", overhead: "Gemeinkosten", labour_internal: "Interne Zeit", allocation: "Umlage", result: "Deckungsbeitrag III",
};
const COLUMN: Record<CtlResultColumn, string> = { month: "Monate", partner: "Kunden", contract: "Verträge", project: "Projekte", cost_center: "Kostenstellen", product_group: "Artikelgruppen", product: "Artikel" };
const SPREAD: Record<CtlSpread, string> = { revenue: "Umsatz", hours: "Kundenzeit", direct: "direkte Kosten" };
export const dayDe = (value: string) => value.split("-").reverse().join(".");
export const spanDe = (r: CtlRange) => `${dayDe(r.from)} – ${dayDe(r.to)}`;
export const wholeMonths = (r: CtlRange) => r.from.endsWith("-01") && r.to === monthEnd(r.to);

/** Umlagen festgeschriebener Läufe je Kostenstelle: Empfang positiv, Abgabe negativ; die Summe ist null */
export async function postedAllocations(c: Client, months: string[]): Promise<Map<string | null, string>> {
  return new Map((await c.query(
    `SELECT x.id, sum(x.amount)::text AS amount FROM ctl_alloc_line l JOIN ctl_alloc_run r ON r.id = l.run_id CROSS JOIN LATERAL (VALUES (l.receiver_id, l.amount), (l.sender_id, -l.amount)) x(id, amount)
     WHERE r.status = 'posted' AND r.month = ANY($1::date[]) GROUP BY x.id`, [months.map((m) => `${m}-01`)])).rows.map((r) => [r.id as string, r.amount as string]));
}

const loadSums = (c: Client, q: Omit<ResultQuery, "top" | "compare">) => factSums(c, { ...q, filters: {} }, [q.column === "product_group" ? "product" : q.column]);
async function groups(c: Client, q: Omit<ResultQuery, "top" | "compare">, rows: Awaited<ReturnType<typeof loadSums>>): Promise<Map<string | null, CtlResult>> {
  const byGroup = q.column === "product_group";
  const groupOf = byGroup ? new Map((await c.query("SELECT id, group_id FROM product")).rows.map((r) => [r.id as string, r.group_id as string | null])) : null;
  const figures = new Map<string | null, CtlFigures>([...Map.groupBy(rows, (r) => (groupOf ? groupOf.get(r.keys[0] ?? "") ?? null : r.keys[0] ?? null))].map(([key, list]) => [key, ctlFigures(list, q.basis)]));
  if (q.column === "month") return new Map([...figures].map(([key, f]) => [key, ctlResult(f)]));
  if (q.column === "cost_center") {
    const posted = q.basis === "service" && wholeMonths(q) ? await postedAllocations(c, monthsOf(q)) : new Map<string | null, string>(), empty = ctlFigures([], q.basis);
    return new Map([...new Set([...figures.keys(), ...posted.keys()])].map((key) => [key, ctlResult(figures.get(key) ?? empty, posted.get(key))]));
  }
  // Was einem Objekt direkt gehört, bleibt dort; nur der Rest ohne Zuordnung wird nach dem Schlüssel verteilt
  const weight = (f: CtlFigures) => (q.spread === "revenue" ? f.revenue! : q.spread === "hours" ? f.hours! : add(f.material!, f.external!, f.labour!));
  const weights = new Map([...figures].map(([key, f]) => [key, weight(f)])), none = figures.get(null);
  const spread = (key: "overhead" | "labour_internal") => ctlSpread(none?.[key] ?? "0.00", weights), overhead = spread("overhead"), internal = spread("labour_internal");
  return new Map([...figures].map(([key, f]) => [key, ctlResult({ ...f, overhead: add(key === null ? "0.00" : f.overhead!, overhead.get(key)!), labour_internal: add(key === null ? "0.00" : f.labour_internal!, internal.get(key)!) })]));
}

const LABELS = async (c: Client, column: CtlResultColumn, ids: (string | null)[]) => {
  if (column !== "product_group") return labelsOf(c, column, ids);
  return new Map<string | null, string>((await c.query("SELECT id, name FROM product_group WHERE id = ANY($1::uuid[])", [ids.filter((x) => x)])).rows.map((r) => [r.id as string, r.name as string]));
};
export interface ResultColumn { key: string | null; label: string; cells: Record<CtlResultRow, CtlCell> }
export async function result(c: Client, q: ResultQuery) {
  if (q.column === "month" && monthsOf(q).length > 36) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
  const other = ctlCompareRange(q, q.compare), rows = await loadSums(c, q), now = await groups(c, q, rows), earlier = { ...q, ...other }, before = await groups(c, earlier, await loadSums(c, earlier));
  const plan = q.column === "month" || q.column === "cost_center" ? await planResults(c, q, q.column, q.column === "cost_center" && q.basis === "service") : null, planTotal = plan ?? await planResults(c, q, "month"), zero = ctlResult(ctlFigures([], q.basis));
  // Ein Monat steht dem entsprechenden Monat des Vergleichszeitraums gegenüber; bei angebrochenen Monaten gibt es keinen eindeutigen
  const shift = q.compare === "year" ? 12 : monthsOf(q).length, comparable = q.column !== "month" || q.compare === "year" || wholeMonths(q);
  const past = q.column === "month" ? new Map([...before].map(([key, v]) => [addMonths(`${key}-01`, shift).slice(0, 7), v])) : before;
  const keys: (string | null)[] = q.column === "month" ? monthsOf(q) : [...new Set([...now.keys(), ...past.keys(), ...(plan?.keys() ?? [])])];
  const labels = await LABELS(c, q.column, keys), size = (v: CtlResult) => (compare(v.revenue, "0") > 0 ? v.revenue : "0"), costs = (v: CtlResult) => add(v.material, v.external, v.labour, v.overhead, v.labour_internal);
  const all = keys.map((key) => ({ key, label: labels.get(key) ?? "", now: now.get(key) ?? zero, before: comparable ? past.get(key) ?? zero : null, plan: plan && (plan.get(key) ?? zero) }))
    .filter((x) => q.column === "month" || [x.now, x.before, x.plan].some((v) => v && CTL_RESULT_ROWS.some((r) => compare(v[r], "0") !== 0)));
  if (q.column !== "month") all.sort((a, b) => Number(a.key === null) - Number(b.key === null) || compare(size(b.now), size(a.now)) || compare(costs(b.now), costs(a.now)) || a.label.localeCompare(b.label, "de"));
  const sum = (list: typeof all, of: (x: (typeof all)[number]) => CtlResult | null) => (list.some((x) => of(x) === null) ? null : ctlResultSum(list.map((x) => of(x)!)));
  // „Nicht zugeordnet“ bleibt immer sichtbar, gekürzt werden nur die kleinen Spalten
  const named = all.filter((x) => x.key !== null), shown = q.column === "month" ? all : [...named.slice(0, q.top), ...all.filter((x) => x.key === null)], rest = named.slice(q.top);
  const cells = (list: typeof all) => ctlCells(sum(list, (x) => x.now)!, sum(list, (x) => x.before), plan && sum(list, (x) => x.plan));
  const runs = (await c.query("SELECT count(*)::int AS n FROM ctl_alloc_run WHERE status = 'posted' AND month BETWEEN $1 AND $2", [q.from, q.to])).rows[0].n as number;
  return {
    range: { from: q.from, to: q.to }, compared: other, basis: q.basis, column: q.column, spread: q.spread, hasPlan: !!planTotal, months: monthsOf(q).length, runs, issues: { unrated: rows.reduce((n, r) => n + r.unrated, 0), uncosted: rows.reduce((n, r) => n + r.uncosted, 0) },
    columns: shown.map((x): ResultColumn => ({ key: x.key, label: x.label, cells: ctlCells(x.now, x.before, x.plan) })),
    other: q.column !== "month" && rest.length ? { count: rest.length, cells: cells(rest) } : null,
    total: ctlCells(ctlResultSum(all.map((x) => x.now)), ctlResultSum([...before.values()]), planTotal && ctlResultSum([...planTotal.values()])),
  };
}

function sheet(x: Awaited<ReturnType<typeof result>>): Sheet {
  const money = (number: string | null): Cell => ({ number, scale: 2 }), direct = x.column === "month" || x.column === "cost_center";
  return {
    name: "Ergebnisrechnung", notes: [`Ergebnisrechnung nach ${COLUMN[x.column]}`, `Zeitraum ${spanDe(x.range)}, verglichen mit ${spanDe(x.compared)}`, `Zuordnung: ${x.basis === "service" ? "Leistungszeitraum, ohne Anzahlungen" : "Belegdatum, einschließlich Anzahlungen"}`,
      ...(direct ? [] : [`Gemeinkosten ohne direkte Zuordnung verteilt nach: ${SPREAD[x.spread]}`]), "Beträge netto in Euro. Interne Auswertung, kein Jahresabschluss."],
    header: ["Position", ...x.columns.map((k) => k.label || "Nicht zugeordnet"), "Summe", "Anteil am Umsatz %", "Vergleich", "Abweichung", "Plan", "Abweichung vom Plan"],
    rows: CTL_RESULT_ROWS.filter((r) => r !== "allocation" || x.column === "cost_center").map((r) => { const t = x.total[r]; return [{ text: ROW[r] }, ...x.columns.map((k) => money(k.cells[r].value)), money(t.value), { number: t.share, scale: 1 }, money(t.compared), money(t.change?.difference ?? null), money(t.plan), money(t.planChange?.difference ?? null)]; }),
  };
}

export const sendSheet = (reply: Parameters<typeof sendBlob>[0], s: Sheet, format: "csv" | "xlsx", name: string) =>
  sendBlob(reply, format === "csv" ? { name: `${name}.csv`, mime: MIME.csv, content: toCsvFile(s) } : { name: `${name}.xlsx`, mime: MIME.xlsx, content: toXlsxFile(s, new Date()) });
/** Höchstens zehn Jahre je Abruf */
export function checkedRange<T extends CtlRange>(q: T): T {
  if (q.to < q.from || Date.parse(q.to) - Date.parse(q.from) > 3_660 * 86_400_000) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
  return q;
}
export const EXPORT_FORMAT = oneOf(["csv", "xlsx"]);

export function resultRoutes(app: FastifyInstance, db: Database) {
  const config = { permission: "controlling.read" }, tags = ["controlling"];
  const query = { from: day, to: day, basis: oneOf(["service", "booking"]), compare: oneOf(["previous", "year"]), column: oneOf(CTL_RESULT_COLUMNS), spread: oneOf(CTL_SPREADS) };
  type Input = CtlRange & Partial<Omit<ResultQuery, "top">> & { top?: string };
  const parse = (x: Input): ResultQuery => checkedRange({ from: x.from, to: x.to, basis: x.basis ?? "service", compare: x.compare ?? "previous", column: x.column ?? "month", spread: x.spread ?? "revenue", top: Number(x.top ?? 12) });
  app.get("/api/v1/controlling/result", {
    config, schema: { tags, summary: "Mehrstufige Deckungsbeitragsrechnung als Matrix mit Vergleich und Plan", querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { ...query, top: { type: "string", pattern: "^[1-9]\\d?$" } } } },
  }, async (req) => { const q = parse(req.query as Input); return db.asPrincipal(internalPrincipal(req), (c) => result(c, q)); });
  app.get("/api/v1/controlling/result/export", {
    config, schema: { tags, summary: "Ergebnisrechnung als CSV oder XLSX mit allen Spalten", querystring: { type: "object", additionalProperties: false, required: ["from", "to", "format"], properties: { ...query, format: EXPORT_FORMAT } } },
  }, async (req, reply) => {
    const { format, ...rest } = req.query as Input & { format: "csv" | "xlsx" }, q = { ...parse(rest), top: 5_000 };
    return sendSheet(reply, sheet(await db.asPrincipal(internalPrincipal(req), (c) => result(c, q))), format, `Ergebnisrechnung ${q.from} bis ${q.to}`);
  });
}
export const costsOf = (x: CtlResult): string => add(x.material, x.external, x.labour, x.overhead, x.labour_internal);
