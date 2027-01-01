import { add, allocate, compare, divide, isDecimal, isZero, lineAmount, multiply, percentOf, round, subtract } from "./money.ts";
import { TAX_CLASSES, taxRateOn, type TaxClass } from "./tax.ts";
import { isWebUrl, type Issue } from "./validation.ts";

// Regeln für Artikel, Preise, Angebote, Kundenaufträge und Vertriebschancen. Beträge und Mengen sind Zeichenketten.

export const PRODUCT_KINDS = ["service", "flat", "goods", "license", "bundle"] as const;
/** Materialarten der Ware: Handelsware, Ersatzteil, Verbrauchsmaterial, Zubehör */
export const MATERIAL_TYPES = ["trade", "spare", "consumable", "accessory"] as const;
export const TRACKING_KINDS = ["none", "serial", "batch"] as const;
export const LEAD_STATUSES = ["new", "contacted", "qualified", "converted", "lost"] as const;
export const LEAD_SOURCES = ["website", "phone", "email", "referral", "event", "campaign", "other"] as const;
export const LOST_REASONS = ["price", "competitor", "no_budget", "no_need", "timing", "no_answer", "other"] as const;
export const ACTIVITY_KINDS = ["call", "meeting", "task", "note", "email"] as const;

/** Einheiten nach UN/ECE Rec. 20, wie sie E-Rechnungen verlangen; Reihenfolge für Auswahllisten. */
export const UNITS: readonly { code: string; name: string }[] = [
  { code: "C62", name: "Stück" }, { code: "HUR", name: "Stunde" }, { code: "DAY", name: "Tag" }, { code: "MON", name: "Monat" }, { code: "ANN", name: "Jahr" },
  { code: "LS", name: "pauschal" }, { code: "MTR", name: "Meter" }, { code: "KMT", name: "Kilometer" }, { code: "KGM", name: "Kilogramm" }, { code: "SET", name: "Set" },
  { code: "XPK", name: "Packung" }, { code: "XRO", name: "Rolle" },
];

/** Deutsche Schreibweise ohne Umweg über Gleitkommazahlen. */
export function germanNumber(value: string, minimum = 0): string {
  const [whole = "0", fraction = ""] = value.replace("-", "").split(".");
  const rest = fraction.replace(/0+$/, "").padEnd(minimum, "0");
  return `${value.startsWith("-") && !isZero(value) ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}${rest ? `,${rest}` : ""}`;
}

// ── Preisfindung ──
export type PriceSource = "customer" | "list" | "default_list" | "base";
export interface PriceEntry {
  id: string;
  source: Exclude<PriceSource, "base">;
  /** Name der Preisliste, bei Kundenpreisen leer */
  label: string;
  minQuantity: string;
  /** Festpreis je Einheit … */
  unitPrice: string | null;
  /** … oder Rabatt auf den Grundpreis; genau eines von beiden ist gesetzt */
  discountPercent: string | null;
  validFrom: string | null;
  validTo: string | null;
}
export type StepResult = "applied" | "outranked" | "quantity" | "not_yet_valid" | "expired";
export interface PriceStep { source: PriceSource; label: string; minQuantity: string; unitPrice: string | null; discountPercent: string | null; result: StepResult }
export interface PriceResult {
  /** Preis je Einheit vor Positionsrabatt */
  unitPrice: string;
  discountPercent: string;
  net: string;
  source: PriceSource;
  label: string;
  minQuantity: string;
  basePrice: string;
  /** Kundenrabatt hat gewirkt */
  customerDiscount: boolean;
  /** Alle geprüften Preise in der Reihenfolge ihres Vorrangs */
  steps: PriceStep[];
}
const RANK: Record<PriceSource, number> = { customer: 0, list: 1, default_list: 2, base: 3 };

/**
 * Ermittelt den Preis: Kundenpreis vor zugeordneter Preisliste vor Standardpreisliste vor Grundpreis.
 * Innerhalb einer Quelle gewinnt die höchste erreichte Staffel, bei Gleichstand die jüngste Gültigkeit.
 * Der allgemeine Kundenrabatt gilt nur, wenn kein eigener Kundenpreis und kein Listenrabatt vereinbart ist: Rabatte werden nie gestapelt.
 */
export function findPrice(input: { basePrice: string; quantity: string; day: string; entries: readonly PriceEntry[]; customerDiscount?: string }): PriceResult {
  const { basePrice, quantity, day } = input;
  const sorted = [...input.entries].sort((a, b) =>
    RANK[a.source] - RANK[b.source] || compare(b.minQuantity, a.minQuantity) || (b.validFrom ?? "").localeCompare(a.validFrom ?? "") || a.id.localeCompare(b.id));
  let winner: PriceEntry | undefined;
  const steps: PriceStep[] = sorted.map((e) => {
    const result: StepResult = e.validFrom && e.validFrom > day ? "not_yet_valid" : e.validTo && e.validTo < day ? "expired"
      : compare(e.minQuantity, quantity) > 0 ? "quantity" : winner ? "outranked" : "applied";
    if (result === "applied") winner = e;
    return { source: e.source, label: e.label, minQuantity: e.minQuantity, unitPrice: e.unitPrice, discountPercent: e.discountPercent, result };
  });
  steps.push({ source: "base", label: "", minQuantity: "0", unitPrice: basePrice, discountPercent: null, result: winner && winner.unitPrice !== null ? "outranked" : "applied" });
  const unitPrice = winner?.unitPrice ?? basePrice;
  const own = winner?.discountPercent ?? "0";
  const general = input.customerDiscount ?? "0";
  const customerDiscount = winner?.source !== "customer" && isZero(own) && !isZero(general);
  const discountPercent = round(customerDiscount ? general : own);
  return {
    unitPrice: round(unitPrice, 4), discountPercent, net: lineAmount(quantity, unitPrice, discountPercent), source: winner?.source ?? "base", label: winner?.label ?? "",
    minQuantity: winner?.minQuantity ?? "0", basePrice: round(basePrice, 4), customerDiscount, steps,
  };
}

// ── Summen ──
export interface SalesLine {
  kind: "item" | "text";
  quantity: string;
  unitPrice: string;
  discountPercent: string;
  taxClass: TaxClass;
  unitCost: string | null;
  optional: boolean;
  /** vom Kunden gewählte optionale Position */
  selected: boolean;
}
export interface SalesTotals {
  /** Summe der Positionen vor Belegrabatt */
  subtotal: string;
  discount: string;
  net: string;
  taxes: { taxClass: TaxClass; rate: string; net: string; tax: string }[];
  tax: string;
  gross: string;
  /** nicht gewählte optionale Positionen, vor Belegrabatt */
  optional: string;
  cost: string;
  margin: string;
  /** Deckungsbeitrag vom Nettobetrag in Prozent; null ohne Umsatz */
  marginPercent: string | null;
  /** Positionen ohne hinterlegte Kosten; die Marge ist dann nur eine Obergrenze */
  withoutCost: number;
}
export const lineNet = (l: Pick<SalesLine, "kind" | "quantity" | "unitPrice" | "discountPercent">) => (l.kind === "text" ? "0.00" : lineAmount(l.quantity, l.unitPrice, l.discountPercent));
export const countsInTotal = (l: Pick<SalesLine, "kind" | "optional" | "selected">) => l.kind === "item" && (!l.optional || l.selected);

/** Vorschau nach Regelsätzen am genannten Tag, bei Kleinunternehmern ohne Steuer. Die endgültige steuerliche Behandlung entscheidet erst die Rechnung. */
export function salesTotals(lines: readonly SalesLine[], discountPercent: string, day: string, smallBusiness = false): SalesTotals {
  const counted = lines.filter(countsInTotal);
  const byClass = TAX_CLASSES.map((taxClass) => ({ taxClass, net: add("0", ...counted.filter((l) => l.taxClass === taxClass).map(lineNet)) })).filter((x) => !isZero(x.net));
  const subtotal = add("0", ...byClass.map((x) => x.net));
  const discount = percentOf(subtotal, discountPercent);
  // Belegrabatt centgenau auf die Steuerklassen verteilen
  const shares = isZero(discount) ? byClass.map(() => "0.00") : allocate(discount, byClass.map((x) => x.net));
  // Kleinunternehmer weisen keine Steuer aus (§ 19 UStG)
  const taxes = smallBusiness ? [] : byClass.map((x, i) => {
    const net = subtract(x.net, shares[i]!), rate = taxRateOn(x.taxClass, day);
    return { taxClass: x.taxClass, rate, net, tax: percentOf(net, rate) };
  });
  const net = subtract(subtotal, discount), tax = add("0", ...taxes.map((t) => t.tax));
  const cost = add("0", ...counted.filter((l) => l.unitCost !== null).map((l) => multiply([l.quantity, l.unitCost!])));
  const margin = subtract(net, cost);
  return {
    subtotal, discount, net, taxes, tax, gross: add(net, tax), optional: add("0", ...lines.filter((l) => l.kind === "item" && !countsInTotal(l)).map(lineNet)),
    cost, margin, marginPercent: isZero(net) ? null : divide(multiply([margin, "100"]), net, 1), withoutCost: counted.filter((l) => l.unitCost === null).length,
  };
}

/** Nettobetrag einer Position nach Belegrabatt. */
export function netAfterDiscount(line: Pick<SalesLine, "kind" | "quantity" | "unitPrice" | "discountPercent">, documentDiscount: string): string {
  const net = lineNet(line);
  return subtract(net, percentOf(net, documentDiscount));
}

// ── Übergabe an den Fakturavorrat ──
export interface HandoverState { net: string; percent: string; amount: string }
/** Betrag einer prozentualen Teilübergabe. Die letzte nimmt den Rest, damit die Summe auf den Cent stimmt. Liefert null, wenn 100 % überschritten würden. */
export function percentHandover(state: HandoverState, percent: string): { amount: string; final: boolean } | null {
  const total = add(state.percent, percent);
  if (compare(percent, "0") <= 0 || compare(total, "100") > 0) return null;
  const final = compare(total, "100") === 0;
  return { amount: final ? subtract(state.net, state.amount) : percentOf(state.net, percent), final };
}
/** Einzelpreis nach Belegrabatt für die Übergabe nach Menge. */
export const discountedUnitPrice = (unitPrice: string, documentDiscount: string) => multiply([unitPrice, subtract("100", documentDiscount), "0.01"], 4);

// ── Kostenvoranschlag: Aufwand gegen Annahme ──
export interface EstimateOverrun { /** Betrag über der Annahme, nie negativ */ excess: string; /** ganze Prozent der Annahme, abgerundet; null ohne Bezugsbetrag */ percent: string | null; warn: boolean }
/**
 * Liegt der bisherige Aufwand deutlich über dem angenommenen Betrag? `threshold` ist der Anteil der Annahme in Prozent, den der Betrieb festlegt.
 * Wurde der Kunde informiert, zählt ab dem damals genannten Betrag: gewarnt wird erst nach einem weiteren Anstieg um denselben Anteil.
 */
export function estimateOverrun(x: { accepted: string; current: string; threshold: number; informed?: string | null }): EstimateOverrun {
  const over = subtract(x.current, x.accepted), excess = compare(over, "0") > 0 ? add(over, "0.00") : "0.00";
  const base = x.informed && compare(x.informed, x.accepted) > 0 ? x.informed : x.accepted;
  return {
    excess, percent: isZero(x.accepted) ? null : divide(multiply([excess, "100"], 2), x.accepted, 4).replace(/\..*$/, ""),
    warn: compare(x.current, add(base, multiply([x.accepted, String(x.threshold), "0.01"], 4))) > 0,
  };
}

// ── Status ──
export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "expired" | "superseded";
export type SalesOrderStatus = "open" | "completed" | "cancelled";
const QUOTE_FLOW: Record<QuoteStatus, readonly QuoteStatus[]> = {
  draft: ["sent"], sent: ["accepted", "rejected", "expired", "superseded"], expired: ["superseded"], rejected: ["superseded"], accepted: [], superseded: [],
};
const ORDER_FLOW: Record<SalesOrderStatus, readonly SalesOrderStatus[]> = { open: ["completed", "cancelled"], completed: ["open"], cancelled: [] };
export const quoteCanBecome = (from: QuoteStatus, to: QuoteStatus) => QUOTE_FLOW[from].includes(to);
export const salesOrderCanBecome = (from: SalesOrderStatus, to: SalesOrderStatus) => ORDER_FLOW[from].includes(to);

/** Gewichteter Wert einer Chance. */
export const weighted = (value: string, probability: number) => percentOf(value, String(probability));

// ── Prüfungen ──
type Values = Record<string, unknown>;
const missing = (v: Values, ...fields: string[]): Issue[] => fields.filter((f) => typeof v[f] !== "string" || !(v[f] as string).trim()).map((field) => ({ field, code: "REQUIRED" }));
const oneOf = (v: Values, field: string, allowed: readonly string[]): Issue[] => (allowed.includes(v[field] as string) ? [] : [{ field, code: "INVALID_VALUE" }]);
/** Dezimalzahl mit begrenzten Stellen und Bereich; leer nur, wenn `optional`. */
function decimal(v: Values, field: string, scale: number, range: { min?: string; above?: string; max?: string; optional?: boolean } = {}): Issue[] {
  const x = v[field];
  if (x === null || x === undefined) return range.optional ? [] : [{ field, code: "REQUIRED" }];
  const value = String(x);
  const ok = isDecimal(value) && (value.split(".")[1] ?? "").replace(/0+$/, "").length <= scale && value.replace("-", "").split(".")[0]!.replace(/^0+(?=\d)/, "").length <= 10
    && compare(value, range.min ?? "0") >= 0 && (range.above === undefined || compare(value, range.above) > 0) && (range.max === undefined || compare(value, range.max) <= 0);
  return ok ? [] : [{ field, code: "INVALID_VALUE" }];
}
const ordered = (v: Values, from: string, to: string): Issue[] => (v[from] && v[to] && String(v[to]) < String(v[from]) ? [{ field: to, code: "INVALID_VALUE" }] : []);

/** Prüfsumme nach GS1: Gewichte 3 und 1 von rechts. */
export function isGtin(value: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(value)) return false;
  const digits = [...value].map(Number).reverse();
  return digits.slice(1).reduce((sum, d, i) => sum + d * (i % 2 ? 1 : 3), digits[0]!) % 10 === 0;
}
export function validateProduct(v: Values): Issue[] {
  return [
    ...missing(v, "Name", "Unit"), ...oneOf(v, "Kind", PRODUCT_KINDS), ...(v.MaterialType === undefined ? [] : oneOf(v, "MaterialType", MATERIAL_TYPES)), ...(v.Kind !== "goods" && (v.MaterialType ?? "trade") !== "trade" ? [{ field: "MaterialType", code: "INVALID_VALUE" }] : []), ...oneOf(v, "TaxClass", TAX_CLASSES), ...oneOf(v, "Tracking", TRACKING_KINDS),
    ...(/^[A-Z0-9]{2,3}$/.test(String(v.UnitCode)) ? [] : [{ field: "UnitCode", code: "INVALID_VALUE" }]),
    ...decimal(v, "SalesPrice", 4), ...decimal(v, "PurchasePrice", 4, { optional: true }),
    ...(v.Gtin && !isGtin(String(v.Gtin)) ? [{ field: "Gtin", code: "INVALID_VALUE" }] : []),
    ...(v.Stocked && v.Kind !== "goods" ? [{ field: "Stocked", code: "INVALID_VALUE" }] : []),
    ...(v.PlannedMinutes && (Number(v.PlannedMinutes) < 1 || Number(v.PlannedMinutes) > 60000 || !["service", "flat"].includes(String(v.Kind))) ? [{ field: "PlannedMinutes", code: "INVALID_VALUE" }] : []),
    ...(v.WarrantyMonths && (Number(v.WarrantyMonths) < 0 || Number(v.WarrantyMonths) > 240) ? [{ field: "WarrantyMonths", code: "INVALID_VALUE" }] : []),
    ...decimal(v, "NetWeight", 3, { optional: true }), ...(v.OriginCountry && !/^[A-Z]{2}$/.test(String(v.OriginCountry)) ? [{ field: "OriginCountry", code: "INVALID_VALUE" }] : []),
    ...(v.CustomsNumber && !/^\d{8,11}$/.test(String(v.CustomsNumber)) ? [{ field: "CustomsNumber", code: "INVALID_VALUE" }] : []), ...(v.Website && !isWebUrl(String(v.Website)) ? [{ field: "Website", code: "INVALID_URL" }] : []),
    ...(v.Construction && !["service", "flat"].includes(String(v.Kind)) ? [{ field: "Construction", code: "INVALID_VALUE" }] : []),
    ...(v.ReverseChargeGoods && v.Kind !== "goods" ? [{ field: "ReverseChargeGoods", code: "INVALID_VALUE" }] : []),
    ...(!v.Stocked && v.Tracking !== "none" ? [{ field: "Tracking", code: "INVALID_VALUE" }] : []),
  ];
}
export function validatePriceEntry(v: Values): Issue[] {
  const both = (v.UnitPrice === null || v.UnitPrice === undefined) === (v.DiscountPercent === null || v.DiscountPercent === undefined);
  return [
    ...missing(v, "ProductID"), ...decimal(v, "MinQuantity", 3), ...decimal(v, "UnitPrice", 4, { optional: true }), ...decimal(v, "DiscountPercent", 2, { max: "100", optional: true }),
    ...(both ? [{ field: "UnitPrice", code: "PRICE_OR_DISCOUNT" }] : []), ...(!v.PriceListID === !v.PartnerID ? [{ field: "PartnerID", code: "INVALID_VALUE" }] : []), ...ordered(v, "ValidFrom", "ValidTo"),
  ];
}
export function validateSalesHeader(v: Values): Issue[] {
  return [
    ...missing(v, "Title", "DocumentDate"), ...decimal(v, "DiscountPercent", 2, { max: "100" }), ...(v.Currency === "EUR" ? [] : [{ field: "Currency", code: "INVALID_VALUE" }]),
    ...ordered(v, "DocumentDate", "ValidUntil"), ...(v.Kind === "quote" && !v.ValidUntil ? [{ field: "ValidUntil", code: "REQUIRED" }] : []),
  ];
}
export function validateSalesLine(v: Values): Issue[] {
  const name = missing(v, "name");
  if (v.kind === "text") return name;
  return [
    ...name, ...missing(v, "unit"), ...decimal(v, "quantity", 3, { above: "0" }), ...decimal(v, "unitPrice", 4), ...decimal(v, "discountPercent", 2, { max: "100" }), ...decimal(v, "unitCost", 4, { optional: true }),
    ...oneOf(v, "taxClass", TAX_CLASSES), ...(/^[A-Z0-9]{2,3}$/.test(String(v.unitCode)) ? [] : [{ field: "unitCode", code: "INVALID_VALUE" }]),
  ];
}
export function validateOpportunity(v: Values, stage: { kind: string } | undefined): Issue[] {
  return [
    ...missing(v, "Title", "PartnerID", "StageID"), ...decimal(v, "ExpectedValue", 2), ...(stage ? [] : [{ field: "StageID", code: "INVALID_VALUE" }]),
    ...(Number.isInteger(v.Probability) && (v.Probability as number) >= 0 && (v.Probability as number) <= 100 ? [] : [{ field: "Probability", code: "INVALID_VALUE" }]),
    ...(stage?.kind === "lost" ? (v.LostReason ? oneOf(v, "LostReason", LOST_REASONS) : [{ field: "LostReason", code: "REQUIRED" }]) : []),
  ];
}
export function validateLead(v: Values): Issue[] {
  const named = [v.Company, v.LastName].some((x) => typeof x === "string" && x.trim());
  return [
    ...(named ? [] : [{ field: "Company", code: "REQUIRED" }]), ...oneOf(v, "Source", LEAD_SOURCES), ...oneOf(v, "Status", LEAD_STATUSES), ...decimal(v, "ExpectedValue", 2, { optional: true }),
    ...(v.Status === "lost" ? (v.LostReason ? oneOf(v, "LostReason", LOST_REASONS) : [{ field: "LostReason", code: "REQUIRED" }]) : []),
  ];
}
