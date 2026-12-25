import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { add } from "@nexora/domain";

// Gemeinsamer Formularbaukasten für alle gedruckten Belege: Geschäftsbrief nach DIN 5008 Form B,
// Informationsblock, Positionstabelle mit Übertrag, Summenblock, Bedingungen, Unterschriftsfelder und Geschäftsangaben.

export interface Issuer {
  name: string; addition: string; street: string; postalCode: string; city: string; country: string; vatId: string; taxNumber: string; number: string; email: string;
  phone: string; contactName: string; contactPhone: string; contactEmail: string; legalFooter: string; iban: string; bic: string; bankName: string; holder: string; creditorId: string;
}
export interface FormStyle { accent: string; foldMarks: boolean; signatureFields: boolean; logo: Buffer | null }
export const PLAIN_STYLE: FormStyle = { accent: "#1f3a5f", foldMarks: true, signatureFields: true, logo: null };

/** stack: erste Zeile der Zelle hervorgehoben, weitere klein darunter */
export interface Column { title: string; width: number; align?: "right"; stack?: boolean }
/** carry: Betrag, der in den Übertrag am Seitenwechsel eingeht */
export interface Row { cells: string[]; sub?: string; bold?: boolean; carry?: string; group?: string }
export interface Form {
  doc: PDFKit.PDFDocument; width: number; left: number;
  room(height: number): void;
  gap(height?: number): void;
  paragraph(text: string, options?: { bold?: boolean; size?: number; color?: string }): void;
  section(text: string): void;
  /** Briefkopf mit Anschriftfeld, Informationsblock und Belegtitel; nur auf der ersten Seite */
  letterhead(recipient: string, facts: [string, string][], subject?: string): void;
  /** Kopf für Berichte ohne Anschriftfeld */
  reportHead(facts: [string, string][], subject?: string): void;
  table(columns: Column[], rows: Row[]): void;
  /** Formularfelder: Bezeichnung links hinterlegt, Inhalt rechts */
  fields(rows: [string, string][]): void;
  totals(rows: [label: string, value: string][]): void;
  /** keep: Höhe, die danach auf derselben Seite frei bleiben soll */
  terms(title: string, rows: [string, string][], keep?: number): void;
  signatures(intro: string, labels: string[]): void;
  finish(watermark?: string | null, note?: string): Promise<Buffer>;
}

const require = createRequire(import.meta.url);
const asset = (name: string) => fileURLToPath(new URL(`../../assets/fonts/${name}`, import.meta.url));
// Ersatzschrift für Zeichen, die Plex Sans nicht enthält
export const FONTS = { regular: asset("IBMPlexSans-Regular.woff"), bold: asset("IBMPlexSans-SemiBold.woff"), regularWide: require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), boldWide: require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf") };

const mm = (value: number) => (value * 72) / 25.4;
const LEFT = mm(25), RIGHT = mm(15), TOP = mm(27), BOTTOM = mm(31);
export const INK = "#16202c", MUTED = "#54616f", RULE = "#ccd4dc", SHADE = "#eef1f5";

export const germanDate = (day: string | null | undefined) => (day ? day.split("-").reverse().join(".") : "");
/** Deutsche Schreibweise mit zwei Nachkommastellen, ohne Umweg über Gleitkommazahlen */
const euro = (value: string) => {
  const [whole = "0", part = ""] = value.replace("-", "").split(".");
  return `${value.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, ".")},${part.padEnd(2, "0").slice(0, 2)} €`;
};

/** PDF/A-3b mit eingebetteten Schriften. Ob eine Datei die Norm erfüllt, sagt allein die protokollierte veraPDF-Prüfung. */
export function createForm(o: { title: string; number?: string; issuer: Issuer; style: FormStyle; created: Date }): Form {
  const { issuer, style } = o, name = [o.title, o.number].filter(Boolean).join(" ");
  const doc = new PDFDocument({
    size: "A4", margins: { top: TOP, bottom: BOTTOM, left: LEFT, right: RIGHT }, bufferPages: true, lang: "de-DE", displayTitle: true, pdfVersion: "1.7", subset: "PDF/A-3b", font: null,
    info: { Title: name, Author: issuer.name, CreationDate: o.created, ModDate: o.created },
  } as unknown as PDFKit.PDFDocumentOptions);
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  for (const [key, file] of Object.entries(FONTS)) doc.registerFont(key, file);
  const width = doc.page.width - LEFT - RIGHT, right = LEFT + width, floor = doc.page.height - BOTTOM;

  /** Setzt Schrift und Farbe; Texte mit fremden Zeichen bekommen die Ersatzschrift. */
  const known = new Map<string, boolean>();
  const pen = (text: string, size: number, bold = false, color = INK) => {
    doc.font(bold ? "bold" : "regular");
    const { font } = (doc as unknown as { _font: { font: { hasGlyphForCodePoint(code: number): boolean } } })._font;
    for (const char of text) {
      if (char === "\n" || char === "\r" || char === "\t") continue;
      if (!known.has(char)) known.set(char, font.hasGlyphForCodePoint(char.codePointAt(0)!));
      if (!known.get(char)) { doc.font(bold ? "boldWide" : "regularWide"); break; }
    }
    return doc.fontSize(size).fillColor(color);
  };
  const rule = (y: number, weight: number, color: string, from = LEFT, to = right) => doc.moveTo(from, y).lineTo(to, y).lineWidth(weight).strokeColor(color).stroke();
  const room = (height: number) => { if (doc.y + height > floor) doc.addPage(); };
  const gap = (height = 8) => { doc.y += height; doc.x = LEFT; };
  let letter = false;

  const brand = () => {
    const at = mm(12), height = mm(17);
    let text = width;
    if (style.logo) {
      const box = mm(58);
      doc.image(style.logo, right - box, at, { fit: [box, height], align: "right", valign: "center" });
      text = width - box - 12;
    }
    pen(issuer.name, 13, true).text(issuer.name, LEFT, at + 6, { width: text });
    const contact = [[issuer.street, `${issuer.postalCode} ${issuer.city}`.trim()].filter(Boolean).join(", "), issuer.phone, issuer.email].filter(Boolean).join("  ·  ");
    pen(contact, 7.5, false, MUTED).text(contact, LEFT, doc.y + 2, { width: text });
    doc.rect(LEFT, mm(33), width, 1.6).fillColor(style.accent).fill();
  };
  const title = (subject: string | undefined) => {
    pen(name, 16, true).text(o.title, LEFT, doc.y, { width, continued: Boolean(o.number) });
    if (o.number) pen(o.number, 16, false, MUTED).text(` ${o.number}`, { width });
    if (subject) { gap(2); pen(subject, 10.5, true).text(subject, LEFT, doc.y, { width }); }
    gap(10);
  };

  const form: Form = {
    doc, width, left: LEFT, room, gap,
    paragraph(text, { bold = false, size = 9, color = INK } = {}) { pen(text, size, bold, color).text(text, LEFT, doc.y, { width, lineGap: 1.2 }); },
    section(text) { room(64); gap(12); pen(text, 10.5, true).text(text, LEFT, doc.y, { width }); gap(5); },
    letterhead(recipient, facts, subject) {
      letter = true;
      brand();
      // Anschriftfeld: 45 mm vom oberen Rand, Rücksendeangabe über der Empfängeranschrift
      const sender = [issuer.name, issuer.street, `${issuer.postalCode} ${issuer.city}`].filter((x) => x.trim()).join(" · ");
      pen(sender, 6.5, false, MUTED).text(sender, LEFT, mm(56), { width: mm(80), height: 9, ellipsis: true, lineBreak: false });
      rule(mm(59.5), 0.3, RULE, LEFT, LEFT + mm(80));
      pen(recipient, 10).text(recipient, LEFT, mm(62.7), { width: mm(80), lineGap: 1 });
      const addressEnd = doc.y, x = mm(125), w = right - x, label = mm(27);
      doc.y = mm(45);
      for (const [key, value] of [...(o.number ? [["Belegnummer", o.number] as [string, string]] : []), ...facts].filter(([, v]) => v)) {
        const y = doc.y, strong = key === "Belegnummer";
        pen(key, 7.5, false, MUTED).text(key, x, y + 2.6, { width: label - 4 });
        const end = doc.y;
        pen(value, 8.5, strong).text(value, x + label, y + 1.8, { width: w - label });
        doc.y = Math.max(end, doc.y) + 1.8;
        rule(doc.y, 0.4, RULE, x, right);
      }
      doc.y = Math.max(doc.y + mm(5), addressEnd + mm(6), mm(98.5));
      title(subject);
    },
    reportHead(facts, subject) {
      brand();
      doc.y = mm(41);
      title(subject);
      const list = facts.filter(([, v]) => v), column = (width - 16) / 2, label = mm(27);
      // Zwei Spalten, zeilenweise gefüllt
      for (let i = 0; i < list.length; i += 2) {
        room(30);
        const y = doc.y;
        let end = y;
        list.slice(i, i + 2).forEach(([key, value], n) => {
          const x = LEFT + n * (column + 16);
          pen(key, 7.5, false, MUTED).text(key, x, y + 2.6, { width: label - 4 });
          end = Math.max(end, doc.y);
          pen(value, 8.5).text(value, x + label, y + 1.8, { width: column - label });
          end = Math.max(end, doc.y);
        });
        doc.y = end + 1.8;
        rule(doc.y, 0.4, RULE, LEFT, LEFT + column); rule(doc.y, 0.4, RULE, LEFT + column + 16, right);
      }
      gap(10);
    },
    table(columns, rows) {
      const starts = columns.map((_, i) => LEFT + columns.slice(0, i).reduce((n, c) => n + c.width, 0) * width);
      const inner = (i: number) => columns[i]!.width * width - 10;
      const lead = Math.max(0, columns.findIndex((c) => !c.align && c.width > 0.2));
      const head = () => {
        const height = Math.max(...columns.map((c, i) => pen(c.title, 7.5, true).heightOfString(c.title || " ", { width: inner(i) }))) + 9;
        const y = doc.y;
        doc.rect(LEFT, y, width, height).fillColor(SHADE).fill();
        rule(y, 0.9, INK); rule(y + height, 0.5, INK);
        columns.forEach((c, i) => pen(c.title, 7.5, true).text(c.title, starts[i]! + 5, y + 4.5, { width: inner(i), align: c.align ?? "left" }));
        doc.y = y + height;
      };
      let sum: string | null = null;
      const carried = (label: string) => {
        const y = doc.y;
        pen(label, 8, true, MUTED).text(label, LEFT + 5, y + 4, { width: width * 0.7 });
        pen("0", 8, true, MUTED).text(euro(sum!), starts.at(-1)! - 40, y + 4, { width: inner(columns.length - 1) + 45, align: "right" });
        doc.y = y + 18;
        rule(doc.y, 0.4, RULE);
      };
      const turn = () => { if (sum !== null) carried("Übertrag"); doc.addPage(); head(); if (sum !== null) carried("Übertrag"); };
      const main = (cell: string, i: number) => (columns[i]!.stack && cell.includes("\n") ? [cell.slice(0, cell.indexOf("\n")), cell.slice(cell.indexOf("\n") + 1)] as const : [cell, ""] as const);
      room(70);
      head();
      for (const row of rows) {
        if (row.group) {
          if (doc.y + 50 > floor) turn();
          const y = doc.y;
          pen(row.group, 8.5, true).text(row.group, starts[lead]! + 5, y + 5, { width: right - starts[lead]! - 10 });
          doc.y += 3;
        }
        const size = 8.5, small = 7.5;
        const heights = row.cells.map((cell, i) => {
          const [first, rest] = main(cell, i);
          return pen(first, size, row.bold || Boolean(columns[i]!.stack)).heightOfString(first || " ", { width: inner(i) }) + (rest ? pen(rest, small).heightOfString(rest, { width: inner(i), lineGap: 1 }) + 1 : 0);
        });
        // Beschreibung unter der Bezeichnung; sie darf bis zur ersten rechtsbündigen Spalte reichen
        const height = Math.max(...heights), sub = row.sub ? pen(row.sub, small).heightOfString(row.sub, { width: inner(lead), lineGap: 1 }) + 1 : 0;
        const limit = floor - (sum !== null ? 18 : 0);
        const whole = Math.max(height, heights[lead]! + sub) + 10;
        if (doc.y + Math.min(whole, 130) > limit) turn();
        const page = doc.bufferedPageRange().count, y = doc.y;
        let end = y, long = false;
        // Die Leitspalte zuletzt: nur sie darf über den Seitenwechsel laufen
        for (const i of [...columns.keys()].filter((n) => n !== lead).concat(lead)) {
          const [first, rest] = main(row.cells[i] ?? "", i), options = { width: inner(i), align: columns[i]!.align ?? "left" as const };
          pen(first, size, row.bold || Boolean(columns[i]!.stack)).text(first, starts[i]! + 5, y + 5, options);
          if (rest) pen(rest, small, false, MUTED).text(rest, starts[i]! + 5, doc.y + 1, { ...options, lineGap: 1 });
          if (i === lead && row.sub) pen(row.sub, small, false, MUTED).text(row.sub, starts[i]! + 5, doc.y + 1, { width: inner(i), lineGap: 1 });
          if (doc.bufferedPageRange().count > page) { long = true; end = doc.y; } else end = Math.max(end, doc.y);
        }
        doc.y = end + 5;
        if (row.carry !== undefined) sum = add(sum ?? "0", row.carry);
        rule(doc.y, row.bold ? 0.7 : 0.4, row.bold ? INK : RULE);
        if (long && doc.y + 40 > floor) turn();
      }
      doc.x = LEFT;
    },
    fields(rows) {
      const label = width * 0.27;
      room(40);
      for (const [row, [key, value]] of rows.entries()) {
        const height = Math.max(pen(key, 8, true).heightOfString(key, { width: label - 12 }), pen(value, 9).heightOfString(value || " ", { width: width - label - 14, lineGap: 1.2 })) + 10;
        if (doc.y + Math.min(height, 130) > floor) doc.addPage();
        const y = doc.y, page = doc.bufferedPageRange().count;
        doc.rect(LEFT, y, label, Math.min(height, floor - y)).fillColor(SHADE).fill();
        rule(y, row ? 0.4 : 0.9, row ? RULE : INK);
        pen(key, 8, true).text(key, LEFT + 5, y + 5.5, { width: label - 12 });
        pen(value, 9).text(value, LEFT + label + 7, y + 5, { width: width - label - 14, lineGap: 1.2 });
        doc.y = doc.bufferedPageRange().count > page ? doc.y + 5 : y + height;
        rule(doc.y, 0.4, RULE);
      }
      doc.x = LEFT;
    },
    totals(rows) {
      const x = LEFT + width * 0.48, value = mm(30);
      room(rows.length * 15 + 24);
      gap(4);
      rows.forEach(([label, text], i) => {
        const y = doc.y, last = i === rows.length - 1, tall = last ? pen(label, 10.5, true).heightOfString(label, { width: right - x - value - 10 }) + 8.5 : 0;
        if (last) { doc.rect(x, y + 1, right - x, tall - 1).fillColor(SHADE).fill(); rule(y + 1, 0.9, INK, x, right); }
        const top = last ? y + 6 : y + 2.5, size = last ? 10.5 : 8.5;
        pen(label, size, last).text(label, x + 5, top, { width: right - x - value - 10 });
        const end = doc.y;
        pen(text, size, last).text(text, right - value - 25, top, { width: value + 20, align: "right" });
        doc.y = last ? y + tall : Math.max(end, doc.y) + 1.5;
        if (last) { rule(doc.y, 0.5, INK, x, right); rule(doc.y + 1.8, 0.5, INK, x, right); }
      });
      gap(12);
    },
    terms(heading, rows, keep = 0) {
      const list = rows.filter(([, v]) => v), label = width * 0.24;
      if (!list.length) return;
      const all = list.reduce((n, [, value]) => n + pen(value, 8.5).heightOfString(value, { width: width - label, lineGap: 1 }) + 4, heading ? 26 : 10) + keep;
      room(all < (floor - TOP) / 2 ? all : 46);
      if (heading) { pen(heading, 9.5, true).text(heading, LEFT, doc.y, { width }); gap(3); }
      for (const [key, value] of list) {
        room(Math.min(80, pen(value, 8.5).heightOfString(value, { width: width - label, lineGap: 1 }) + 6));
        const y = doc.y, page = doc.bufferedPageRange().count;
        pen(key, 8.5, false, MUTED).text(key, LEFT, y + 2, { width: label - 10 });
        const end = doc.y;
        pen(value, 8.5).text(value, LEFT + label, y + 2, { width: width - label, lineGap: 1 });
        doc.y = (doc.bufferedPageRange().count > page ? doc.y : Math.max(end, doc.y)) + 2;
      }
      gap(8);
    },
    signatures(intro, labels) {
      room(76);
      gap(4);
      if (intro) pen(intro, 8.5).text(intro, LEFT, doc.y, { width });
      const y = doc.y + 34, column = (width - (labels.length - 1) * 16) / labels.length;
      labels.forEach((label, i) => {
        const x = LEFT + i * (column + 16);
        rule(y, 0.6, INK, x, x + column);
        pen(label, 7, false, MUTED).text(label, x, y + 3, { width: column });
      });
      gap(8);
    },
    async finish(watermark = null, note = "") {
      const range = doc.bufferedPageRange(), foot = doc.page.height - mm(24);
      const columns = [
        [issuer.name, issuer.street, `${issuer.postalCode} ${issuer.city}`.trim()],
        [issuer.phone && `Telefon ${issuer.phone}`, issuer.email, issuer.vatId && `USt-IdNr. ${issuer.vatId}`, issuer.taxNumber && `Steuernummer ${issuer.taxNumber}`],
        [issuer.legalFooter],
        [issuer.bankName, issuer.iban && `IBAN ${issuer.iban.replace(/(.{4})(?=.)/g, "$1 ")}`, issuer.bic && `BIC ${issuer.bic}`, issuer.creditorId && `Gläubiger-ID ${issuer.creditorId}`],
      ].map((lines) => lines.filter(Boolean).join("\n")).filter(Boolean);
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(range.start + i);
        const margins = { ...doc.page.margins };
        doc.page.margins.bottom = 0; doc.page.margins.top = 0; // sonst bricht pdfkit in Kopf und Fuß um
        if (i) {
          const label = `${name}  ·  ${issuer.name}`;
          pen(label, 8, true).text(label, LEFT, mm(15), { width, height: 11, ellipsis: true, lineBreak: false });
          rule(mm(20), 0.9, style.accent);
        }
        const page = `Seite ${i + 1} von ${range.count}`;
        pen(note, 7, false, MUTED).text(note, LEFT, foot - 13, { width: width - 80, height: 10, ellipsis: true, lineBreak: false });
        pen(page, 7, false, MUTED).text(page, right - 80, foot - 13, { width: 80, align: "right", lineBreak: false });
        rule(foot, 0.5, MUTED);
        // Bank- und Registerangaben sind länger als die Anschrift
        const weights = columns.length === 4 ? [0.23, 0.25, 0.24, 0.28] : columns.map(() => 1 / columns.length);
        let x = LEFT;
        columns.forEach((text, n) => { pen(text, 6.5, false, MUTED).text(text, x, foot + 5, { width: weights[n]! * width - 8, height: mm(18), lineGap: 0.8, ellipsis: true }); x += weights[n]! * width; });
        if (letter && !i && style.foldMarks) for (const [y, length] of [[105, 5], [148.5, 7], [210, 5]] as const) rule(mm(y), 0.4, MUTED, mm(4), mm(4 + length));
        if (watermark) {
          pen(watermark, 9, true, "#b91c1c").text(watermark, LEFT, 14, { width, align: "center" });
          doc.save().rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
          pen(watermark, 27, true, "#b91c1c").fillOpacity(0.14).text(watermark, 0, doc.page.height / 2, { width: doc.page.width, align: "center" }).restore();
        }
        Object.assign(doc.page.margins, margins);
      }
      doc.end();
      return done;
    },
  };
  return form;
}
