import { createForm, germanDate } from "../form.ts";
import type { PaperTenant } from "../letterhead.ts";

/** Inhalt des Statusberichts. Kosten, Sätze und interne Notizen haben hier keinen Platz, er darf an den Kunden gehen. */
export interface ProjectReport {
  number: number; createdAt: Date; createdBy: string; health: string; healthReason: string; summary: string; progress: number;
  tenant: PaperTenant;
  project: { number: string; title: string; partner: string; lead: string; status: string; start: string; due: string | null; plannedEnd: string | null };
  phases: { name: string; progress: number; start: string | null; end: string | null; status: string }[];
  milestones: { name: string; date: string | null; status: string; acceptance: string }[];
  next: { name: string; assignee: string; end: string | null }[];
  risks: { title: string; level: string; measure: string }[];
  issues: { title: string; owner: string; due: string | null }[];
}
const HEALTH: Record<string, [string, string]> = { green: ["Im Plan", "#15803d"], yellow: ["Beobachten", "#a16207"], red: ["Kritisch", "#b91c1c"] };
const STATUS: Record<string, string> = { open: "offen", in_progress: "in Arbeit", blocked: "blockiert", done: "erreicht", cancelled: "entfallen" };
const PROJECT: Record<string, string> = { draft: "Entwurf", active: "läuft", on_hold: "pausiert", completed: "abgeschlossen", cancelled: "abgebrochen" };
const RESULT: Record<string, string> = { accepted: "abgenommen", accepted_with_defects: "mit Mängeln abgenommen", rejected: "abgelehnt", "": "–" };
const LEVEL: Record<string, string> = { low: "gering", medium: "mittel", high: "hoch" };
const date = (day: string | null) => germanDate(day) || "–";

/** Statusbericht. Die Ampel steht immer auch als Text. */
export function renderProjectReport(r: ProjectReport): Promise<Buffer> {
  const form = createForm({ title: "Statusbericht", number: `${r.project.number}-${r.number}`, issuer: r.tenant.issuer, style: r.tenant.style, created: r.createdAt }), { doc, width, left } = form;
  form.reportHead([["Projekt", r.project.number], ["Kunde", r.project.partner], ["Projektleitung", r.project.lead], ["Stand", PROJECT[r.project.status]!], ["Beginn", date(r.project.start)], ["Zugesagtes Ende", date(r.project.due)], ["Errechnetes Ende", date(r.project.plannedEnd)], ["Fortschritt", `${r.progress} %`]], r.project.title);
  const [label, color] = HEALTH[r.health]!, top = doc.y;
  doc.circle(left + 6, top + 6, 5).fillColor(color).fill();
  form.paragraph(`      ${label}${r.healthReason ? `: ${r.healthReason}` : ""}`, { bold: true });
  const y = doc.y + 6;
  doc.rect(left, y, width, 6).fillColor("#e2e8f0").fill();
  if (r.progress) doc.rect(left, y, (width * r.progress) / 100, 6).fillColor(r.tenant.style.accent).fill();
  doc.y = y + 8;
  const table = (heading: string, columns: [title: string, share: number][], rows: string[][], empty: string) => {
    form.section(heading);
    if (rows.length) form.table(columns.map(([title, share]) => ({ title, width: share })), rows.map((cells) => ({ cells }))); else form.paragraph(empty);
  };
  form.section("Zusammenfassung");
  form.paragraph(r.summary);
  table("Phasen", [["Phase", 0.46], ["Fortschritt", 0.16], ["Beginn", 0.19], ["Ende", 0.19]], r.phases.map((x) => [x.name, `${x.progress} %`, date(x.start), date(x.end)]), "Keine Phasen angelegt.");
  table("Meilensteine", [["Meilenstein", 0.44], ["Termin", 0.16], ["Stand", 0.16], ["Abnahme", 0.24]], r.milestones.map((x) => [x.name, date(x.date), STATUS[x.status] ?? x.status, RESULT[x.acceptance] ?? "–"]), "Keine Meilensteine angelegt.");
  table("Nächste Schritte", [["Aufgabe", 0.56], ["Zuständig", 0.25], ["Bis", 0.19]], r.next.map((x) => [x.name, x.assignee, date(x.end)]), "Keine offenen Aufgaben.");
  if (r.risks.length) table("Risiken", [["Risiko", 0.42], ["Stufe", 0.12], ["Maßnahme", 0.46]], r.risks.map((x) => [x.title, LEVEL[x.level]!, x.measure || "–"]), "");
  if (r.issues.length) table("Offene Punkte", [["Punkt", 0.56], ["Zuständig", 0.25], ["Bis", 0.19]], r.issues.map((x) => [x.title, x.owner, date(x.due)]), "");
  return form.finish(null, `Erstellt am ${new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: r.tenant.timeZone }).format(r.createdAt)} von ${r.createdBy}`);
}
