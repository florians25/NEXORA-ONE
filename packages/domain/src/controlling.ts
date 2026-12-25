import { addMonths, marginPercent, sumOf } from "./contracts.ts";
import { add, compare, divide, isZero, multiply, subtract } from "./money.ts";
import { addDays } from "./time.ts";
import type { Issue } from "./validation.ts";

// Kennzahlen des Controllings: je Kennzahl genau eine Definition. Ohne Datenbank und ohne Uhr.
// Erklärung für Anwender: i18n ctl.def.<Kennzahl>; ausführlich in docs/module/controlling.md.

/** Zeitliche Zuordnung: Leistungszeitraum (periodengerecht, ohne Anzahlungen) oder Belegdatum (wie die Finanzübersicht). */
export const CTL_BASES = ["service", "booking"] as const;
export type CtlBasis = (typeof CTL_BASES)[number];
/** Summen, die unmittelbar aus Belegzeilen entstehen (Sicht ctl_fact) */
export const CTL_MEASURES = ["revenue", "advance", "material", "external", "labour", "labour_internal", "overhead"] as const;
export type CtlMeasure = (typeof CTL_MEASURES)[number];
export const CTL_DIMENSIONS = ["month", "partner", "contract", "project", "cost_center", "user", "product"] as const;
export type CtlDimension = (typeof CTL_DIMENSIONS)[number];
export const CTL_PLAN_METRICS = ["revenue", "material", "external", "labour", "overhead", "labour_internal"] as const;
export type CtlPlanMetric = (typeof CTL_PLAN_METRICS)[number];

export interface CtlMetric {
  key: string; unit: "money" | "percent" | "hours";
  /** Bestandteile für den Sprung zu den Belegen; leer: nur über die Bestandteile nachvollziehbar */
  measures: readonly CtlMeasure[];
  /** enthält Personalkosten: zusammen mit einzelnen Personen nur mit controlling.rates */
  labour?: true;
}
export const CTL_METRICS = [
  { key: "revenue", unit: "money", measures: ["revenue"] },
  { key: "advance", unit: "money", measures: ["advance"] },
  { key: "material", unit: "money", measures: ["material"] },
  { key: "external", unit: "money", measures: ["external"] },
  { key: "gross_profit", unit: "money", measures: ["revenue", "material", "external"] },
  { key: "labour", unit: "money", measures: ["labour"], labour: true },
  { key: "contribution", unit: "money", measures: ["revenue", "material", "external", "labour"], labour: true },
  { key: "contribution_percent", unit: "percent", measures: [], labour: true },
  { key: "overhead", unit: "money", measures: ["overhead"] },
  { key: "labour_internal", unit: "money", measures: ["labour_internal"], labour: true },
  { key: "hours", unit: "hours", measures: ["labour"] },
  { key: "hours_internal", unit: "hours", measures: ["labour_internal"] },
] as const satisfies readonly CtlMetric[];
export type CtlMetricKey = (typeof CTL_METRICS)[number]["key"];
export const ctlMetric = (key: string): CtlMetric | undefined => CTL_METRICS.find((m) => m.key === key);
/** Kostenarten: ein Anstieg ist ungünstig */
export const CTL_COSTS: readonly string[] = ["material", "external", "labour", "overhead", "labour_internal", "allocation"];

export interface CtlSum { measure: CtlMeasure; amount: string; minutes: number }
/** null: nicht berechenbar, etwa eine Quote ohne Umsatz */
export type CtlFigures = Record<CtlMetricKey, string | null>;

/** Alle Kennzahlen aus den Summen; Stunden in Minuten, Beträge als exakte Zeichenketten. */
export function ctlFigures(sums: readonly CtlSum[], basis: CtlBasis): CtlFigures {
  const of = (measure: CtlMeasure) => sumOf(sums.filter((s) => s.measure === measure).map((s) => s.amount));
  const minutes = (measure: CtlMeasure) => String(sums.filter((s) => s.measure === measure).reduce((n, s) => n + s.minutes, 0));
  const advance = basis === "booking" ? of("advance") : "0.00";
  // Nach Belegdatum zählt die Anzahlung als Umsatz und der Abzug in der Schlussrechnung mindert ihn wieder
  const revenue = add(of("revenue"), advance), material = of("material"), external = of("external"), labour = of("labour");
  const gross = subtract(subtract(revenue, material), external), contribution = subtract(gross, labour);
  return {
    revenue, advance, material, external, gross_profit: gross, labour, contribution, contribution_percent: marginPercent(revenue, subtract(revenue, contribution)),
    overhead: of("overhead"), labour_internal: of("labour_internal"), hours: minutes("labour"), hours_internal: minutes("labour_internal"),
  };
}

export interface CtlChange { difference: string; percent: string | null; good: boolean | null }
/** Veränderung gegen einen Vergleichswert. Prozent nur, wenn der Vergleichswert über null liegt; good = günstig, null = neutral. */
export function ctlChange(metric: string, value: string | null, before: string | null): CtlChange | null {
  if (value === null || before === null) return null;
  const hours = ctlMetric(metric)?.unit === "hours", difference = hours ? String(Number(value) - Number(before)) : subtract(value, before), sign = compare(difference, "0");
  return {
    difference, percent: ctlMetric(metric)?.unit === "percent" || compare(before, "0") <= 0 ? null : divide(multiply([difference, "100"], 2), before, 1),
    good: sign === 0 || hours || metric === "advance" ? null : CTL_COSTS.includes(metric) ? sign < 0 : sign > 0,
  };
}

// ── Zeiträume ──
export interface CtlRange { from: string; to: string }
export const CTL_PRESETS = ["month", "last_month", "quarter", "last_quarter", "year", "last_year", "last_12"] as const;
export type CtlPreset = (typeof CTL_PRESETS)[number];
const first = (day: string) => `${day.slice(0, 7)}-01`;
export const monthEnd = (day: string): string => addDays(addMonths(first(day), 1), -1);
/** Volle Kalendermonate; der laufende Zeitraum reicht bis zu seinem Ende. */
export function ctlRange(preset: CtlPreset, today: string): CtlRange {
  const month = first(today), quarter = addMonths(month, -((Number(month.slice(5, 7)) - 1) % 3)), year = `${today.slice(0, 4)}-01-01`;
  const span = (from: string, months: number): CtlRange => ({ from, to: addDays(addMonths(from, months), -1) });
  switch (preset) {
    case "month": return span(month, 1);
    case "last_month": return span(addMonths(month, -1), 1);
    case "quarter": return span(quarter, 3);
    case "last_quarter": return span(addMonths(quarter, -3), 3);
    case "year": return span(year, 12);
    case "last_year": return span(addMonths(year, -12), 12);
    case "last_12": return span(addMonths(month, -11), 12);
  }
}
const wholeMonths = (r: CtlRange) => r.from.endsWith("-01") && r.to === monthEnd(r.to);
const months = (r: CtlRange) => (Number(r.to.slice(0, 4)) - Number(r.from.slice(0, 4))) * 12 + Number(r.to.slice(5, 7)) - Number(r.from.slice(5, 7)) + 1;
/** Vergleichszeitraum: Vorperiode gleicher Länge (bei vollen Monaten ebenso viele Monate) oder derselbe Zeitraum im Vorjahr. */
export function ctlCompareRange(r: CtlRange, mode: "previous" | "year"): CtlRange {
  if (mode === "year") return { from: addMonths(r.from, -12), to: r.to === monthEnd(r.to) ? monthEnd(addMonths(first(r.to), -12)) : addMonths(r.to, -12) };
  if (wholeMonths(r)) return { from: addMonths(r.from, -months(r)), to: addDays(r.from, -1) };
  const days = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
  return { from: addDays(r.from, -days), to: addDays(r.from, -1) };
}
export const monthsOf = (r: CtlRange): string[] => Array.from({ length: months(r) }, (_, i) => addMonths(first(r.from), i).slice(0, 7));

// ── Wiederkehrende Umsätze ──
export interface MrrMovement { start: string; new: string; expansion: string; contraction: string; churn: string; end: string }
/** Bewegung zwischen zwei Stichtagen je Vertrag: neu, erweitert, gemindert, beendet. Anfang + Bewegungen = Ende. */
export function mrrMovement(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): MrrMovement {
  const out = { new: "0.00", expansion: "0.00", contraction: "0.00", churn: "0.00" };
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id) ?? "0.00", b = after.get(id) ?? "0.00", change = subtract(b, a), sign = compare(change, "0");
    if (sign === 0) continue;
    const kind = isZero(a) ? "new" : isZero(b) ? "churn" : sign > 0 ? "expansion" : "contraction";
    out[kind] = add(out[kind], change);
  }
  return { start: sumOf([...before.values()]), ...out, end: sumOf([...after.values()]) };
}

// ── Cashflow-Vorschau ──
export const CASH_CLASSES = ["firm", "planned", "estimated"] as const;
export type CashClass = (typeof CASH_CLASSES)[number];
/** Betrag mit Vorzeichen: Eingang positiv, Ausgang negativ */
export interface CashLine { day: string; amount: string; certainty: CashClass }
export interface CashWeek { week: string; incoming: Record<CashClass, string>; outgoing: Record<CashClass, string>; balance: string }
export const monday = (day: string): string => addDays(day, 1 - (new Date(`${day}T00:00:00Z`).getUTCDay() || 7));
/** Wochenweise fortgeschriebener Bestand; Vergangenes fällt in die laufende Woche. */
export function cashWeeks(opening: string, lines: readonly CashLine[], today: string, count: number): CashWeek[] {
  const start = monday(today), none = () => ({ firm: "0.00", planned: "0.00", estimated: "0.00" });
  const weeks = Array.from({ length: count }, (_, i): CashWeek => ({ week: addDays(start, i * 7), incoming: none(), outgoing: none(), balance: "0.00" }));
  for (const l of lines) {
    const week = weeks.findLast((w) => w.week <= (l.day < today ? today : l.day));
    if (!week || l.day >= addDays(start, count * 7)) continue;
    const side = compare(l.amount, "0") >= 0 ? week.incoming : week.outgoing;
    side[l.certainty] = add(side[l.certainty], l.amount);
  }
  let balance = opening;
  for (const w of weeks) w.balance = balance = add(balance, ...Object.values(w.incoming), ...Object.values(w.outgoing));
  return weeks;
}

// ── Berichtsgenerator ──
export const CTL_FILTERS = ["partnerId", "contractId", "projectId", "userId", "costCenterId", "productId", "productGroupId"] as const;
export type CtlFilter = (typeof CTL_FILTERS)[number];
export interface CtlReport {
  basis: CtlBasis; preset: CtlPreset | null; from: string | null; to: string | null;
  group: CtlDimension[]; metrics: CtlMetricKey[]; filters: Partial<Record<CtlFilter, string>>;
  compare: "none" | "previous" | "year"; sort: "group" | CtlMetricKey; limit: number;
}
/** Welches Recht ein Bericht über controlling.read hinaus verlangt */
export function ctlReportNeeds(r: Pick<CtlReport, "group" | "metrics" | "filters">): string[] {
  const people = r.group.includes("user") || !!r.filters.userId;
  return [...(people ? ["controlling.people"] : []), ...(people && r.metrics.some((m) => ctlMetric(m)?.labour) ? ["controlling.rates"] : [])];
}
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Prüft eine Berichtsdefinition gegen den festen Katalog; unbekannte Angaben werden abgelehnt, nie weitergereicht. */
export function parseCtlReport(input: unknown): { report: CtlReport; issues: Issue[] } {
  const x = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>, issues: Issue[] = [];
  const bad = (field: string) => issues.push({ field, code: "INVALID_VALUE" });
  const pick = <T extends string>(field: string, values: readonly T[], fallback: T): T => {
    if (x[field] === undefined) return fallback;
    if (!values.includes(x[field] as T)) { bad(field); return fallback; }
    return x[field] as T;
  };
  const list = <T extends string>(field: string, values: readonly T[], min: number, max: number): T[] => {
    const v = x[field] ?? [];
    if (!Array.isArray(v) || v.length < min || v.length > max || new Set(v).size !== v.length || v.some((k) => !values.includes(k as T))) { bad(field); return []; }
    return v as T[];
  };
  for (const key of Object.keys(x)) if (!["basis", "preset", "from", "to", "group", "metrics", "filters", "compare", "sort", "limit"].includes(key)) bad(key);
  const keys = CTL_METRICS.map((m) => m.key), filters: CtlReport["filters"] = {};
  for (const [key, value] of Object.entries((x.filters ?? {}) as object))
    if (!CTL_FILTERS.includes(key as CtlFilter) || typeof value !== "string" || !(value === "none" || UUID.test(value))) bad("filters"); else filters[key as CtlFilter] = value;
  const preset = x.preset === undefined || x.preset === null ? null : pick("preset", CTL_PRESETS, "month");
  const from = isDay(x.from) ? x.from : null, to = isDay(x.to) ? x.to : null;
  if (!preset && (!from || !to || from > to)) bad("from");
  const metrics = list("metrics", keys, 1, keys.length), limit = x.limit ?? 500;
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 5000) bad("limit");
  const report: CtlReport = {
    basis: pick("basis", CTL_BASES, "service"), preset, from: preset ? null : from, to: preset ? null : to, group: list("group", CTL_DIMENSIONS, 1, 2), metrics, filters,
    compare: pick("compare", ["none", "previous", "year"] as const, "none"), sort: pick("sort", ["group", ...keys] as const, "group"), limit: limit as number,
  };
  if (report.sort !== "group" && !metrics.includes(report.sort)) bad("sort");
  return { report, issues };
}
