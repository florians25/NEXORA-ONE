import { addMonths } from "./contracts.ts";
import { monthEnd } from "./controlling.ts";
import { percentOf } from "./money.ts";
import { EU_COUNTRIES } from "./tax-decision.ts";

// Umsatzsteuer, die der Empfänger einer Eingangsrechnung selbst schuldet (§ 13b UStG) oder als Erwerbsteuer anmeldet (§ 1a UStG).
// Nur der Regelsatz. Ob ein Fall vorliegt, entscheidet eine Person; die Funktionen schlagen vor und rechnen. Keine Steuerberatung.

export const RECIPIENT_TAXES = ["in_eu_service", "in_eu_acquisition", "in_foreign_service", "in_domestic"] as const;
export type RecipientTax = (typeof RECIPIENT_TAXES)[number];
export const isRecipientTax = (value: string): value is RecipientTax => (RECIPIENT_TAXES as readonly string[]).includes(value);

/** Der ermäßigte Satz ist nicht abgebildet; solche Fälle bleiben der Buchhaltung überlassen. */
export const RECIPIENT_TAX_RATE = "19";
export const recipientTaxAmount = (net: string): string => percentOf(net, RECIPIENT_TAX_RATE);
export const recipientTaxRoles = (tax: RecipientTax) => (tax === "in_eu_acquisition" ? { tax: "tax_acquisition", input: "input_acquisition" } : { tax: "tax_13b", input: "input_13b" });

/**
 * Entstehung der Steuer. Leistung aus der EU: mit Ablauf des Zeitraums der Ausführung (§ 13b Abs. 1).
 * Übrige Fälle: mit der Rechnung, spätestens mit Ablauf des Folgemonats (§ 13b Abs. 2, § 13 Abs. 1 Nr. 6).
 * Ist die Leistung noch nicht erbracht, zählt der Rechnungstag.
 */
export function recipientTaxDay(tax: RecipientTax, invoiceDate: string, performedOn: string | null): string {
  if (!performedOn || performedOn >= invoiceDate) return invoiceDate;
  if (tax === "in_eu_service") return performedOn;
  const latest = monthEnd(addMonths(`${performedOn.slice(0, 7)}-01`, 1));
  return invoiceDate > latest ? latest : invoiceDate;
}

/** Vorschlag aus Land, Art der Positionen und Steuerkategorie der E-Rechnung; ohne Anhaltspunkt leer. */
export function suggestRecipientTax(x: { country: string; goods: boolean; categories: readonly string[] }): RecipientTax | "" {
  if (x.country === "DE") return x.categories.includes("AE") ? "in_domestic" : "";
  if ((EU_COUNTRIES as readonly string[]).includes(x.country)) return x.categories.includes("K") || (x.goods && !x.categories.includes("AE")) ? "in_eu_acquisition" : "in_eu_service";
  // Ware aus dem Drittland versteuert der Zoll bei der Einfuhr
  return x.goods || !x.country ? "" : "in_foreign_service";
}
