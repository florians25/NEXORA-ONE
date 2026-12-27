import { createForm, germanDate, MUTED, type Column } from "./form.ts";
import type { PaperTenant } from "./letterhead.ts";
import type { ReportPhoto } from "./order-photos.ts";

export interface ReportContent {
  /** null = Entwurf */
  version: number | null;
  createdAt: Date;
  createdBy: string;
  tenant: PaperTenant;
  order: {
    number: string; type: string; title: string; description: string; workSummary: string; partner: string; customerNumber: string | null; ticket: string | null;
    site: string | null; address: string; contact: string; completedAt: Date | null;
  };
  assets: { number: string; name: string; serial: string }[];
  items: { title: string; state: string; result: string }[];
  times: { day: string; person: string; activity: string; description: string; work: number; travel: number }[];
  photos: ReportPhoto[];
  positions: { kind: string; description: string; quantity: string; unit: string; day: string }[];
}

const TYPES: Record<string, string> = { remote: "Fernwartung", onsite: "Vor-Ort-Einsatz", installation: "Installation", maintenance: "Wartung", project: "Projekt" };
const KINDS: Record<string, string> = { mileage: "Fahrt", expense: "Auslage", external: "Fremdleistung", material: "Material" };
const STATES: Record<string, string> = { open: "offen", done: "erledigt", not_applicable: "entfällt" };
/** Volle Minuten; Sekunden der Rohzeit bleiben in der Anwendung einsehbar. */
const duration = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  return m || !seconds ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")} h` : "< 1 min";
};
const amount = (value: string) => value.replace(/\.?0+$/, "").replace(".", ",");

/** Erzeugt den Leistungsnachweis. */
export function renderReport(r: ReportContent): Promise<Buffer> {
  const instant = (d: Date) => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: r.tenant.timeZone }).format(d), right = "right" as const;
  const form = createForm({ title: r.version ? "Leistungsnachweis" : "Leistungsnachweis – Entwurf", number: r.version ? `${r.order.number}-LN${r.version}` : r.order.number, issuer: r.tenant.issuer, style: r.tenant.style, created: r.createdAt });
  form.letterhead({
    recipient: [r.order.partner, r.order.contact, r.order.site, ...r.order.address.split(", ")].filter(Boolean).join("\n"), subject: r.order.title,
    facts: [["Auftragsnummer", r.order.number], ["Fertiggestellt", r.order.completedAt ? instant(r.order.completedAt) : ""], ["Ticket", r.order.ticket ?? ""], ["Einsatzart", TYPES[r.order.type] ?? r.order.type], ["Kunden-Nummer", r.order.customerNumber ?? ""]],
    codes: [["Auftrags Nr:", r.version ? r.order.number : ""]],
  });
  if (r.order.description) form.paragraph(r.order.description);
  form.section("Ausgeführte Arbeiten");
  form.paragraph(r.order.workSummary || "Noch nicht dokumentiert.");
  const list = (heading: string, columns: Column[], rows: string[][]) => { if (rows.length) { form.section(heading); form.table(columns, rows.map((cells) => ({ cells }))); } };
  list("Geräte", [{ title: "Nummer", width: 0.2 }, { title: "Bezeichnung", width: 0.5 }, { title: "Seriennummer", width: 0.3 }], r.assets.map((a) => [a.number, a.name, a.serial]));
  list("Aufgaben und Prüfpunkte", [{ title: "Punkt", width: 0.5 }, { title: "Ergebnis", width: 0.35 }, { title: "Stand", width: 0.15 }], r.items.map((i) => [i.title, i.result, STATES[i.state] ?? i.state]));
  if (r.times.length) {
    const sum = (key: "work" | "travel") => duration(r.times.reduce((n, t) => n + t[key], 0));
    form.section("Erfasste Zeiten");
    form.table([{ title: "Tag", width: 0.13 }, { title: "Person", width: 0.2 }, { title: "Leistung", width: 0.41 }, { title: "Arbeit", width: 0.13, align: right }, { title: "Anfahrt", width: 0.13, align: right }],
      [...r.times.map((t) => ({ cells: [germanDate(t.day), t.person, t.activity, duration(t.work), duration(t.travel)], sub: t.description })), { cells: ["", "", "Summe", sum("work"), sum("travel")], bold: true }]);
  } else { form.section("Erfasste Zeiten"); form.paragraph("Keine Zeiten erfasst."); }
  list("Fahrten, Auslagen, Fremdleistungen und Material", [{ title: "Tag", width: 0.13 }, { title: "Art", width: 0.17 }, { title: "Beschreibung", width: 0.5 }, { title: "Menge", width: 0.2, align: right }], r.positions.map((p) => [germanDate(p.day), KINDS[p.kind] ?? p.kind, p.description, `${amount(p.quantity)} ${p.unit}`]));
  if (r.photos.length) {
    form.room(240);
    form.section("Fotos");
    // Gibt es nur eine Seite, füllt sie beide Spalten
    const [before, after] = (["before", "after"] as const).map((phase) => r.photos.filter((p) => p.phase === phase)) as [ReportPhoto[], ReportPhoto[]];
    if (before.length && after.length) form.pictures([{ title: "Vorher", items: before }, { title: "Nachher", items: after }]);
    else { const all = [...before, ...after], title = before.length ? "Vorher" : "Nachher"; form.pictures([{ title, items: all.filter((_, i) => i % 2 === 0) }, { title: "", items: all.filter((_, i) => i % 2 === 1) }]); }
  }
  form.room(50);
  form.gap(14);
  form.paragraph(r.version
    ? "Dieser Nachweis dokumentiert die erbrachte Leistung und ist keine Rechnung. Die Bestätigung durch den Kunden wird mit Name, Zeitpunkt und Belegversion getrennt festgehalten; sie ist keine qualifizierte elektronische Signatur."
    : "Entwurf. Nicht festgeschrieben und nicht zur Bestätigung bestimmt.", { size: 7.5, color: MUTED });
  return form.finish(r.version ? null : "ENTWURF – nicht festgeschrieben", `${r.version ? `Version ${r.version}, erstellt` : "Erstellt"} am ${instant(r.createdAt)}${r.createdBy ? ` von ${r.createdBy}` : ""}`);
}
