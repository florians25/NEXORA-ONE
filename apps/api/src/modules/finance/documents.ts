import { createRequire } from "node:module";
import PDFDocument from "pdfkit";
import { INVOICE_TYPE_CODE, writeCii, type EInvoiceProfile, type InvoiceFormat, type InvoiceKind, type InvoiceTotals, type TaxCategory, type TaxTreatment } from "@nexora/domain";

// Darstellung einer Ausgangsrechnung: dieselben Daten ergeben PDF und XML

export interface PartySnapshot { name: string; addition: string; street: string; postalCode: string; city: string; country: string; vatId: string; taxNumber: string; number: string; email: string }
export interface SellerSnapshot extends PartySnapshot { phone: string; contactName: string; contactPhone: string; contactEmail: string; legalFooter: string; iban: string; bic: string; bankName: string; holder: string; creditorId: string }
export interface DocumentLine {
  name: string; description: string; articleNumber: string; quantity: string; unit: string; unitCode: string; unitPrice: string; discountPercent: string; netAmount: string;
  serviceFrom: string | null; serviceTo: string | null; treatment: TaxTreatment; category: TaxCategory; rate: string; note: string; deduction: boolean;
}
export interface InvoiceDocument {
  /** draft und test tragen den Vermerk "keine Rechnung" */
  mode: "draft" | "test" | "issued";
  kind: InvoiceKind; format: InvoiceFormat; number: string; date: string; dueOn: string; discountOn: string | null; discountDays: number; termsDiscountPercent: string;
  title: string; intro: string; closing: string; orderReference: string; buyerReference: string; shipToCountry: string | null;
  seller: SellerSnapshot; buyer: PartySnapshot;
  preceding: { number: string; date: string }[]; reason: string;
  /** abgezogene Abschläge mit Entgelt und Steuer (§ 14 Abs. 5 UStG) */
  advances: { number: string; date: string; net: string; tax: string; gross: string }[];
  payment: { method: "transfer" | "direct_debit"; mandateReference: string; debtorIban: string };
  lines: DocumentLine[]; discountPercent: string; totals: InvoiceTotals; notes: string[];
}

const require = createRequire(import.meta.url);
export const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
export const BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
export const day = (value: string) => value.split("-").reverse().join(".");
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

export interface PdfTools {
  doc: PDFKit.PDFDocument; width: number;
  room(height: number): void;
  table(columns: { title: string; width: number; align?: "right" }[], rows: { cells: string[]; sub?: string; bold?: boolean }[]): void;
  paragraph(text: string, options?: { bold?: boolean; size?: number; color?: string }): void;
  letterhead(seller: SellerSnapshot, buyer: PartySnapshot, title: string, facts: [string, string][]): void;
  finish(seller: SellerSnapshot, watermark: string | null): Promise<Buffer>;
}

/** PDF/A-3b mit eingebetteten Schriften. Ob eine Datei die Norm erfüllt, sagt allein die protokollierte veraPDF-Prüfung. */
export function createPdf(title: string, author: string, created: Date): PdfTools {
  const doc = new PDFDocument({
    size: "A4", margins: { top: 56, bottom: 90, left: 56, right: 56 }, bufferPages: true, lang: "de-DE", displayTitle: true, pdfVersion: "1.7", subset: "PDF/A-3b", font: null,
    info: { Title: title, Author: author, CreationDate: created, ModDate: created },
  } as unknown as PDFKit.PDFDocumentOptions);
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  // Ohne Startschrift unter eigenem Pfad: sonst liest pdfkit die Datei bei jedem Wechsel auf "regular" neu
  doc.registerFont("regular", FONT).registerFont("bold", BOLD).font("regular");
  const width = doc.page.width - 112, ink = "#111827", muted = "#475569";
  const room = (height: number) => { if (doc.y + height > doc.page.height - 90) doc.addPage(); };
  const tools: PdfTools = {
    doc, width, room,
    paragraph(text, { bold = false, size = 9, color = ink } = {}) { doc.font(bold ? "bold" : "regular").fontSize(size).fillColor(color).text(text, 56, doc.y, { width }); },
    table(columns, rows) {
      const line = (cells: string[], bold: boolean, rule: number, sub?: string) => {
        doc.font(bold ? "bold" : "regular").fontSize(8);
        const at = (i: number) => columns[i]!.width * width - 8;
        const main = Math.max(...cells.map((cell, i) => doc.heightOfString(cell || " ", { width: at(i) })));
        const subHeight = sub ? doc.font("regular").fontSize(7.5).heightOfString(sub, { width: width * 0.62 }) + 2 : 0;
        const height = main + subHeight + 8;
        if (height < 500) room(height);
        const y = doc.y;
        let x = 56;
        cells.forEach((cell, i) => { doc.font(bold ? "bold" : "regular").fontSize(8).fillColor(ink).text(cell, x + 4, y + 4, { width: at(i), align: columns[i]!.align ?? "left" }); x += columns[i]!.width * width; });
        doc.y = y + 4 + main;
        if (sub) doc.font("regular").fontSize(7.5).fillColor(muted).text(sub, 56 + columns[0]!.width * width + 4, doc.y + 2, { width: width * 0.62 });
        doc.y = Math.max(doc.y, y + height);
        doc.moveTo(56, doc.y).lineTo(56 + width, doc.y).lineWidth(rule).strokeColor(rule >= 1 ? ink : "#cbd5e1").stroke();
        doc.x = 56;
      };
      const head = () => line(columns.map((x) => x.title), true, 1);
      head();
      for (const row of rows) {
        const page = doc.bufferedPageRange().count;
        if (doc.y > doc.page.height - 130) { doc.addPage(); head(); }
        line(row.cells, row.bold ?? false, 0.4, row.sub);
        // Lange Texte dürfen umbrechen; danach geht es auf der neuen Seite weiter
        if (doc.bufferedPageRange().count > page + 1) head();
      }
    },
    letterhead(seller, buyer, title, facts) {
      doc.font("bold").fontSize(11).fillColor(ink).text(seller.name, 56, 56, { width });
      doc.font("regular").fontSize(8).fillColor(muted).text([seller.phone, seller.email].filter(Boolean).join(" · "));
      doc.fontSize(7).text([seller.name, seller.street, `${seller.postalCode} ${seller.city}`].filter((x) => x.trim()).join(" · "), 56, 128, { width: 260, lineBreak: false, ellipsis: true });
      doc.fontSize(10).fillColor(ink).text([buyer.name, buyer.addition, buyer.street, `${buyer.country === "DE" ? "" : `${buyer.country}-`}${buyer.postalCode} ${buyer.city}`].filter((x) => x.trim()).join("\n"), 56, 144, { width: 250 });
      let y = 128;
      for (const [label, value] of facts.filter(([, v]) => v)) {
        doc.font("regular").fontSize(8).fillColor(muted).text(label, 340, y, { width: 90 });
        doc.fillColor(ink).text(value, 432, y, { width: width + 56 - 432 });
        y = doc.y + 2;
      }
      doc.y = Math.max(y, doc.y, 230) + 14;
      doc.font("bold").fontSize(16).fillColor(ink).text(title, 56, doc.y, { width });
      doc.moveDown(0.5);
    },
    async finish(seller, watermark) {
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        const bottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0; // sonst bricht pdfkit in der Fußzeile um
        const y = doc.page.height - 74, column = width / 3 - 8;
        doc.moveTo(56, y - 6).lineTo(56 + width, y - 6).lineWidth(0.5).strokeColor("#94a3b8").stroke();
        const cell = (n: number, text: string) => doc.font("regular").fontSize(6.8).fillColor(muted).text(text, 56 + n * (column + 12), y, { width: column, height: 44, ellipsis: true });
        cell(0, [seller.name, seller.street, `${seller.postalCode} ${seller.city}`, seller.legalFooter].filter((x) => x.trim()).join("\n"));
        cell(1, [seller.vatId && `USt-IdNr. ${seller.vatId}`, seller.taxNumber && `Steuernummer ${seller.taxNumber}`, seller.creditorId && `Gläubiger-ID ${seller.creditorId}`].filter(Boolean).join("\n"));
        cell(2, [seller.bankName, seller.iban && `IBAN ${seller.iban.replace(/(.{4})(?=.)/g, "$1 ")}`, seller.bic && `BIC ${seller.bic}`].filter(Boolean).join("\n"));
        doc.fontSize(7).text(`Seite ${i - range.start + 1} von ${range.count}`, 56, doc.page.height - 26, { width, align: "right" });
        if (watermark) {
          doc.font("bold").fontSize(9).fillColor("#b91c1c").text(watermark, 56, 28, { width, align: "center" });
          doc.save().rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] }).font("bold").fontSize(27).fillColor("#b91c1c").fillOpacity(0.22).text(watermark, 0, doc.page.height / 2 + 60, { width: doc.page.width, align: "center" }).restore();
        }
        doc.page.margins.bottom = bottom;
      }
      doc.end();
      return done;
    },
  };
  return tools;
}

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
  if (d.payment.method === "direct_debit") return `Der Betrag wird zum ${day(d.dueOn)} per SEPA-Lastschrift eingezogen (Mandat ${d.payment.mandateReference}, IBAN ${d.payment.debtorIban.slice(0, 4)} … ${d.payment.debtorIban.slice(-4)}).`;
  return `Zahlbar bis ${day(d.dueOn)} ohne Abzug.${d.discountOn ? ` Bei Zahlung bis ${day(d.discountOn)} gewähren wir ${amount(d.termsDiscountPercent, 0)} % Skonto auf den Rechnungsbetrag.` : ""}`;
};

/** XML nach EN 16931; null bei reinem PDF. */
export function invoiceXml(d: InvoiceDocument): string | null {
  if (d.format === "pdf") return null;
  const profile: EInvoiceProfile = d.format === "xrechnung" ? "xrechnung" : "zugferd";
  const reasons: Partial<Record<TaxCategory, string>> = {};
  for (const l of d.lines) if (l.category !== "S" && l.note) reasons[l.category] ??= l.note;
  const { seller, buyer } = d;
  return writeCii({
    profile, number: d.number, typeCode: INVOICE_TYPE_CODE[d.kind], date: d.date, dueOn: d.totals.gross.startsWith("-") ? null : d.dueOn, currency: "EUR",
    // Ohne Käuferreferenz verweist die Kundennummer auf den Vorgang; XRechnung verlangt die echte Referenz (checkInvoice)
    buyerReference: d.buyerReference || buyer.number, orderReference: d.orderReference,
    notes: [...(d.mode === "issued" ? [] : [NOT_AN_INVOICE]), ...(d.reason ? [`Grund der Korrektur: ${d.reason}`] : []), ...d.notes,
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
export async function invoicePdf(d: InvoiceDocument, xml: string | null, created: Date): Promise<Buffer> {
  const title = `${TITLES[d.kind]}${d.number ? ` ${d.number}` : ""}`;
  const pdf = createPdf(title, d.seller.name, created), { doc, width } = pdf;
  if (xml && d.format === "zugferd") {
    doc.file(Buffer.from(xml, "utf8"), { name: "factur-x.xml", type: "text/xml", description: "E-Rechnung nach EN 16931 (CII)", relationship: "Alternative", creationDate: created, modifiedDate: created } as PDFKit.Mixins.PDFAttachmentOptions);
    (doc as unknown as { appendXML(x: string): void }).appendXML(facturX("EN 16931"));
  }
  const days = d.lines.flatMap((l) => [l.serviceFrom, l.serviceTo]).filter((x): x is string => !!x).sort();
  const small = d.lines.every((l) => l.treatment === "small_business");
  pdf.letterhead(d.seller, d.buyer, title, [
    ["Rechnungsnummer", d.number], ["Rechnungsdatum", day(d.date)], ["Leistungszeitraum", period(days[0] ?? null, days.at(-1) ?? null)], ["Kundennummer", d.buyer.number], ["USt-IdNr. Kunde", d.buyer.vatId],
    ["Ihre Referenz", d.buyerReference], ["Ihre Bestellung", d.orderReference], ["Ansprechpartner", d.seller.contactName],
    ...d.preceding.map((r): [string, string] => ["Bezug", `${r.number} vom ${day(r.date)}`]),
  ]);
  if (d.title) { pdf.paragraph(d.title, { bold: true, size: 10 }); doc.moveDown(0.4); }
  if (d.reason) { pdf.paragraph(`Grund: ${d.reason}`); doc.moveDown(0.4); }
  if (d.intro) { pdf.paragraph(d.intro); doc.moveDown(0.6); }

  const discounts = d.lines.some((l) => !/^0(\.0*)?$/.test(l.discountPercent));
  const columns = [
    { title: "Pos.", width: 0.06 }, { title: "Leistung", width: discounts ? 0.35 : 0.42 }, { title: "Menge", width: 0.13, align: "right" as const }, { title: "Einzelpreis", width: 0.14, align: "right" as const },
    ...(discounts ? [{ title: "Rabatt", width: 0.09, align: "right" as const }] : []), { title: small ? "" : "USt", width: 0.08, align: "right" as const }, { title: "Netto", width: discounts ? 0.15 : 0.17, align: "right" as const },
  ];
  pdf.table(columns, d.lines.map((l, i) => {
    const single = l.serviceFrom !== days[0] || l.serviceTo !== days.at(-1);
    return {
      cells: [String(i + 1), l.name, `${amount(l.quantity, 0)} ${l.unit}`, euro(l.unitPrice), ...(discounts ? [/^0(\.0*)?$/.test(l.discountPercent) ? "" : `${amount(l.discountPercent, 0)} %`] : []), small ? "" : `${amount(l.rate, 0)} %`, euro(l.netAmount)],
      sub: [l.articleNumber && `Artikel ${l.articleNumber}`, single && period(l.serviceFrom, l.serviceTo), l.description].filter(Boolean).join("\n"),
    };
  }));

  doc.moveDown(0.6);
  const total = (label: string, value: string, bold = false) => {
    pdf.room(16);
    const y = doc.y;
    doc.font(bold ? "bold" : "regular").fontSize(bold ? 10 : 8.5).fillColor("#111827").text(label, 56 + width * 0.38, y, { width: width * 0.42, align: "right" });
    const after = doc.y;
    doc.text(value, 56 + width * 0.82, y, { width: width * 0.18 - 4, align: "right" });
    doc.y = Math.max(after, doc.y) + 3;
  };
  if (!/^-?0\.0*$/.test(d.totals.discount)) { total("Summe der Positionen", euro(d.totals.lineTotal)); total(`Rabatt ${amount(d.discountPercent, 0)} %`, euro(d.totals.discount.startsWith("-") ? d.totals.discount.slice(1) : `-${d.totals.discount}`)); }
  if (!small) {
    total("Nettobetrag", euro(d.totals.net));
    for (const g of d.totals.groups) total(g.category === "S" ? `Umsatzsteuer ${amount(g.rate, 0)} % auf ${euro(g.base)}` : `ohne Umsatzsteuer: ${euro(g.base)}`, euro(g.tax));
  }
  total(d.totals.gross.startsWith("-") ? "Gutschriftsbetrag" : d.kind === "final" && d.advances.length ? "Restbetrag" : "Rechnungsbetrag", euro(d.totals.gross), true);
  doc.moveDown(0.8);

  if (d.advances.length) {
    pdf.room(60);
    pdf.paragraph("Bereits berechnete Abschläge, oben abgezogen", { bold: true });
    doc.moveDown(0.3);
    const right = "right" as const;
    pdf.table([{ title: "Abschlagsrechnung", width: 0.4 }, { title: "Entgelt", width: 0.2, align: right }, { title: "Umsatzsteuer", width: 0.2, align: right }, { title: "Brutto", width: 0.2, align: right }],
      d.advances.map((a) => ({ cells: [`${a.number} vom ${day(a.date)}`, euro(a.net), euro(a.tax), euro(a.gross)] })));
    doc.moveDown(0.8);
  }
  for (const note of [...d.notes, paymentText(d), d.closing].filter(Boolean)) { pdf.room(30); pdf.paragraph(note); doc.moveDown(0.5); }
  return pdf.finish(d.seller, d.mode === "issued" ? null : NOT_AN_INVOICE);
}
