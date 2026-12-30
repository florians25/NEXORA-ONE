import { add, compare, isDecimal, isZero, multiply, negate, percentOf, round, subtract } from "./money.ts";
import type { TaxGroup } from "./invoice.ts";
import type { TaxCategory } from "./tax-decision.ts";
import type { Issue } from "./validation.ts";
import { el, xmlAll, xmlFind, xmlText, type XmlContent, type XmlNode } from "./xml.ts";

// E-Rechnung nach EN 16931: Schreiben als UN/CEFACT CII D16B (XRechnung und ZUGFeRD/Factur-X) oder UBL 2.1 (XRechnung), Lesen von CII und UBL 2.1.

export const EINVOICE_PROFILES = {
  /** ZUGFeRD/Factur-X-Profil EN 16931 */
  zugferd: "urn:cen.eu:en16931:2017",
  xrechnung: "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
} as const;
export type EInvoiceProfile = keyof typeof EINVOICE_PROFILES;

export interface EParty {
  name: string; addition?: string; street: string; postalCode: string; city: string; country: string;
  vatId?: string; taxNumber?: string; id?: string; email?: string;
  contact?: { name: string; phone: string; email: string };
}
export interface ELine {
  name: string; description?: string; articleNumber?: string; quantity: string; unitCode: string; unitPrice: string; discountPercent: string; netAmount: string;
  category: TaxCategory; rate: string; serviceFrom?: string | null; serviceTo?: string | null;
}
export interface EInvoice {
  profile: EInvoiceProfile;
  number: string; typeCode: string; date: string; dueOn: string | null; currency: string;
  buyerReference: string; orderReference?: string; /** Buchungsreferenz des Käufers (BT-19) */ costCenter?: string; notes: string[];
  preceding: { number: string; date: string }[];
  seller: EParty; buyer: EParty; shipTo?: { name: string; street: string; postalCode: string; city: string; country: string } | null;
  payment: { method: "transfer" | "direct_debit" | "card" | "cash"; iban: string; bic: string; holder: string; creditorId?: string; mandateReference?: string; debtorIban?: string };
  termsText: string;
  discount?: { days: number; percent: string } | null;
  discountPercent: string;
  lines: ELine[];
  /** Begründung je Kategorie ohne Steuerausweis */
  exemptionReasons: Partial<Record<TaxCategory, string>>;
  totals: { lineTotal: string; discount: string; net: string; tax: string; gross: string; groups: TaxGroup[] };
}

const VATEX: Partial<Record<TaxCategory, string>> = { AE: "VATEX-EU-AE", K: "VATEX-EU-IC", G: "VATEX-EU-G", O: "VATEX-EU-O" };
const compact = (day: string) => day.replaceAll("-", "");
const date = (name: string, day: string | null | undefined, ns = "udt") => el(name, day ? [el(`${ns}:DateTimeString`, compact(day), { format: "102" })] : null);
/** Betrag ohne überflüssige Nullen hinter der zweiten Stelle */
const price = (value: string) => value.replace(/(\.\d{2}\d*?)0+$/, "$1");

function party(tag: string, p: EParty, outsideScope: boolean): string {
  return el(tag, [
    el("ram:ID", p.id),
    el("ram:Name", p.name),
    el("ram:DefinedTradeContact", p.contact ? [
      el("ram:PersonName", p.contact.name),
      el("ram:TelephoneUniversalCommunication", [el("ram:CompleteNumber", p.contact.phone)]),
      el("ram:EmailURIUniversalCommunication", [el("ram:URIID", p.contact.email)]),
    ] : null),
    el("ram:PostalTradeAddress", [el("ram:PostcodeCode", p.postalCode), el("ram:LineOne", p.street), el("ram:LineTwo", p.addition), el("ram:CityName", p.city), el("ram:CountryID", p.country)]),
    el("ram:URIUniversalCommunication", [el("ram:URIID", p.email, { schemeID: "EM" })]),
    // Bei nicht steuerbaren Umsätzen dürfen keine USt-IdNrn. stehen (BR-O-02)
    outsideScope ? "" : el("ram:SpecifiedTaxRegistration", [el("ram:ID", p.vatId, { schemeID: "VA" })]),
    el("ram:SpecifiedTaxRegistration", [el("ram:ID", p.taxNumber, { schemeID: "FC" })]),
  ]);
}
/** Position und Rabatt: Satz auch bei null Prozent, bei O verboten (BR-O-05, BR-O-06). Die Aufstellung je Steuergruppe nennt ihn immer (BR-DE-14). */
const rateOf = (category: TaxCategory, rate: string) => (category === "O" ? "" : el("ram:RateApplicablePercent", round(rate)));

/** Angaben, die beide Syntaxen gleich ableiten */
function common(i: EInvoice) {
  const days = i.lines.flatMap((l) => [l.serviceFrom, l.serviceTo]).filter((d): d is string => !!d).sort();
  // XRechnung kennt für Skonto eine eigene Zeichenfolge in den Zahlungsbedingungen (BR-DE-18)
  const skonto = i.profile === "xrechnung" && i.discount ? `#SKONTO#TAGE=${i.discount.days}#PROZENT=${round(i.discount.percent)}#\n` : "";
  return {
    days, terms: [i.termsText.replaceAll("#", ""), skonto].filter(Boolean).join("\n"), debit: i.payment.method === "direct_debit",
    // Code 48 (Karte) verlangt bei XRechnung Angaben zur Karte, die hier nie anfallen: 1 = nicht näher bestimmt, der Text nennt Karte oder Kasse
    card: i.payment.method === "card" || i.payment.method === "cash",
    // Zahlungsangaben sind in XRechnung Pflicht (BR-DE-1), auch wenn nichts zu zahlen ist; 1 = Zahlungsart nicht festgelegt
    owed: compare(i.totals.gross, "0") > 0,
  };
}
/** Ohne USt-IdNr. im Beleg braucht der Empfänger eine andere Kennung des Verkäufers (BR-CO-26) */
const sellerOf = (i: EInvoice, outside: boolean): EParty => (outside || !i.seller.vatId ? { ...i.seller, id: i.seller.id || i.seller.taxNumber || i.seller.vatId || "" } : i.seller);

export function writeCii(i: EInvoice): string {
  const outside = i.lines.some((l) => l.category === "O");
  const t = i.totals;
  const lines = i.lines.map((l, n) => {
    const gross = multiply([l.quantity, l.unitPrice]);
    const allowance = subtract(gross, l.netAmount);
    return el("ram:IncludedSupplyChainTradeLineItem", [
      el("ram:AssociatedDocumentLineDocument", [el("ram:LineID", String(n + 1))]),
      el("ram:SpecifiedTradeProduct", [el("ram:SellerAssignedID", l.articleNumber), el("ram:Name", l.name), el("ram:Description", l.description)]),
      el("ram:SpecifiedLineTradeAgreement", [el("ram:NetPriceProductTradePrice", [el("ram:ChargeAmount", price(l.unitPrice))])]),
      el("ram:SpecifiedLineTradeDelivery", [el("ram:BilledQuantity", price(l.quantity), { unitCode: l.unitCode })]),
      el("ram:SpecifiedLineTradeSettlement", [
        el("ram:ApplicableTradeTax", [el("ram:TypeCode", "VAT"), el("ram:CategoryCode", l.category), rateOf(l.category, l.rate)]),
        el("ram:BillingSpecifiedPeriod", [date("ram:StartDateTime", l.serviceFrom), date("ram:EndDateTime", l.serviceTo)]),
        isZero(allowance) ? "" : el("ram:SpecifiedTradeAllowanceCharge", [
          el("ram:ChargeIndicator", [el("udt:Indicator", "false")]),
          el("ram:CalculationPercent", isZero(l.discountPercent) ? null : round(l.discountPercent)),
          el("ram:BasisAmount", isZero(l.discountPercent) ? null : gross), el("ram:ActualAmount", allowance), el("ram:ReasonCode", "95"), el("ram:Reason", "Rabatt")]),
        el("ram:SpecifiedTradeSettlementLineMonetarySummation", [el("ram:LineTotalAmount", l.netAmount)]),
      ]),
    ]);
  });
  const { days, terms, debit, card, owed } = common(i);
  const body: XmlContent = [
    el("rsm:ExchangedDocumentContext", [
      el("ram:BusinessProcessSpecifiedDocumentContextParameter", [el("ram:ID", "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0")]),
      el("ram:GuidelineSpecifiedDocumentContextParameter", [el("ram:ID", EINVOICE_PROFILES[i.profile])]),
    ]),
    el("rsm:ExchangedDocument", [
      el("ram:ID", i.number), el("ram:TypeCode", i.typeCode), date("ram:IssueDateTime", i.date),
      ...i.notes.filter(Boolean).map((n) => el("ram:IncludedNote", [el("ram:Content", n)])),
    ]),
    el("rsm:SupplyChainTradeTransaction", [
      ...lines,
      el("ram:ApplicableHeaderTradeAgreement", [
        el("ram:BuyerReference", i.buyerReference),
        party("ram:SellerTradeParty", sellerOf(i, outside), outside),
        party("ram:BuyerTradeParty", i.buyer, outside),
        el("ram:BuyerOrderReferencedDocument", [el("ram:IssuerAssignedID", i.orderReference)]),
      ]),
      `<ram:ApplicableHeaderTradeDelivery>${[
        i.shipTo ? el("ram:ShipToTradeParty", [el("ram:Name", i.shipTo.name), el("ram:PostalTradeAddress", [
          el("ram:PostcodeCode", i.shipTo.postalCode), el("ram:LineOne", i.shipTo.street), el("ram:CityName", i.shipTo.city), el("ram:CountryID", i.shipTo.country)])]) : "",
        el("ram:ActualDeliverySupplyChainEvent", [date("ram:OccurrenceDateTime", days.at(-1))]),
      ].join("")}</ram:ApplicableHeaderTradeDelivery>`,
      el("ram:ApplicableHeaderTradeSettlement", [
        el("ram:CreditorReferenceID", debit && owed ? i.payment.creditorId : null),
        el("ram:PaymentReference", i.number),
        el("ram:InvoiceCurrencyCode", i.currency),
        el("ram:SpecifiedTradeSettlementPaymentMeans", !owed || card ? [el("ram:TypeCode", "1")] : debit
          ? [el("ram:TypeCode", "59"), el("ram:PayerPartyDebtorFinancialAccount", [el("ram:IBANID", i.payment.debtorIban)])]
          : [el("ram:TypeCode", "58"), el("ram:PayeePartyCreditorFinancialAccount", [el("ram:IBANID", i.payment.iban), el("ram:AccountName", i.payment.holder)]),
            el("ram:PayeeSpecifiedCreditorFinancialInstitution", [el("ram:BICID", i.payment.bic)])]),
        ...t.groups.map((g) => el("ram:ApplicableTradeTax", [
          el("ram:CalculatedAmount", g.tax), el("ram:TypeCode", "VAT"), el("ram:ExemptionReason", g.category === "S" ? null : i.exemptionReasons[g.category]),
          el("ram:BasisAmount", g.base), el("ram:CategoryCode", g.category), el("ram:ExemptionReasonCode", VATEX[g.category]), el("ram:RateApplicablePercent", round(g.rate))])),
        days.length && days[0] !== days.at(-1) ? el("ram:BillingSpecifiedPeriod", [date("ram:StartDateTime", days[0]), date("ram:EndDateTime", days.at(-1))]) : "",
        ...t.groups.filter((g) => !isZero(g.discount)).map((g) => el("ram:SpecifiedTradeAllowanceCharge", [
          el("ram:ChargeIndicator", [el("udt:Indicator", "false")]), el("ram:ActualAmount", g.discount), el("ram:ReasonCode", "95"), el("ram:Reason", `Rabatt ${round(i.discountPercent)} %`),
          el("ram:CategoryTradeTax", [el("ram:TypeCode", "VAT"), el("ram:CategoryCode", g.category), rateOf(g.category, g.rate)])])),
        el("ram:SpecifiedTradePaymentTerms", [el("ram:Description", terms || null), date("ram:DueDateDateTime", i.dueOn), el("ram:DirectDebitMandateID", debit && owed ? i.payment.mandateReference : null)]),
        el("ram:SpecifiedTradeSettlementHeaderMonetarySummation", [
          el("ram:LineTotalAmount", t.lineTotal), el("ram:AllowanceTotalAmount", isZero(t.discount) ? null : t.discount), el("ram:TaxBasisTotalAmount", t.net),
          el("ram:TaxTotalAmount", t.tax, { currencyID: i.currency }), el("ram:GrandTotalAmount", t.gross), el("ram:DuePayableAmount", t.gross)]),
        ...i.preceding.map((r) => el("ram:InvoiceReferencedDocument", [el("ram:IssuerAssignedID", r.number), date("ram:FormattedIssueDateTime", r.date, "qdt")])),
        i.costCenter ? el("ram:ReceivableSpecifiedTradeAccountingAccount", [el("ram:ID", i.costCenter)]) : "",
      ]),
    ]),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n${el("rsm:CrossIndustryInvoice", body, {
    "xmlns:rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "xmlns:ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
    "xmlns:qdt": "urn:un:unece:uncefact:data:standard:QualifiedDataType:100",
    "xmlns:udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
  })}`;
}

function ublParty(tag: string, p: EParty, outsideScope: boolean, creditorId?: string): string {
  const registration = (id: string | undefined, scheme: string) => (id ? el("cac:PartyTaxScheme", [el("cbc:CompanyID", id), el("cac:TaxScheme", [el("cbc:ID", scheme)])]) : "");
  return el(tag, [el("cac:Party", [
    el("cbc:EndpointID", p.email, { schemeID: "EM" }),
    el("cac:PartyIdentification", [el("cbc:ID", p.id)]),
    // Gläubiger-Identifikationsnummer der Lastschrift (BT-90)
    el("cac:PartyIdentification", [el("cbc:ID", creditorId, { schemeID: "SEPA" })]),
    el("cac:PostalAddress", ublAddress(p)),
    // Bei nicht steuerbaren Umsätzen dürfen keine USt-IdNrn. stehen (BR-O-02)
    outsideScope ? "" : registration(p.vatId, "VAT"),
    registration(p.taxNumber, "FC"),
    el("cac:PartyLegalEntity", [el("cbc:RegistrationName", p.name)]),
    p.contact ? el("cac:Contact", [el("cbc:Name", p.contact.name), el("cbc:Telephone", p.contact.phone), el("cbc:ElectronicMail", p.contact.email)]) : "",
  ])]);
}
const ublAddress = (a: { street: string; addition?: string; postalCode: string; city: string; country: string }) => [
  el("cbc:StreetName", a.street), el("cbc:AdditionalStreetName", a.addition), el("cbc:CityName", a.city), el("cbc:PostalZone", a.postalCode), el("cac:Country", [el("cbc:IdentificationCode", a.country)])];

/** XRechnung in der Syntax UBL 2.1. Typ 381 wird zur CreditNote, alles andere (auch Korrektur 384 mit negativen Mengen) zur Invoice. */
export function writeUbl(i: EInvoice): string {
  const credit = i.typeCode === "381", kind = credit ? "CreditNote" : "Invoice", outside = i.lines.some((l) => l.category === "O");
  const { days, terms, debit, card, owed } = common(i), t = i.totals;
  const money = (name: string, value: string | null) => el(name, value, { currencyID: i.currency });
  const taxCategory = (tag: string, category: TaxCategory, rate: string, reason?: string[]) => el(tag, [
    el("cbc:ID", category), category === "O" && !reason ? "" : el("cbc:Percent", round(rate)), ...(reason ?? []), el("cac:TaxScheme", [el("cbc:ID", "VAT")])]);
  const lines = i.lines.map((l, n) => {
    const gross = multiply([l.quantity, l.unitPrice]), allowance = subtract(gross, l.netAmount), percent = !isZero(l.discountPercent);
    return el(`cac:${kind}Line`, [
      el("cbc:ID", String(n + 1)),
      el(credit ? "cbc:CreditedQuantity" : "cbc:InvoicedQuantity", price(l.quantity), { unitCode: l.unitCode }),
      money("cbc:LineExtensionAmount", l.netAmount),
      el("cac:InvoicePeriod", [el("cbc:StartDate", l.serviceFrom), el("cbc:EndDate", l.serviceTo)]),
      isZero(allowance) ? "" : el("cac:AllowanceCharge", [
        el("cbc:ChargeIndicator", "false"), el("cbc:AllowanceChargeReasonCode", "95"), el("cbc:AllowanceChargeReason", "Rabatt"), percent ? el("cbc:MultiplierFactorNumeric", round(l.discountPercent)) : "",
        money("cbc:Amount", allowance), percent ? money("cbc:BaseAmount", gross) : ""]),
      el("cac:Item", [el("cbc:Description", l.description), el("cbc:Name", l.name), el("cac:SellersItemIdentification", [el("cbc:ID", l.articleNumber)]), taxCategory("cac:ClassifiedTaxCategory", l.category, l.rate)]),
      el("cac:Price", [money("cbc:PriceAmount", price(l.unitPrice))]),
    ]);
  });
  const body: XmlContent = [
    el("cbc:CustomizationID", EINVOICE_PROFILES[i.profile]), el("cbc:ProfileID", "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0"),
    el("cbc:ID", i.number), el("cbc:IssueDate", i.date), credit ? "" : el("cbc:DueDate", i.dueOn), el(`cbc:${kind}TypeCode`, i.typeCode),
    ...i.notes.filter(Boolean).map((n) => el("cbc:Note", n)),
    el("cbc:DocumentCurrencyCode", i.currency), i.costCenter ? el("cbc:AccountingCost", i.costCenter) : "", el("cbc:BuyerReference", i.buyerReference),
    days.length && days[0] !== days.at(-1) ? el("cac:InvoicePeriod", [el("cbc:StartDate", days[0]), el("cbc:EndDate", days.at(-1))]) : "",
    el("cac:OrderReference", [el("cbc:ID", i.orderReference)]),
    ...i.preceding.map((r) => el("cac:BillingReference", [el("cac:InvoiceDocumentReference", [el("cbc:ID", r.number), el("cbc:IssueDate", r.date)])])),
    ublParty("cac:AccountingSupplierParty", sellerOf(i, outside), outside, debit && owed ? i.payment.creditorId : undefined),
    ublParty("cac:AccountingCustomerParty", i.buyer, outside),
    el("cac:Delivery", [el("cbc:ActualDeliveryDate", days.at(-1)), i.shipTo ? el("cac:DeliveryLocation", [el("cac:Address", ublAddress(i.shipTo))]) : "",
      i.shipTo ? el("cac:DeliveryParty", [el("cac:PartyName", [el("cbc:Name", i.shipTo.name)])]) : ""]),
    el("cac:PaymentMeans", [
      el("cbc:PaymentMeansCode", !owed || card ? "1" : debit ? "59" : "58"), credit ? el("cbc:PaymentDueDate", i.dueOn) : "", el("cbc:PaymentID", i.number),
      owed && !debit && !card ? el("cac:PayeeFinancialAccount", [el("cbc:ID", i.payment.iban), el("cbc:Name", i.payment.holder), el("cac:FinancialInstitutionBranch", [el("cbc:ID", i.payment.bic)])]) : "",
      owed && debit ? el("cac:PaymentMandate", [el("cbc:ID", i.payment.mandateReference), el("cac:PayerFinancialAccount", [el("cbc:ID", i.payment.debtorIban)])]) : ""]),
    el("cac:PaymentTerms", [el("cbc:Note", terms || null)]),
    ...t.groups.filter((g) => !isZero(g.discount)).map((g) => el("cac:AllowanceCharge", [
      el("cbc:ChargeIndicator", "false"), el("cbc:AllowanceChargeReasonCode", "95"), el("cbc:AllowanceChargeReason", `Rabatt ${round(i.discountPercent)} %`), money("cbc:Amount", g.discount), taxCategory("cac:TaxCategory", g.category, g.rate)])),
    el("cac:TaxTotal", [money("cbc:TaxAmount", t.tax), ...t.groups.map((g) => el("cac:TaxSubtotal", [
      money("cbc:TaxableAmount", g.base), money("cbc:TaxAmount", g.tax),
      taxCategory("cac:TaxCategory", g.category, g.rate, [el("cbc:TaxExemptionReasonCode", VATEX[g.category]), el("cbc:TaxExemptionReason", g.category === "S" ? null : i.exemptionReasons[g.category])])]))]),
    el("cac:LegalMonetaryTotal", [money("cbc:LineExtensionAmount", t.lineTotal), money("cbc:TaxExclusiveAmount", t.net), money("cbc:TaxInclusiveAmount", t.gross),
      isZero(t.discount) ? "" : money("cbc:AllowanceTotalAmount", t.discount), money("cbc:PayableAmount", t.gross)]),
    ...lines,
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n${el(kind, body, {
    xmlns: `urn:oasis:names:specification:ubl:schema:xsd:${kind}-2`,
    "xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
    "xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  })}`;
}

// ── Lesen ──

export interface ReceivedParty { name: string; street: string; postalCode: string; city: string; country: string; vatId: string; taxNumber: string }
export interface ReceivedInvoice {
  syntax: "cii" | "ubl"; profile: string; number: string; typeCode: string; creditNote: boolean; date: string; dueOn: string | null; currency: string;
  buyerReference: string; orderReference: string; notes: string[]; preceding: string[];
  seller: ReceivedParty; buyer: ReceivedParty; iban: string; bic: string; termsText: string;
  serviceFrom: string | null; serviceTo: string | null;
  net: string; tax: string; gross: string; prepaid: string; payable: string;
  taxes: { category: string; rate: string; base: string; tax: string; reason: string }[];
  lines: { name: string; description: string; /** Artikelnummern des Verkäufers und des Käufers, Hersteller-Nummer, GTIN */ sellerNumber?: string; buyerNumber?: string; manufacturerNumber?: string; gtin?: string; orderReference?: string; quantity: string; unitCode: string; unitPrice: string; netAmount: string; category: string; rate: string }[];
  issues: Issue[];
}
export class EInvoiceError extends Error {
  code: "EINVOICE_FORMAT";
  constructor() { super("EINVOICE_FORMAT"); this.code = "EINVOICE_FORMAT"; }
}

const decimal = (value: string) => { const v = value.replace(/^\+/, "").replace(/^(-?)\./, "$10."); return isDecimal(v) && v.length < 30 ? v : null; };
const isoDay = (value: string) => {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(value);
  const day = m ? `${m[1]}-${m[2]}-${m[3]}` : "";
  const d = new Date(`${day}T00:00:00Z`);
  return day && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(day) ? day : null;
};

export function readEInvoice(root: XmlNode): ReceivedInvoice {
  const issues: Issue[] = [];
  const money = (value: string, field: string, fallback = "0.00") => {
    if (!value) return fallback;
    const v = decimal(value);
    if (v === null) { issues.push({ field, code: "EINVOICE_AMOUNT" }); return fallback; }
    return round(v);
  };
  const number = (value: string, scale: number, fallback: string) => { const v = decimal(value); return v === null ? fallback : round(v, scale); };
  const cut = (value: string, length: number) => value.slice(0, length);
  let r: ReceivedInvoice;

  if (root.name === "CrossIndustryInvoice" && root.ns.startsWith("urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:")) {
    const doc = xmlFind(root, "ExchangedDocument"), trade = xmlFind(root, "SupplyChainTradeTransaction");
    const agreement = xmlFind(trade, "ApplicableHeaderTradeAgreement"), delivery = xmlFind(trade, "ApplicableHeaderTradeDelivery"), settle = xmlFind(trade, "ApplicableHeaderTradeSettlement");
    const sum = xmlFind(settle, "SpecifiedTradeSettlementHeaderMonetarySummation"), terms = xmlFind(settle, "SpecifiedTradePaymentTerms");
    const day = (n: XmlNode | undefined, path: string) => isoDay(xmlText(n, `${path}/DateTimeString`));
    const read = (n: XmlNode | undefined): ReceivedParty => {
      const tax = (scheme: string) => xmlAll(n, "SpecifiedTaxRegistration/ID").find((x) => x.attributes.schemeID === scheme)?.text.trim() ?? "";
      const a = xmlFind(n, "PostalTradeAddress");
      return { name: xmlText(n, "Name"), street: xmlText(a, "LineOne"), postalCode: xmlText(a, "PostcodeCode"), city: xmlText(a, "CityName"), country: xmlText(a, "CountryID"), vatId: tax("VA"), taxNumber: tax("FC") };
    };
    const typeCode = xmlText(doc, "TypeCode");
    r = {
      syntax: "cii", profile: xmlText(root, "ExchangedDocumentContext/GuidelineSpecifiedDocumentContextParameter/ID"), number: xmlText(doc, "ID"), typeCode, creditNote: typeCode === "381",
      date: day(doc, "IssueDateTime") ?? "", dueOn: day(terms, "DueDateDateTime"), currency: xmlText(settle, "InvoiceCurrencyCode"),
      buyerReference: xmlText(agreement, "BuyerReference"), orderReference: xmlText(agreement, "BuyerOrderReferencedDocument/IssuerAssignedID"),
      notes: xmlAll(doc, "IncludedNote/Content").map((n) => cut(n.text.trim(), 2000)), preceding: xmlAll(settle, "InvoiceReferencedDocument/IssuerAssignedID").map((n) => n.text.trim()),
      seller: read(xmlFind(agreement, "SellerTradeParty")), buyer: read(xmlFind(agreement, "BuyerTradeParty")),
      iban: xmlText(settle, "SpecifiedTradeSettlementPaymentMeans/PayeePartyCreditorFinancialAccount/IBANID"), bic: xmlText(settle, "SpecifiedTradeSettlementPaymentMeans/PayeeSpecifiedCreditorFinancialInstitution/BICID"),
      termsText: xmlText(terms, "Description"),
      serviceFrom: day(settle, "BillingSpecifiedPeriod/StartDateTime") ?? day(delivery, "ActualDeliverySupplyChainEvent/OccurrenceDateTime"),
      serviceTo: day(settle, "BillingSpecifiedPeriod/EndDateTime") ?? day(delivery, "ActualDeliverySupplyChainEvent/OccurrenceDateTime"),
      net: money(xmlText(sum, "TaxBasisTotalAmount"), "net"), tax: money(xmlText(sum, "TaxTotalAmount"), "tax"), gross: money(xmlText(sum, "GrandTotalAmount"), "gross"),
      prepaid: money(xmlText(sum, "TotalPrepaidAmount"), "prepaid"), payable: money(xmlText(sum, "DuePayableAmount"), "payable"),
      taxes: xmlAll(settle, "ApplicableTradeTax").map((t) => ({ category: xmlText(t, "CategoryCode"), rate: number(xmlText(t, "RateApplicablePercent"), 2, "0.00"), base: money(xmlText(t, "BasisAmount"), "taxes"), tax: money(xmlText(t, "CalculatedAmount"), "taxes"), reason: xmlText(t, "ExemptionReason") })),
      lines: xmlAll(trade, "IncludedSupplyChainTradeLineItem").map((l) => ({
        name: xmlText(l, "SpecifiedTradeProduct/Name"), description: xmlText(l, "SpecifiedTradeProduct/Description"),
        sellerNumber: cut(xmlText(l, "SpecifiedTradeProduct/SellerAssignedID"), 100), buyerNumber: cut(xmlText(l, "SpecifiedTradeProduct/BuyerAssignedID"), 100), gtin: cut(xmlText(l, "SpecifiedTradeProduct/GlobalID"), 50),
        orderReference: cut(xmlText(l, "SpecifiedLineTradeAgreement/BuyerOrderReferencedDocument/IssuerAssignedID"), 100),
        quantity: number(xmlText(l, "SpecifiedLineTradeDelivery/BilledQuantity"), 3, "1.000"), unitCode: xmlFind(l, "SpecifiedLineTradeDelivery/BilledQuantity")?.attributes.unitCode ?? "",
        unitPrice: number(xmlText(l, "SpecifiedLineTradeAgreement/NetPriceProductTradePrice/ChargeAmount"), 4, "0.0000"),
        netAmount: money(xmlText(l, "SpecifiedLineTradeSettlement/SpecifiedTradeSettlementLineMonetarySummation/LineTotalAmount"), "lines"),
        category: xmlText(l, "SpecifiedLineTradeSettlement/ApplicableTradeTax/CategoryCode"), rate: number(xmlText(l, "SpecifiedLineTradeSettlement/ApplicableTradeTax/RateApplicablePercent"), 2, "0.00"),
      })),
      issues,
    };
  } else if (/^urn:oasis:names:specification:ubl:schema:xsd:(Invoice|CreditNote)-2$/.test(root.ns) && root.ns.includes(`:${root.name}-2`)) {
    const credit = root.name === "CreditNote";
    const totals = xmlFind(root, "LegalMonetaryTotal"), period = xmlFind(root, "InvoicePeriod"), delivered = isoDay(xmlText(root, "Delivery/ActualDeliveryDate"));
    const read = (n: XmlNode | undefined): ReceivedParty => {
      const schemes = xmlAll(n, "PartyTaxScheme"), a = xmlFind(n, "PostalAddress");
      const tax = (vat: boolean) => xmlText(schemes.find((s) => (xmlText(s, "TaxScheme/ID") === "VAT") === vat), "CompanyID");
      return { name: xmlText(n, "PartyLegalEntity/RegistrationName") || xmlText(n, "PartyName/Name"), street: xmlText(a, "StreetName"), postalCode: xmlText(a, "PostalZone"), city: xmlText(a, "CityName"), country: xmlText(a, "Country/IdentificationCode"), vatId: tax(true), taxNumber: tax(false) };
    };
    const means = xmlFind(root, "PaymentMeans");
    r = {
      syntax: "ubl", profile: xmlText(root, "CustomizationID"), number: xmlText(root, "ID"), typeCode: xmlText(root, credit ? "CreditNoteTypeCode" : "InvoiceTypeCode"), creditNote: credit,
      date: isoDay(xmlText(root, "IssueDate")) ?? "", dueOn: isoDay(xmlText(root, "DueDate") || xmlText(means, "PaymentDueDate")), currency: xmlText(root, "DocumentCurrencyCode"),
      buyerReference: xmlText(root, "BuyerReference"), orderReference: xmlText(root, "OrderReference/ID"),
      notes: xmlAll(root, "Note").map((n) => cut(n.text.trim(), 2000)), preceding: xmlAll(root, "BillingReference/InvoiceDocumentReference/ID").map((n) => n.text.trim()),
      seller: read(xmlFind(root, "AccountingSupplierParty/Party")), buyer: read(xmlFind(root, "AccountingCustomerParty/Party")),
      iban: xmlText(means, "PayeeFinancialAccount/ID"), bic: xmlText(means, "PayeeFinancialAccount/FinancialInstitutionBranch/ID"), termsText: xmlText(root, "PaymentTerms/Note"),
      serviceFrom: isoDay(xmlText(period, "StartDate")) ?? delivered, serviceTo: isoDay(xmlText(period, "EndDate")) ?? delivered,
      net: money(xmlText(totals, "TaxExclusiveAmount"), "net"), tax: money(xmlText(root, "TaxTotal/TaxAmount"), "tax"), gross: money(xmlText(totals, "TaxInclusiveAmount"), "gross"),
      prepaid: money(xmlText(totals, "PrepaidAmount"), "prepaid"), payable: money(xmlText(totals, "PayableAmount"), "payable"),
      taxes: xmlAll(xmlFind(root, "TaxTotal"), "TaxSubtotal").map((t) => ({ category: xmlText(t, "TaxCategory/ID"), rate: number(xmlText(t, "TaxCategory/Percent"), 2, "0.00"), base: money(xmlText(t, "TaxableAmount"), "taxes"), tax: money(xmlText(t, "TaxAmount"), "taxes"), reason: xmlText(t, "TaxCategory/TaxExemptionReason") })),
      lines: xmlAll(root, credit ? "CreditNoteLine" : "InvoiceLine").map((l) => {
        const quantity = xmlFind(l, credit ? "CreditedQuantity" : "InvoicedQuantity");
        return {
          name: xmlText(l, "Item/Name"), description: xmlText(l, "Item/Description"), sellerNumber: cut(xmlText(l, "Item/SellersItemIdentification/ID"), 100), buyerNumber: cut(xmlText(l, "Item/BuyersItemIdentification/ID"), 100),
          manufacturerNumber: cut(xmlText(l, "Item/ManufacturersItemIdentification/ID"), 100), gtin: cut(xmlText(l, "Item/StandardItemIdentification/ID"), 50), orderReference: cut(xmlText(l, "OrderLineReference/OrderReference/ID"), 100), quantity: number(xmlText(quantity), 3, "1.000"), unitCode: quantity?.attributes.unitCode ?? "",
          unitPrice: number(xmlText(l, "Price/PriceAmount"), 4, "0.0000"), netAmount: money(xmlText(l, "LineExtensionAmount"), "lines"),
          category: xmlText(l, "Item/ClassifiedTaxCategory/ID"), rate: number(xmlText(l, "Item/ClassifiedTaxCategory/Percent"), 2, "0.00"),
        };
      }),
      issues,
    };
  } else throw new EInvoiceError();

  const need = (ok: unknown, field: string, code: string) => { if (!ok) issues.push({ field, code }); };
  need(r.number, "number", "EINVOICE_NUMBER");
  need(r.date, "date", "EINVOICE_DATE");
  need(r.seller.name, "seller", "EINVOICE_SELLER");
  need(r.currency === "EUR", "currency", "EINVOICE_CURRENCY");
  need(r.lines.length, "lines", "EINVOICE_LINES");
  // Rechnerische Prüfung: Summen und Steuer je Gruppe mit einem Cent Spielraum
  const near = (a: string, b: string) => compare(subtract(a, b).replace("-", ""), "0.01") <= 0;
  need(near(add(r.net, r.tax), r.gross), "gross", "EINVOICE_SUM");
  need(near(r.tax, add("0", ...r.taxes.map((t) => t.tax))) && near(r.net, add("0", ...r.taxes.map((t) => t.base))), "taxes", "EINVOICE_SUM");
  need(r.taxes.every((t) => near(percentOf(t.base, t.rate), t.tax)), "taxes", "EINVOICE_TAX");
  return r;
}
export interface OrderCandidate { id: string; orderNumber: string; supplierNumber: string; productNumber: string; manufacturerNumber: string; gtin: string; name: string }
/**
 * Ordnet Rechnungspositionen offenen Bestellpositionen zu. Es zählt die erste Angabe, die passt: Artikelnummer des Lieferanten, eigene Nummer, GTIN, Hersteller-Nummer, gleicher Name.
 * Nennt die Rechnung eine bekannte Bestellung, kommen nur deren Positionen infrage. Bei mehreren Treffern bleibt die Zeile offen; jede Bestellposition wird nur einmal vergeben.
 */
export function matchOrderLines(invoice: Pick<ReceivedInvoice, "orderReference" | "buyerReference" | "lines">, candidates: readonly OrderCandidate[]): (string | null)[] {
  const norm = (v: string | undefined) => (v ?? "").toLowerCase().replace(/[\s.\-_/]/g, ""), taken = new Set<string>();
  const numbers = [...new Set(candidates.map((x) => x.orderNumber))].sort((a, b) => b.length - a.length);
  // Auch die geänderte Fassung einer Bestellung („BE-100012-2“) nennt die Bestellung
  const orderOf = (...texts: (string | undefined)[]) => texts.map((t) => numbers.find((n) => new RegExp(`(^|[^A-Z0-9])${n.replace(/[^A-Z0-9]/gi, "\\$&")}($|[^0-9])`, "i").test(t ?? ""))).find(Boolean);
  const whole = orderOf(invoice.orderReference, invoice.buyerReference);
  return invoice.lines.map((l) => {
    const order = orderOf(l.orderReference) ?? whole, pool = candidates.filter((x) => !taken.has(x.id) && (!order || x.orderNumber === order));
    const same = (a: string | undefined, of: (x: OrderCandidate) => string) => { const v = norm(a); return v ? pool.filter((x) => norm(of(x)) === v) : []; };
    for (const hits of [same(l.sellerNumber, (x) => x.supplierNumber), same(l.buyerNumber, (x) => x.productNumber), same(l.gtin, (x) => x.gtin), same(l.manufacturerNumber || l.sellerNumber, (x) => x.manufacturerNumber), same(l.name, (x) => x.name)]) {
      if (!hits.length) continue;
      if (hits.length > 1) return null;
      taken.add(hits[0]!.id);
      return hits[0]!.id;
    }
    return null;
  });
}
/** Gutschriften (381) führen positive Beträge; für die Buchung zählt das Vorzeichen. */
export const signedAmount = (r: Pick<ReceivedInvoice, "creditNote">, value: string) => (r.creditNote ? negate(value) : value);
