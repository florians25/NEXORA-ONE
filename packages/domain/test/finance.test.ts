import { describe, expect, it } from "vitest";
import {
  add, BASE_RATES, checkInvoice, checkRoutingId, decideTax, decodeXml, defaultInterest, defaultStart, encodeWindows1252, entryKeys, invoiceTotals, isBalanced, isCreditorId, isIban, nextDunningLevel, pairLines, parseAmount,
  parseXml, paymentDates, postInvoice, proportion, readBankCsv, readCamt053, readEInvoice, sepaText, smallBusinessWatch, suggestMatches, TAX_RULES, writeCii, writeExtf, writePain001, writePain008,
  type BankEntry, type EInvoice, type InvoiceCheckInput, type OpenItemInfo, type TaxInput,
} from "../src/index.ts";

const tax = (more: Partial<TaxInput>) => decideTax({ serviceDate: "2026-10-01", scheme: "regular", supply: "service", taxClass: "standard", business: true, country: "DE", vatId: "", vatIdStatus: "unchecked", ...more });
const outcome = (more: Partial<TaxInput>) => { const d = tax(more); return d.status === "decided" ? `${d.treatment} ${d.rate}` : d.reason; };

describe("Steuerermittlung", () => {
  it.each<[string, Partial<TaxInput>, string]>([
    ["Inland Regelsatz", {}, "standard 19"],
    ["Inland ermäßigt", { taxClass: "reduced" }, "reduced 7"],
    ["Satz am Leistungstag, nicht am Rechnungstag", { serviceDate: "2020-08-01" }, "standard 16"],
    ["steuerfrei verlangt eine benannte Vorschrift", { taxClass: "exempt" }, "EXEMPT_BASIS"],
    ["Kleinunternehmer Inland", { scheme: "small_business" }, "small_business 0"],
    ["Kleinunternehmer Ausland", { scheme: "small_business", country: "AT" }, "SMALL_BUSINESS_ABROAD"],
    ["Kleinunternehmer vor 2025", { scheme: "small_business", serviceDate: "2024-12-31" }, "SCHEME_OLD"],
    ["ohne hinterlegte Besteuerungsform", { scheme: null }, "SCHEME_MISSING"],
    ["§ 13b unter der Grenze", { supply: "goods_13b", goods13bTotal: "4999.99" }, "standard 19"],
    ["§ 13b ab der Grenze", { supply: "goods_13b", goods13bTotal: "5000" }, "reverse_charge_domestic 0"],
    ["§ 13b nie an Verbraucher", { supply: "goods_13b", goods13bTotal: "9000", business: false }, "standard 19"],
    ["Bauleistung an Unternehmer wird vorgelegt", { supply: "construction" }, "CONSTRUCTION"],
    ["Bauleistung an Verbraucher", { supply: "construction", business: false }, "standard 19"],
    ["Bauleistung eines Kleinunternehmers", { supply: "construction", scheme: "small_business" }, "small_business 0"],
    ["Bauleistung im Ausland", { supply: "construction", country: "AT", vatId: "ATU12345678", vatIdStatus: "confirmed" }, "ONSITE_ABROAD"],
    ["Arbeiten vor Ort ohne Bauleistung", { supply: "onsite" }, "standard 19"],
    ["EU-Leistung ohne USt-IdNr.", { country: "AT" }, "VAT_ID_MISSING"],
    ["EU-Leistung mit ungeprüfter USt-IdNr.", { country: "AT", vatId: "ATU12345678" }, "VAT_ID_UNCHECKED"],
    ["EU-Leistung mit ungültiger USt-IdNr.", { country: "AT", vatId: "ATU12345678", vatIdStatus: "invalid" }, "VAT_ID_UNCHECKED"],
    ["EU-Leistung mit bestätigter USt-IdNr.", { country: "AT", vatId: "ATU12345678", vatIdStatus: "confirmed" }, "eu_service 0"],
    ["USt-IdNr. eines anderen Landes", { country: "FR", vatId: "ATU12345678", vatIdStatus: "confirmed" }, "VAT_ID_COUNTRY"],
    ["Griechenland führt EL", { country: "GR", vatId: "EL123456789", vatIdStatus: "confirmed" }, "eu_service 0"],
    ["EU-Verbraucher, Leistungsort Inland", { country: "AT", business: false }, "standard 19"],
    ["EU-Verbraucher, elektronische Leistung", { country: "AT", business: false, supply: "electronic" }, "ELECTRONIC_CONSUMER"],
    ["EU-Verbraucher, Warenversand", { country: "AT", business: false, supply: "goods" }, "DISTANCE_SALE"],
    ["EU-Lieferung ohne Nachweis", { country: "AT", supply: "goods", vatId: "ATU12345678", vatIdStatus: "confirmed" }, "EVIDENCE_MISSING"],
    ["EU-Lieferung mit Nachweis", { country: "AT", supply: "goods", vatId: "ATU12345678", vatIdStatus: "confirmed", evidence: true }, "eu_supply 0"],
    ["EU-Kunde holt im Inland ab", { country: "AT", supply: "goods", shipToCountry: "DE" }, "standard 19"],
    ["Reihengeschäft", { country: "AT", supply: "goods", shipToCountry: "FR" }, "SHIP_TO"],
    ["Leistung vor Ort im Ausland", { country: "AT", supply: "onsite", vatId: "ATU12345678", vatIdStatus: "confirmed" }, "ONSITE_ABROAD"],
    ["Drittland Unternehmer mit Nachweis", { country: "CH", evidence: true }, "third_country_service 0"],
    ["Drittland ohne Nachweis", { country: "CH" }, "EVIDENCE_MISSING"],
    ["Drittland Verbraucher", { country: "CH", business: false, evidence: true }, "THIRD_COUNTRY_CONSUMER"],
    ["Ausfuhr", { country: "CH", supply: "goods", evidence: true }, "export 0"],
    ["Nordirland", { country: "GB", supply: "goods", vatId: "XI123456789", evidence: true }, "NORTHERN_IRELAND"],
  ])("%s", (_name, input, expected) => expect(outcome(input)).toBe(expected));

  it("nennt zu jeder Entscheidung eine Regel mit Quelle, Gültigkeit und Prüfdatum", () => {
    const d = tax({ country: "AT", vatId: "ATU12345678", vatIdStatus: "confirmed" });
    expect(d).toMatchObject({ status: "decided", ruleId: "EU-SERVICE-B2B", note: expect.stringContaining("Steuerschuldnerschaft des Leistungsempfängers") });
    for (const r of TAX_RULES) { expect(r.source).toMatch(/§/); expect(r.validFrom).toMatch(/^\d{4}-\d\d-\d\d$/); expect(r.checkedOn <= new Date().toISOString().slice(0, 10)).toBe(true); }
  });
  it("überwacht die Grenzen des § 19 UStG", () => {
    expect(smallBusinessWatch("25000", "100000")).toEqual({ previousYear: "near", currentYear: "near" });
    expect(smallBusinessWatch("25000.01", "79999.99")).toEqual({ previousYear: "exceeded", currentYear: "ok" });
  });
});

describe("Rechnungssummen", () => {
  it("rechnet gemischte Sätze, Rabatt und Nullbeträge je Steuergruppe", () => {
    const t = invoiceTotals([{ netAmount: "100.05", category: "S", rate: "19" }, { netAmount: "33.33", category: "S", rate: "7" }, { netAmount: "0.00", category: "S", rate: "19" }], "10");
    expect(t).toMatchObject({ lineTotal: "133.38", discount: "13.34", net: "120.04", tax: "19.21", gross: "139.25" });
    expect(t.groups.map((g) => [g.rate, g.base, g.tax])).toEqual([["19.00", "90.04", "17.11"], ["7.00", "30.00", "2.10"]]);
  });
  it("nimmt abgezogene Abschläge vom Belegrabatt aus", () => {
    const t = invoiceTotals([{ netAmount: "1000.00", category: "S", rate: "19" }, { netAmount: "-300.00", category: "S", rate: "19", deduction: true }], "10");
    expect(t).toMatchObject({ discount: "100.00", net: "600.00", tax: "114.00", gross: "714.00" });
  });
  it("verteilt Teilzahlungen so, dass die Summe immer stimmt", () => {
    let paid = "0", sum = "0";
    for (const p of ["33.33", "33.33", "52.34"]) { const next = add(paid, p); sum = add(sum, proportion("19.00", paid, next, "119.00")); paid = next; }
    expect(sum).toBe("19.00");
    expect(proportion("-19.00", "0", "-59.50", "-119.00")).toBe("-9.50");
  });
  it("berechnet Fälligkeit und Skontofrist", () => expect(paymentDates("2026-12-23", { netDays: 30, discountDays: 10, discountPercent: "2" })).toEqual({ dueOn: "2027-01-22", discountOn: "2027-01-02" }));
  it("prüft die Leitweg-ID", () => {
    expect(checkRoutingId("04011000-12345-03")).toBe(true); // Beispiel aus der KoSIT-Testsuite
    expect(checkRoutingId("04011000-12345-35")).toBe(false);
    expect(checkRoutingId("Bestellung 17")).toBeNull();
  });
});

const seller = { name: "Beispiel IT GmbH", street: "Hafenstr. 1", postalCode: "20457", city: "Hamburg", country: "DE", vatId: "DE136695976", taxNumber: "" };
const complete: InvoiceCheckInput = {
  kind: "invoice", date: "2026-12-01", seller, buyer: { ...seller, name: "Kunde GmbH", vatId: "", reference: "" }, format: "pdf", sellerContact: { name: "", phone: "", email: "" }, buyerEmail: "", iban: "", gross: "119.00", dueOn: "2026-12-15",
  precedingNumber: null, correctionReason: "", lines: [{ name: "Wartung", quantity: "1", unit: "Std", serviceFrom: "2026-11-01", serviceTo: "2026-11-30", treatment: "standard" }], business: true, priorTurnover: null,
};
describe("Pflichtangaben", () => {
  const codes = (more: Partial<InvoiceCheckInput>) => checkInvoice({ ...complete, ...more }).map((i) => i.code);
  it("akzeptiert vollständige Angaben", () => expect(codes({})).toEqual([]));
  it("findet jede Lücke", () => {
    expect(codes({ seller: { ...seller, vatId: "", street: " " } })).toEqual(["INVOICE_SELLER_ADDRESS", "INVOICE_SELLER_TAX_ID"]);
    expect(codes({ lines: [{ ...complete.lines[0]!, serviceFrom: null, treatment: null }] })).toEqual(["INVOICE_SERVICE_DATE", "INVOICE_TAX_OPEN"]);
    expect(codes({ lines: [] })).toEqual(["INVOICE_LINES"]);
    expect(codes({ lines: [{ ...complete.lines[0]!, treatment: "eu_service" }] })).toEqual(["INVOICE_BUYER_VAT_ID"]);
    expect(codes({ kind: "cancellation" })).toEqual(["INVOICE_PRECEDING", "REQUIRED"]);
    expect(codes({ format: "xrechnung" })).toEqual(["INVOICE_IBAN", "INVOICE_BUYER_REFERENCE", "INVOICE_SELLER_CONTACT", "INVOICE_BUYER_EMAIL"]);
    expect(codes({ dueOn: "2026-11-01" })).toEqual(["INVOICE_DUE"]);
  });
  it("verlangt ab 2027 die E-Rechnung nach Vorjahresumsatz, mit den gesetzlichen Ausnahmen", () => {
    const at = { date: "2027-01-01", dueOn: "2027-02-01", gross: "250.01" };
    expect(codes({ ...at, priorTurnover: "800000.00" })).toEqual([]);
    expect(codes({ ...at, priorTurnover: "800000.01" })).toEqual(["INVOICE_E_REQUIRED"]);
    expect(codes(at)).toEqual(["INVOICE_TURNOVER_UNKNOWN"]);
    expect(codes({ ...at, date: "2026-12-31", priorTurnover: "900000" })).toEqual([]);
    expect(codes({ ...at, date: "2028-01-01", dueOn: "2028-02-01", priorTurnover: "1" })).toEqual(["INVOICE_E_REQUIRED"]);
    const large = { ...at, priorTurnover: "900000" }, line = complete.lines[0]!;
    expect(codes({ ...large, gross: "250.00" })).toEqual([]);
    expect(codes({ ...large, business: false })).toEqual([]);
    expect(codes({ ...large, buyer: { ...complete.buyer, country: "AT" } })).toEqual([]);
    for (const treatment of ["small_business", "exempt"]) expect(codes({ ...large, lines: [{ ...line, treatment }] })).toEqual([]);
    expect(codes({ ...large, lines: [{ ...line, treatment: "exempt" }, line] })).toEqual(["INVOICE_E_REQUIRED"]);
    expect(codes({ ...large, format: "zugferd", iban: "DE02120300000000202051" })).toEqual([]);
  });
  it("erlässt Privatkunden bis 250 € die Anschrift, nur im PDF und nur mit deutscher Steuer (§ 33 UStDV)", () => {
    const sale = { business: false, gross: "250.00", buyer: { ...complete.buyer, street: "", postalCode: "", city: "", country: "" } }, line = complete.lines[0]!;
    expect(codes(sale)).toEqual([]);
    expect(codes({ ...sale, gross: "-250.00", kind: "cancellation", precedingNumber: "RE-1", correctionReason: "zurück" })).toEqual([]);
    for (const more of [{ gross: "250.01" }, { business: true }, { format: "zugferd" as const, iban: "DE02120300000000202051" }, { buyer: { ...sale.buyer, name: " " } }, { lines: [{ ...line, treatment: "export" }] }])
      expect(codes({ ...sale, ...more })).toEqual(["INVOICE_BUYER_ADDRESS"]);
  });
});

const totals = invoiceTotals([{ netAmount: "190.00", category: "S", rate: "19" }, { netAmount: "0.00", category: "S", rate: "7" }]);
const einvoice: EInvoice = {
  profile: "xrechnung", number: "RE-1", typeCode: "380", date: "2026-12-01", dueOn: "2026-12-31", currency: "EUR", buyerReference: "04011000-12345-03", notes: ["Hinweis <b>&"], preceding: [{ number: "RE-0", date: "2026-11-01" }],
  seller: { ...seller, email: "rechnung@beispiel.example", contact: { name: "Mira Test", phone: "+49 40 1234", email: "mira@beispiel.example" } }, buyer: { ...seller, name: "Amt & Co", vatId: "", email: "amt@kunde.example" },
  payment: { method: "transfer", iban: "DE02120300000000202051", bic: "BYLADEM1001", holder: "Beispiel IT GmbH" }, termsText: "30 Tage #netto", discount: { days: 10, percent: "2" }, discountPercent: "0",
  lines: [{ name: "Wartung", quantity: "2.000", unitCode: "HUR", unitPrice: "100.0000", discountPercent: "5.00", netAmount: "190.00", category: "S", rate: "19", serviceFrom: "2026-11-01", serviceTo: "2026-11-30" },
    { name: "Frei", quantity: "1.000", unitCode: "C62", unitPrice: "0.0000", discountPercent: "0", netAmount: "0.00", category: "S", rate: "7", serviceFrom: "2026-11-01", serviceTo: "2026-11-30" }],
  exemptionReasons: {}, totals,
};
describe("E-Rechnung und XML", () => {
  it("liest die eigene CII-Datei verlustfrei zurück", () => {
    const r = readEInvoice(parseXml(writeCii(einvoice)));
    expect(r).toMatchObject({ syntax: "cii", number: "RE-1", date: "2026-12-01", dueOn: "2026-12-31", net: "190.00", tax: "36.10", gross: "226.10", iban: "DE02120300000000202051", preceding: ["RE-0"], issues: [], serviceFrom: "2026-11-01", serviceTo: "2026-11-30" });
    expect(r.notes).toEqual(["Hinweis <b>&"]);
    expect(r.buyer.name).toBe("Amt & Co");
    expect(r.termsText).toContain("#SKONTO#TAGE=10#PROZENT=2.00#");
    expect(r.lines[0]).toMatchObject({ quantity: "2.000", unitCode: "HUR", netAmount: "190.00", rate: "19.00" });
  });
  it("liest UBL und meldet falsche Summen", () => {
    const ubl = (gross: string) => `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:c="b" xmlns:a="a"><c:ID>7</c:ID><c:IssueDate>2026-12-01</c:IssueDate><c:InvoiceTypeCode>380</c:InvoiceTypeCode><c:DocumentCurrencyCode>EUR</c:DocumentCurrencyCode>
      <a:AccountingSupplierParty><a:Party><a:PartyTaxScheme><c:CompanyID>DE136695976</c:CompanyID><a:TaxScheme><c:ID>VAT</c:ID></a:TaxScheme></a:PartyTaxScheme><a:PartyLegalEntity><c:RegistrationName>Lieferant</c:RegistrationName></a:PartyLegalEntity></a:Party></a:AccountingSupplierParty>
      <a:TaxTotal><c:TaxAmount>19</c:TaxAmount><a:TaxSubtotal><c:TaxableAmount>100</c:TaxableAmount><c:TaxAmount>19.00</c:TaxAmount><a:TaxCategory><c:ID>S</c:ID><c:Percent>19</c:Percent></a:TaxCategory></a:TaxSubtotal></a:TaxTotal>
      <a:LegalMonetaryTotal><c:TaxExclusiveAmount>100</c:TaxExclusiveAmount><c:TaxInclusiveAmount>${gross}</c:TaxInclusiveAmount><c:PayableAmount>119</c:PayableAmount></a:LegalMonetaryTotal>
      <a:InvoiceLine><c:InvoicedQuantity unitCode="C62">1</c:InvoicedQuantity><c:LineExtensionAmount>100</c:LineExtensionAmount><a:Item><c:Name>Kabel</c:Name></a:Item><a:Price><c:PriceAmount>100</c:PriceAmount></a:Price></a:InvoiceLine></Invoice>`;
    expect(readEInvoice(parseXml(ubl("119")))).toMatchObject({ syntax: "ubl", gross: "119.00", seller: { name: "Lieferant", vatId: "DE136695976" }, issues: [] });
    expect(readEInvoice(parseXml(ubl("120"))).issues).toEqual([{ field: "gross", code: "EINVOICE_SUM" }]);
    expect(() => readEInvoice(parseXml("<Order/>"))).toThrow("EINVOICE_FORMAT");
  });
  it("weist DTD, Entitäten, kaputte Struktur und übergroße Tiefe ab", () => {
    expect(() => parseXml(`<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>`)).toThrow("XML_DOCTYPE");
    expect(() => parseXml(`<!DOCTYPE lolz [<!ENTITY a "aa"><!ENTITY b "&a;&a;">]><l>&b;</l>`)).toThrow("XML_DOCTYPE");
    for (const bad of ["<a>&x;</a>", "<a>&#0;</a>", "<a><b></a>", "<a/><b/>", "text", "<a", "<p:a/>", "<a>& </a>", "<a b=1/>"]) expect(() => parseXml(bad), bad).toThrow("XML_INVALID");
    expect(() => parseXml(`${"<a>".repeat(100)}${"</a>".repeat(100)}`)).toThrow("XML_LIMIT");
    expect(parseXml(`\uFEFF<a x="1 &gt; 0"><![CDATA[<&>]]>&#228;</a>`)).toMatchObject({ text: "<&>ä", attributes: { x: "1 > 0" } });
  });
  it("erkennt den Zeichensatz", () => {
    expect(decodeXml(Uint8Array.from([...`<?xml version="1.0" encoding="ISO-8859-1"?><a>ä</a>`], (c) => c.charCodeAt(0)))).toContain("ä");
    expect(() => decodeXml(Uint8Array.from([0x3c, 0x61, 0x3e, 0xff]))).toThrow("XML_INVALID");
  });
});

const camt = (closing: string) => `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr/><Stmt><Id>S1</Id><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct>
  <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal><Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${closing}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
  <Ntry><Amt Ccy="EUR">119.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-12-02</Dt></BookgDt><ValDt><Dt>2026-12-02</Dt></ValDt><AcctSvcrRef>R1</AcctSvcrRef>
    <NtryDtls><TxDtls><Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs><RltdPties><Dbtr><Pty><Nm>Kunde GmbH</Nm></Pty></Dbtr><DbtrAcct><Id><IBAN>DE89370400440532013000</IBAN></Id></DbtrAcct></RltdPties><RmtInf><Ustrd>RE-100 001</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
  <Ntry><Amt Ccy="EUR">30.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-12-03</Dt></BookgDt>
    <NtryDtls><TxDtls><AmtDtls><TxAmt><Amt Ccy="EUR">10.00</Amt></TxAmt></AmtDtls><RltdPties><Cdtr><Nm>A</Nm></Cdtr></RltdPties></TxDtls><TxDtls><AmtDtls><TxAmt><Amt Ccy="EUR">20.00</Amt></TxAmt></AmtDtls><RltdPties><Cdtr><Nm>B</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry>
  <Ntry><Amt Ccy="EUR">5.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>PDNG</Cd></Sts><BookgDt><Dt>2026-12-03</Dt></BookgDt></Ntry></Stmt></BkToCstmrStmt></Document>`;
describe("Bank", () => {
  it("prüft IBAN und Gläubiger-ID", () => {
    expect(isIban("DE89370400440532013000")).toBe(true);
    expect(isIban("DE88370400440532013000")).toBe(false);
    expect(isIban("DE8937040044053201300")).toBe(false);
    expect(isCreditorId("DE98ZZZ09999999999")).toBe(true);
    expect(isCreditorId("DE99ZZZ09999999999")).toBe(false);
  });
  it("liest CAMT.053, löst Sammler auf und prüft den Saldo", () => {
    const [s] = readCamt053(parseXml(camt("189.00")));
    expect(s!.entries.map((e) => [e.amount, e.counterparty, e.bankReference])).toEqual([["119.00", "Kunde GmbH", "R1"], ["-10.00", "A", "/1"], ["-20.00", "B", "/2"]]);
    expect(() => readCamt053(parseXml(camt("190.00")))).toThrow("BANK_BALANCE");
    expect(() => readCamt053(parseXml("<Document/>"))).toThrow("BANK_FORMAT");
  });
  it("liest deutsche CSV-Auszüge und nennt fehlerhafte Zeilen", () => {
    const rows = readBankCsv("Buchungstag;Valutadatum;Verwendungszweck;Beguenstigter/Zahlungspflichtiger;Kontonummer/IBAN;Betrag\r\n02.12.26;03.12.2026;RE-1;Kunde;DE89370400440532013000;1.234,50\r\n");
    expect(rows[0]).toMatchObject({ bookedOn: "2026-12-02", valueOn: "2026-12-03", amount: "1234.50", iban: "DE89370400440532013000" });
    expect(() => readBankCsv("Buchungstag;Betrag\n02.12.2026;1.2.3\n")).toThrow("BANK_AMOUNT");
    expect(() => readBankCsv("Datum;Text\n02.12.2026;x\n")).toThrow("BANK_COLUMNS");
    expect(["1.234,5", "1234.56", "1,234.56", "-12,00 €", "1,234"].map(parseAmount)).toEqual(["1234.50", "1234.56", "1234.56", "-12.00", null]);
  });
  it("unterscheidet echte Doppelbuchungen von wiederholtem Import", () => {
    const e: BankEntry = { bookedOn: "2026-12-02", valueOn: "2026-12-02", amount: "5.00", currency: "EUR", counterparty: "", iban: "", purpose: "A B", endToEndId: "", bankReference: "" };
    const keys = entryKeys([e, { ...e, purpose: "AB" }]);
    expect(new Set(keys).size).toBe(2);
    expect(entryKeys([e])[0]).toBe(keys[0]);
  });
  it("schlägt passende Posten vor, ohne Vorzeichen zu verwechseln", () => {
    const item: OpenItemInfo = { id: "1", side: "receivable", number: "RE-100001", externalNumber: "", partnerName: "Kunde GmbH", ibans: ["DE89370400440532013000"], open: "119.00", amount: "119.00", discountOn: "2026-12-10", discountPercent: "2", endToEndIds: [] };
    const e: BankEntry = { bookedOn: "2026-12-02", valueOn: "2026-12-02", amount: "116.62", currency: "EUR", counterparty: "KUNDE GMBH", iban: "DE89370400440532013000", purpose: "RE 100001 abzgl. Skonto", endToEndId: "", bankReference: "" };
    expect(suggestMatches(e, [item])).toEqual([{ itemId: "1", score: 115, reasons: ["number", "iban", "name", "amount_discount"], amount: "116.62", discount: "2.38" }]);
    expect(suggestMatches({ ...e, valueOn: "2026-12-11" }, [item])[0]).toMatchObject({ discount: "0.00", amount: "116.62" });
    expect(suggestMatches({ ...e, amount: "-116.62" }, [item])).toEqual([]);
    expect(suggestMatches({ ...e, amount: "-119.00", endToEndId: "E1" }, [{ ...item, side: "payable", endToEndIds: ["E1"] }])[0]).toMatchObject({ amount: "119.00", reasons: expect.arrayContaining(["end_to_end"]) });
  });
  it("schreibt SEPA-Dateien mit Kontrollsummen und zulässigen Zeichen", () => {
    const file = { messageId: "M1", createdAt: "2026-12-02T10:00:00Z", executionOn: "2026-12-04", own: { name: "Müller & Söhne", iban: "DE02120300000000202051" }, creditorId: "DE98ZZZ09999999999" };
    const row = { name: "Lieferant", iban: "DE89370400440532013000", endToEndId: "E1", amount: "10.10", purpose: "RE ‘1’ <x>" };
    const transfer = writePain001(file, [row, { ...row, endToEndId: "E2", amount: "0.20" }]);
    expect(transfer).toContain("<CtrlSum>10.30</CtrlSum>");
    expect(transfer).toContain("Mueller + Soehne");
    expect(() => parseXml(transfer)).not.toThrow();
    const debits = parseXml(writePain008(file, "CORE", [{ ...row, mandateReference: "MANDAT-1", mandateSignedOn: "2026-01-01", sequence: "RCUR" }]));
    expect(debits.children[0]!.name).toBe("CstmrDrctDbtInitn");
    expect(sepaText("Größe €5 – ok", 20)).toBe("Groesse EUR5 ok");
  });
});

describe("Verzug", () => {
  it("bestimmt den Beginn getrennt nach Unternehmer und Verbraucher", () => {
    const base = { dueOn: "2026-06-01", receivedOn: "2026-05-18", firstDunnedOn: null, notice: false };
    expect(defaultStart({ ...base, consumer: false })).toEqual({ from: "2026-07-02", basis: "thirty_days" });
    expect(defaultStart({ ...base, consumer: true })).toBeNull();
    expect(defaultStart({ ...base, consumer: true, notice: true })?.from).toBe("2026-07-02");
    expect(defaultStart({ ...base, consumer: true, firstDunnedOn: "2026-06-10" })).toEqual({ from: "2026-06-11", basis: "dunning" });
  });
  it("teilt Zeiträume am Wechsel des Basiszinssatzes", () => {
    const r = defaultInterest([{ from: "2026-06-21", amount: "1000.00" }], "2026-07-10", false, BASE_RATES);
    expect(r.periods.map((p) => [p.from, p.to, p.days, p.rate, p.interest])).toEqual([["2026-06-21", "2026-06-30", 10, "10.27", "2.81"], ["2026-07-01", "2026-07-10", 10, "10.52", "2.88"]]);
    expect(r).toMatchObject({ total: "5.69", missingFrom: null });
    expect(defaultInterest([{ from: "2026-07-01", amount: "1000.00" }], "2026-07-10", true, BASE_RATES).periods[0]!.rate).toBe("6.52");
  });
  it("berücksichtigt Teilzahlungen und rät keinen fehlenden Satz", () => {
    const r = defaultInterest([{ from: "2026-12-22", amount: "1000.00" }, { from: "2026-12-27", amount: "500.00" }], "2027-01-05", false, BASE_RATES.filter((x) => x.validFrom < "2027"));
    expect(r.periods.map((p) => [p.amount, p.days])).toEqual([["1000.00", 5], ["500.00", 5]]);
    expect(r.missingFrom).toBe("2027-01-01");
    expect([false, true].map((consumer) => defaultInterest([{ from: "2027-01-01", amount: "1000.00" }], "2027-01-10", consumer, BASE_RATES).periods[0]!.rate)).toEqual(["11.02", "7.02"]);
  });
  it("erhöht je Lauf höchstens um eine Stufe", () => {
    const levels = [{ level: 1, daysAfterDue: 7 }, { level: 2, daysAfterDue: 21 }];
    expect([nextDunningLevel("2026-06-01", "2026-06-07", 0, levels), nextDunningLevel("2026-06-01", "2026-09-01", 0, levels), nextDunningLevel("2026-06-01", "2026-09-01", 2, levels)]).toEqual([null, 1, null]);
  });
});

describe("Buchführung", () => {
  it("bucht Rechnung und Schlussrechnung ausgeglichen", () => {
    const lines = postInvoice("p", "714.00", [{ treatment: "standard", rate: "19.00", base: "900.00", advance: false }, { treatment: "standard", rate: "19.00", base: "-300.00", advance: true }], [{ rate: "19.00", tax: "114.00" }], false);
    expect(isBalanced(lines)).toBe(true);
    expect(lines.map((l) => [l.role, l.debit, l.credit])).toEqual([["receivable", "714.00", "0.00"], ["revenue_19", "0.00", "900.00"], ["advance", "300.00", "0.00"], ["tax_19", "0.00", "114.00"]]);
    expect(pairLines(lines).reduce((s, p) => add(s, p.amount), "0")).toBe("1014.00");
    expect(postInvoice("p", "0.00", [], [], false)).toEqual([]);
  });
  it("schreibt den Buchungsstapel mit fester Spaltenlage", () => {
    const text = writeExtf({ createdAt: "20261223120000000", consultant: "1001", client: "1", fiscalYearStart: "2026-01-01", accountLength: 4, from: "2026-12-01", to: "2026-12-31", name: "Dezember", locked: false },
      [{ amount: "119.00", debitAccount: "10001", creditAccount: "8400", day: "2026-12-05", document: "RE-100001", text: 'Kunde "A"', costCenter: "IT", plain: true }]);
    const [head, columns, row] = text.split("\r\n").map((l) => l.split(";"));
    expect([head!.length, columns!.length, row!.length]).toEqual([31, 125, 125]);
    expect([columns![36], columns![113], columns![9]]).toEqual(["KOST1 - Kostenstelle", "Festschreibung", "Belegdatum"]);
    expect(row!.slice(0, 14)).toEqual(["119,00", '"S"', '"EUR"', "", "", "", "10001", "8400", '"40"', "0512", '"RE-100001"', "", "", '"Kunde ""A"""']);
    expect([...encodeWindows1252("ä€→")]).toEqual([0xe4, 0x80, 0x3f]);
  });
});
