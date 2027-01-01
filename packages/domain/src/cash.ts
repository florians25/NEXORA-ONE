import { add, allocate, compare, divide, isZero, multiply, negate, round } from "./money.ts";

// Registrierkasse: Steuerschlüssel, Positionen mit enthaltener Steuer und Summen des Kassentags.
// Bezeichnungen und Schlüssel folgen der DSFinV-K 2.4; geprüft ist der Aufbau, nicht die Anerkennung durch ein Finanzamt.

/** 1 = 19 %, 2 = 7 %, 5 = nicht steuerbar, 6 = steuerfrei */
export type CashTaxKey = 1 | 2 | 5 | 6;
export const CASH_TAXES: readonly { key: number; rate: string; name: string }[] = [
  { key: 1, rate: "19.00", name: "Allgemeiner Steuersatz" }, { key: 2, rate: "7.00", name: "Ermäßigter Steuersatz" }, { key: 3, rate: "10.70", name: "Durchschnittssatz (§ 24 Abs. 1 Nr. 3 UStG)" },
  { key: 4, rate: "5.50", name: "Durchschnittssatz (§ 24 Abs. 1 Nr. 1 UStG)" }, { key: 5, rate: "0.00", name: "Nicht steuerbar" }, { key: 6, rate: "0.00", name: "Umsatzsteuerfrei" }, { key: 7, rate: "0.00", name: "Umsatzsteuer nicht ermittelbar" },
];
export function cashTaxKey(rate: string, treatment: string): CashTaxKey {
  if (compare(rate, "19") === 0) return 1;
  if (compare(rate, "7") === 0) return 2;
  if (!isZero(rate)) throw new Error(`Steuersatz ${rate} ist an der Kasse nicht vorgesehen`);
  return treatment === "not_taxable" ? 5 : 6;
}

export interface NetLine { net: string; group: string }
export interface TaxedGroup { group: string; base: string; tax: string; /** nötig, wenn Abzüge das Entgelt ganz aufheben */ rate?: string }
/** Verteilt Entgelt und Steuer jeder Steuergruppe so auf ihre Positionen, dass die Summen des Belegs auf den Cent aufgehen. */
export function spreadTax(lines: readonly NetLine[], groups: readonly TaxedGroup[]): { net: string; tax: string; gross: string }[] {
  const out = lines.map(() => ({ net: "0.00", tax: "0.00", gross: "0.00" }));
  for (const g of groups) {
    const at = lines.flatMap((l, i) => (l.group === g.group ? [i] : [])), weights = at.map((i) => lines[i]!.net.replace("-", ""));
    // Abzüge einer Anzahlung stehen neben der Ware: Jede Zeile behält ihr Entgelt, den Rundungsrest der Steuer trägt die größte
    if (at.some((i) => compare(lines[i]!.net, "0") < 0) && at.some((i) => compare(lines[i]!.net, "0") > 0)) {
      const rate = g.rate ?? (isZero(g.base) ? "0" : divide(multiply([g.tax, "100"]), g.base, 4)), share = at.map((i) => round(divide(multiply([lines[i]!.net, rate], 6), "100", 6))), most = at.reduce((best, _, n) => (compare(weights[n]!, weights[best]!) > 0 ? n : best), 0);
      share[most] = add(share[most]!, g.tax, negate(add("0", ...share)));
      at.forEach((i, n) => { const net = add(lines[i]!.net, "0.00"); out[i] = { net, tax: share[n]!, gross: add(net, share[n]!) }; });
      continue;
    }
    const spread = (amount: string) => (weights.some((w) => !isZero(w)) ? allocate(amount, weights) : weights.map((_, n) => (n ? "0.00" : amount)));
    const nets = spread(g.base), taxes = spread(g.tax);
    at.forEach((i, n) => { out[i] = { net: nets[n]!, tax: taxes[n]!, gross: add(nets[n]!, taxes[n]!) }; });
  }
  return out;
}

/** Geschäftsvorfälle, bei denen an der Kasse Umsatzsteuer entsteht. Eine Anzahlung ist mit der Vereinnahmung zu versteuern (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG). */
export const isTaxedCase = (businessCase: string) => ["Umsatz", "Anzahlungseinstellung", "Anzahlungsaufloesung"].includes(businessCase);

/** Verjährung nach §§ 195, 199 BGB: drei Jahre, gerechnet ab dem Ende des Jahres, in dem der Gutschein ausgegeben wurde */
export const voucherExpiry = (day: string): string => `${Number(day.slice(0, 4)) + 3}-12-31`;

/** Scheine und Münzen in Cent, absteigend */
export const DENOMINATIONS = [50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;
const euros = (cent: number) => `${Math.floor(cent / 100)}.${String(cent % 100).padStart(2, "0")}`;
/** Summe eines Zählprotokolls; die Schlüssel sind Centwerte */
export const countedCash = (pieces: Readonly<Record<string, number>>): string => euros(Object.entries(pieces).reduce((sum, [value, n]) => sum + Number(value) * n, 0));
/** Rückgeld in möglichst wenigen Scheinen und Münzen; 500er und 200er gibt kein Laden heraus */
export function changePieces(amount: string): { value: number; count: number }[] {
  const [whole = "0", fraction = ""] = amount.split("."), out: { value: number; count: number }[] = [];
  let rest = Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
  for (const value of DENOMINATIONS) { if (value > 10000) continue; const count = Math.floor(rest / value); if (count) { out.push({ value, count }); rest -= count * value; } }
  return out;
}
/** Womit Kunden üblicherweise bezahlen: passend, dann der nächste glatte Betrag und die nächsten Scheine */
export function tenderSuggestions(amount: string): string[] {
  const [whole = "0", fraction = ""] = amount.split("."), cent = Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2)), out = [cent];
  for (const step of [500, 1000, 2000, 5000, 10000, 20000]) { const next = Math.ceil(cent / step) * step; if (next > cent && !out.includes(next)) out.push(next); }
  return out.slice(0, 5).map(euros);
}

export const CASH_MOVEMENTS = {
  transit_in: { kind: "deposit", businessCase: "Geldtransit", name: "Wechselgeld von der Bank" },
  private_in: { kind: "deposit", businessCase: "Privateinlage", name: "Privateinlage" },
  transit_out: { kind: "withdrawal", businessCase: "Geldtransit", name: "Einzahlung bei der Bank" },
  private_out: { kind: "withdrawal", businessCase: "Privatentnahme", name: "Privatentnahme" },
  expense: { kind: "withdrawal", businessCase: "Auszahlung", name: "Barausgabe" },
} as const;
export type CashMovement = keyof typeof CASH_MOVEMENTS;
/** Journalkonten je Bewegung: [Soll, Haben] */
export const CASH_POSTING: Record<CashMovement, [string, string]> = { transit_in: ["cash", "transit"], private_in: ["cash", "private_in"], transit_out: ["transit", "cash"], private_out: ["private_out", "cash"], expense: ["purchase", "cash"] };

/** Ab hier gelten für Händler die Pflichten des Geldwäschegesetzes bei Barzahlung (§ 4 Abs. 5 Nr. 1, § 10 Abs. 6a GwG) */
export const CASH_LIMIT = "10000";

export interface CashSumLine { kind: string; businessCase: string; name: string; taxKey: number; taxRate: string; net: string; tax: string; gross: string }
export interface CashSumPayment { method: string; amount: string }
export interface CashSummary {
  cases: { businessCase: string; taxKey: number; taxRate: string; net: string; tax: string; gross: string }[];
  payments: { method: string; amount: string }[];
  /** versteuerte Einnahmen: Umsätze und Anzahlungen nach deren Verrechnung, ohne Gutscheinverkauf, Einlagen, Entnahmen und bezahlte Rechnungen */
  revenue: string; cash: string; card: string;
}
export function cashSummary(lines: readonly CashSumLine[], payments: readonly CashSumPayment[]): CashSummary {
  const cases = new Map<string, CashSummary["cases"][number]>(), methods = new Map<string, string>();
  for (const l of lines) {
    const key = `${l.businessCase}|${l.taxKey}`, known = cases.get(key);
    cases.set(key, { businessCase: l.businessCase, taxKey: l.taxKey, taxRate: l.taxRate, net: add(known?.net ?? "0.00", l.net), tax: add(known?.tax ?? "0.00", l.tax), gross: add(known?.gross ?? "0.00", l.gross) });
  }
  for (const p of payments) methods.set(p.method, add(methods.get(p.method) ?? "0.00", p.amount));
  const list = [...cases.values()].sort((a, b) => a.businessCase.localeCompare(b.businessCase) || a.taxKey - b.taxKey);
  return {
    cases: list, payments: [...methods].map(([method, amount]) => ({ method, amount })).sort((a, b) => b.method.localeCompare(a.method)),
    revenue: add("0.00", ...list.filter((x) => isTaxedCase(x.businessCase)).map((x) => x.gross)), cash: methods.get("cash") ?? "0.00", card: methods.get("card") ?? "0.00",
  };
}
/** Gegenbeleg: dieselben Positionen mit umgekehrtem Vorzeichen */
export const reverseLine = <T extends { quantity: string; net: string; tax: string; gross: string }>(l: T): T => ({ ...l, quantity: negate(l.quantity), net: negate(l.net), tax: negate(l.tax), gross: negate(l.gross) });
