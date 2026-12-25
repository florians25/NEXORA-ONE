import { createRequire } from "node:module";
import PDFDocument from "pdfkit";
import { germanNumber, isZero, type SalesTotals } from "@nexora/domain";

/** Inhalt des Belegs für den Kunden. Kosten, Marge, Notizen und Preisherkunft haben hier keinen Platz. */
export interface SalesPdf {
  kind: "quote" | "order"; estimate: boolean; number: string; draft: boolean; createdAt: Date; title: string; intro: string; closing: string; customerReference: string; documentDate: string; validUntil: string | null; deliveryDate: string | null;
  paymentTerm: string; owner: string; discountPercent: string; totals: Omit<SalesTotals, "cost" | "margin" | "marginPercent" | "withoutCost">;
  tenant: { name: string; address: string; phone: string; email: string; vatId: string; timeZone: string };
  partner: { name: string; addition: string; contact: string; customerNumber: string | null; address: string[]; site: string };
  items: { kind: "item" | "text"; number: string; name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; net: string; optional: boolean; selected: boolean; bundle: string }[];
}

const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const LEFT = 56, BOTTOM = 76, INK = "#111827", MUTED = "#475569", RULE = "#cbd5e1";

/** Kostenanschlag ohne Gewähr nach § 649 BGB: keine Festpreiszusage, aber Anzeige einer wesentlichen Überschreitung. */
export const ESTIMATE_NOTE = "Dieser Kostenvoranschlag nennt die voraussichtlichen Kosten nach heutigem Kenntnisstand. Er ist kein Festpreis; eine Gewähr für seine Richtigkeit übernehmen wir nicht. Ist eine wesentliche Überschreitung zu erwarten, zeigen wir Ihnen das unverzüglich an (§ 649 BGB).";

const date = (day: string) => day.split("-").reverse().join(".");
const money = (value: string) => `${germanNumber(value, 2)} €`;

/** Angebot, Kostenvoranschlag oder Auftragsbestätigung als PDF (A4, eingebettete Schrift, Titel und Sprache gesetzt). */
export function renderSalesDocument(d: SalesPdf): Promise<Buffer> {
  const name = d.estimate ? "Kostenvoranschlag" : d.kind === "quote" ? "Angebot" : "Auftragsbestätigung", heading = d.draft ? `${name} – Entwurf` : name;
  const doc = new PDFDocument({ size: "A4", margins: { top: 56, bottom: BOTTOM, left: LEFT, right: LEFT }, bufferPages: true, lang: "de-DE", displayTitle: true, info: { Title: `${heading} ${d.number}`, Author: d.tenant.name, CreationDate: d.createdAt } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  const width = doc.page.width - 2 * LEFT, right = LEFT + width;
  const floor = doc.page.height - BOTTOM;
  const room = (height: number) => { if (doc.y + height > floor) { doc.addPage(); return true; } return false; };
  const paragraph = (text: string) => { doc.font("regular").fontSize(9).fillColor(INK).text(text, LEFT, doc.y, { width, lineGap: 1.5 }).moveDown(0.8); };

  // ── Kopf ──
  doc.font("bold").fontSize(13).fillColor(INK).text(d.tenant.name, LEFT, 56).font("regular").fontSize(8).fillColor(MUTED).text([d.tenant.address, d.tenant.phone, d.tenant.email].filter(Boolean).join(" · "));
  doc.moveTo(LEFT, doc.y + 8).lineTo(right, doc.y + 8).lineWidth(1.2).strokeColor(INK).stroke();
  const top = doc.y + 26;
  doc.fillColor(INK).font("bold").fontSize(10).text(d.partner.name, LEFT, top, { width: width * 0.52 }).font("regular").fontSize(9);
  for (const line of [d.partner.addition, d.partner.contact, ...d.partner.address].filter(Boolean)) doc.text(line, { width: width * 0.52 });
  const addressEnd = doc.y;
  const facts: [string, string][] = [
    ["Nummer", d.number], ["Datum", date(d.documentDate)], ...(d.kind === "quote" && d.validUntil ? [["Gültig bis", date(d.validUntil)] as [string, string]] : []), ["Kundennummer", d.partner.customerNumber ?? ""], ["Ihr Zeichen", d.customerReference],
    ["Liefertermin", d.deliveryDate ? date(d.deliveryDate) : ""], ["Zahlung", d.paymentTerm], ["Ansprechpartner", d.owner],
  ];
  doc.y = top;
  for (const [label, value] of facts.filter(([, v]) => v)) {
    const y = doc.y;
    doc.font("regular").fontSize(8).fillColor(MUTED).text(label, LEFT + width * 0.58, y, { width: width * 0.17 });
    doc.fillColor(INK).text(value, LEFT + width * 0.75, y, { width: width * 0.25 });
    doc.y = Math.max(doc.y, y + 13);
  }
  doc.y = Math.max(addressEnd, doc.y) + 24;
  doc.font("bold").fontSize(17).fillColor(INK).text(heading, LEFT, doc.y, { width }).fontSize(11).text(d.title, { width }).moveDown(0.6);
  if (d.partner.site) doc.font("regular").fontSize(8.5).fillColor(MUTED).text(`Leistungsort: ${d.partner.site}`, { width }).moveDown(0.6);
  if (d.intro) paragraph(d.intro);

  // ── Positionen ──
  const columns = [{ title: "Pos.", x: 0, w: 0.06 }, { title: "Leistung", x: 0.06, w: 0.46 }, { title: "Menge", x: 0.52, w: 0.17 }, { title: "Einzelpreis", x: 0.69, w: 0.15 }, { title: "Betrag", x: 0.84, w: 0.16 }];
  const cell = (index: number, text: string, y: number, options: object = {}) => doc.text(text, LEFT + columns[index]!.x * width, y, { width: columns[index]!.w * width - 6, align: index > 1 ? "right" : "left", ...options });
  const header = () => {
    const y = doc.y;
    doc.font("bold").fontSize(8).fillColor(INK);
    columns.forEach((column, i) => cell(i, column.title, y));
    doc.y = y + 14;
    doc.moveTo(LEFT, doc.y).lineTo(right, doc.y).lineWidth(0.9).strokeColor(INK).stroke();
    doc.y += 5;
  };
  room(60);
  header();
  let position = 0, bundle = "";
  for (const i of d.items) {
    if (i.bundle && i.bundle !== bundle) {
      if (room(34)) header();
      doc.font("bold").fontSize(8.5).fillColor(INK).text(i.bundle, LEFT + 0.06 * width, doc.y, { width: 0.9 * width });
      doc.y += 4;
    }
    bundle = i.bundle;
    const details = [i.description, i.optional ? (i.selected ? "Optional, gewählt" : "Optional, nicht in der Summe enthalten") : ""].filter(Boolean).join("\n");
    const wide = i.kind === "text" ? 0.94 * width - 6 : columns[1]!.w * width - 6;
    doc.font("bold").fontSize(8.5);
    const titleHeight = doc.heightOfString(i.name, { width: wide });
    doc.font("regular").fontSize(8);
    // Lange Beschreibungen dürfen umbrechen; die Kopfzeile der Position bleibt mit den ersten Zeilen zusammen
    if (room(Math.min(titleHeight + (details ? doc.heightOfString(details, { width: wide }) : 0), 110) + 10)) header();
    const y = doc.y;
    doc.fillColor(INK);
    if (i.kind === "item") {
      doc.fontSize(8.5);
      cell(0, String(++position), y); cell(2, `${germanNumber(i.quantity)} ${i.unit}`, y);
      cell(3, money(i.unitPrice), y); cell(4, i.optional && !i.selected ? `(${money(i.net)})` : money(i.net), y);
      if (!isZero(i.discountPercent)) { doc.fontSize(7.5).fillColor(MUTED); cell(3, `- ${germanNumber(i.discountPercent)} %`, y + 12); }
    }
    doc.font("bold").fontSize(8.5).fillColor(INK).text(i.name, LEFT + 0.06 * width, y, { width: wide });
    if (details) doc.font("regular").fontSize(8).fillColor(MUTED).text(details, LEFT + 0.06 * width, doc.y + 1, { width: wide });
    // Nach einem Seitenumbruch im Text gilt die neue Höhe
    doc.y = Math.max(doc.y, doc.y >= y && !isZero(i.discountPercent) && i.kind === "item" ? y + 24 : doc.y) + 5;
    doc.moveTo(LEFT, doc.y).lineTo(right, doc.y).lineWidth(0.4).strokeColor(RULE).stroke();
    doc.y += 5;
  }

  // ── Summen ──
  const t = d.totals;
  const sums: [string, string, boolean][] = [
    ...(isZero(t.discount) ? [] : [["Zwischensumme", money(t.subtotal), false], [`Rabatt ${germanNumber(d.discountPercent)} %`, `-${money(t.discount)}`, false]] as [string, string, boolean][]),
    ["Nettobetrag", money(t.net), false], ...t.taxes.map((x): [string, string, boolean] => [x.taxClass === "exempt" ? "ohne Umsatzsteuer" : `USt. ${x.rate} % auf ${money(x.net)}`, money(x.tax), false]), [d.estimate ? "Voraussichtlich gesamt" : "Gesamtbetrag", money(t.gross), true],
  ];
  room(sums.length * 15 + 30);
  doc.y += 4;
  for (const [label, value, strong] of sums) {
    const y = doc.y;
    if (strong) doc.moveTo(LEFT + width * 0.5, y).lineTo(right, y).lineWidth(0.9).strokeColor(INK).stroke();
    doc.font(strong ? "bold" : "regular").fontSize(strong ? 10 : 8.5).fillColor(INK).text(label, LEFT + width * 0.5, y + 4, { width: width * 0.3 }).text(value, LEFT + width * 0.8, y + 4, { width: width * 0.2 - 6, align: "right" });
    doc.y = y + (strong ? 20 : 15);
  }
  doc.y += 10;
  if (!isZero(t.optional)) paragraph(`Optionale Positionen im Wert von ${money(t.optional)} netto sind nicht enthalten.`);
  if (d.closing) { room(40); paragraph(d.closing); }
  room(40);
  doc.font("regular").fontSize(7.5).fillColor(MUTED).text(d.draft ? "Entwurf. Nicht verbindlich und nicht zur Annahme bestimmt."
    : d.estimate ? `${ESTIMATE_NOTE} Er ist bis zum ${date(d.validUntil!)} gültig. Die ausgewiesene Umsatzsteuer entspricht den Regelsätzen; maßgeblich ist die steuerliche Behandlung zum Zeitpunkt der Leistung.`
    : d.kind === "quote" ? `Dieses Angebot ist bis zum ${date(d.validUntil!)} gültig. Die ausgewiesene Umsatzsteuer entspricht den Regelsätzen; maßgeblich ist die steuerliche Behandlung zum Zeitpunkt der Leistung.`
      : "Diese Auftragsbestätigung ist keine Rechnung. Maßgeblich ist die steuerliche Behandlung zum Zeitpunkt der Leistung.", LEFT, doc.y, { width });

  const { count } = doc.bufferedPageRange();
  const created = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: d.tenant.timeZone }).format(d.createdAt);
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.moveTo(LEFT, doc.page.height - 54).lineTo(right, doc.page.height - 54).lineWidth(0.4).strokeColor(RULE).stroke();
    doc.font("regular").fontSize(7.5).fillColor(MUTED).text([d.tenant.name, d.tenant.vatId && `USt-IdNr. ${d.tenant.vatId}`, `${d.number}`, `erstellt ${created}`, `Seite ${i + 1} von ${count}`].filter(Boolean).join(" · "), LEFT, doc.page.height - 44, { width, align: "center" });
  }
  doc.end();
  return done;
}
