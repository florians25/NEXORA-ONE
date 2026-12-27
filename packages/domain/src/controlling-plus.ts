import { marginPercent, sumOf } from "./contracts.ts";
import { ctlChange, monthEnd, type CtlChange, type CtlFigures } from "./controlling.ts";
import { add, allocate, compare, divide, isZero, multiply, negate, percentOf, subtract } from "./money.ts";
import { addDays } from "./time.ts";
import type { Issue } from "./validation.ts";

// Ergebnisrechnung, Umlagen, Prognose, ABC-Analyse und Stundensatz. Ohne Datenbank und ohne Uhr; Erklärung in docs/module/controlling.md.

// ── Ergebnisrechnung ──
/** Zeilen der mehrstufigen Deckungsbeitragsrechnung: gross_profit = DB I, contribution = DB II, result = DB III */
export const CTL_RESULT_ROWS = ["revenue", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal", "allocation", "result"] as const;
export type CtlResultRow = (typeof CTL_RESULT_ROWS)[number];
export type CtlResult = Record<CtlResultRow, string>;
export const CTL_RESULT_COLUMNS = ["month", "partner", "contract", "project", "cost_center", "product_group", "product"] as const;
export type CtlResultColumn = (typeof CTL_RESULT_COLUMNS)[number];
/** Schlüssel, nach dem Gemeinkosten auf Kunden, Verträge, Projekte und Artikel verteilt werden */
export const CTL_SPREADS = ["revenue", "hours", "direct"] as const;
export type CtlSpread = (typeof CTL_SPREADS)[number];

export function ctlResult(f: Pick<CtlFigures, "revenue" | "material" | "external" | "gross_profit" | "labour" | "contribution" | "overhead" | "labour_internal">, allocation = "0.00"): CtlResult {
  const of = (key: keyof typeof f) => f[key] ?? "0.00";
  return {
    revenue: of("revenue"), material: of("material"), external: of("external"), gross_profit: of("gross_profit"), labour: of("labour"), contribution: of("contribution"),
    overhead: of("overhead"), labour_internal: of("labour_internal"), allocation, result: subtract(subtract(subtract(of("contribution"), of("overhead")), of("labour_internal")), allocation),
  };
}
export const ctlResultSum = (list: readonly CtlResult[]): CtlResult => Object.fromEntries(CTL_RESULT_ROWS.map((r) => [r, sumOf(list.map((x) => x[r]))])) as CtlResult;
export interface CtlCell { value: string; share: string | null; compared: string | null; change: CtlChange | null; plan: string | null; planChange: CtlChange | null }
export const ctlCells = (now: CtlResult, before: CtlResult | null, plan: CtlResult | null): Record<CtlResultRow, CtlCell> => Object.fromEntries(CTL_RESULT_ROWS.map((r) => [r, {
  value: now[r], share: compare(now.revenue, "0") > 0 ? divide(multiply([now[r], "100"], 2), now.revenue, 1) : null,
  compared: before?.[r] ?? null, change: before && ctlChange(r, now[r], before[r]), plan: plan?.[r] ?? null, planChange: plan && ctlChange(r, now[r], plan[r]),
}])) as Record<CtlResultRow, CtlCell>;

/**
 * Verteilt eine Summe centgenau nach nicht negativen Gewichten. Fehlt jede Bezugsgröße, bleibt alles beim Schlüssel null („nicht zugeordnet“).
 */
export function ctlSpread(total: string, weights: ReadonlyMap<string | null, string>): Map<string | null, string> {
  const keys = [...weights.keys()], own = keys.map((k) => { const w = weights.get(k)!; return compare(w, "0") > 0 ? w : "0"; });
  if (isZero(total)) return new Map(keys.map((k) => [k, "0.00"]));
  if (own.every(isZero)) return new Map([...keys.map((k): [string | null, string] => [k, "0.00"]), [null, add(total)]]);
  const parts = allocate(total, own);
  return new Map(keys.map((k, i) => [k, parts[i]!]));
}

// ── Umlagen ──
export const CTL_ALLOC_BASES = ["percent", "revenue", "hours", "statistic"] as const;
export type CtlAllocBasis = (typeof CTL_ALLOC_BASES)[number];
export interface CtlAllocCycle { id: string; sender: string; percent: string; receivers: { center: string; weight: string }[] }
export interface CtlAllocLine { cycle: string; sender: string; receiver: string; weight: string; amount: string }
export interface CtlAllocResult { lines: CtlAllocLine[]; after: Map<string | null, string>; empty: string[] }
/**
 * Stufenleiterverfahren: Die Zyklen laufen nacheinander; ein Sender gibt auch weiter, was er zuvor empfangen hat. Jede Umlage ist eine Verschiebung, die Summe bleibt gleich.
 * Zyklen ohne Bezugsgröße (alle Gewichte null) verteilen nichts und stehen in `empty`.
 */
export function ctlAllocate(primary: ReadonlyMap<string | null, string>, cycles: readonly CtlAllocCycle[]): CtlAllocResult {
  const after = new Map(primary), lines: CtlAllocLine[] = [], empty: string[] = [];
  const book = (center: string, amount: string) => after.set(center, add(after.get(center) ?? "0.00", amount));
  for (const x of cycles) {
    const amount = percentOf(after.get(x.sender) ?? "0.00", x.percent), receivers = x.receivers.filter((r) => r.center !== x.sender && compare(r.weight, "0") > 0);
    if (!receivers.length) { empty.push(x.id); continue; }
    if (isZero(amount)) continue;
    const parts = allocate(amount, receivers.map((r) => r.weight));
    receivers.forEach((r, i) => {
      if (isZero(parts[i]!)) return;
      lines.push({ cycle: x.id, sender: x.sender, receiver: r.center, weight: r.weight, amount: parts[i]! });
      book(r.center, parts[i]!);
    });
    book(x.sender, negate(amount));
  }
  return { lines, after, empty };
}

// ── Prognose ──
export const CTL_SCENARIOS = ["cautious", "expected", "optimistic"] as const;
export type CtlScenarioKey = (typeof CTL_SCENARIOS)[number];
/** booked: gebucht; billable, contract, backlog, project: vereinbart; pipeline: angenommen */
export const CTL_FORECAST_SOURCES = ["booked", "billable", "contract", "backlog", "project", "pipeline"] as const;
export type CtlForecastSource = (typeof CTL_FORECAST_SOURCES)[number];
export const ctlForecastClass = (s: CtlForecastSource) => (s === "booked" ? "booked" : s === "pipeline" ? "assumed" : "agreed");
export interface CtlScenario { billable: string; contract: string; backlog: string; pipeline: string; minProbability: number }
/** Gewichteter Betrag einer Prognosezeile. Verkaufschancen: Wert × Wahrscheinlichkeit × Faktor, höchstens der volle Wert; unter der Mindestwahrscheinlichkeit null. */
export function ctlWeigh(source: CtlForecastSource, amount: string, s: CtlScenario, probability = 100): string {
  if (source === "booked") return add(amount);
  if (source !== "pipeline") return percentOf(amount, source === "project" ? s.backlog : s[source]);
  if (probability < s.minProbability) return "0.00";
  const factor = multiply([String(probability), s.pipeline, "0.01"], 4);
  return percentOf(amount, compare(factor, "100") > 0 ? "100" : factor);
}
/** Bis einschließlich `day` verbrauchter Anteil, wie die Datenbankfunktion ctl_accrued */
export function ctlAccrued(amount: string, from: string, to: string, day: string): string {
  if (day >= to) return add(amount);
  if (day < from) return "0.00";
  const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000) + 1;
  return divide(multiply([amount, String(days(from, day))], 4), String(days(from, to)));
}
/** Taggenaue Anteile eines Leistungszeitraums je Kalendermonat */
export const ctlMonthShares = (amount: string, from: string, to: string, months: readonly string[]): string[] =>
  months.map((m) => {
    // Die meisten Zeiträume berühren nur einen von zwölf Monaten: ohne Datumsrechnung entscheiden
    if (m < from.slice(0, 7) || m > to.slice(0, 7)) return "0.00";
    if (m === from.slice(0, 7) && m === to.slice(0, 7)) return add(amount);
    return subtract(ctlAccrued(amount, from, to, monthEnd(`${m}-01`)), ctlAccrued(amount, from, to, addDays(`${m}-01`, -1)));
  });

// ── Kostenprognose ──
/** Kostenarten der Prognose; personnel umfasst Kundenzeit und interne Zeit */
export const CTL_COST_KINDS = ["material", "external", "personnel", "overhead"] as const;
export type CtlCostKind = (typeof CTL_COST_KINDS)[number];
/** booked: gebucht; invoice, purchase_order, contract, recurring: vereinbart; backlog, plan: angenommen */
export const CTL_COST_SOURCES = ["booked", "invoice", "purchase_order", "contract", "recurring", "backlog", "plan"] as const;
export type CtlCostSource = (typeof CTL_COST_SOURCES)[number];
export const ctlCostClass = (s: CtlCostSource) => (s === "booked" ? "booked" : s === "backlog" || s === "plan" ? "assumed" : "agreed");
/** Vertrags- und Auftragskosten folgen der Gewichtung ihres Umsatzes, alles andere zählt voll */
export const ctlWeighCost = (source: CtlCostSource, amount: string, s: CtlScenario): string => (source === "contract" || source === "backlog" ? percentOf(amount, s[source]) : add(amount));
/**
 * Was je Monat noch fehlt, ohne etwas doppelt zu zählen. Löhne zählen nur, soweit sie die gebuchte Zeit des Monats übersteigen; der Plan füllt nur auf,
 * was weder gebucht noch vereinbart ist. Vergangene Monate (`open` = false) bleiben beim Gebuchten.
 */
export function ctlCostGaps(open: readonly boolean[], known: Record<CtlCostKind, readonly string[]>, wages: readonly string[], plan: Record<CtlCostKind, readonly string[]> | null): { wages: string[]; plan: Record<CtlCostKind, string[]> } {
  const rest = (m: number, target: string, ...used: string[]) => { const gap = subtract(target, sumOf(used)); return open[m] && compare(gap, "0") > 0 ? gap : "0.00"; };
  const own = open.map((_, m) => rest(m, wages[m]!, known.personnel[m]!));
  return { wages: own, plan: Object.fromEntries(CTL_COST_KINDS.map((k) => [k, open.map((_, m) => (plan ? rest(m, plan[k][m]!, known[k][m]!, ...(k === "personnel" ? [own[m]!] : [])) : "0.00"))])) as Record<CtlCostKind, string[]> };
}

// ── ABC-Analyse ──
export type CtlAbcClass = "A" | "B" | "C";
export interface CtlAbcRow { id: string; amount: string; rank: number; share: string | null; cumulated: string | null; class: CtlAbcClass }
/**
 * Absteigend nach Betrag. Eine Zeile gehört zu A, solange die Summe der Zeilen davor unter der Grenze `a` liegt, dann zu B bis `b`, sonst zu C.
 * Anteile beziehen sich auf die Summe der positiven Beträge; Zeilen mit null oder Verlust sind immer C und haben keinen Anteil.
 */
export function ctlAbc(items: readonly { id: string; amount: string }[], a: string, b: string) {
  const sorted = [...items].sort((x, y) => compare(y.amount, x.amount) || x.id.localeCompare(y.id)), positive = sumOf(sorted.filter((x) => compare(x.amount, "0") > 0).map((x) => x.amount));
  const share = (v: string) => (isZero(positive) ? null : divide(multiply([v, "100"], 2), positive, 1));
  let before = "0.00";
  const rows = sorted.map((x, i): CtlAbcRow => {
    if (compare(x.amount, "0") <= 0) return { ...x, rank: i + 1, share: null, cumulated: null, class: "C" };
    const under = (limit: string) => compare(multiply([before, "100"], 2), multiply([limit, positive], 6)) < 0;
    const cls = under(a) ? "A" : under(b) ? "B" : "C";
    before = add(before, x.amount);
    return { ...x, rank: i + 1, share: share(x.amount), cumulated: share(before), class: cls };
  });
  const top = (n: number) => share(sumOf(rows.slice(0, n).filter((r) => r.share !== null).map((r) => r.amount)));
  return {
    rows, positive, total: sumOf(items.map((x) => x.amount)), largest: top(1), top5: top(5),
    classes: (["A", "B", "C"] as const).map((key) => { const own = rows.filter((r) => r.class === key); return { class: key, count: own.length, amount: sumOf(own.map((r) => r.amount)), share: share(sumOf(own.filter((r) => r.share !== null).map((r) => r.amount))) }; }),
  };
}

// ── Stundensatz ──
export const MINIMUM_WAGES: readonly { validFrom: string; rate: string; source: string }[] = [
  { validFrom: "2026-01-01", rate: "13.90", source: "Fünfte Mindestlohnanpassungsverordnung" },
  { validFrom: "2027-01-01", rate: "14.60", source: "Fünfte Mindestlohnanpassungsverordnung" },
];
export type CtlRateHint = { code: "MINIMUM_WAGE"; hourly: string; minimum: string; validFrom: string } | { code: "WORKING_TIME" };
/** Hinweise zum Mindestlohn (§ 1 MiLoG) und zur werktäglichen Arbeitszeit (§ 3 ArbZG). Grober Vergleich, keine Lohnprüfung. */
export function ctlRateHints(x: Pick<CtlRateInput, "salary" | "workdays" | "hoursPerDay">, day: string): CtlRateHint[] {
  const minimum = MINIMUM_WAGES.findLast((m) => m.validFrom <= day), hourly = divide(add(x.salary), multiply([x.workdays, x.hoursPerDay]));
  return [
    ...(minimum && compare(hourly, minimum.rate) < 0 ? [{ code: "MINIMUM_WAGE" as const, hourly, minimum: minimum.rate, validFrom: minimum.validFrom }] : []),
    ...(compare(x.hoursPerDay, "8") > 0 ? [{ code: "WORKING_TIME" as const }] : []),
  ];
}
export const CTL_RATE_FIELDS = ["salary", "social", "workdays", "vacation", "sick", "holidays", "hoursPerDay", "productive", "overhead", "profit"] as const;
export type CtlRateInput = Record<(typeof CTL_RATE_FIELDS)[number], string>;
export interface CtlRateStep { key: string; value: string; unit: "money" | "days" | "hours"; /** Prozentsatz, der den Schritt ergibt */ percent: string | null; sum: boolean }
/**
 * Zuschlagskalkulation eines Stundensatzes. Jeder Schritt ist auf zwei Stellen gerundet und der nächste rechnet damit weiter, damit sich der Weg nachrechnen lässt.
 * Alle Werte gibt der Anwender vor; gesetzliche Grenzen führen nur zu Hinweisen.
 */
export function ctlRate(x: CtlRateInput): { steps: CtlRateStep[]; labour: string; cost: string; sales: string; marginPercent: string | null } | { issues: Issue[] } {
  const issues: Issue[] = [], bad = (field: string) => issues.push({ field, code: "INVALID_VALUE" });
  for (const f of CTL_RATE_FIELDS) if (compare(x[f], "0") < 0) bad(f);
  if (compare(x.salary, "0") <= 0) bad("salary");
  if (compare(x.workdays, "366") > 0) bad("workdays");
  if (compare(x.hoursPerDay, "0") <= 0 || compare(x.hoursPerDay, "24") > 0) bad("hoursPerDay");
  if (compare(x.productive, "0") <= 0 || compare(x.productive, "100") > 0) bad("productive");
  const presence = subtract(subtract(subtract(x.workdays, x.vacation), x.sick), x.holidays);
  if (compare(presence, "0") <= 0) bad("workdays");
  const hours = multiply([presence, x.hoursPerDay]), productive = percentOf(hours, x.productive);
  if (!issues.length && isZero(productive)) bad("productive");
  if (issues.length) return { issues: issues.filter((i, n) => issues.findIndex((y) => y.field === i.field) === n) };
  const social = percentOf(x.salary, x.social), yearly = add(x.salary, social), labour = divide(yearly, productive), overhead = percentOf(labour, x.overhead), cost = add(labour, overhead), profit = percentOf(cost, x.profit), sales = add(cost, profit);
  const step = (key: string, value: string, unit: CtlRateStep["unit"], percent: string | null = null, sum = false): CtlRateStep => ({ key, value, unit, percent, sum });
  return {
    steps: [
      step("salary", add(x.salary), "money"), step("social", social, "money", x.social), step("yearly", yearly, "money", null, true),
      step("workdays", add(x.workdays), "days"), step("absence", negate(add(x.vacation, x.sick, x.holidays)), "days"), step("presence", presence, "days", null, true), step("hours", hours, "hours"), step("productive", productive, "hours", x.productive, true),
      step("labour", labour, "money", null, true), step("overhead", overhead, "money", x.overhead), step("cost", cost, "money", null, true), step("profit", profit, "money", x.profit), step("sales", sales, "money", null, true),
    ], labour, cost, sales, marginPercent: marginPercent(sales, cost),
  };
}
