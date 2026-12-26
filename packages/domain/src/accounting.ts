import { addMonths } from "./contracts.ts";
import type { AccountTemplate, AccountType } from "./ledger.ts";
import { ACCOUNT_TEMPLATES } from "./ledger.ts";
import { add, compare, divide, isZero, multiply, negate, subtract } from "./money.ts";

// Auswertungen und Hilfen der Buchführung. Aufbau und Bezeichnungen sind eigene; sie ersetzen weder BWA-Vordruck noch Jahresabschluss.

// ── Zeilen der Auswertungen ──

/** Zeilen der Ergebnisrechnung in Anzeigereihenfolge; `sum` schließt alles bis dahin ab. */
export const RESULT_ROWS = [
  { key: "revenue" }, { key: "other_income" }, { key: "output", sum: true },
  { key: "material" }, { key: "external" }, { key: "unassigned" }, { key: "gross_profit", sum: true },
  { key: "personnel" }, { key: "rooms" }, { key: "insurance" }, { key: "vehicle" }, { key: "marketing" }, { key: "travel" }, { key: "software" }, { key: "office" }, { key: "consulting" }, { key: "depreciation" }, { key: "other_cost" }, { key: "operating", sum: true },
  { key: "interest" }, { key: "neutral" }, { key: "before_tax", sum: true },
  { key: "income_tax" }, { key: "result", sum: true },
] as const satisfies readonly { key: string; sum?: boolean }[];
export const ASSET_GROUPS = ["fixed_assets", "stock", "receivables", "tax_receivable", "other_asset", "cash", "prepaid", "clearing"] as const;
export const LIABILITY_GROUPS = ["equity", "provisions", "loans", "advances", "payables", "tax_payable", "other_liability", "deferred_income"] as const;
export const RESULT_GROUPS = RESULT_ROWS.filter((r) => !("sum" in r)).map((r) => r.key) as string[];
/** Zulässige Zeilen je Kontenart */
export const groupsFor = (type: AccountType): readonly string[] => (type === "asset" ? ASSET_GROUPS : type === "liability" || type === "equity" ? LIABILITY_GROUPS : RESULT_GROUPS);
const DEFAULT_GROUP: Record<AccountType, string> = { asset: "other_asset", liability: "other_liability", equity: "equity", revenue: "revenue", expense: "other_cost" };
export const reportGroup = (a: { type: AccountType; reportGroup: string }): string => (groupsFor(a.type).includes(a.reportGroup) ? a.reportGroup : DEFAULT_GROUP[a.type]);

/** Zeile der Konten, die das Buchungsschema selbst anspricht; entspricht Migration 0036. */
export function groupOfRole(role: string): string {
  const fixed: Record<string, string> = { bank: "cash", transit: "clearing", receivable: "receivables", payable: "payables", advance: "advances", input_19: "tax_receivable", input_7: "tax_receivable", purchase: "unassigned", purchase_discount: "material", bank_fee: "interest", bad_debt: "other_cost" };
  return fixed[role] ?? (role.startsWith("tax_") ? "tax_payable" : /^(revenue|discount)_/.test(role) ? "revenue" : "");
}

/** Häufige Konten kleiner IT-Dienstleister als Vorschlag. Nummern ungeprüft: Die Steuerberatung bestätigt oder ändert sie. */
export interface AccountSuggestion { type: AccountType; SKR03: string; SKR04: string; name: string; group: string; taxKey?: string }
const s = (type: AccountType, SKR03: string, SKR04: string, name: string, group: string, taxKey = ""): AccountSuggestion => ({ type, SKR03, SKR04, name, group, taxKey });
export const ACCOUNT_SUGGESTIONS: readonly AccountSuggestion[] = [
  s("asset", "0027", "0135", "Software", "fixed_assets"),
  s("asset", "0320", "0520", "Fahrzeuge", "fixed_assets"),
  s("asset", "0410", "0635", "Geschäftsausstattung und EDV", "fixed_assets"),
  s("asset", "0480", "0670", "Geringwertige Wirtschaftsgüter", "fixed_assets"),
  s("asset", "0980", "1900", "Vorausbezahlte Aufwendungen", "prepaid"),
  s("asset", "1000", "1600", "Kasse", "cash"),
  s("equity", "0880", "2010", "Eigenkapital", "equity"),
  s("equity", "1800", "2100", "Privatentnahmen", "equity"),
  s("equity", "1890", "2180", "Privateinlagen", "equity"),
  s("equity", "9000", "9000", "Eröffnungswerte", "equity"),
  s("liability", "0630", "3150", "Darlehen", "loans"),
  s("liability", "0990", "3900", "Im Voraus erhaltene Erträge", "deferred_income"),
  s("liability", "1740", "3720", "Löhne und Gehälter, noch zu zahlen", "other_liability"),
  s("liability", "1780", "3820", "Umsatzsteuer-Vorauszahlungen", "tax_payable"),
  s("revenue", "2700", "4830", "Sonstige Erträge", "other_income"),
  s("expense", "3400", "5400", "Wareneinkauf", "material", "input_19"),
  s("expense", "3100", "5900", "Fremdleistungen", "external", "input_19"),
  s("expense", "4120", "6020", "Gehälter", "personnel"),
  s("expense", "4130", "6110", "Sozialversicherung, Anteil Arbeitgeber", "personnel"),
  s("expense", "4210", "6310", "Miete", "rooms"),
  s("expense", "4240", "6325", "Strom, Gas, Wasser", "rooms", "input_19"),
  s("expense", "4360", "6400", "Versicherungen", "insurance"),
  s("expense", "4380", "6420", "Beiträge", "insurance"),
  s("expense", "4530", "6530", "Laufende Fahrzeugkosten", "vehicle", "input_19"),
  s("expense", "4600", "6600", "Werbung", "marketing", "input_19"),
  s("expense", "4660", "6650", "Reisekosten", "travel"),
  s("expense", "4806", "6495", "Wartung und Lizenzen für Hard- und Software", "software", "input_19"),
  s("expense", "4920", "6805", "Telefon und Internet", "office", "input_19"),
  s("expense", "4910", "6800", "Porto", "office"),
  s("expense", "4930", "6815", "Bürobedarf", "office", "input_19"),
  s("expense", "4950", "6825", "Rechts- und Beratungskosten", "consulting", "input_19"),
  s("expense", "4822", "6200", "Abschreibung Software", "depreciation"),
  s("expense", "4830", "6220", "Abschreibung Sachanlagen", "depreciation"),
  s("expense", "4855", "6260", "Sofortabschreibung geringwertiger Güter", "depreciation"),
  s("expense", "2310", "6895", "Restbuchwert abgegangener Anlagen", "neutral"),
  s("expense", "2100", "7300", "Zinsaufwand", "interest"),
  s("expense", "4320", "7610", "Gewerbesteuer", "income_tax"),
];
export const templateGroup = (t: AccountTemplate) => groupOfRole(t.role);

// ── Steuerschlüssel für manuelle Buchungen ──

export const TAX_KEYS = ["input_19", "input_7", "output_19", "output_7"] as const;
export type TaxKey = (typeof TAX_KEYS)[number];
const KEY: Record<TaxKey, { rate: string; role: string }> = { input_19: { rate: "19", role: "input_19" }, input_7: { rate: "7", role: "input_7" }, output_19: { rate: "19", role: "tax_19" }, output_7: { rate: "7", role: "tax_7" } };
/** Zerlegt einen Bruttobetrag in Netto und Steuer; Netto + Steuer ergibt immer genau Brutto. */
export function splitGross(gross: string, key: TaxKey): { net: string; tax: string; role: string } {
  const { rate, role } = KEY[key], tax = divide(multiply([gross, rate], 4), add("100", rate));
  return { net: subtract(gross, tax), tax, role };
}
export interface EntryLine { accountId: string; debit: string; credit: string; partnerId?: string | null; costCenterId?: string | null; taxKey?: string }
/** Ersetzt Zeilen mit Steuerschlüssel durch Netto- und Steuerzeile. `role` nennt das Steuerkonto. */
export function expandTax<T extends EntryLine>(lines: readonly T[]): (Omit<T, "accountId"> & { accountId?: string; role: string })[] {
  return lines.flatMap((l) => {
    const key = TAX_KEYS.find((k) => k === l.taxKey);
    if (!key) return [{ ...l, role: "" }];
    const onDebit = !isZero(l.debit), { net, tax, role } = splitGross(onDebit ? l.debit : l.credit, key), side = (v: string) => (onDebit ? { debit: v, credit: "0.00" } : { debit: "0.00", credit: v });
    const { accountId: _own, ...rest } = l;
    return [{ ...l, ...side(net), role: "" }, ...(isZero(tax) ? [] : [{ ...rest, ...side(tax), role, partnerId: null, costCenterId: null }])];
  });
}

// ── Auswertung ──

export interface AccountSum { id: string; number: string; name: string; type: AccountType; reportGroup: string; /** Soll − Haben je Spalte */ values: string[] }
export interface ReportRow { key: string; sum: boolean; values: string[]; accounts: { id: string; number: string; name: string; values: string[] }[] }
const zero = (n: number) => Array.from({ length: n }, () => "0.00");
const plus = (a: string[], b: string[]) => a.map((v, i) => add(v, b[i]!));
const flip = (v: string[]) => v.map((x) => (isZero(x) ? "0.00" : negate(x)));

/** Ergebnisrechnung: Erträge positiv, Aufwendungen negativ; Zwischensummen laufen durch. */
export function resultReport(accounts: readonly AccountSum[], columns: number): ReportRow[] {
  const rows: ReportRow[] = [], own = accounts.filter((a) => a.type === "revenue" || a.type === "expense");
  let running = zero(columns);
  for (const r of RESULT_ROWS) {
    if ("sum" in r) { rows.push({ key: r.key, sum: true, values: running, accounts: [] }); continue; }
    const list = own.filter((a) => reportGroup(a) === r.key).map((a) => ({ id: a.id, number: a.number, name: a.name, values: flip(a.values) })).filter((a) => a.values.some((v) => !isZero(v)));
    const values = list.reduce((x, a) => plus(x, a.values), zero(columns));
    running = plus(running, values);
    rows.push({ key: r.key, sum: false, values, accounts: list });
  }
  return rows;
}
/** Vermögensübersicht zum Stichtag. Das laufende Ergebnis steht als eigene Zeile bei den Mitteln, damit beide Seiten aufgehen. */
export function balanceReport(accounts: readonly AccountSum[], columns: number) {
  const side = (groups: readonly string[], types: AccountType[], turn: (v: string[]) => string[]) => groups.map((key): ReportRow => {
    const list = accounts.filter((a) => types.includes(a.type) && reportGroup(a) === key).map((a) => ({ id: a.id, number: a.number, name: a.name, values: turn(a.values) })).filter((a) => a.values.some((v) => !isZero(v)));
    return { key, sum: false, values: list.reduce((x, a) => plus(x, a.values), zero(columns)), accounts: list };
  }).filter((r) => r.accounts.length);
  const assets = side(ASSET_GROUPS, ["asset"], (v) => v), liabilities = side(LIABILITY_GROUPS, ["liability", "equity"], flip);
  const result = flip(accounts.filter((a) => a.type === "revenue" || a.type === "expense").reduce((x, a) => plus(x, a.values), zero(columns)));
  liabilities.push({ key: "current_result", sum: false, values: result, accounts: [] });
  const total = (rows: ReportRow[]) => rows.reduce((x, r) => plus(x, r.values), zero(columns));
  return { assets, liabilities, assetTotal: total(assets), liabilityTotal: total(liabilities) };
}

/** Bemessungsgrundlage, die zu einem gebuchten Steuerbetrag gehört */
export const baseOfTax = (tax: string, rate: string): string => divide(multiply([tax, "100"], 2), rate);

// ── Anlagevermögen ──

/** Grenze der Sofortabschreibung geringwertiger Wirtschaftsgüter, netto (§ 6 Abs. 2 EStG) */
export const LOW_VALUE_LIMIT = "800";
export type DepreciationMethod = "linear" | "immediate" | "none";
export interface DepreciableAsset { inServiceOn: string; cost: string; residual: string; method: DepreciationMethod; months: number }
const index = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
/** Abschreibung vom ersten bis einschließlich des genannten Monats. Der Monat der Inbetriebnahme zählt voll (monatsgenau, § 7 Abs. 1 Satz 4 EStG). */
export function depreciatedUntil(a: DepreciableAsset, month: string): string {
  const elapsed = index(month) - index(a.inServiceOn) + 1, base = subtract(a.cost, a.residual);
  if (a.method === "none" || elapsed <= 0) return "0.00";
  if (a.method === "immediate" || elapsed >= a.months) return base;
  // Kumuliert gerundet: Kein Cent geht verloren, und jeder Stand ist für sich nachrechenbar
  return divide(multiply([base, String(elapsed)], 2), String(a.months));
}
export interface DepreciationYear { year: string; months: number; opening: string; amount: string; closing: string }
/** Plan je Kalenderjahr bis zum Ende der Nutzungsdauer */
export function depreciationPlan(a: DepreciableAsset): DepreciationYear[] {
  if (a.method === "none") return [];
  const count = a.method === "immediate" ? 1 : a.months, last = addMonths(`${a.inServiceOn.slice(0, 7)}-01`, count - 1), years: DepreciationYear[] = [];
  let before = "0.00";
  for (let year = Number(a.inServiceOn.slice(0, 4)); year <= Number(last.slice(0, 4)); year++) {
    const until = depreciatedUntil(a, `${year}-12-01`), from = Math.max(index(a.inServiceOn), year * 12), to = Math.min(index(last), year * 12 + 11);
    years.push({ year: String(year), months: to - from + 1, opening: subtract(a.cost, before), amount: subtract(until, before), closing: subtract(a.cost, until) });
    before = until;
  }
  return years;
}

/** Nächster Termin einer wiederkehrenden Buchung; null, wenn die Reihe endet. */
export function nextPosting(t: { startOn: string; intervalMonths: number; runs: number; endsOn: string | null }): string | null {
  const day = addMonths(t.startOn, t.runs * t.intervalMonths);
  return t.endsOn && compare(day.replaceAll("-", ""), t.endsOn.replaceAll("-", "")) > 0 ? null : day;
}
/** Nur zur Prüfung des Vorschlagskatalogs: doppelte Nummern gegenüber den festen Konten */
export const suggestionClashes = (chart: "SKR03" | "SKR04") => ACCOUNT_SUGGESTIONS.filter((x, i) => ACCOUNT_TEMPLATES.some((t) => t[chart] === x[chart]) || ACCOUNT_SUGGESTIONS.findIndex((y) => y[chart] === x[chart]) !== i).map((x) => x[chart]);
