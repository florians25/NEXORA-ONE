import { add, compare, divide, isDecimal, lineAmount, multiply, percentOf, subtract } from "./money.ts";

export const LOCATION_KINDS = ["warehouse", "bin", "vehicle", "workshop", "transit", "quarantine"] as const;
/** Zustände, zwischen denen frei gebucht wird; "reserved" entsteht nur durch Reservierungen. */
export const FREE_STATES = ["available", "blocked", "defective"] as const;
export type StockState = (typeof FREE_STATES)[number] | "reserved";

/** Menge: positiv, höchstens drei Nachkommastellen, passt in numeric(14,3). */
export const isQuantity = (value: unknown): value is string => isDecimal(value) && /^\d{1,11}(\.\d{1,3})?$/.test(value) && compare(value, "0") > 0;
export const isWhole = (value: string): boolean => /^\d+(\.0+)?$/.test(value);
/** Preis oder Kosten: nicht negativ, höchstens vier Nachkommastellen. */
export const isPrice = (value: unknown): value is string => isDecimal(value) && /^\d{1,10}(\.\d{1,4})?$/.test(value);

/** Vergleichsform einer Seriennummer: ohne Leerzeichen, Großschreibung. Entspricht dem eindeutigen Index der Datenbank. */
export const serialKey = (number: string): string => number.replace(/\s/g, "").toUpperCase();

/** Bestellmenge: Bedarf, mindestens die Mindestmenge, aufgerundet auf ganze Verpackungseinheiten. */
export function orderQuantity(need: string, minimum: string, pack: string): string {
  const wanted = compare(need, minimum) < 0 ? minimum : need;
  const packs = divide(wanted, pack, 0);
  const rounded = multiply([packs, pack], 3);
  return compare(rounded, wanted) < 0 ? add(rounded, pack) : rounded;
}

/** Eigener Nettopreis je Einheit nach Rabatt */
export const netUnitPrice = (price: string, discountPercent: string): string => multiply([price, subtract("100", discountPercent), "0.01"], 4);

/** Menge liegt über der Bestellmenge zuzüglich Toleranz in Prozent. */
export const exceeds = (total: string, ordered: string, tolerancePercent: string): boolean => compare(total, add(ordered, percentOf(ordered, tolerancePercent, 3))) > 0;

export type Deviation =
  | "SUPPLIER" | "NO_ORDER" | "NOT_RECEIVED" | "QUANTITY" | "PRICE" | "FREIGHT" | "NO_ASSIGNMENT" | "CREDIT_QUANTITY" | "NET_TOTAL" | "TAX_TOTAL";
export interface MatchLine {
  credit: boolean;
  category: "goods" | "service" | "freight";
  quantity: string;
  netAmount: string;
  costCenter: boolean;
  /** Bezug zur Bestellung; null ohne Bestellung */
  order: { sameSupplier: boolean; unitPrice: string; received: string; invoiced: string; credited: string } | null;
}
export interface MatchTolerance { percent: string; amount: string }

/** Drei-Wege-Abgleich einer Rechnungsposition. `invoiced` und `credited` enthalten nur andere, nicht verworfene Belege. */
export function matchLine(line: MatchLine, tolerance: MatchTolerance): Deviation[] {
  const { order } = line;
  if (line.category === "freight") return !line.credit && compare(line.netAmount, tolerance.amount) > 0 ? ["FREIGHT"] : [];
  if (!order) return line.category === "goods" ? ["NO_ORDER"] : line.costCenter ? [] : ["NO_ASSIGNMENT"];
  const found: Deviation[] = [];
  if (!order.sameSupplier) found.push("SUPPLIER");
  if (line.credit) {
    if (compare(add(order.credited, line.quantity), order.invoiced) > 0) found.push("CREDIT_QUANTITY");
    return found;
  }
  const total = subtract(add(order.invoiced, line.quantity), order.credited);
  if (compare(order.received, "0") <= 0) found.push("NOT_RECEIVED");
  else if (compare(total, order.received) > 0) found.push("QUANTITY");
  const expected = lineAmount(line.quantity, order.unitPrice);
  const difference = subtract(line.netAmount, expected).replace("-", "");
  if (compare(difference, tolerance.amount) > 0 || compare(difference, percentOf(expected, tolerance.percent)) > 0) found.push("PRICE");
  return found;
}
