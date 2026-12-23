import { createRequire } from "node:module";
import PDFDocument from "pdfkit";

/** Inhalt des Statusberichts. Kosten, Sätze und interne Notizen haben hier keinen Platz, er darf an den Kunden gehen. */
export interface ProjectReport {
  number: number; createdAt: Date; createdBy: string; health: string; healthReason: string; summary: string; progress: number;
  tenant: { name: string; address: string; phone: string; email: string; timeZone: string };
  project: { number: string; title: string; partner: string; lead: string; status: string; start: string; due: string | null; plannedEnd: string | null };
  phases: { name: string; progress: number; start: string | null; end: string | null; status: string }[];
  milestones: { name: string; date: string | null; status: string; acceptance: string }[];
  next: { name: string; assignee: string; end: string | null }[];
  risks: { title: string; level: string; measure: string }[];
  issues: { title: string; owner: string; due: string | null }[];
}
const require = createRequire(import.meta.url);
const FONT = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"), BOLD = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const LEFT = 56, BOTTOM = 70, INK = "#111827", MUTED = "#475569", RULE = "#cbd5e1";
const HEALTH: Record<string, [string, string]> = { green: ["Im Plan", "#15803d"], yellow: ["Beobachten", "#a16207"], red: ["Kritisch", "#b91c1c"] };
const STATUS: Record<string, string> = { open: "offen", in_progress: "in Arbeit", blocked: "blockiert", done: "erreicht", cancelled: "entfallen" };
const PROJECT: Record<string, string> = { draft: "Entwurf", active: "läuft", on_hold: "pausiert", completed: "abgeschlossen", cancelled: "abgebrochen" };
const RESULT: Record<string, string> = { accepted: "abgenommen", accepted_with_defects: "mit Mängeln abgenommen", rejected: "abgelehnt", "": "–" };
const LEVEL: Record<string, string> = { low: "gering", medium: "mittel", high: "hoch" };
const date = (day: string | null) => (day ? day.split("-").reverse().join(".") : "–");

/** Statusbericht (A4, eingebettete Schrift, Titel und Sprache gesetzt). Die Ampel steht immer auch als Text. */
export function renderProjectReport(r: ProjectReport): Promise<Buffer> {
  const heading = `Statusbericht ${r.number}`;
  const doc = new PDFDocument({ size: "A4", margins: { top: 56, bottom: BOTTOM, left: LEFT, right: LEFT }, bufferPages: true, lang: "de-DE", displayTitle: true, info: { Title: `${heading} ${r.project.number}`, Author: r.tenant.name, CreationDate: r.createdAt } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.registerFont("regular", FONT).registerFont("bold", BOLD);
  const width = doc.page.width - 2 * LEFT, right = LEFT + width, floor = doc.page.height - BOTTOM;
  const room = (height: number) => { if (doc.y + height > floor) doc.addPage(); };
  const section = (text: string) => { room(64); doc.moveDown(1).font("bold").fontSize(11).fillColor(INK).text(text, LEFT, doc.y, { width }).moveDown(0.3); };
  const table = (columns: [title: string, share: number][], rows: string[][], empty: string) => {
    if (!rows.length) { doc.font("regular").fontSize(9).fillColor(MUTED).text(empty, LEFT, doc.y, { width }); return; }
    const line = (cells: string[], font: string) => {
      doc.font(font).fontSize(8);
      const height = Math.min(400, Math.max(...cells.map((cell, i) => doc.heightOfString(cell || " ", { width: columns[i]![1] * width - 8 }))) + 7);
      room(height);
      const y = doc.y;
      let x = LEFT;
      cells.forEach((cell, i) => { doc.fillColor(INK).text(cell, x, y + 3, { width: columns[i]![1] * width - 8, height: height - 3, ellipsis: true }); x += columns[i]![1] * width; });
      doc.y = y + height;
      doc.moveTo(LEFT, doc.y).lineTo(right, doc.y).lineWidth(font === "bold" ? 0.9 : 0.4).strokeColor(font === "bold" ? INK : RULE).stroke();
    };
    line(columns.map(([title]) => title), "bold");
    rows.forEach((row) => line(row, "regular"));
  };

  doc.font("bold").fontSize(12).fillColor(INK).text(r.tenant.name, LEFT, 56).font("regular").fontSize(8).fillColor(MUTED).text([r.tenant.address, r.tenant.phone, r.tenant.email].filter(Boolean).join(" · "));
  doc.moveTo(LEFT, doc.y + 8).lineTo(right, doc.y + 8).lineWidth(1.2).strokeColor(INK).stroke();
  doc.y += 26;
  doc.font("bold").fontSize(17).fillColor(INK).text(heading, LEFT, doc.y, { width }).fontSize(11).text(`${r.project.number} · ${r.project.title}`, { width }).moveDown(0.8);
  const [label, color] = HEALTH[r.health]!, top = doc.y;
  doc.circle(LEFT + 6, top + 6, 5).fillColor(color).fill();
  doc.font("bold").fontSize(10).fillColor(INK).text(label, LEFT + 18, top, { width: width - 18 });
  if (r.healthReason) doc.font("regular").fontSize(9).text(r.healthReason, LEFT + 18, doc.y + 1, { width: width - 18 });
  doc.y += 8;
  const facts: [string, string][] = [["Kunde", r.project.partner], ["Projektleitung", r.project.lead], ["Stand", PROJECT[r.project.status]!], ["Fortschritt", `${r.progress} %`], ["Beginn", date(r.project.start)], ["Zugesagtes Ende", date(r.project.due)], ["Errechnetes Ende", date(r.project.plannedEnd)]];
  for (const [name, value] of facts.filter(([, v]) => v)) {
    const y = doc.y;
    doc.font("regular").fontSize(8.5).fillColor(MUTED).text(name, LEFT, y, { width: 110 }).fillColor(INK).text(value, LEFT + 116, y, { width: width - 116 });
    doc.y = Math.max(doc.y, y + 13);
  }
  const barY = doc.y + 6;
  doc.rect(LEFT, barY, width, 6).fillColor("#e2e8f0").fill();
  if (r.progress) doc.rect(LEFT, barY, (width * r.progress) / 100, 6).fillColor("#1d4ed8").fill();
  doc.y = barY + 10;
  section("Zusammenfassung");
  doc.font("regular").fontSize(9).fillColor(INK).text(r.summary, LEFT, doc.y, { width, lineGap: 1.5 });
  section("Phasen");
  table([["Phase", 0.46], ["Fortschritt", 0.16], ["Beginn", 0.19], ["Ende", 0.19]], r.phases.map((x) => [x.name, `${x.progress} %`, date(x.start), date(x.end)]), "Keine Phasen angelegt.");
  section("Meilensteine");
  table([["Meilenstein", 0.44], ["Termin", 0.16], ["Stand", 0.16], ["Abnahme", 0.24]], r.milestones.map((x) => [x.name, date(x.date), STATUS[x.status] ?? x.status, RESULT[x.acceptance] ?? "–"]), "Keine Meilensteine angelegt.");
  section("Nächste Schritte");
  table([["Aufgabe", 0.56], ["Zuständig", 0.25], ["Bis", 0.19]], r.next.map((x) => [x.name, x.assignee, date(x.end)]), "Keine offenen Aufgaben.");
  if (r.risks.length) { section("Risiken"); table([["Risiko", 0.42], ["Stufe", 0.12], ["Maßnahme", 0.46]], r.risks.map((x) => [x.title, LEVEL[x.level]!, x.measure || "–"]), ""); }
  if (r.issues.length) { section("Offene Punkte"); table([["Punkt", 0.56], ["Zuständig", 0.25], ["Bis", 0.19]], r.issues.map((x) => [x.title, x.owner, date(x.due)]), ""); }

  const { count } = doc.bufferedPageRange(), created = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: r.tenant.timeZone }).format(r.createdAt);
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.moveTo(LEFT, doc.page.height - 50).lineTo(right, doc.page.height - 50).lineWidth(0.4).strokeColor(RULE).stroke();
    doc.font("regular").fontSize(7.5).fillColor(MUTED).text([r.tenant.name, r.project.number, `erstellt ${created} von ${r.createdBy}`, `Seite ${i + 1} von ${count}`].join(" · "), LEFT, doc.page.height - 42, { width, align: "center", lineBreak: false });
  }
  doc.end();
  return done;
}
