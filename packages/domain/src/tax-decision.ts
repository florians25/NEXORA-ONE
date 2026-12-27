import { compare } from "./money.ts";
import { taxRateOn, type TaxClass } from "./tax.ts";

// Umsatzsteuerliche Behandlung als reine, versionierte Funktion. Sie bildet nur eindeutig belegte Regelfälle ab;
// alles andere endet mit "review" und verlangt eine dokumentierte fachliche Entscheidung. Keine Steuerberatung.

/** Bei jeder inhaltlichen Änderung erhöhen; der Stand wird mit jeder Entscheidung gespeichert. */
export const TAX_RULES_VERSION = "2027-01.2";

export const TAX_TREATMENTS = ["standard", "reduced", "small_business", "reverse_charge_domestic", "eu_service", "eu_supply", "third_country_service", "export", "exempt", "not_taxable"] as const;
export type TaxTreatment = (typeof TAX_TREATMENTS)[number];
/** Umsatzsteuerkategorien nach EN 16931 (UNTDID 5305). */
export type TaxCategory = "S" | "E" | "AE" | "K" | "G" | "O";
export const TAX_CATEGORY: Record<TaxTreatment, TaxCategory> = {
  standard: "S", reduced: "S", small_business: "E", reverse_charge_domestic: "AE", eu_service: "AE", eu_supply: "K", third_country_service: "O", export: "G", exempt: "E", not_taxable: "O",
};
/** Pflicht- und Begründungstexte; zweisprachig, weil sie auch ins Ausland gehen. */
export const TAX_NOTES: Record<TaxTreatment, string> = {
  standard: "", reduced: "",
  small_business: "Steuerbefreiung für Kleinunternehmer (§ 19 UStG)",
  reverse_charge_domestic: "Steuerschuldnerschaft des Leistungsempfängers (§ 13b UStG) / Reverse charge",
  eu_service: "Steuerschuldnerschaft des Leistungsempfängers / Reverse charge",
  eu_supply: "Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b, § 6a UStG) / VAT-exempt intra-Community supply",
  third_country_service: "Nicht im Inland steuerbare Leistung (§ 3a Abs. 2 UStG) / Not subject to German VAT",
  export: "Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a, § 6 UStG) / VAT-exempt export",
  exempt: "", not_taxable: "Nicht steuerbar",
};

export interface TaxRule { id: string; topic: string; source: string; url: string; validFrom: string; checkedOn: string; /** Nur über Suchtreffer oder Drittseite geprüft, nicht am amtlichen Text */ secondary: boolean }
const LAW = "https://www.gesetze-im-internet.de";
const rule = (id: string, topic: string, source: string, path: string, validFrom: string): TaxRule => ({ id, topic, source, url: `${LAW}/${path}`, validFrom, checkedOn: "2026-12-23", secondary: true });
export const TAX_RULES: readonly TaxRule[] = [
  rule("DE-RATE", "Regelsatz und ermäßigter Satz", "§ 12 Abs. 1 und 2 UStG", "ustg_1980/__12.html", "2021-01-01"),
  rule("DE-SMALL", "Steuerbefreiung für Kleinunternehmer mit Hinweis auf der Rechnung", "§ 19 Abs. 1 UStG, § 34a Satz 1 Nr. 5 UStDV", "ustdv_1980/__34a.html", "2025-01-01"),
  rule("DE-13B-10", "Mobilfunkgeräte, Tablets, Spielekonsolen und integrierte Schaltkreise ab 5.000 € an Unternehmer", "§ 13b Abs. 2 Nr. 10 UStG", "ustg_1980/__13b.html", "2014-10-01"),
  rule("DE-13B-IN", "Steuerschuld des Leistungsempfängers bei Eingangsrechnungen ohne Steuer", "§ 13b Abs. 1, 2 und 5, § 15 Abs. 1 Nr. 4 UStG", "ustg_1980/__13b.html", "2010-07-01"),
  rule("EU-ACQUISITION", "Innergemeinschaftlicher Erwerb, Steuer entsteht mit der Rechnung, spätestens im Folgemonat", "§ 1a, § 13 Abs. 1 Nr. 6, § 15 Abs. 1 Nr. 3 UStG", "ustg_1980/__1a.html", "1993-01-01"),
  rule("EU-SERVICE-B2B", "Sonstige Leistung an Unternehmer im übrigen Gemeinschaftsgebiet", "§ 3a Abs. 2, § 14a Abs. 1 UStG", "ustg_1980/__3a.html", "2010-01-01"),
  rule("EU-SERVICE-B2C", "Sonstige Leistung an Nichtunternehmer, Ort beim leistenden Unternehmer", "§ 3a Abs. 1 UStG", "ustg_1980/__3a.html", "2010-01-01"),
  rule("EU-SUPPLY", "Innergemeinschaftliche Lieferung mit gültiger USt-IdNr. des Abnehmers", "§ 4 Nr. 1 Buchst. b, § 6a, § 14a Abs. 3 UStG", "ustg_1980/__6a.html", "2020-01-01"),
  rule("THIRD-SERVICE-B2B", "Sonstige Leistung an Unternehmer im Drittland", "§ 3a Abs. 2 UStG", "ustg_1980/__3a.html", "2010-01-01"),
  rule("THIRD-EXPORT", "Ausfuhrlieferung mit Nachweis", "§ 4 Nr. 1 Buchst. a, § 6 UStG", "ustg_1980/__6.html", "2010-01-01"),
  rule("INVOICE-CONTENT", "Pflichtangaben auf Rechnungen", "§ 14 Abs. 4, § 14a UStG", "ustg_1980/__14.html", "2025-01-01"),
  rule("INVOICE-CASH-NOTE", "Hinweis „Versteuerung nach vereinnahmten Entgelten“", "§ 14 Abs. 4 Satz 1 Nr. 6a UStG", "ustg_1980/__14.html", "2028-01-01"),
  rule("INVOICE-EFORMAT", "E-Rechnung an inländische Unternehmer; 2027 noch andere Formate bei höchstens 800.000 € Vorjahresumsatz", "§ 14 Abs. 1 und 2, § 27 Abs. 38 UStG", "ustg_1980/__27.html", "2027-01-01"),
  rule("INVOICE-KEEP", "Hinweis an Privatkunden auf zwei Jahre Aufbewahrung bei Leistungen am Grundstück", "§ 14 Abs. 4 Satz 1 Nr. 9, § 14b Abs. 1 Satz 5 UStG", "ustg_1980/__14b.html", "2004-08-01"),
  rule("INVOICE-FINAL", "Endrechnung mit Abzug vereinnahmter Teilentgelte und darauf entfallender Steuer", "§ 14 Abs. 5 Satz 2 UStG", "ustg_1980/__14.html", "2004-01-01"),
];

export const EU_COUNTRIES = ["AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"] as const;
const isEu = (country: string) => (EU_COUNTRIES as readonly string[]).includes(country);
/** Griechenland führt in der USt-IdNr. EL statt GR. */
export const vatIdCountry = (vatId: string) => { const c = vatId.slice(0, 2); return c === "EL" ? "GR" : c; };

/** electronic: auf elektronischem Weg erbrachte Leistung; goods_13b: Gegenstände nach § 13b Abs. 2 Nr. 10 UStG; onsite: Leistung an einem Grundstück oder vor Ort;
 *  construction: Bauleistung nach § 13b Abs. 2 Nr. 4 UStG, etwa fest verlegte Verkabelung */
export const SUPPLY_KINDS = ["service", "electronic", "onsite", "construction", "goods", "goods_13b"] as const;
export type SupplyKind = (typeof SUPPLY_KINDS)[number];
export type VatIdStatus = "unchecked" | "confirmed" | "invalid";
export type TaxScheme = "regular" | "small_business";

export interface TaxInput {
  /** Leistungstag (JJJJ-MM-TT) */
  serviceDate: string;
  /** Besteuerungsform am Leistungstag; null = für diesen Tag nicht hinterlegt */
  scheme: TaxScheme | null;
  supply: SupplyKind;
  taxClass: TaxClass;
  /** Unternehmer, der die Leistung für sein Unternehmen bezieht */
  business: boolean;
  country: string;
  /** Bestimmungsland der Lieferung; ohne Angabe das Land des Empfängers */
  shipToCountry?: string | null;
  vatId: string;
  vatIdStatus: VatIdStatus;
  /** Nachweis der Unternehmereigenschaft oder der Beförderung ist dokumentiert */
  evidence?: boolean;
  /** Entgelt aller Gegenstände nach § 13b Abs. 2 Nr. 10 im Beleg */
  goods13bTotal?: string;
}
/** Warum fachlich entschieden werden muss */
export const REVIEW_REASONS = ["SCHEME_MISSING", "SCHEME_OLD", "SMALL_BUSINESS_ABROAD", "EXEMPT_BASIS", "VAT_ID_MISSING", "VAT_ID_UNCHECKED", "VAT_ID_COUNTRY", "ELECTRONIC_CONSUMER", "DISTANCE_SALE", "ONSITE_ABROAD", "CONSTRUCTION", "NORTHERN_IRELAND", "EVIDENCE_MISSING", "THIRD_COUNTRY_CONSUMER", "SHIP_TO"] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
export type TaxDecision =
  | { status: "decided"; treatment: TaxTreatment; category: TaxCategory; rate: string; note: string; ruleId: string; version: string }
  | { status: "review"; reason: ReviewReason; version: string };

const decided = (treatment: TaxTreatment, ruleId: string, rate = "0"): TaxDecision =>
  ({ status: "decided", treatment, category: TAX_CATEGORY[treatment], rate, note: TAX_NOTES[treatment], ruleId, version: TAX_RULES_VERSION });
const review = (reason: ReviewReason): TaxDecision => ({ status: "review", reason, version: TAX_RULES_VERSION });

export function decideTax(i: TaxInput): TaxDecision {
  const goods = i.supply === "goods" || i.supply === "goods_13b";
  const place = goods ? i.shipToCountry || i.country : i.country;
  if (!i.scheme) return review("SCHEME_MISSING");
  if (i.scheme === "small_business") {
    if (i.serviceDate < "2025-01-01") return review("SCHEME_OLD");
    return place === "DE" && i.country === "DE" ? decided("small_business", "DE-SMALL") : review("SMALL_BUSINESS_ABROAD");
  }
  if (i.taxClass === "exempt") return review("EXEMPT_BASIS");
  const domestic = (ruleId = "DE-RATE") => decided(i.taxClass === "reduced" ? "reduced" : "standard", ruleId, taxRateOn(i.taxClass, i.serviceDate));

  if (place === "DE") {
    if (i.supply === "goods_13b" && i.business && compare(i.goods13bTotal ?? "0", "5000") >= 0) return decided("reverse_charge_domestic", "DE-13B-10");
    // Ob der Kunde die Steuer schuldet, hängt an seiner eigenen Tätigkeit und an der Art der Arbeiten: das entscheidet ein Mensch
    if (i.supply === "construction" && i.business) return review("CONSTRUCTION");
    return domestic();
  }
  if (goods && i.country !== place) return review("SHIP_TO");
  if (i.supply === "onsite" || i.supply === "construction") return review("ONSITE_ABROAD");
  if (isEu(place)) {
    if (!i.business) return goods ? review("DISTANCE_SALE") : i.supply === "electronic" ? review("ELECTRONIC_CONSUMER") : domestic("EU-SERVICE-B2C");
    if (!i.vatId) return review("VAT_ID_MISSING");
    if (vatIdCountry(i.vatId) !== place) return review("VAT_ID_COUNTRY");
    if (i.vatIdStatus !== "confirmed") return review("VAT_ID_UNCHECKED");
    if (goods) return i.evidence ? decided("eu_supply", "EU-SUPPLY") : review("EVIDENCE_MISSING");
    return decided("eu_service", "EU-SERVICE-B2B");
  }
  if (goods && place === "GB" && i.vatId.startsWith("XI")) return review("NORTHERN_IRELAND");
  if (goods) return i.evidence ? decided("export", "THIRD-EXPORT") : review("EVIDENCE_MISSING");
  if (!i.business) return review("THIRD_COUNTRY_CONSUMER");
  return i.evidence ? decided("third_country_service", "THIRD-SERVICE-B2B") : review("EVIDENCE_MISSING");
}

/** Schwellen nach § 19 Abs. 1 UStG ab 2025; ein Überschreiten ist ein Hinweis, die Folgen prüft die Steuerberatung. */
export const SMALL_BUSINESS_LIMITS = { previousYear: "25000", currentYear: "100000", validFrom: "2025-01-01", source: "§ 19 Abs. 1 UStG", url: `${LAW}/ustg_1980/__19.html` } as const;
export type LimitState = "ok" | "near" | "exceeded";
/** "near" ab 80 Prozent der Grenze */
const limitState = (value: string, limit: string): LimitState => compare(value, limit) > 0 ? "exceeded" : compare(value, String(BigInt(limit) * 8n / 10n)) >= 0 ? "near" : "ok";
export const smallBusinessWatch = (previousYear: string, currentYear: string) => ({
  previousYear: limitState(previousYear, SMALL_BUSINESS_LIMITS.previousYear), currentYear: limitState(currentYear, SMALL_BUSINESS_LIMITS.currentYear),
});
