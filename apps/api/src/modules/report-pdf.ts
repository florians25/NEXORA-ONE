import { createRequire } from "node:module";
import PDFDocument from "pdfkit";

export interface ReportContent {
  /** null = Entwurf */
  version: number | null;
  createdAt: Date;
  createdBy: string;
  tenant: { name: string; address: string; phone: string; email: string; timeZone: string };
  order: {
    number: string; type: string; title: string; description: string; workSummary: string; partner: string; customerNumber: string | null; ticket: string | null;
    site: string | null; address: string; contact: string; completedAt: Date | null;
  };
  assets: { number: string; name: string; serial: string }[];
  items: { title: string; state: string; result: string }[];
  times: { day: string; person: string; activity: string; description: string; work: number; travel: number }[];
  positions: { kind: string; description: string; quantity: string; unit: string; day: string }[];
}

// Eingebettete Schrift: Namen und Sonderzeichen außerhalb von Latin-1 bleiben lesbar
const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");

const TYPES: Record<string, string> = { remote: "Fernwartung", onsite: "Vor-Ort-Einsatz", installation: "Installation", maintenance: "Wartung", project: "Projekt" };
const KINDS: Record<string, string> = { mileage: "Fahrt", expense: "Auslage", external: "Fremdleistung", material: "Material" };
const STATES: Record<string, string> = { open: "offen", done: "erledigt", not_applicable: "entfällt" };
const date = (day: string) => day.split("-").reverse().join(".");
/** Volle Minuten; Sekunden der Rohzeit bleiben in der Anwendung einsehbar. */
const duration = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  return m || !seconds ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")} h` : "< 1 min";
};
const amount = (value: string) => value.replace(/\.?0+$/, "").replace(".", ",");

/** Erzeugt den Leistungsnachweis als PDF (A4, eingebettete Schriften, Dokumenttitel und Sprache gesetzt). */
export function renderReport(r: ReportContent): Promise<Buffer> {
  const number = r.version ? `${r.order.number}-LN${r.version}` : r.order.number;
  const title = r.version ? "Leistungsnachweis" : "Leistungsnachweis – Entwurf";
  const doc = new PDFDocument({ size: "A4", margins: { top: 56, bottom: 70, left: 56, right: 56 }, bufferPages: true, lang: "de-DE", displayTitle: true, info: { Title: `${title} ${number}`, Author: r.tenant.name, CreationDate: r.createdAt } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  const width = doc.page.width - 112;
  const instant = (d: Date) => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: r.tenant.timeZone }).format(d);
  const room = (height: number) => { if (doc.y + height > doc.page.height - 70) doc.addPage(); };
  const heading = (text: string) => { room(60); doc.moveDown(0.9).font("bold").fontSize(11).fillColor("#111827").text(text, 56).moveDown(0.3).font("regular").fontSize(9); };
  const paragraph = (text: string) => doc.font("regular").fontSize(9).fillColor("#111827").text(text, 56, doc.y, { width });
  const table = (columns: { title: string; width: number; align?: "right" }[], rows: string[][]) => {
    const line = (cells: string[], font: string) => {
      doc.font(font).fontSize(8);
      const height = Math.max(...cells.map((cell, i) => doc.heightOfString(cell || " ", { width: columns[i]!.width * width - 8 }))) + 8;
      // Sehr lange Texte laufen über den Seitenumbruch, statt abgeschnitten zu werden
      if (height < 600) room(height);
      const y = doc.y;
      let x = 56, bottom = y;
      const page = doc.bufferedPageRange().count;
      cells.forEach((cell, i) => {
        if (doc.bufferedPageRange().count === page) doc.fillColor("#111827").text(cell, x + 4, y + 4, { width: columns[i]!.width * width - 8, align: columns[i]!.align ?? "left" });
        else doc.fillColor("#111827").text(cell, x + 4, doc.y, { width: columns[i]!.width * width - 8 });
        bottom = Math.max(bottom, doc.y);
        x += columns[i]!.width * width;
      });
      doc.y = doc.bufferedPageRange().count === page ? y + height : bottom + 4;
      doc.moveTo(56, doc.y).lineTo(56 + width, doc.y).lineWidth(font === "bold" ? 1 : 0.4).strokeColor(font === "bold" ? "#111827" : "#94a3b8").stroke();
    };
    line(columns.map((c) => c.title), "bold");
    rows.forEach((row) => line(row, "regular"));
    doc.x = 56;
  };

  doc.font("bold").fontSize(10).text(r.tenant.name).font("regular").fontSize(8).fillColor("#475569").text([r.tenant.address, r.tenant.phone, r.tenant.email].filter(Boolean).join(" · "));
  doc.moveDown(1.5).fillColor("#111827").font("bold").fontSize(18).text(title).fontSize(11).text(number).moveDown(0.8);
  const facts: [string, string][] = [
    ["Kunde", [r.order.partner, r.order.customerNumber && `Kundennummer ${r.order.customerNumber}`].filter(Boolean).join(", ")], ["Einsatzort", [r.order.site, r.order.address].filter(Boolean).join(", ")],
    ["Ansprechpartner", r.order.contact], ["Auftrag", `${r.order.number} · ${TYPES[r.order.type] ?? r.order.type}`], ["Ticket", r.order.ticket ?? ""], ["Fertiggestellt", r.order.completedAt ? instant(r.order.completedAt) : ""],
  ];
  for (const [label, value] of facts.filter(([, v]) => v)) {
    const y = doc.y;
    doc.font("bold").fontSize(9).text(label, 56, y, { width: 100 });
    const left = doc.y;
    doc.font("regular").text(value, 160, y, { width: width - 104 });
    doc.y = Math.max(left, doc.y) + 2;
  }
  doc.x = 56;
  heading(r.order.title);
  if (r.order.description) paragraph(r.order.description);
  heading("Ausgeführte Arbeiten");
  paragraph(r.order.workSummary || "Noch nicht dokumentiert.");
  if (r.assets.length) { heading("Geräte"); table([{ title: "Nummer", width: 0.2 }, { title: "Bezeichnung", width: 0.5 }, { title: "Seriennummer", width: 0.3 }], r.assets.map((a) => [a.number, a.name, a.serial])); }
  if (r.items.length) { heading("Aufgaben und Prüfpunkte"); table([{ title: "Punkt", width: 0.5 }, { title: "Ergebnis", width: 0.35 }, { title: "Stand", width: 0.15 }], r.items.map((i) => [i.title, i.result, STATES[i.state] ?? i.state])); }
  heading("Erfasste Zeiten");
  if (r.times.length) {
    const sum = (key: "work" | "travel") => r.times.reduce((n, t) => n + t[key], 0);
    table([{ title: "Tag", width: 0.13 }, { title: "Person", width: 0.19 }, { title: "Leistung", width: 0.4 }, { title: "Arbeit", width: 0.14, align: "right" }, { title: "Anfahrt", width: 0.14, align: "right" }],
      [...r.times.map((t) => [date(t.day), t.person, [t.activity, t.description].filter(Boolean).join(": "), duration(t.work), duration(t.travel)]), ["", "", "Summe", duration(sum("work")), duration(sum("travel"))]]);
  } else paragraph("Keine Zeiten erfasst.");
  if (r.positions.length) {
    heading("Fahrten, Auslagen, Fremdleistungen und Material");
    table([{ title: "Tag", width: 0.13 }, { title: "Art", width: 0.17 }, { title: "Beschreibung", width: 0.5 }, { title: "Menge", width: 0.2, align: "right" }], r.positions.map((p) => [date(p.day), KINDS[p.kind] ?? p.kind, p.description, `${amount(p.quantity)} ${p.unit}`]));
  }
  room(50);
  doc.moveDown(1.2).font("regular").fontSize(7.5).fillColor("#475569").text(
    r.version
      ? "Dieser Nachweis dokumentiert die erbrachte Leistung und ist keine Rechnung. Die Bestätigung durch den Kunden wird mit Name, Zeitpunkt und Belegversion getrennt festgehalten; sie ist keine qualifizierte elektronische Signatur."
      : "Entwurf. Nicht festgeschrieben und nicht zur Bestätigung bestimmt.", 56, doc.y, { width });

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // Fußzeile unterhalb des Satzspiegels ohne neuen Seitenumbruch
    doc.font("regular").fontSize(7.5).fillColor("#475569").text(
      [number, r.version && `Version ${r.version}`, `erstellt ${instant(r.createdAt)}${r.createdBy ? ` von ${r.createdBy}` : ""}`, `Seite ${i + 1} von ${count}`].filter(Boolean).join(" · "), 56, doc.page.height - 44, { width, align: "center" });
  }
  doc.end();
  return done;
}
