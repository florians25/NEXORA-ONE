import { invoiceTotals, multiply, percentOf, subtract, type EInvoice, type ELine, type TaxCategory } from "../src/index.ts";

// Erfundene Belegfälle für die Syntax UBL; dieselbe Liste läuft im Domänentest und durch die KoSIT-Prüfung

const line = (name: string, quantity: string, unitPrice: string, category: TaxCategory = "S", rate = "19", discountPercent = "0", more: Partial<ELine> = {}): ELine => {
  const gross = multiply([quantity, unitPrice]);
  return { name, quantity, unitCode: "HUR", unitPrice, discountPercent, netAmount: subtract(gross, percentOf(gross, discountPercent)), category, rate, serviceFrom: "2026-11-01", serviceTo: "2026-11-30", ...more };
};
const seller = { name: "Beispiel IT GmbH", street: "Weg 1", postalCode: "20095", city: "Hamburg", country: "DE", vatId: "DE136695976", taxNumber: "12/345/67890", email: "rechnung@beispiel.example", contact: { name: "Mira Test", phone: "+49 40 1234", email: "mira@beispiel.example" } };
const buyer = { id: "K-1", name: "Amt & Co", addition: "Zimmer 4", street: "Amtsplatz 2", postalCode: "50667", city: "Köln", country: "DE", vatId: "", email: "amt@kunde.example" };
const make = (lines: ELine[], more: Partial<EInvoice> & { deduction?: boolean } = {}): EInvoice => {
  const { deduction, ...rest } = more, discountPercent = rest.discountPercent ?? "0";
  return {
    profile: "xrechnung", number: "RE-1", typeCode: "380", date: "2026-12-01", dueOn: "2026-12-31", currency: "EUR", buyerReference: "04011000-12345-03", orderReference: "B-77", notes: ["Hinweis <b>&"], preceding: [],
    seller, buyer, shipTo: null, payment: { method: "transfer", iban: "DE02120300000000202051", bic: "BYLADEM1001", holder: "Beispiel IT GmbH" }, termsText: "30 Tage #netto", discount: null, discountPercent, lines, exemptionReasons: {},
    totals: invoiceTotals(lines.map((l) => ({ ...l, deduction: deduction && l.quantity.startsWith("-") })), discountPercent), ...rest,
  };
};
const abroad = { ...buyer, name: "Alpen Distribution GmbH", city: "Wien", postalCode: "1010", country: "AT", vatId: "ATU12345675" };
const before = [{ number: "RE-0", date: "2026-11-01" }];

export const ublCases: { name: string; invoice: EInvoice }[] = [
  { name: "mehrere Sätze mit Rabatt und Skonto", invoice: make([line("Wartung", "2.000", "100.0000", "S", "19", "5.00", { articleNumber: "A-1", description: "Vor Ort" }), line("Handbuch", "1.000", "33.3350", "S", "7"), line("Kulanz", "1.000", "0.0000")], { discountPercent: "10", discount: { days: 10, percent: "2" } }) },
  { name: "ein Leistungstag ohne USt-IdNr.", invoice: make([line("Einsatz", "1.500", "80", "S", "19", "0", { serviceFrom: "2026-11-03", serviceTo: "2026-11-03" })], { seller: { ...seller, vatId: "" }, orderReference: "" }) },
  { name: "§ 13b", invoice: make([line("Tablets", "20", "300", "AE", "0")], { buyer: { ...buyer, vatId: "DE123456788" }, exemptionReasons: { AE: "Steuerschuldnerschaft des Leistungsempfängers" } }) },
  { name: "§ 19", invoice: make([line("Einrichtung", "1", "80", "E", "0")], { seller: { ...seller, vatId: "" }, exemptionReasons: { E: "Kein Ausweis von Umsatzsteuer nach § 19 UStG" } }) },
  { name: "innergemeinschaftliche Lieferung", invoice: make([line("Switch", "3", "120.5", "K", "0")], { buyer: abroad, shipTo: { name: abroad.name, street: abroad.street, postalCode: "1010", city: "Wien", country: "AT" }, exemptionReasons: { K: "Steuerfreie innergemeinschaftliche Lieferung" } }) },
  { name: "Ausfuhr", invoice: make([line("Switch", "3", "120.5", "G", "0")], { buyer: { ...abroad, country: "CH", vatId: "" }, exemptionReasons: { G: "Steuerfreie Ausfuhrlieferung" } }) },
  { name: "nicht steuerbar", invoice: make([line("Beratung", "3", "120.5", "O", "0")], { buyer: { ...abroad, country: "CH", vatId: "" }, exemptionReasons: { O: "Nicht im Inland steuerbar" } }) },
  { name: "Abschlagsrechnung", invoice: make([line("Abschlag", "1", "300")], { typeCode: "326" }) },
  { name: "Schlussrechnung mit Anzahlung", invoice: make([line("Projekt", "1", "1000"), line("Abzug RE-0", "-1", "300")], { deduction: true, discountPercent: "3", preceding: before, notes: ["Abgezogene Abschlagsrechnung RE-0 vom 01.11.2026"] }) },
  { name: "Korrektur 384", invoice: make([line("Wartung", "-2.000", "100", "S", "19", "5")], { typeCode: "384", dueOn: null, preceding: before, discountPercent: "10" }) },
  { name: "Gutschrift 381", invoice: make([line("Wartung", "2.000", "100")], { typeCode: "381", preceding: before }) },
  { name: "Karte", invoice: make([line("Kabel", "2", "10")], { payment: { method: "card", iban: "", bic: "", holder: "" }, termsText: "Betrag mit Karte bezahlt." }) },
  { name: "Lastschrift", invoice: make([line("Wartung", "1", "100")], { payment: { method: "direct_debit", iban: "", bic: "", holder: "", creditorId: "DE98ZZZ09999999999", mandateReference: "M-1", debtorIban: "DE89370400440532013000" } }) },
];
