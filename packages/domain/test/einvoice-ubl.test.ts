import { describe, expect, it } from "vitest";
import { checkInvoice, INVOICE_FORMATS, isXRechnung, parseXml, readEInvoice, writeCii, writeUbl, xmlAll, xmlFind, xmlText } from "../src/index.ts";
import { ublCases } from "./ubl-cases.ts";

const read = (xml: string) => readEInvoice(parseXml(xml));

describe("XRechnung in UBL 2.1", () => {
  it.each(ublCases.map((x) => [x.name, x] as const))("%s: zurückgelesen steht dasselbe wie in der CII-Fassung", (_name, { invoice }) => {
    const { syntax, ...ubl } = read(writeUbl(invoice)), { syntax: other, ...cii } = read(writeCii(invoice));
    expect([syntax, other]).toEqual(["ubl", "cii"]);
    expect(ubl.issues).toEqual([]);
    // Eine Hersteller-Nummer schreiben beide Fassungen nicht; UBL liest sie als leeren Text
    expect({ ...ubl, lines: ubl.lines.map(({ manufacturerNumber: _m, ...l }) => l) }).toEqual({ ...cii, lines: cii.lines.map((l) => ({ ...l })) });
  });
  it("wählt den Belegtyp: 381 als CreditNote mit Fälligkeit bei der Zahlung, Korrektur 384 als Invoice mit negativen Mengen", () => {
    const of = (name: string) => parseXml(writeUbl(ublCases.find((x) => x.name === name)!.invoice));
    const credit = of("Gutschrift 381"), correction = of("Korrektur 384");
    expect([credit.name, xmlText(credit, "CreditNoteTypeCode"), xmlText(credit, "DueDate"), xmlText(credit, "PaymentMeans/PaymentDueDate")]).toEqual(["CreditNote", "381", "", "2026-12-31"]);
    expect([correction.name, xmlText(correction, "InvoiceTypeCode"), xmlText(correction, "InvoiceLine/InvoicedQuantity"), xmlText(correction, "PaymentMeans/PaymentMeansCode")]).toEqual(["Invoice", "384", "-2.00", "1"]);
    expect(xmlText(correction, "BillingReference/InvoiceDocumentReference/ID")).toBe("RE-0");
  });
  it("nennt bei nicht steuerbaren Umsätzen keine USt-IdNr., den Satz nur in der Aufstellung und bei Lastschrift Mandat und Gläubiger", () => {
    const outside = parseXml(writeUbl(ublCases.find((x) => x.name === "nicht steuerbar")!.invoice));
    expect(xmlAll(outside, "AccountingSupplierParty/Party/PartyTaxScheme/TaxScheme/ID").map((x) => x.text)).toEqual(["FC"]);
    expect(xmlFind(outside, "InvoiceLine/Item/ClassifiedTaxCategory/Percent")).toBeUndefined();
    expect(xmlText(outside, "TaxTotal/TaxSubtotal/TaxCategory/Percent")).toBe("0.00");
    const debit = parseXml(writeUbl(ublCases.find((x) => x.name === "Lastschrift")!.invoice));
    expect([xmlText(debit, "PaymentMeans/PaymentMandate/ID"), xmlText(debit, "PaymentMeans/PaymentMandate/PayerFinancialAccount/ID")]).toEqual(["M-1", "DE89370400440532013000"]);
    expect(xmlAll(debit, "AccountingSupplierParty/Party/PartyIdentification/ID").find((x) => x.attributes.schemeID === "SEPA")?.text).toBe("DE98ZZZ09999999999");
  });
  it("nennt bei Kartenzahlung weder Bankverbindung noch Kartendaten, nur den Text", () => {
    const { invoice } = ublCases.find((x) => x.name === "Karte")!, ubl = parseXml(writeUbl(invoice)), cii = writeCii(invoice);
    expect([xmlText(ubl, "PaymentMeans/PaymentMeansCode"), xmlText(ubl, "PaymentTerms/Note"), xmlFind(ubl, "PaymentMeans/PayeeFinancialAccount")]).toEqual(["1", "Betrag mit Karte bezahlt.", undefined]);
    expect(cii).toContain("<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>1</ram:TypeCode></ram:SpecifiedTradeSettlementPaymentMeans>");
  });
  it("verlangt dieselben Pflichtangaben wie die CII-Fassung", () => {
    const party = { name: "A", street: "S", postalCode: "1", city: "C", country: "DE", vatId: "", taxNumber: "" };
    const codes = (format: (typeof INVOICE_FORMATS)[number]) => checkInvoice({
      kind: "invoice", date: "2026-12-01", seller: party, buyer: { ...party, reference: "" }, format, sellerContact: { name: "", phone: "", email: "" }, buyerEmail: "", iban: "", dueOn: null, precedingNumber: null, correctionReason: "", gross: "10", business: true, priorTurnover: null, lines: [],
    } as unknown as Parameters<typeof checkInvoice>[0]);
    expect(codes("xrechnung_ubl")).toEqual(codes("xrechnung"));
    expect(codes("xrechnung_ubl").map((x) => x.code)).toContain("INVOICE_BUYER_REFERENCE");
    expect(INVOICE_FORMATS.filter(isXRechnung)).toEqual(["xrechnung", "xrechnung_ubl"]);
  });
});
