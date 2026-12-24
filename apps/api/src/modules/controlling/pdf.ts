import { createRequire } from "node:module";
import PDFDocument from "pdfkit";
import type { Cell, Sheet } from "./export.ts";

const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const LEFT = 48, BOTTOM = 60, INK = "#111827", MUTED = "#475569", RULE = "#cbd5e1";
export interface PdfDocument { title: string; subtitle: string; tenant: string; createdAt: Date; timeZone: string; intro?: string[]; sections: { title: string; note?: string; sheet: Pick<Sheet, "header" | "rows">; empty: string }[]; notes: string[] }

const number = (value: string, scale: number) => {
  const [whole = "0", part = ""] = value.replace("-", "").split(".");
  return `${value.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, ".")}${scale ? `,${part.padEnd(scale, "0").slice(0, scale)}` : ""}`;
};
const show = (x: Cell) => ("text" in x ? x.text : x.number === null ? "–" : number(x.number, x.scale));

/** Auswertung als PDF (A4 quer, eingebettete Schrift, Titel und Sprache gesetzt); jede Seite trägt Mandant, Stand und Seitenzahl. */
export function renderTables(d: PdfDocument): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margins: { top: 48, bottom: BOTTOM, left: LEFT, right: LEFT }, bufferPages: true, lang: "de-DE", displayTitle: true, info: { Title: d.title, Author: d.tenant, CreationDate: d.createdAt } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  const width = doc.page.width - 2 * LEFT, right = LEFT + width, floor = doc.page.height - BOTTOM;
  const room = (height: number) => { if (doc.y + height > floor) doc.addPage(); };
  doc.font("bold").fontSize(16).fillColor(INK).text(d.title, LEFT, 48, { width }).font("regular").fontSize(9).fillColor(MUTED).text(d.subtitle, { width });
  for (const line of d.intro ?? []) doc.moveDown(0.3).fontSize(9).fillColor(INK).text(line, LEFT, doc.y, { width });
  for (const s of d.sections) {
    room(80);
    doc.moveDown(0.9).font("bold").fontSize(11).fillColor(INK).text(s.title, LEFT, doc.y, { width }).moveDown(0.25);
    if (s.note) doc.font("regular").fontSize(8).fillColor(MUTED).text(s.note, LEFT, doc.y, { width }).moveDown(0.25);
    if (!s.sheet.rows.length) { doc.font("regular").fontSize(9).fillColor(MUTED).text(s.empty, LEFT, doc.y, { width }); continue; }
    // Textspalten bekommen doppelt so viel Platz wie Zahlen
    const weights = s.sheet.header.map((_, i) => ("text" in s.sheet.rows[0]![i]! ? 2 : 1)), total = weights.reduce((a, b) => a + b, 0), columns = weights.map((w) => (w / total) * width);
    const line = (cells: string[], bold: boolean) => {
      doc.font(bold ? "bold" : "regular").fontSize(columns.length > 9 ? 7 : 8);
      const height = Math.min(120, Math.max(...cells.map((x, i) => doc.heightOfString(x || " ", { width: columns[i]! - 6 })))) + 6;
      if (doc.y + height > floor) { doc.addPage(); if (!bold) line(s.sheet.header, true); doc.font(bold ? "bold" : "regular"); }
      const y = doc.y;
      let x = LEFT;
      cells.forEach((value, i) => { doc.fillColor(INK).text(value, x, y + 3, { width: columns[i]! - 6, height: height - 3, ellipsis: true, align: weights[i] === 2 ? "left" : "right" }); x += columns[i]!; });
      doc.y = y + height;
      doc.moveTo(LEFT, doc.y).lineTo(right, doc.y).lineWidth(bold ? 0.9 : 0.4).strokeColor(bold ? INK : RULE).stroke();
    };
    line(s.sheet.header, true);
    for (const r of s.sheet.rows) line(r.map(show), false);
  }
  if (d.notes.length) { room(20 + 12 * d.notes.length); doc.moveDown(1).font("regular").fontSize(7.5).fillColor(MUTED); for (const n of d.notes) doc.text(n, LEFT, doc.y, { width }).moveDown(0.2); }
  const pages = doc.bufferedPageRange().count, stamp = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: d.timeZone }).format(d.createdAt);
  for (let i = 0; i < pages; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font("regular").fontSize(7.5).fillColor(MUTED).text(`${d.tenant} · intern · Stand ${stamp}`, LEFT, doc.page.height - 34, { width: width - 80, lineBreak: false }).text(`Seite ${i + 1} von ${pages}`, right - 80, doc.page.height - 34, { width: 80, align: "right", lineBreak: false });
  }
  doc.end();
  return done;
}
