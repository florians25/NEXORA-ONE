import type { MatchSuggestion } from "./banking.ts";
import { compare } from "./money.ts";

// Schnellbuchen: entscheidet, welche Kontoumsätze eindeutig genug sind, um ohne Rückfrage gebucht zu werden.

export interface BookingEntry { amount: string; counterparty: string; purpose: string; iban: string }
export interface BookingRule { id: string; direction: "in" | "out"; counterparty: string; purpose: string; iban: string; amountMin: string | null; amountMax: string | null; accountId: string; taxKey: string; costCenterId: string | null; auto: boolean }

const words = (v: string) => ` ${v.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;
/** Vergleicht ganze Wörter: "rewe" trifft "REWE Markt", nicht "Brewery". */
const contains = (value: string, part: string) => { const w = words(part); return w.trim() !== "" && words(value).includes(w); };
const compact = (iban: string) => iban.replace(/\s/g, "").toUpperCase();

export function ruleMatches(e: BookingEntry, r: BookingRule): boolean {
  const out = e.amount.startsWith("-"), value = e.amount.replace("-", "");
  return (r.direction === "out") === out
    && (!r.iban || compact(e.iban) === compact(r.iban)) && (!r.counterparty || contains(e.counterparty, r.counterparty)) && (!r.purpose || contains(e.purpose, r.purpose))
    && (r.amountMin === null || compare(value, r.amountMin) >= 0) && (r.amountMax === null || compare(value, r.amountMax) <= 0);
}
const weight = (r: BookingRule) => (r.iban ? 4 : 0) + (r.purpose ? 2 : 0) + (r.counterparty ? 2 : 0) + (r.amountMin !== null || r.amountMax !== null ? 1 : 0);
const target = (r: BookingRule) => `${r.accountId}|${r.taxKey}|${r.costCenterId ?? ""}`;
/** Genaueste passende Regel. Widersprechen sich gleich genaue Regeln, bucht keine davon selbsttätig. */
export function pickRule<T extends BookingRule>(e: BookingEntry, rules: readonly T[]): { rule: T; clear: boolean } | null {
  const fits = rules.filter((r) => ruleMatches(e, r)), best = Math.max(...fits.map(weight)), top = fits.filter((r) => weight(r) === best);
  return top[0] ? { rule: top[0], clear: new Set(top.map(target)).size === 1 } : null;
}

const exact = (s: MatchSuggestion) => s.reasons.some((r) => r === "end_to_end" || r === "number") && s.reasons.some((r) => r === "amount" || r === "amount_discount");
/** Offener Posten, der nach Belegnummer und Betrag genau passt; bei mehreren solchen entscheidet ein Mensch. */
export function sureMatch<T extends MatchSuggestion>(list: readonly T[]): T | null {
  const hits = list.filter(exact);
  return hits.length === 1 ? hits[0]! : null;
}
const tight = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Nennt der Umsatz einen dieser Belege? Kurze Nummern träfen zu oft zufällig. */
export function namesDocument(e: Pick<BookingEntry, "purpose">, numbers: readonly string[]): boolean {
  const text = tight(e.purpose);
  return numbers.some((n) => tight(n).length >= 5 && text.includes(tight(n)));
}
/** Nennt der Umsatz einen offenen Beleg, ohne genau zu passen, darf keine Regel ihn wegbuchen. */
export const mentionsItem = (list: readonly MatchSuggestion[]) => list.some((s) => s.reasons.includes("number") || s.reasons.includes("end_to_end"));
