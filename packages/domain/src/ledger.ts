import { add, compare, isZero, negate, subtract } from "./money.ts";
import type { TaxTreatment } from "./tax-decision.ts";

// Optionale doppelte Buchführung. Nummern orientieren sich an den verbreiteten Standardkontenrahmen, Bezeichnungen sind eigene.
// Die Zuordnung ist ein Vorschlag und muss von der Steuerberatung bestätigt werden.

export const CHARTS = ["SKR03", "SKR04"] as const;
export type Chart = (typeof CHARTS)[number];
export type AccountType = "asset" | "liability" | "equity" | "revenue" | "expense";
export interface AccountTemplate { role: string; type: AccountType; SKR03: string; SKR04: string; name: string }
const a = (role: string, type: AccountType, SKR03: string, SKR04: string, name: string): AccountTemplate => ({ role, type, SKR03, SKR04, name });
export const ACCOUNT_TEMPLATES: readonly AccountTemplate[] = [
  a("bank", "asset", "1200", "1800", "Bankkonto"),
  a("transit", "asset", "1360", "1460", "Zahlungen unterwegs"),
  a("receivable", "asset", "1400", "1200", "Forderungen an Kunden"),
  a("payable", "liability", "1600", "3300", "Verbindlichkeiten bei Lieferanten"),
  a("advance", "liability", "1710", "3250", "Berechnete Abschläge von Kunden"),
  a("voucher", "liability", "1705", "3505", "Ausgegebene Gutscheine"),
  a("tax_19", "liability", "1776", "3806", "Umsatzsteuer 19 %"),
  a("tax_7", "liability", "1771", "3801", "Umsatzsteuer 7 %"),
  a("tax_pending_19", "liability", "1766", "3816", "Umsatzsteuer 19 %, noch nicht fällig"),
  a("tax_pending_7", "liability", "1761", "3811", "Umsatzsteuer 7 %, noch nicht fällig"),
  a("input_19", "asset", "1576", "1406", "Vorsteuer 19 %"),
  a("input_7", "asset", "1571", "1401", "Vorsteuer 7 %"),
  a("tax_13b", "liability", "1787", "3837", "Umsatzsteuer § 13b UStG 19 %"),
  a("tax_acquisition", "liability", "1774", "3804", "Umsatzsteuer Erwerb aus der EU 19 %"),
  a("input_13b", "asset", "1577", "1407", "Vorsteuer § 13b UStG 19 %"),
  a("input_acquisition", "asset", "1574", "1404", "Vorsteuer Erwerb aus der EU 19 %"),
  a("revenue_19", "revenue", "8400", "4400", "Erlöse 19 % USt"),
  a("revenue_7", "revenue", "8300", "4300", "Erlöse 7 % USt"),
  a("revenue_small_business", "revenue", "8195", "4185", "Erlöse Kleinunternehmer"),
  a("revenue_reverse_charge_domestic", "revenue", "8337", "4337", "Erlöse § 13b UStG Inland"),
  a("revenue_eu_service", "revenue", "8336", "4336", "Erlöse Leistungen EU-Unternehmer"),
  a("revenue_eu_supply", "revenue", "8125", "4125", "Erlöse innergemeinschaftliche Lieferung"),
  a("revenue_export", "revenue", "8120", "4120", "Erlöse Ausfuhr"),
  a("revenue_third_country_service", "revenue", "8338", "4338", "Erlöse Leistungen Drittland"),
  a("revenue_exempt", "revenue", "8100", "4100", "Erlöse steuerfrei ohne Vorsteuerabzug"),
  a("revenue_not_taxable", "revenue", "8190", "4180", "Erlöse nicht steuerbar"),
  a("discount_19", "revenue", "8736", "4736", "Gewährte Skonti 19 %"),
  a("discount_7", "revenue", "8731", "4731", "Gewährte Skonti 7 %"),
  a("discount_0", "revenue", "8730", "4730", "Gewährte Skonti ohne USt"),
  a("bad_debt", "expense", "2400", "6930", "Ausgebuchte Forderungen"),
  a("purchase", "expense", "4900", "6300", "Eingangsrechnungen ohne Zuordnung"),
  a("purchase_discount", "expense", "3730", "5730", "Erhaltene Skonti"),
  a("bank_fee", "expense", "4970", "6855", "Bankentgelte"),
  a("cash", "asset", "1000", "1600", "Kasse"),
  a("private_in", "equity", "1890", "2180", "Privateinlagen"),
  a("private_out", "equity", "1800", "2100", "Privatentnahmen"),
  a("cash_difference", "expense", "2309", "6969", "Kassendifferenzen"),
];

export interface JournalLine { role: string; partnerId?: string | null; costCenterId?: string | null; debit: string; credit: string }
export const debit = (role: string, amount: string, more: Partial<JournalLine> = {}): JournalLine => (compare(amount, "0") < 0 ? { role, debit: "0.00", credit: negate(amount), ...more } : { role, debit: amount, credit: "0.00", ...more });
export const credit = (role: string, amount: string, more: Partial<JournalLine> = {}) => debit(role, negate(amount), more);
export const isBalanced = (lines: readonly JournalLine[]) => compare(add("0", ...lines.map((l) => l.debit)), add("0", ...lines.map((l) => l.credit))) === 0;
/** Nullzeilen entfallen; ein Beleg ohne Beträge ergibt keine Buchung. */
export const significant = (lines: readonly JournalLine[]) => lines.filter((l) => !isZero(l.debit) || !isZero(l.credit));

const rateRole = (prefix: string, rate: string, withoutTax: string) => (isZero(rate) ? withoutTax : compare(rate, "10") > 0 ? `${prefix}_19` : `${prefix}_7`);
export interface InvoicePostingLine { treatment: TaxTreatment; rate: string; base: string; advance: boolean; costCenterId?: string | null }
/** Ausgangsrechnung: Forderung an Erlöse und Steuer. Bei Ist-Versteuerung zunächst auf das Konto "noch nicht fällig". */
export function postInvoice(partnerId: string, gross: string, lines: readonly InvoicePostingLine[], taxes: readonly { rate: string; tax: string }[], cash: boolean): JournalLine[] {
  const sums = new Map<string, JournalLine>();
  for (const l of lines) {
    const role = l.advance ? "advance" : rateRole("revenue", l.rate, `revenue_${l.treatment}`);
    const key = `${role}|${l.costCenterId ?? ""}`;
    const known = sums.get(key);
    sums.set(key, credit(role, add(known ? subtract(known.credit, known.debit) : "0", l.base), { costCenterId: l.costCenterId ?? null }));
  }
  return significant([debit("receivable", gross, { partnerId }), ...sums.values(), ...taxes.map((t) => credit(rateRole(cash ? "tax_pending" : "tax", t.rate, "tax_19"), t.tax))]);
}

// ── Austauschformate ──

const EXTF_COLUMNS = ["Umsatz (ohne Soll/Haben-Kz)", "Soll/Haben-Kennzeichen", "WKZ Umsatz", "Kurs", "Basis-Umsatz", "WKZ Basis-Umsatz", "Konto", "Gegenkonto (ohne BU-Schlüssel)", "BU-Schlüssel", "Belegdatum", "Belegfeld 1", "Belegfeld 2", "Skonto", "Buchungstext",
  "Postensperre", "Diverse Adressnummer", "Geschäftspartnerbank", "Sachverhalt", "Zinssperre", "Beleglink",
  ...Array.from({ length: 8 }, (_, i) => [`Beleginfo - Art ${i + 1}`, `Beleginfo - Inhalt ${i + 1}`]).flat(),
  "KOST1 - Kostenstelle", "KOST2 - Kostenstelle", "Kost-Menge", "EU-Land u. UStID (Bestimmung)", "EU-Steuersatz (Bestimmung)", "Abw. Versteuerungsart", "Sachverhalt L+L", "Funktionsergänzung L+L", "BU 49 Hauptfunktionstyp", "BU 49 Hauptfunktionsnummer", "BU 49 Funktionsergänzung",
  ...Array.from({ length: 20 }, (_, i) => [`Zusatzinformation - Art ${i + 1}`, `Zusatzinformation - Inhalt ${i + 1}`]).flat(),
  "Stück", "Gewicht", "Zahlweise", "Forderungsart", "Veranlagungsjahr", "Zugeordnete Fälligkeit", "Skontotyp", "Auftragsnummer", "Buchungstyp", "USt-Schlüssel (Anzahlungen)", "EU-Land (Anzahlungen)", "Sachverhalt L+L (Anzahlungen)", "EU-Steuersatz (Anzahlungen)", "Erlöskonto (Anzahlungen)",
  "Herkunft-Kz", "Buchungs GUID", "KOST-Datum", "SEPA-Mandatsreferenz", "Skontosperre", "Gesellschaftername", "Beteiligtennummer", "Identifikationsnummer", "Zeichnernummer", "Postensperre bis", "Bezeichnung SoBil-Sachverhalt", "Kennzeichen SoBil-Buchung", "Festschreibung", "Leistungsdatum", "Datum Zuord. Steuerperiode",
  "Fälligkeit", "Generalumkehr (GU)", "Steuersatz", "Land", "Abrechnungsreferenz", "BVV-Position", "EU-Land u. UStID (Ursprung)", "EU-Steuersatz (Ursprung)", "Abw. Skontokonto"];
export interface ExtfHeader { createdAt: string; consultant: string; client: string; fiscalYearStart: string; accountLength: number; from: string; to: string; name: string; locked: boolean }
export interface ExtfRow { amount: string; debitAccount: string; creditAccount: string; day: string; document: string; text: string; costCenter: string; /** Automatik des Kontos aufheben, weil die Steuer als eigene Zeile gebucht ist */ plain: boolean }

/** Zerlegt eine ausgeglichene Buchung in Paare aus Soll- und Habenkonto. */
export function pairLines<T extends { debit: string; credit: string }>(lines: readonly T[]): { debit: T; credit: T; amount: string }[] {
  const left = lines.filter((l) => !isZero(l.debit)).map((line) => ({ line, rest: line.debit })), right = lines.filter((l) => !isZero(l.credit)).map((line) => ({ line, rest: line.credit }));
  const pairs: { debit: T; credit: T; amount: string }[] = [];
  for (let i = 0, j = 0; i < left.length && j < right.length;) {
    const [l, r] = [left[i]!, right[j]!];
    const amount = compare(l.rest, r.rest) <= 0 ? l.rest : r.rest;
    pairs.push({ debit: l.line, credit: r.line, amount });
    l.rest = subtract(l.rest, amount); r.rest = subtract(r.rest, amount);
    if (isZero(l.rest)) i++;
    if (isZero(r.rest)) j++;
  }
  return pairs;
}
/** Buchungsstapel im öffentlich beschriebenen DATEV-Format (EXTF 700, Kategorie 21, Formatversion 13). Der Import in DATEV ist nicht geprüft. */
export function writeExtf(h: ExtfHeader, rows: readonly ExtfRow[]): string {
  const q = (v: string) => `"${v.replaceAll('"', '""').replace(/[\r\n\t]+/g, " ")}"`;
  const d = (day: string) => day.replaceAll("-", "");
  const head = [q("EXTF"), "700", "21", q("Buchungsstapel"), "13", h.createdAt, "", q("NX"), q(""), q(""), h.consultant, h.client, d(h.fiscalYearStart), String(h.accountLength), d(h.from), d(h.to),
    q(h.name.slice(0, 30)), q(""), "1", "0", h.locked ? "1" : "0", q("EUR"), "", q(""), "", "", q(""), "", "", q(""), q("")];
  const body = rows.map((r) => {
    const cells = new Array<string>(EXTF_COLUMNS.length).fill("");
    cells[0] = r.amount.replace(".", ","); cells[1] = q("S"); cells[2] = q("EUR"); cells[6] = r.debitAccount; cells[7] = r.creditAccount; cells[8] = r.plain ? q("40") : q("");
    cells[9] = `${r.day.slice(8, 10)}${r.day.slice(5, 7)}`; cells[10] = q(r.document.replace(/[^A-Za-z0-9$&%*+\-/]/g, "").slice(0, 36)); cells[13] = q(r.text.slice(0, 60)); cells[36] = q(r.costCenter.slice(0, 36));
    cells[113] = h.locked ? "1" : "0";
    return cells.join(";");
  });
  return [head.join(";"), EXTF_COLUMNS.join(";"), ...body].map((l) => `${l}\r\n`).join("");
}
/** DATEV erwartet Windows-1252; Zeichen außerhalb werden ersetzt. */
export function encodeWindows1252(text: string): Uint8Array {
  const high = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ";
  return Uint8Array.from([...text], (c) => { const p = c.codePointAt(0)!, i = high.indexOf(c); return i >= 0 ? 0x80 + i : p < 0x80 || (p >= 0xa0 && p < 0x100) ? p : 0x3f; });
}
