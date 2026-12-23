// Steuersätze mit Gültigkeit. Welche Behandlung ein Umsatz erhält (z. B. § 13b, § 19 UStG), entscheidet nicht diese Tabelle.
export const TAX_CLASSES = ["standard", "reduced", "exempt"] as const;
export type TaxClass = (typeof TAX_CLASSES)[number];

/** § 12 Abs. 1 und 2 UStG; befristete Senkung durch § 28 Abs. 1 und 2 UStG vom 01.07. bis 31.12.2020. */
const RATES: { from: string; standard: string; reduced: string }[] = [
  { from: "2021-01-01", standard: "19", reduced: "7" },
  { from: "2020-07-01", standard: "16", reduced: "5" },
  { from: "2007-01-01", standard: "19", reduced: "7" },
];
/** Regelsatz für eine Steuerklasse am Leistungstag (JJJJ-MM-TT). */
export function taxRateOn(taxClass: TaxClass, day: string): string {
  if (taxClass === "exempt") return "0";
  const rate = RATES.find((r) => r.from <= day);
  if (!rate) throw new RangeError(`kein Steuersatz für ${day}`);
  return rate[taxClass];
}
