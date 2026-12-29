import { add, compare, isZero, negate, percentOf, round, subtract } from "./money.ts";
import type { TaxCategory } from "./tax-decision.ts";
import type { Issue } from "./validation.ts";

// Rechnungssummen und Pflichtangaben

/** partial: abgrenzbare Teilleistung; advance: Abschlag vor Fertigstellung; final: Schlussrechnung mit Abzug der Abschläge */
export const INVOICE_KINDS = ["invoice", "advance", "partial", "final", "correction", "cancellation"] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
/** Belegart nach UNTDID 1001, beschränkt auf die in XRechnung zulässigen Werte */
export const INVOICE_TYPE_CODE: Record<InvoiceKind, string> = { invoice: "380", advance: "326", partial: "326", final: "380", correction: "384", cancellation: "384" };

export interface TotalLine { netAmount: string; category: TaxCategory; rate: string; /** Abzug bereits berechneter Abschläge: vom Belegrabatt ausgenommen */ deduction?: boolean }
export interface TaxGroup { category: TaxCategory; rate: string; lineTotal: string; discount: string; base: string; tax: string }
export interface InvoiceTotals { lineTotal: string; discount: string; net: string; tax: string; gross: string; groups: TaxGroup[] }

/** Steuer je Kategorie und Satz auf die Summe der Entgelte, kaufmännisch gerundet (EN 16931, BR-CO-17). */
export function invoiceTotals(lines: readonly TotalLine[], discountPercent = "0"): InvoiceTotals {
  const map = new Map<string, TaxGroup & { discountable: string }>();
  for (const l of lines) {
    const rate = round(l.rate);
    const key = `${l.category}|${rate}`;
    const g = map.get(key) ?? { category: l.category, rate, lineTotal: "0.00", discount: "0.00", base: "0.00", tax: "0.00", discountable: "0.00" };
    g.lineTotal = add(g.lineTotal, l.netAmount);
    if (!l.deduction) g.discountable = add(g.discountable, l.netAmount);
    map.set(key, g);
  }
  const groups = [...map.values()].sort((a, b) => a.category.localeCompare(b.category) || compare(b.rate, a.rate)).map(({ discountable, ...g }) => {
    const discount = percentOf(discountable, discountPercent);
    const base = subtract(g.lineTotal, discount);
    return { ...g, discount, base, tax: percentOf(base, g.rate) };
  });
  const sum = (pick: (g: TaxGroup) => string) => add("0", ...groups.map(pick));
  const net = sum((g) => g.base), tax = sum((g) => g.tax);
  return { lineTotal: sum((g) => g.lineTotal), discount: sum((g) => g.discount), net, tax, gross: add(net, tax), groups };
}

/** Anteil an jeder Steuergruppe bei Teilzahlung; kumuliert gerechnet, damit die Summe aller Teile immer dem Ganzen entspricht. */
export function proportion(part: string, paidBefore: string, paidAfter: string, gross: string): string {
  if (isZero(gross)) return "0.00";
  const at = (paid: string) => divideExact(part, paid, gross);
  return subtract(at(paidAfter), at(paidBefore));
}
function divideExact(part: string, paid: string, gross: string): string {
  // part × paid ÷ gross mit genau einer Rundung
  const cents = (v: string) => BigInt(round(v).replace(".", ""));
  const [n, d] = [cents(part) * cents(paid), cents(gross)];
  const negative = n < 0n !== d < 0n && n !== 0n;
  const [an, ad] = [n < 0n ? -n : n, d < 0n ? -d : d];
  const q = (an * 2n + ad) / (2n * ad);
  const text = q.toString().padStart(3, "0");
  return `${negative && q ? "-" : ""}${text.slice(0, -2)}.${text.slice(-2)}`;
}

export interface Address { name: string; addition?: string; street: string; postalCode: string; city: string; country: string }
export interface InvoiceCheckInput {
  kind: InvoiceKind;
  date: string;
  seller: Address & { vatId: string; taxNumber: string };
  buyer: Address & { vatId: string; reference: string };
  format: InvoiceFormat;
  sellerContact: { name: string; phone: string; email: string };
  buyerEmail: string;
  iban: string;
  gross: string;
  dueOn: string | null;
  precedingNumber: string | null;
  correctionReason: string;
  lines: { name: string; quantity: string; unit: string; serviceFrom: string | null; serviceTo: string | null; treatment: string | null }[];
  /** Kunde ist Unternehmer */
  business: boolean;
  /** Gesamtumsatz des Kalenderjahres vor dem Rechnungsdatum; null = nicht bekannt */
  priorTurnover: string | null;
}
/** xrechnung = Syntax CII, xrechnung_ubl = Syntax UBL 2.1 */
export const INVOICE_FORMATS = ["pdf", "zugferd", "xrechnung", "xrechnung_ubl"] as const;
export type InvoiceFormat = (typeof INVOICE_FORMATS)[number];
/** Bei XRechnung ist die XML-Datei die Rechnung, unabhängig von der Syntax. */
export const isXRechnung = (format: InvoiceFormat) => format === "xrechnung" || format === "xrechnung_ubl";

export const E_INVOICE_TURNOVER = "800000", SMALL_AMOUNT = "250";
/**
 * Verlangt das Gesetz eine E-Rechnung? Ab 2027 zwischen inländischen Unternehmern, 2027 noch nicht bei höchstens 800.000 € Vorjahresumsatz (§ 27 Abs. 38 UStG).
 * Ausgenommen sind Kleinbeträge bis 250 € brutto (§ 33 UStDV), Kleinunternehmer (§ 34a UStDV) und steuerfreie Leistungen nach § 4 Nr. 8 bis 29 UStG.
 * EDI-Verfahren bildet die Anwendung nicht ab. Die Regel folgt dem Rechnungsdatum; eine Nachsicht für Leistungen aus 2026 ist nicht eindeutig belegt und zählt nicht.
 */
export function eInvoiceRequired(i: Pick<InvoiceCheckInput, "date" | "seller" | "buyer" | "business" | "gross" | "priorTurnover" | "lines">): "yes" | "no" | "unknown" {
  if (i.date < "2027-01-01" || !i.business || i.seller.country !== "DE" || i.buyer.country !== "DE") return "no";
  if (compare(i.gross.replace("-", ""), SMALL_AMOUNT) <= 0) return "no";
  if (i.lines.every((l) => l.treatment === "small_business" || l.treatment === "exempt")) return "no";
  if (i.date >= "2028-01-01") return "yes";
  return i.priorTurnover === null ? "unknown" : compare(i.priorTurnover, E_INVOICE_TURNOVER) > 0 ? "yes" : "no";
}

/**
 * Pflichtangaben nach § 14 Abs. 4 und § 14a UStG sowie Pflichtfelder des gewählten Formats. Leere Liste = nichts offen.
 * Einzige Erleichterung für Kleinbetragsrechnungen: An Privatkunden darf bis 250 € brutto die Anschrift fehlen (§ 33 UStDV), etwa beim Verkauf im Laden.
 * Sie gilt nur für das PDF mit deutscher Steuer; eine E-Rechnung und grenzüberschreitende Leistungen verlangen die Anschrift.
 */
export function checkInvoice(i: InvoiceCheckInput): Issue[] {
  const issues: Issue[] = [];
  const need = (ok: unknown, field: string, code: string) => { if (!ok) issues.push({ field, code }); };
  const complete = (a: Address) => a.name.trim() && a.street.trim() && a.postalCode.trim() && a.city.trim() && /^[A-Z]{2}$/.test(a.country);
  need(complete(i.seller), "seller", "INVOICE_SELLER_ADDRESS");
  need(i.seller.vatId || i.seller.taxNumber, "seller", "INVOICE_SELLER_TAX_ID");
  const small = i.format === "pdf" && !i.business && compare(i.gross.replace("-", ""), SMALL_AMOUNT) <= 0 && i.lines.every((l) => ["standard", "reduced", "small_business"].includes(l.treatment ?? ""));
  need(complete(i.buyer) || (small && i.buyer.name.trim()), "buyer", "INVOICE_BUYER_ADDRESS");
  need(i.lines.length, "lines", "INVOICE_LINES");
  i.lines.forEach((l, n) => {
    const at = `lines/${n + 1}`;
    need(l.name.trim() && l.unit.trim(), at, "INVOICE_LINE_TEXT");
    need(l.serviceFrom && l.serviceTo && l.serviceTo >= l.serviceFrom, at, "INVOICE_SERVICE_DATE");
    need(l.treatment, at, "INVOICE_TAX_OPEN");
  });
  const used = new Set(i.lines.map((l) => l.treatment));
  if (used.has("eu_service") || used.has("eu_supply")) {
    need(i.seller.vatId, "seller", "INVOICE_SELLER_VAT_ID");
    need(i.buyer.vatId, "buyer", "INVOICE_BUYER_VAT_ID");
  }
  if (i.kind === "correction" || i.kind === "cancellation") {
    need(i.precedingNumber, "corrects", "INVOICE_PRECEDING");
    need(i.correctionReason.trim(), "reason", "REQUIRED");
  }
  if (i.kind === "advance") need(compare(i.gross, "0") > 0, "lines", "INVOICE_ADVANCE_AMOUNT");
  if (compare(i.gross, "0") > 0) need(i.dueOn && i.dueOn >= i.date, "dueOn", "INVOICE_DUE");
  if (i.format === "pdf") {
    const required = eInvoiceRequired(i);
    need(required !== "yes", "format", "INVOICE_E_REQUIRED");
    need(required !== "unknown", "format", "INVOICE_TURNOVER_UNKNOWN");
  }
  if (i.format !== "pdf") {
    // Nicht steuerbare Umsätze bilden in EN 16931 eine eigene Rechnung (BR-O-11 bis BR-O-14)
    const outside = [...used].filter((t) => t === "third_country_service" || t === "not_taxable").length;
    need(!outside || outside === used.size, "lines", "INVOICE_MIXED_OUTSIDE_SCOPE");
    need(i.iban || compare(i.gross, "0") <= 0, "iban", "INVOICE_IBAN");
  }
  if (isXRechnung(i.format)) {
    need(i.buyer.reference.trim(), "buyerReference", "INVOICE_BUYER_REFERENCE");
    need(i.sellerContact.name.trim() && i.sellerContact.phone.trim() && i.sellerContact.email.trim(), "sellerContact", "INVOICE_SELLER_CONTACT");
    need(i.buyerEmail, "buyerEmail", "INVOICE_BUYER_EMAIL");
  }
  return issues;
}

/** Leitweg-ID: Grob- und Feinadressierung mit Prüfziffer nach ISO 7064 MOD 97-10. Andere Käuferreferenzen sind zulässig und liefern null. */
export function checkRoutingId(value: string): boolean | null {
  const m = /^(\d{2,12})(?:-([A-Za-z0-9]{1,30}))?-(\d{2})$/.exec(value);
  if (!m) return null;
  const digits = [...`${m[1]}${m[2] ?? ""}`.toUpperCase()].map((c) => (c >= "A" ? String(c.charCodeAt(0) - 55) : c)).join("");
  return BigInt(digits + m[3]) % 97n === 1n;
}

export interface PaymentTerms { netDays: number; discountDays: number; discountPercent: string }
const shift = (day: string, days: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
export function paymentDates(date: string, t: PaymentTerms): { dueOn: string; discountOn: string | null } {
  const discount = t.discountDays > 0 && !isZero(t.discountPercent);
  return { dueOn: shift(date, t.netDays), discountOn: discount ? shift(date, t.discountDays) : null };
}

/** Zeilen eines Stornos: Mengen umgekehrt, Preise unverändert, damit kein Einzelpreis negativ wird. */
export const negateLine = <T extends { quantity: string; netAmount: string }>(l: T): T => ({ ...l, quantity: negate(l.quantity), netAmount: negate(l.netAmount) });
