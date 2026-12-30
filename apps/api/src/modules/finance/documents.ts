import { add, INVOICE_TYPE_CODE, isXRechnung, percentOf, writeCii, writeUbl, type EInvoiceProfile, type InvoiceFormat, type InvoiceKind, type InvoiceTotals, type TaxCategory, type TaxTreatment } from "@nexora/domain";
import { createForm, germanDate, PRICED, UNTAXED, type FormStyle, type Issuer } from "../form.ts";

// Darstellung einer Ausgangsrechnung: dieselben Daten ergeben PDF und XML

export type PartySnapshot = Pick<Issuer, "name" | "addition" | "street" | "postalCode" | "city" | "country" | "vatId" | "taxNumber" | "number" | "email">;
export type SellerSnapshot = Issuer;
export interface DocumentLine {
  name: string; description: string; articleNumber: string; quantity: string; unit: string; unitCode: string; unitPrice: string; discountPercent: string; netAmount: string;
  serviceFrom: string | null; serviceTo: string | null; treatment: TaxTreatment; category: TaxCategory; rate: string; note: string; deduction: boolean;
}
export interface InvoiceDocument {
  /** draft und test tragen den Vermerk "keine Rechnung" */
  mode: "draft" | "test" | "issued";
  kind: InvoiceKind; format: InvoiceFormat; number: string; date: string; dueOn: string; discountOn: string | null; discountDays: number; termsDiscountPercent: string;
  title: string; intro: string; closing: string; orderReference: string; customerUser: string; customerCostCenter: string; /** Nummer unseres Auftrags, sofern bekannt */ orderNumber: string; buyerReference: string; shipToCountry: string | null;
  seller: SellerSnapshot; buyer: PartySnapshot;
  preceding: { number: string; date: string }[]; reason: string;
  /** abgezogene Abschläge mit Entgelt und Steuer (§ 14 Abs. 5 UStG) */
  advances: { number: string; date: string; net: string; tax: string; gross: string }[];
  payment: { method: "transfer" | "direct_debit" | "card" | "cash"; mandateReference: string; debtorIban: string };
  lines: DocumentLine[]; discountPercent: string; totals: InvoiceTotals; notes: string[];
}

export const day = germanDate;
/** Deutsche Schreibweise ohne Umweg über Gleitkommazahlen */
export function amount(value: string, digits = 2): string {
  const [whole, fraction = ""] = value.replace("-", "").split(".") as [string, string?];
  const kept = fraction.padEnd(digits, "0").replace(new RegExp(`^(\\d{${digits}}\\d*?)0+$`), "$1");
  return `${value.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}${kept ? `,${kept}` : ""}`;
}
export const euro = (value: string) => `${amount(value)} €`;
export const TITLES: Record<InvoiceKind, string> = { invoice: "Rechnung", advance: "Abschlagsrechnung", partial: "Teilrechnung", final: "Schlussrechnung", correction: "Rechnungskorrektur", cancellation: "Stornorechnung" };
export const NOT_AN_INVOICE = "ENTWURF/TEST – keine Rechnung";
const period = (from: string | null, to: string | null) => (from && to ? (from === to ? day(from) : `${day(from)} – ${day(to)}`) : "");

/** Empfängeranschrift; das Länderkennzeichen steht nur bei Auslandsanschriften */
export const postal = (x: PartySnapshot) => [x.name, x.addition, x.street, `${x.country === "DE" || !x.country ? "" : `${x.country}-`}${x.postalCode} ${x.city}`].filter((line) => line.trim()).join("\n");

/** Kennzeichnet die Datei im XMP-Block als ZUGFeRD/Factur-X, Profil EN 16931. */
const facturX = (level: string) => {
  const property = (name: string, description: string) =>
    `<rdf:li rdf:parseType="Resource"><pdfaProperty:name>${name}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${description}</pdfaProperty:description></rdf:li>`;
  return `<rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>${level}</fx:ConformanceLevel></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource"><pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq>${
    property("DocumentFileName", "Name of the embedded XML invoice file")}${property("DocumentType", "INVOICE")}${property("Version", "The actual version of the Factur-X XML schema")}${property("ConformanceLevel", "The conformance level of the embedded Factur-X data")
  }</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>`;
};

export const paymentText = (d: InvoiceDocument): string => {
  if (d.totals.gross.startsWith("-") || /^0\.0*$/.test(d.totals.gross)) return d.totals.gross.startsWith("-") ? "Der Betrag wird mit offenen Rechnungen verrechnet oder erstattet." : "Es ist kein Betrag zu zahlen.";
  if (d.payment.method === "direct_debit") return `Der Betrag wird zum ${day(d.dueOn)} per SEPA-Lastschrift eingezogen (Mandat ${d.payment.mandateReference}, IBAN ${d.payment.debtorIban.slice(0, 4)} … ${d.payment.debtorIban.slice(-4)}, Gläubiger-ID ${d.seller.creditorId}).`;
  if (d.payment.method === "card") return "Betrag mit Karte über ein separates Kartengerät bezahlt.";
  if (d.payment.method === "cash") return "Betrag an der Kasse bezahlt.";
  return `Zahlbar bis ${day(d.dueOn)} ohne Abzug.${d.discountOn ? ` Bei Zahlung bis ${day(d.discountOn)} gewähren wir ${amount(d.termsDiscountPercent, 0)} % Skonto auf den Rechnungsbetrag.` : ""}`;
};

/** XML nach EN 16931; null bei reinem PDF. */
export function invoiceXml(d: InvoiceDocument): string | null {
  if (d.format === "pdf") return null;
  const profile: EInvoiceProfile = isXRechnung(d.format) ? "xrechnung" : "zugferd";
  const reasons: Partial<Record<TaxCategory, string>> = {};
  for (const l of d.lines) if (l.category !== "S" && l.note) reasons[l.category] ??= l.note;
  const { seller, buyer } = d;
  return (d.format === "xrechnung_ubl" ? writeUbl : writeCii)({
    profile, number: d.number, typeCode: INVOICE_TYPE_CODE[d.kind], date: d.date, dueOn: d.totals.gross.startsWith("-") ? null : d.dueOn, currency: "EUR",
    // Ohne Käuferreferenz verweist die Kundennummer auf den Vorgang; XRechnung verlangt die echte Referenz (checkInvoice)
    buyerReference: d.buyerReference || buyer.number, orderReference: d.orderReference, costCenter: d.customerCostCenter,
    notes: [...(d.mode === "issued" ? [] : [NOT_AN_INVOICE]), ...(d.customerUser ? [`Anwender: ${d.customerUser}`] : []), ...(d.reason ? [`Grund der Korrektur: ${d.reason}`] : []), ...d.notes,
      ...d.advances.map((a) => `Abgezogene Abschlagsrechnung ${a.number} vom ${day(a.date)}: Entgelt ${euro(a.net)}, Umsatzsteuer ${euro(a.tax)}`)],
    preceding: d.preceding,
    seller: {
      name: seller.name, street: seller.street, postalCode: seller.postalCode, city: seller.city, country: seller.country, vatId: seller.vatId, taxNumber: seller.taxNumber, email: seller.contactEmail || seller.email,
      ...(seller.contactName && seller.contactPhone && seller.contactEmail ? { contact: { name: seller.contactName, phone: seller.contactPhone, email: seller.contactEmail } } : {}),
    },
    buyer: { id: buyer.number, name: buyer.name, addition: buyer.addition, street: buyer.street, postalCode: buyer.postalCode, city: buyer.city, country: buyer.country, vatId: buyer.vatId, email: buyer.email },
    // Innergemeinschaftliche Lieferung verlangt das Bestimmungsland (BR-IC-12)
    shipTo: d.lines.some((l) => l.category === "K") ? { name: buyer.name, street: buyer.street, postalCode: buyer.postalCode, city: buyer.city, country: d.shipToCountry ?? buyer.country } : null,
    payment: { method: d.payment.method, iban: seller.iban, bic: seller.bic, holder: seller.holder, creditorId: seller.creditorId, mandateReference: d.payment.mandateReference, debtorIban: d.payment.debtorIban },
    termsText: paymentText(d), discount: d.discountOn ? { days: d.discountDays, percent: d.termsDiscountPercent } : null, discountPercent: d.discountPercent,
    lines: d.lines.map((l) => ({ ...l })), exemptionReasons: reasons, totals: d.totals,
  });
}

/** Rechnung als PDF; bei ZUGFeRD mit eingebettetem XML. */
export async function invoicePdf(d: InvoiceDocument, xml: string | null, created: Date, style: FormStyle): Promise<Buffer> {
  const form = createForm({ title: TITLES[d.kind], number: d.number, issuer: d.seller, style, created }), { doc } = form;
  if (xml && d.format === "zugferd") {
    doc.file(Buffer.from(xml, "utf8"), { name: "factur-x.xml", type: "text/xml", description: "E-Rechnung nach EN 16931 (CII)", relationship: "Alternative", creationDate: created, modifiedDate: created } as PDFKit.Mixins.PDFAttachmentOptions);
    (doc as unknown as { appendXML(x: string): void }).appendXML(facturX("EN 16931"));
  }
  const days = d.lines.flatMap((l) => [l.serviceFrom, l.serviceTo]).filter((x): x is string => !!x).sort();
  const small = d.lines.every((l) => l.treatment === "small_business");
  const single = days.length > 0 && days[0] === days.at(-1);
  const origin = d.preceding[0]?.number ?? "", correcting = d.kind === "correction" || d.kind === "cancellation";
  form.letterhead({
    recipient: postal(d.buyer), subject: d.title,
    facts: [
      ["Datum", day(d.date)], ["Rechnungsnummer", correcting ? origin : ""], ["Auftragsnummer", d.orderNumber], [single ? "Leistungsdatum" : "Leistungszeitraum", period(days[0] ?? null, days.at(-1) ?? null)], ["Kunden-Nummer", d.buyer.number], ["Ihre Bestellung", d.orderReference], ["Anwender", d.customerUser], ["Kostenstelle", d.customerCostCenter],
      ["Zahlungsart", d.payment.method === "direct_debit" ? "SEPA-Lastschrift" : d.payment.method === "card" ? "Karte" : d.payment.method === "cash" ? "Kasse" : "Überweisung"], ["Bearbeiter", d.seller.contactName],
    ],
    codes: d.mode !== "issued" ? [] : correcting ? [[d.kind === "correction" ? "Re.Korrektur Nr:" : "Storno Nr:", d.number], ["Rechnungs Nr:", origin]] : [["Auftrags Nr:", d.orderNumber], ["Rechnungs Nr:", d.number]],
  });
  if (d.reason) { form.paragraph(`Grund: ${d.reason}`); form.gap(6); }
  if (d.intro) { form.paragraph(d.intro); form.gap(10); }

  form.table(small ? UNTAXED : PRICED, d.lines.map((l, i) => {
    const apart = l.serviceFrom !== days[0] || l.serviceTo !== days.at(-1), gross = add(l.netAmount, percentOf(l.netAmount, l.rate));
    return {
      cells: [String(i + 1), l.articleNumber, l.name, `${amount(l.quantity, 0)} ${l.unit}`, amount(l.unitPrice), ...(small ? [amount(l.netAmount)] : [amount(l.netAmount), `${amount(l.rate, 0)} %`, amount(gross)])],
      sub: [!/^0(\.0*)?$/.test(l.discountPercent) && `Rabatt: ${amount(l.discountPercent)} %`, apart && period(l.serviceFrom, l.serviceTo), l.description].filter(Boolean).join("\n"),
      ...(small ? { carry: l.netAmount } : { carry: gross, net: l.netAmount }),
    };
  }));

  const sums: [string, string][] = [];
  if (!/^-?0\.0*$/.test(d.totals.discount)) sums.push(["Summe der Positionen (Netto)", euro(d.totals.lineTotal)], [`Rabatt ${amount(d.discountPercent, 0)} %`, euro(d.totals.discount.startsWith("-") ? d.totals.discount.slice(1) : `-${d.totals.discount}`)]);
  if (!small) {
    sums.push(["Gesamtpreis Netto", euro(d.totals.net)]);
    for (const g of d.totals.groups) sums.push([g.category === "S" ? `MwSt. ${amount(g.rate, 0)} % auf ${euro(g.base)}` : `ohne Umsatzsteuer: ${euro(g.base)}`, euro(g.tax)]);
  }
  form.totals([...sums, [d.totals.gross.startsWith("-") ? "Gutschriftsbetrag" : d.kind === "final" && d.advances.length ? "Offener Betrag" : small ? "Gesamtpreis" : "Gesamtpreis Brutto", euro(d.totals.gross)]]);

  if (d.advances.length) {
    form.section("Bereits berechnete Abschläge, oben abgezogen");
    form.table([{ title: "Abschlagsrechnung", width: 0.4 }, { title: "Entgelt", width: 0.2, align: "right" }, { title: "Umsatzsteuer", width: 0.2, align: "right" }, { title: "Brutto", width: 0.2, align: "right" }],
      d.advances.map((a) => ({ cells: [`${a.number} vom ${day(a.date)}`, euro(a.net), euro(a.tax), euro(a.gross)] })));
    form.gap(12);
  }
  const { seller } = d, transfer = d.payment.method === "transfer" && seller.iban && !d.totals.gross.startsWith("-") && !/^0\.0*$/.test(d.totals.gross);
  form.terms([
    ["Ihre USt-IdNr.", d.buyer.vatId], ["Ihre Referenz", d.buyerReference], ...d.preceding.filter((r) => !d.advances.some((a) => a.number === r.number)).map((r): [string, string] => ["Bezug", `Rechnung ${r.number} vom ${day(r.date)}`]),
    ["Zahlung", paymentText(d)],
    ["Bankverbindung", transfer ? [seller.holder, `IBAN ${seller.iban.replace(/(.{4})(?=.)/g, "$1 ")}`, [seller.bic && `BIC ${seller.bic}`, seller.bankName].filter(Boolean).join(", ")].filter(Boolean).join("\n") : ""],
    ["Verwendungszweck", transfer ? d.number : ""],
    ...d.notes.map((note): [string, string] => ["Hinweis", note]),
  ]);
  if (d.closing) { form.room(30); form.paragraph(d.closing); }
  return form.finish(d.mode === "issued" ? null : NOT_AN_INVOICE);
}
