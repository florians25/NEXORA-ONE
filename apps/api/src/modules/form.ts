import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { add } from "@nexora/domain";
import { code128 } from "./code128.ts";

// Gemeinsamer Formularbaukasten für alle gedruckten Belege. Der ganze Kopf (Logo, Absender, Anschriftfenster, Infokasten,
// Belegtitel), die Strichcodes am Rand und der Fuß stehen auf jeder Seite; die Maße stammen vom vorgegebenen Muster.

export interface Issuer {
  name: string; addition: string; street: string; postalCode: string; city: string; country: string; vatId: string; taxNumber: string; number: string; email: string;
  phone: string; contactName: string; contactPhone: string; contactEmail: string; legalFooter: string; iban: string; bic: string; bankName: string; holder: string; creditorId: string;
}
export interface FormStyle { accent: string; foldMarks: boolean; signatureFields: boolean; logo: Buffer | null; fax: string; website: string }
export const PLAIN_STYLE: FormStyle = { accent: "#1f3a5f", foldMarks: true, signatureFields: true, logo: null, fax: "", website: "" };

/** stack: erste Zeile der Zelle ist die Bezeichnung, weitere stehen klein darunter. sum: Spalte der Nettozwischensumme */
export interface Column { title: string; width: number; align?: "right"; stack?: boolean; sum?: "net" }
/** carry: Betrag der letzten Spalte, der in Zwischensumme und Übertrag eingeht; net: derselbe für die Nettospalte */
export interface Row { cells: string[]; sub?: string; bold?: boolean; carry?: string; net?: string; group?: string }
export type Fact = [label: string, value: string];
export interface Letter {
  recipient: string;
  /** Eckdaten für den Infokasten. "Datum" steht neben der Belegnummer, lange Angaben bekommen eine eigene Zeile. */
  facts: Fact[];
  subject?: string;
  /** Zweite Anschrift unter dem Belegtitel */
  side?: Fact;
  /** Strichcodes am rechten Rand; ohne Angabe die eigene Belegnummer */
  codes?: Fact[];
}
export interface Form {
  doc: PDFKit.PDFDocument; width: number; left: number;
  room(height: number): void;
  gap(height?: number): void;
  paragraph(text: string, options?: { bold?: boolean; size?: number; color?: string }): void;
  section(text: string): void;
  /** JPEG-Fotos in zwei Spalten mit Überschrift; was sich nicht lesen lässt, wird als solches genannt */
  pictures(columns: { title: string; items: { file: Buffer; caption: string }[] }[]): void;
  /** Kopf mit Anschriftfenster, auf jeder Seite wiederholt */
  letterhead(letter: Letter): void;
  /** Kopf für Berichte ohne Anschrift; Folgeseiten tragen eine schmale Kopfzeile */
  reportHead(facts: Fact[], subject?: string): void;
  table(columns: Column[], rows: Row[]): void;
  /** Formularfelder: Bezeichnung links hinterlegt, Inhalt rechts */
  fields(rows: Fact[]): void;
  /** Kurze Angaben, je zwei nebeneinander */
  pairs(rows: Fact[]): void;
  /** Enger Satz für Formulare, die auf eine Seite gehören; size ist die Schrift der Inhalte */
  compact(size: number): void;
  /** Auswahl zum Ankreuzen: Bezeichnung links, Kästchen rechts; gewählte tragen ein Kreuz */
  choices(rows: [label: string, options: [text: string, chosen: boolean][]][]): void;
  totals(rows: Fact[]): void;
  /** Angaben unter der Tabelle. keep: Höhe, die danach auf derselben Seite frei bleiben soll */
  terms(rows: Fact[], keep?: number): void;
  signatures(intro: string, labels: string[]): void;
  finish(watermark?: string | null, note?: string): Promise<Buffer>;
}
export const PRICED: Column[] = [
  { title: "Pos", width: 0.052 }, { title: "Art. Nr.", width: 0.12 }, { title: "Bezeichnung", width: 0.338, stack: true }, { title: "Menge", width: 0.113, align: "right" }, { title: "E-Preis", width: 0.107, align: "right" },
  { title: "Gesamt\n(Netto)", width: 0.1, align: "right", sum: "net" }, { title: "MwSt", width: 0.07, align: "right" }, { title: "Gesamt", width: 0.1, align: "right" },
];
/** Ohne Steuerausweis gibt es nur einen Gesamtbetrag. */
export const UNTAXED: Column[] = [...PRICED.slice(0, 2), { title: "Bezeichnung", width: 0.495, stack: true }, PRICED[3]!, { title: "E-Preis", width: 0.11, align: "right" }, { title: "Gesamt", width: 0.11, align: "right" }];
export const UNPRICED: Column[] = [...PRICED.slice(0, 2), { title: "Bezeichnung", width: 0.715, stack: true }, PRICED[3]!];

const require = createRequire(import.meta.url);
const asset = (name: string) => fileURLToPath(new URL(`../../assets/fonts/${name}`, import.meta.url));
// Liberation Sans hat die Maße von Arial; DejaVu ersetzt Zeichen, die dort fehlen
export const FONTS = { regular: asset("LiberationSans-Regular.ttf"), bold: asset("LiberationSans-Bold.ttf"), regularWide: require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), boldWide: require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf") };

// Punkte (1/72 Zoll) auf A4
const LEFT = 57, RIGHT = 538, HEAD_END = 342, FLOOR = 742, BOX_LEFT = 298.5, BOX_END = 320, TITLE_RULE = 281, INFO = 141;
export const INK = "#000000", MUTED = "#404040", RULE = "#b8b8b8", SHADE = "#e2e2e2";
/** Breite eines von drei Unterschriftsfeldern */
export const SIGN_WIDTH = (RIGHT - LEFT - 32) / 3;
/** Bezeichnungen, die im Infokasten immer eine eigene Zeile haben */
const LONG = new Set(["Zahlungsart", "Zahlungsziel", "Versandart", "Bestellt durch", "Bearbeiter", "Bearbeiter Tel", "Bearbeiter Mail", "Gerät", "Seriennummer", "Ergebnis", "Standort", "Ihre Bestellung", "Ihre Referenz", "Dienstleister", "Sendung"]);
/** Kurzform des Belegtitels vor "-Nr" und "-Datum" */
const SHORT: Record<string, string> = {
  Rechnung: "Rechnungs", Abschlagsrechnung: "Rechnungs", Teilrechnung: "Rechnungs", Schlussrechnung: "Rechnungs", Stornorechnung: "Storno", Rechnungskorrektur: "Re.Korrektur", Angebot: "Angebots", Kostenvoranschlag: "KV", Auftragsbestätigung: "Auftrags",
  Bestellung: "Bestell", "Geänderte Bestellung": "Bestell", Anfrage: "Anfrage", Lieferschein: "Lieferschein", Rücknahmeschein: "Rücknahme",
  Annahmebeleg: "Reparatur", "RMA-Begleitschein": "Vorgangs", Leihschein: "Leihschein", Unterschriftsnachweis: "Dokument", Reparaturbericht: "Reparatur", Wartungsprotokoll: "Wartungs", Übergabeprotokoll: "Protokoll", Inventurprotokoll: "Inventur", Leistungsnachweis: "Nachweis", Statusbericht: "Bericht",
};

export const germanDate = (day: string | null | undefined) => (day ? day.split("-").reverse().join(".") : "");
/** Deutsche Schreibweise mit zwei Nachkommastellen, ohne Umweg über Gleitkommazahlen */
const plain = (value: string) => {
  const [whole = "0", part = ""] = value.replace("-", "").split(".");
  return `${value.startsWith("-") ? "-" : ""}${whole.replace(/\B(?=(\d{3})+$)/g, ".")},${part.padEnd(2, "0").slice(0, 2)}`;
};

/** PDF/A-3b mit eingebetteten Schriften. Ob eine Datei die Norm erfüllt, sagt allein die protokollierte veraPDF-Prüfung. */
export function createForm(o: { title: string; number?: string; issuer: Issuer; style: FormStyle; created: Date }): Form {
  const { issuer, style } = o, name = [o.title, o.number].filter(Boolean).join(" "), number = o.number ?? "";
  const base = o.title.split(/ – |: /)[0]!, short = SHORT[base] ?? "Beleg";
  const margins = { top: HEAD_END, bottom: 841.89 - FLOOR, left: LEFT, right: 595.28 - RIGHT };
  const signed = new Set<string>();
  let dense = 0;
  const doc = new PDFDocument({
    size: "A4", margins, bufferPages: true, lang: "de-DE", displayTitle: true, pdfVersion: "1.7", subset: "PDF/A-3b", font: null,
    info: { Title: name, Author: issuer.name, CreationDate: o.created, ModDate: o.created },
  } as unknown as PDFKit.PDFDocumentOptions);
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  for (const [key, file] of Object.entries(FONTS)) doc.registerFont(key, file);
  // Einmal eingelesen, damit das Logo trotz Wiederholung nur einmal in der Datei steht
  const logo = style.logo ? (doc as unknown as { openImage(src: Buffer): Buffer }).openImage(style.logo) : null;
  const width = RIGHT - LEFT, right = RIGHT, floor = FLOOR;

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
  /** Größte Schrift bis size, in der der Text einzeilig in die Breite passt */
  const fit = (text: string, size: number, room: number, bold = false, least = 5.5) => { const w = pen(text, size, bold).widthOfString(text); return w <= room ? size : Math.max(least, (size * room) / w); };
  const line = (text: string, x: number, y: number, size: number, options: { bold?: boolean; room?: number; align?: "left" | "center" | "right"; color?: string } = {}) => {
    const room = options.room ?? 0, used = room ? fit(text, size, room, options.bold) : size;
    pen(text, used, options.bold, options.color).text(text, x, y + (size - used) / 2, { lineBreak: false, ...(room ? { width: room + 0.5, height: used * 1.3, ellipsis: true, align: options.align ?? "left" } : {}) });
  };
  const rule = (y: number, weight: number, color: string, from = LEFT, to = right) => doc.moveTo(from, y).lineTo(to, y).lineWidth(weight).strokeColor(color).stroke();
  const post = (x: number, from: number, to: number) => doc.moveTo(x, from).lineTo(x, to).lineWidth(0.85).strokeColor(INK).stroke();
  const room = (height: number) => { if (doc.y + height > floor) doc.addPage(); };
  const gap = (height = 8) => { doc.y += height; doc.x = LEFT; };

  // ── Kopf ──

  type Cell = { label: string; value: string; x: number; w: number };
  let letter: (Letter & { box: { height: number; draw(page: string): void }; top: number }) | null = null, report = false;
  /** Infokasten: oben Nummer und Datum, darunter Felder mit Bezeichnung darüber, zuletzt Zeilen mit Bezeichnung links */
  const planBox = (all: Fact[], address: boolean) => {
    const facts = all.filter(([, v]) => v), date = facts.find(([k]) => k === "Datum"), flat = base === "Angebot" || base === "Kostenvoranschlag";
    const rest = facts.filter((f) => f !== date);
    const roomy = ([key, value]: Fact) => !LONG.has(key) && !value.includes("\n") && pen(key, 7.5).widthOfString(key) <= 104 && pen(value, 7.5, true).widthOfString(value) <= 100;
    const cells = address ? rest.filter(roomy) : [], rows = rest.filter((f) => !cells.includes(f));
    if (flat) cells.unshift(...([[short === "KV" ? "KV-Nummer" : "Angebotsnummer", number], [short === "KV" ? "KV-Datum" : "Angebotsdatum", date?.[1] ?? ""]] as Fact[]).filter(([, v]) => v));
    const top: Fact[] = flat ? [] : [...(number ? [[`${short}-Nr:`, number] as Fact] : []), ...(date ? [[`${short === "Beleg" ? "" : `${short}-`}Datum`, date[1]] as Fact] : [])];
    // Die Kundennummer steht neben der Seitenzahl
    const at = cells.findIndex(([k]) => /^(Kunden|Lieferanten)-Nummer$/.test(k)), last = cells.length ? cells.splice(at < 0 ? cells.length - 1 : at, 1)[0]! : null;
    const grid: Cell[][] = [], L = { x: 303, w: 104.5 }, R = { x: 414, w: 120 }, narrow = ([k, v]: Fact) => /^\d\d\.\d\d\.\d{4}$/.test(v) && pen(k, 7.5).widthOfString(k) <= 60;
    while (cells.length) {
      const [label, value] = cells.shift()!, next: Cell[] = [{ label, value, ...L }], follow = cells.splice(0, cells.length > 1 && narrow(cells[0]!) && narrow(cells[1]!) ? 2 : 1);
      follow.forEach(([l, v], i) => next.push({ label: l, value: v, ...(follow.length === 1 ? R : i ? { x: 483, w: 51 } : { x: 414, w: 63 }) }));
      grid.push(next);
    }
    grid.push([...(last ? [{ label: last[0], value: last[1], ...L }] : []), { label: "Seite", value: "", ...R }]);
    const lines = rows.map(([key, value]) => {
      const single = !value.includes("\n") && pen(value, 7.5, true).widthOfString(value) <= 164;
      return { key: `${key}:`, value, single, height: single ? 9.3 : Math.max(9.3, pen(value, 7, true).heightOfString(value, { width: 164 }) + 2) };
    });
    const height = 5 + (top.length ? top.length * 12.8 + 5 : 0) + grid.length * 25 + lines.reduce((n, l) => n + l.height + 4.3, 0) + 3;
    const start = Math.max(152, BOX_END - height);
    const field = (value: string, x: number, y: number, w: number) => { doc.roundedRect(x, y, w, 9.3, 1).fillColor("#ffffff").fill(); line(value, x + 2, y + 0.8, 7.5, { bold: true, room: w - 4, align: "center" }); };
    return {
      height: start + height,
      draw(page: string) {
        doc.rect(BOX_LEFT, start, right - BOX_LEFT, height).lineWidth(0.7).fillAndStroke(SHADE, INK);
        let y = start + 5;
        top.forEach(([key, value], i) => { line(key, 303, y + 0.8, 7.5, { bold: !i, room: 106 }); field(value, 414, y, 120); y += 12.8; });
        if (top.length) { rule(y + 0.5, 0.7, INK, BOX_LEFT, right); y += 5; }
        for (const row of grid) { for (const c of row) { line(c.label, c.x, y, 7.5, { room: c.w }); field(c.label === "Seite" ? page : c.value, c.x, y + 11, c.w); } y += 25; }
        for (const l of lines) {
          line(l.key, 303, y + 0.8, 7.5, { room: 60 });
          if (l.single) field(l.value, 364, y, 170);
          else { doc.roundedRect(364, y, 170, l.height, 1).fillColor("#ffffff").fill(); pen(l.value, 7, true).text(l.value, 367, y + 1, { width: 164, align: "center" }); }
          y += l.height + 4.3;
        }
      },
    };
  };
  const land = (() => { try { return new Intl.DisplayNames("de", { type: "region" }).of(issuer.country || "DE") ?? ""; } catch { return ""; } })();
  /** Logo links, Absender rechtsbündig */
  const brand = () => {
    if (logo) doc.image(logo, LEFT, 28, { fit: [290, 104], valign: "center" });
    else pen(issuer.name, fit(issuer.name, 22, 290, true, 13), true, style.accent).text(issuer.name, LEFT, 62, { width: 290, height: 60, ellipsis: true });
    let y = 42;
    for (const block of [[issuer.name, issuer.street, `${issuer.postalCode} ${issuer.city}`.trim()], [land], [issuer.phone && `Telefon: ${issuer.phone}`, style.fax && `Telefax: ${style.fax}`], [issuer.email, style.website]]) {
      const lines = block.filter((x) => x.trim());
      for (const text of lines) { line(text, 358, y, 8, { room: 180, align: "right" }); y += 9.1; }
      if (lines.length) y += 4.8;
    }
  };
  const heading = () => {
    const text = o.title.toUpperCase();
    line(text, LEFT, 263.5, 15.5, { bold: true, room: 221 });
    rule(TITLE_RULE, 0.6, INK, LEFT, 278); // beginnt beim Text, endet vor dem Infokasten
  };
  const corners = () => {
    for (const [x, inner] of [[LEFT, 68], [289, 278]] as const) for (const [y, far] of [[144, 156.5], [249, 236]] as const) doc.moveTo(inner, y).lineTo(x, y).lineTo(x, far).lineWidth(0.85).strokeColor(INK).stroke();
    const sender = [issuer.name, issuer.street, `${issuer.postalCode} ${issuer.city}`].filter((x) => x.trim()).join(" | ");
    line(sender, 71, 149, 7, { room: 205 });
    rule(157, 0.35, INK, 71, Math.min(276, 71 + pen(sender, fit(sender, 7, 205)).widthOfString(sender)));
    let size = 10;
    const height = () => pen(letter!.recipient, size).heightOfString(letter!.recipient, { width: 205, lineGap: size * 0.17 });
    while (height() > 86 && size > 6.5) size -= 0.5;
    pen(letter!.recipient, size).text(letter!.recipient, 71, 162, { width: 205, height: 86, lineGap: size * 0.17, ellipsis: true });
  };
  const side = () => { if (letter?.side?.[1]) { line(letter.side[0], LEFT, 285, 7.5, { room: 58 }); pen(letter.side[1], 7).text(letter.side[1], 118, 285, { width: 176, height: 52, ellipsis: true }); } };
  /** Strichcode hochkant mit Klartext darunter */
  const barcode = ([label, value]: Fact, top: number, end: number) => {
    const bars = code128(value);
    let y = top + 125.5;
    if (bars) {
      const module = 125.5 / bars.reduce((a, b) => a + b, 0);
      doc.fillColor(INK);
      bars.forEach((n, i) => { y -= n * module; if (i % 2 === 0) doc.rect(552, y, 21, n * module).fill(); });
    }
    const text = `${label} ${value}`, limit = end - top - 131, size = fit(text, 9.5, limit, true);
    doc.save().rotate(-90, { origin: [557, top + 131] });
    pen(text, size, true).text(text, 557 - pen(text, size, true).widthOfString(text), top + 131, { lineBreak: false });
    doc.restore();
  };

  const form: Form = {
    doc, width, left: LEFT, room, gap,
    paragraph(text, { bold = false, size = 9, color = INK } = {}) { pen(text, size, bold, color).text(text, LEFT, doc.y, { width, lineGap: 1.2 }); },
    pictures(columns) {
      const gutter = 14, w = (width - gutter) / 2, tall = 172, x = (i: number) => LEFT + i * (w + gutter);
      const heads = () => { const y = doc.y; columns.forEach((c, i) => line(c.title, x(i), y, 8.5, { bold: true, room: w })); doc.y = y + 14; };
      const open = (file: Buffer) => { try { const i = (doc as unknown as { openImage(src: Buffer): { width: number; height: number; orientation?: number } }).openImage(file); return (i.orientation ?? 1) > 4 ? { image: i, w: i.height, h: i.width } : { image: i, w: i.width, h: i.height }; } catch { return null; } };
      const count = Math.max(0, ...columns.map((c) => c.items.length));
      for (let n = 0; n < count; n++) {
        const cells = columns.map((c) => c.items[n] && { caption: c.items[n]!.caption, picture: open(c.items[n]!.file) });
        const heights = cells.map((c) => (c?.picture ? c.picture.h * Math.min(w / c.picture.w, tall / c.picture.h) : c ? 24 : 0)), height = Math.max(...heights) + 14, page = doc.page;
        room(height + (n ? 0 : 14));
        if (!n || doc.page !== page) heads();
        const top = doc.y;
        cells.forEach((c, i) => {
          if (!c) return;
          if (c.picture) doc.image(c.picture.image as unknown as Buffer, x(i), top, { fit: [w, tall] });
          else line("Das Foto lässt sich nicht lesen.", x(i), top + 8, 8, { room: w, color: MUTED });
          if (c.caption) line(c.caption, x(i), top + heights[i]! + 3, 8, { room: w });
        });
        doc.y = top + height + 6; doc.x = LEFT;
      }
    },
    section(text) { room(dense ? 40 : 64); gap(dense ? 6 : 12); pen(text, dense ? 9 : 10, true).text(text, LEFT, doc.y, { width }); gap(dense ? 2.5 : 5); },
    letterhead(l) {
      const person = l.facts.some(([k, v]) => k === "Bearbeiter" && v), facts = person ? [...l.facts, ["Bearbeiter Tel", issuer.contactPhone] as Fact, ["Bearbeiter Mail", issuer.contactEmail] as Fact] : l.facts;
      const box = planBox(facts, true), beside = l.side?.[1] ? 285 + Math.min(52, pen(l.side[1], 7).heightOfString(l.side[1], { width: 176 })) : 0;
      const top = Math.max(HEAD_END, box.height + 22, beside + 6);
      letter = { ...l, box, top };
      margins.top = top;
      doc.y = top;
      if (l.subject) {
        pen(l.subject, 9.5, true).text(l.subject, LEFT, Math.max(287, beside + 3), { width: 236 });
        doc.y = Math.max(top, doc.y + 10);
      }
      doc.x = LEFT;
    },
    reportHead(facts, subject) {
      report = true;
      const box = planBox(facts, false);
      letter = { recipient: "", facts, box, top: 0 };
      margins.top = 60;
      if (subject) pen(subject, 9.5, true).text(subject, LEFT, 287, { width: 236 }); else doc.y = 0;
      doc.y = Math.max(HEAD_END, box.height + 18, doc.y + 10);
      doc.x = LEFT;
    },
    table(columns, rows) {
      const starts = columns.map((_, i) => LEFT + columns.slice(0, i).reduce((n, c) => n + c.width, 0) * width);
      const PAD = 2.5, inner = (i: number) => columns[i]!.width * width - 2 * PAD;
      const lead = Math.max(0, columns.findIndex((c) => !c.align && c.width > 0.2));
      const priced = rows.some((r) => r.carry !== undefined), stem = priced && columns[0]!.title === "Pos", netAt = columns.findIndex((c) => c.sum === "net");
      let from = doc.y;
      const close = (y: number) => { if (stem) post(starts[1]!, from, y); };
      const head = () => {
        // Eine Leerzeile trennt den Positionsblock vom Text darüber, auch auf Folgeseiten
        if (columns[0]!.title === "Pos") doc.y += 13;
        const y = doc.y, height = Math.max(...columns.map((c, i) => pen(c.title, 8, true).heightOfString(c.title || " ", { width: inner(i) }))) + 1.5;
        from = y;
        columns.forEach((c, i) => pen(c.title, 8, true).text(c.title, starts[i]! + PAD, y, { width: inner(i) + 1, align: c.align ?? "left" }));
        doc.y = y + Math.max(height, 12);
        rule(doc.y, 0.85, INK);
        doc.y += 1.5;
      };
      let sum: string | null = null, net: string | null = null;
      const carried = (label: string) => {
        const y = doc.y, tail = columns.length - 1;
        line(label, starts[lead]! + PAD, y + 3.5, 9, { room: 200 });
        line(plain(sum!), starts[tail]! + PAD - 14, y + 3.5, 9, { room: inner(tail) + 14, align: "right" });
        if (netAt >= 0 && net !== null) line(plain(net), starts[netAt]! + PAD - 6, y + 3.5, 9, { room: inner(netAt) + 6, align: "right" });
        doc.y = y + 16;
      };
      const turn = () => {
        const page = doc.bufferedPageRange().count;
        rule(doc.y, 0.85, INK);
        if (sum !== null) carried("Zwischensumme");
        close(doc.y);
        doc.addPage();
        head();
        if (sum !== null) { carried(`Übertrag von Seite ${page}`); rule(doc.y, 1.2, INK); doc.y += 1.5; }
      };
      const main = (cell: string, i: number) => (columns[i]!.stack && cell.includes("\n") ? [cell.slice(0, cell.indexOf("\n")), cell.slice(cell.indexOf("\n") + 1)] as const : [cell, ""] as const);
      room(70);
      head();
      for (const row of rows) {
        if (row.group) {
          if (doc.y + 50 > floor) turn();
          pen(row.group, 9, true).text(row.group, starts[lead]! + PAD, doc.y + 4, { width: right - starts[lead]! - 2 * PAD });
        }
        const small = 7;
        // Beträge und Nummern werden eher kleiner gesetzt als umgebrochen
        const sizes = row.cells.map((cell, i) => (i === lead ? 9 : cell.split(/\s+/).filter(Boolean).reduce((n, word) => Math.min(n, fit(word, 9, inner(i), row.bold, 6)), columns[i]!.align ? cell.split("\n").reduce((n, l) => Math.min(n, fit(l, 9, inner(i), row.bold, 6)), 9) : 9)));
        const heights = row.cells.map((cell, i) => {
          const [first, rest] = main(cell, i);
          return pen(first, sizes[i]!, row.bold).heightOfString(first || " ", { width: inner(i) + 1 }) + (rest ? pen(rest, small).heightOfString(rest, { width: inner(i) }) + 2.5 : 0);
        });
        const height = Math.max(...heights), sub = row.sub ? pen(row.sub, small).heightOfString(row.sub, { width: inner(lead) }) + 2.5 : 0;
        const limit = floor - (sum !== null ? 18 : 0), whole = Math.max(height, heights[lead]! + sub) + 5.5;
        if (doc.y + Math.min(whole, 130) > limit) turn();
        const page = doc.bufferedPageRange().count, y = doc.y;
        let end = y, long = false;
        if (row.bold) rule(y, 0.6, INK);
        // Die Leitspalte zuletzt: nur sie darf über den Seitenwechsel laufen
        for (const i of [...columns.keys()].filter((n) => n !== lead).concat(lead)) {
          const [first, rest] = main(row.cells[i] ?? "", i), options = { width: inner(i) + 1, align: columns[i]!.align ?? "left" as const };
          pen(first, sizes[i] ?? 9, row.bold).text(first, starts[i]! + PAD, y + 2 + (9 - (sizes[i] ?? 9)) / 2, options);
          if (rest) pen(rest, small).text(rest, starts[i]! + PAD, doc.y + 2.5, options);
          if (i === lead && row.sub) pen(row.sub, small).text(row.sub, starts[i]! + PAD, doc.y + 2.5, { width: inner(i) });
          if (doc.bufferedPageRange().count > page) { long = true; end = doc.y; } else end = Math.max(end, doc.y);
        }
        doc.y = end + (sub || heights[lead]! > 24 ? 3.5 : 1.5);
        if (long) from = margins.top;
        if (row.carry !== undefined) sum = add(sum ?? "0", row.carry);
        if (row.net !== undefined) net = add(net ?? "0", row.net);
        if (long && doc.y + 40 > floor) turn();
      }
      doc.y += 4;
      close(doc.y);
      rule(doc.y, 0.85, INK);
      doc.x = LEFT;
    },
    fields(rows) {
      const label = width * (dense ? 0.2 : 0.27), small = dense ? 7.5 : 8, size = dense || 9, space = dense ? 5 : 8, up = dense ? 2.8 : 4;
      room(40);
      rule(doc.y, 0.85, INK);
      for (const [key, value] of rows) {
        const height = Math.max(pen(key, small, true).heightOfString(key, { width: label - 12 }), pen(value, size).heightOfString(value || " ", { width: width - label - 14, lineGap: 1.2 })) + space;
        if (doc.y + Math.min(height, 130) > floor) { doc.addPage(); rule(doc.y, 0.85, INK); }
        const y = doc.y, page = doc.bufferedPageRange().count;
        doc.rect(LEFT, y + 0.4, label, Math.min(height, floor - y) - 0.8).fillColor(SHADE).fill();
        pen(key, small, true).text(key, LEFT + 5, y + up + 0.5, { width: label - 12 });
        pen(value, size).text(value, LEFT + label + 7, y + up, { width: width - label - 14, lineGap: 1.2 });
        doc.y = doc.bufferedPageRange().count > page ? doc.y + 4 : y + height;
        rule(doc.y, 0.35, INK);
      }
      doc.x = LEFT;
    },
    compact(size) { dense = size; },
    pairs(rows) {
      if (!rows.length) return;
      const half = width / 2, label = 86, size = dense || 9, space = dense ? 5 : 6.5, up = dense ? 2.8 : 3.2;
      room(40);
      rule(doc.y, 0.85, INK);
      for (let i = 0; i < rows.length; i += 2) {
        const both = rows.slice(i, i + 2), room = half - label - 12;
        const height = Math.max(...both.map(([key, value]) => Math.max(pen(key, 7.5, true).heightOfString(key, { width: label - 8 }), pen(value, size).heightOfString(value || " ", { width: room })))) + space;
        if (doc.y + height > floor) { doc.addPage(); rule(doc.y, 0.85, INK); }
        const y = doc.y;
        both.forEach(([key, value], n) => {
          const x = LEFT + n * half;
          doc.rect(x, y + 0.4, label, height - 0.8).fillColor(SHADE).fill();
          pen(key, 7.5, true).text(key, x + 5, y + up + 0.6, { width: label - 8 });
          pen(value, size).text(value, x + label + 6, y + up, { width: room });
        });
        doc.y = y + height;
        rule(doc.y, 0.35, INK);
      }
      doc.x = LEFT;
    },
    choices(rows) {
      const label = width * (dense ? 0.2 : 0.27), start = LEFT + label + 7, size = dense ? 8.5 : 9, step = dense ? 12 : 13.5, space = dense ? 3 : 5, up = dense ? 3.4 : 5;
      for (const [key, options] of rows) {
        const at: { text: string; chosen: boolean; x: number; line: number }[] = [];
        let x = start, row = 0;
        for (const [text, chosen] of options) {
          const w = pen(text, size).widthOfString(text) + 26;
          if (x > start && x + w - 12 > right) { x = start; row++; }
          at.push({ text, chosen, x, line: row });
          x += w;
        }
        const height = (row + 1) * step + space;
        if (doc.y + height > floor) { doc.addPage(); rule(doc.y, 0.85, INK); }
        const y = doc.y;
        doc.rect(LEFT, y + 0.4, label, height - 0.8).fillColor(SHADE).fill();
        pen(key, dense ? 7.5 : 8, true).text(key, LEFT + 5, y + up + (dense ? 0.4 : -0.5), { width: label - 6 });
        for (const o of at) {
          const top = y + up + o.line * step;
          doc.rect(o.x, top, 8, 8).lineWidth(0.7).strokeColor(INK).stroke();
          if (o.chosen) doc.moveTo(o.x + 1.6, top + 1.6).lineTo(o.x + 6.4, top + 6.4).moveTo(o.x + 6.4, top + 1.6).lineTo(o.x + 1.6, top + 6.4).lineWidth(1.2).stroke();
          pen(o.text, size).text(o.text, o.x + 12, top - 1.2, { lineBreak: false });
        }
        doc.y = y + height;
        rule(doc.y, 0.35, INK);
      }
      doc.x = LEFT;
    },
    totals(rows) {
      const value = 96, edge = right - value - 4;
      room(rows.length * 18 + 14);
      gap(12);
      rows.forEach(([label, text], i) => {
        const strong = i === rows.length - 1 || /^Gesamtpreis/.test(label), y = doc.y;
        pen(label, 10, strong).text(label, LEFT + 60, y, { width: edge - LEFT - 60, align: "right" });
        const end = doc.y;
        line(text, right - value - 3, y, 10, { bold: strong, room: value, align: "right" });
        doc.y = end + 5.5;
      });
      gap(9);
    },
    terms(rows, keep = 0) {
      const list = rows.filter(([, v]) => v);
      if (!list.length) return;
      const tall = (value: string) => pen(value, 9).heightOfString(value, { width: width - INFO, lineGap: 1 }) + 4.5;
      const all = list.reduce((n, [, value]) => n + tall(value), 10) + keep;
      room(all < (floor - margins.top) / 1.5 ? all : 46);
      for (const [key, value] of list) {
        room(Math.min(80, tall(value) + 2));
        const y = doc.y, page = doc.bufferedPageRange().count;
        pen(key, 9).text(`${key}:`, LEFT, y + 1, { width: INFO - 10 });
        const end = doc.y;
        pen(value, 9).text(value, LEFT + INFO, y + 1, { width: width - INFO, lineGap: 1 });
        doc.y = (doc.bufferedPageRange().count > page ? doc.y : Math.max(end, doc.y)) + 3;
      }
      gap(8);
    },
    signatures(intro, labels) {
      room(dense ? 36 : 84);
      if (!dense) gap(4);
      if (intro) pen(intro, 9).text(intro, LEFT, doc.y, { width });
      const y = doc.y + (dense ? 24 : 42), column = (width - (labels.length - 1) * 16) / labels.length;
      labels.forEach((label, i) => {
        const x = LEFT + i * (column + 16);
        rule(y, 0.6, INK, x, x + column);
        // Benannte Stellen: hier setzt die elektronische Unterschrift an
        const field = label.startsWith("Ort, Datum") ? "sign-date" : label.startsWith("Name") ? "sign-name" : label.startsWith("Unterschrift") ? "sign-image" : "";
        if (field && labels.length === 3 && !signed.has(field)) { signed.add(field); doc.addNamedDestination(field, "XYZ", x, y, null); }
        pen(label, 7).text(label, x, y + 3, { width: column });
      });
      gap(8);
    },
    async finish(watermark = null, note = "") {
      const range = doc.bufferedPageRange(), pages = range.count;
      const iban = issuer.iban.replace(/(.{4})(?=.)/g, "$1 ");
      const blocks: { x: number; room: number; tab: number; lines: (string | Fact)[] }[] = [
        { x: 48, room: 103, tab: 0, lines: [issuer.name, issuer.street, `${issuer.postalCode} ${issuer.city}`.trim(), land] },
        { x: 163, room: 135, tab: 42, lines: [["Telefon:", issuer.phone], ["Telefax:", style.fax], ["E-Mail:", issuer.email], ["Internet:", style.website]] },
        { x: 309, room: 76, tab: 0, lines: [issuer.vatId && "USt-IdNr.:", issuer.vatId, issuer.taxNumber && "Steuernummer:", issuer.taxNumber] },
        { x: 394, room: 139, tab: 28, lines: [issuer.bankName, ["IBAN:", iban], ["BIC:", issuer.bic], ...(issuer.creditorId ? [`Gläubiger-ID: ${issuer.creditorId}`] : [])] },
      ];
      const own = !number || /entwurf/i.test(number) ? [] : [[`${short === "Beleg" ? base.replace(/:.*/, "") : short} Nr:`, number] as Fact], codes = (letter?.codes?.filter(([, v]) => v) ?? own).slice(0, 2);
      for (let i = 0; i < pages; i++) {
        doc.switchToPage(range.start + i);
        const saved = { ...doc.page.margins }, page = `${i + 1} von ${pages}`;
        doc.page.margins.bottom = 0; doc.page.margins.top = 0; // sonst bricht pdfkit in Kopf und Fuß um
        if (letter && (!report || !i)) {
          brand();
          heading();
          letter.box.draw(page);
          if (!report) { corners(); side(); }
          if (style.foldMarks) { rule(421, 0.6, INK, 0, 37); rule(561, 0.6, INK, 0, 37); }
        } else if (i) {
          line(`${name} | ${issuer.name}`, LEFT, 32, 8, { bold: true, room: 380 });
          line(`Seite ${page}`, 438, 32, 8, { room: 100, align: "right" });
          rule(45, 0.85, INK);
        }
        // Der einzelne Code steht unten; ein Bezugsbeleg kommt darüber
        codes.forEach((code, n) => (n === codes.length - 1 ? barcode(code, 572, 832) : barcode(code, 298, 566)));
        if (note) line(note, LEFT, 746, 6.5, { room: width, color: MUTED });
        if (issuer.legalFooter) {
          const legal = issuer.legalFooter.replace(/\s*\n\s*/g, " | ");
          let size = 6.5;
          while (size > 4.5 && pen(legal, size).heightOfString(legal, { width }) > 16.5) size -= 0.25;
          pen(legal, size, false, MUTED).text(legal, LEFT, 770 - pen(legal, size).heightOfString(legal, { width }), { width });
        }
        for (const b of blocks) {
          const lines = b.lines.filter((l) => (typeof l === "string" ? l : l[1]));
          if (!lines.length) continue;
          doc.rect(b.x, 774, 3, 53).fillColor(style.accent).fill();
          lines.forEach((l, n) => {
            const y = 775 + n * 9;
            if (typeof l === "string") line(l, b.x + 9, y, 7.5, { bold: !n || l === "Steuernummer:", room: b.room, color: INK });
            else { line(l[0], b.x + 9, y, 7.5); line(l[1], b.x + 9 + b.tab, y, 7.5, { room: b.room - b.tab }); }
          });
        }
        if (watermark) {
          pen(watermark, 9, true, "#b91c1c").text(watermark, LEFT, 14, { width, align: "center" });
          doc.save().rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
          pen(watermark, 27, true, "#b91c1c").fillOpacity(0.14).text(watermark, 0, doc.page.height / 2, { width: doc.page.width, align: "center" }).restore();
        }
        Object.assign(doc.page.margins, saved);
      }
      doc.end();
      return done;
    },
  };
  return form;
}
