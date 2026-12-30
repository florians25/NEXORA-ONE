import PDFDocument from "pdfkit";
import { code128 } from "./code128.ts";

// Preisetiketten für Regal und Ware: Bezeichnung, Endpreis und ein Strichcode, den die Kasse liest. Einzeln auf Etikettenmaterial oder auf Bögen in A4.

export interface PriceLabel { shop: string; name: string; number: string; code: string; price: string; note: string }
export interface PriceSheet { columns: number; rows: number; wide: number; high: number; left: number; top: number }
/** Handelsübliche Bögen: Maße in Millimetern */
export const SHEETS: Record<string, PriceSheet> = {
  "a4-24": { columns: 3, rows: 8, wide: 70, high: 37, left: 0, top: 0.5 },
  "a4-40": { columns: 4, rows: 10, wide: 52.5, high: 29.7, left: 0, top: 0 },
  "a4-65": { columns: 5, rows: 13, wide: 38.1, high: 21.2, left: 9.75, top: 10.7 },
};
const MM = 72 / 25.4;

function draw(doc: PDFKit.PDFDocument, l: PriceLabel, x: number, y: number, wide: number, high: number, inset: number) {
  const margin = 2.5 * MM, w = wide - 2 * margin, left = x + margin, top = y + inset, bottom = y + high - inset, inner = bottom - top, scale = Math.max(0.62, Math.min(2.2, Math.min(high / (29 * MM), wide / (62 * MM))));
  const fits = (text: string, font: string, from: number, to: number, width: number) => { let pt = from; while (pt > to && doc.font(font).fontSize(pt).widthOfString(text) > width) pt -= 0.5; doc.font(font).fontSize(pt); return doc.currentLineHeight(); };
  doc.fill("#000000");
  let at = top;
  if (l.shop && inner > 21 * MM) { const h = fits(l.shop, "regular", 5.5 * scale, 4, w); doc.text(l.shop, left, at, { width: w, height: h, ellipsis: true, lineBreak: false }); at += h + 0.4 * MM; }
  // Unten links Strichcode mit Nummer, rechts der Preis; darüber gehört der Platz der Bezeichnung
  const code = code128(l.code), modules = code?.reduce((a, b) => a + b, 0) ?? 0, module = Math.min(0.4 * MM, (w * 0.5) / Math.max(1, modules)), bars = code && module >= 0.17 * MM, foot = Math.max(8 * MM, inner * 0.46), footTop = bottom - foot;
  if (code && !bars) {
    // Schmales Etikett: Name, darunter Nummer und Preis, unten der Strichcode über die ganze Breite
    const unit = Math.min(0.4 * MM, w / modules), bar = Math.max(4.5 * MM, inner * 0.3), barTop = bottom - bar, priceHeight = fits(l.price, "bold", 13, 7, w * 0.68), row = barTop - priceHeight - 0.2 * MM;
    let bx = left + (w - modules * unit) / 2;
    for (const [i, n] of code.entries()) { if (i % 2 === 0) doc.rect(bx, barTop, n * unit, bar); bx += n * unit; }
    doc.fill("#000000");
    doc.text(l.price, left, row, { width: w, align: "right", lineBreak: false });
    const numberHeight = fits(l.number, "regular", 5, 4, w * 0.3);
    doc.text(l.number, left, row + priceHeight - numberHeight * 1.2, { width: w * 0.3, height: numberHeight, lineBreak: false, ellipsis: true });
    let size = 7;
    while (size > 5 && doc.font("bold").fontSize(size).heightOfString(l.name, { width: w }) > row - at) size -= 0.5;
    doc.font("bold").fontSize(size).text(l.name, left, at, { width: w, height: row - at, ellipsis: true });
    return;
  }
  const nameHeight = footTop - at - 0.5 * MM;
  let pt = 11 * scale;
  while (pt > 5 && doc.font("bold").fontSize(pt).heightOfString(l.name, { width: w }) > nameHeight) pt -= 0.5;
  doc.font("bold").fontSize(pt).text(l.name, left, at, { width: w, height: nameHeight, ellipsis: true });
  const small = Math.min(5.5 * scale, 7), numberHeight = doc.font("regular").fontSize(small).currentLineHeight();
  if (code && bars) {
    let bx = left;
    for (const [i, n] of code.entries()) { if (i % 2 === 0) doc.rect(bx, footTop, n * module, foot - numberHeight - 0.4 * MM); bx += n * module; }
    doc.fill("#000000");
  }
  const side = bars ? modules * module : w * 0.4;
  doc.font("regular").fontSize(small).text(l.code === l.number ? l.number : `${l.number} · ${l.code}`, left, bottom - numberHeight, { width: Math.max(side, w * 0.5), lineBreak: false, height: numberHeight, ellipsis: true });
  const room = w - side - 2.5 * MM, right = left + w - room, priceHeight = fits(l.price, "bold", 24 * scale, 7, room), noteHeight = doc.font("regular").fontSize(small * 0.85).currentLineHeight();
  doc.text(l.note, right, bottom - noteHeight, { width: room, align: "right", height: noteHeight, lineBreak: false });
  fits(l.price, "bold", 24 * scale, 7, room);
  doc.text(l.price, right, Math.max(footTop - 0.5 * MM, bottom - noteHeight - priceHeight), { width: room, align: "right", lineBreak: false });
}

/** `start` überspringt schon verbrauchte Plätze des ersten Bogens */
export async function renderPriceLabels(labels: PriceLabel[], layout: { sheet: PriceSheet; start: number } | { size: [number, number] }, copies: number, fonts: { regular: string; bold: string }): Promise<Buffer> {
  const doc = new PDFDocument({ margin: 0, autoFirstPage: false, lang: "de-DE", displayTitle: true, info: { Title: "Preisetiketten" } }), chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", fonts.regular).registerFont("bold", fonts.bold);
  const all = labels.flatMap((l) => Array.from({ length: copies }, () => l));
  if ("size" in layout) {
    const [wide, high] = layout.size, size: [number, number] = [wide * MM, high * MM];
    // Der Kopf eines Schriftbanddruckers erreicht die Ränder nicht
    for (const l of all) { doc.addPage({ size, margin: 0 }); draw(doc, l, 0, 0, ...size, (high >= 26 ? 2 : high > 20 ? 3 : 1.2) * MM); }
  } else {
    const { sheet: s, start } = layout, per = s.columns * s.rows;
    all.forEach((l, i) => {
      const place = (i + start) % per;
      if (i === 0 || place === 0) doc.addPage({ size: "A4", margin: 0 });
      draw(doc, l, (s.left + (place % s.columns) * s.wide) * MM, (s.top + Math.floor(place / s.columns) * s.high) * MM, s.wide * MM, s.high * MM, 2.5 * MM);
    });
  }
  doc.end();
  return done;
}
