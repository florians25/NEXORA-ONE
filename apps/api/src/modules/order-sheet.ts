import { createForm, germanDate, INK } from "./form.ts";
import type { PaperTenant } from "./letterhead.ts";

export interface OrderSheet {
  number: string; type: string; title: string; description: string; internalNote: string; priority: number; dueOn: string | null; plannedMinutes: number; lead: string; partner: string; customerNumber: string | null; ticket: string | null;
  site: string; street: string; city: string; accessNote: string; contact: string; phone: string; customerOrderNo: string; customerUser: string; customerCostCenter: string;
  appointments: { start: Date; end: Date; people: string }[]; assets: { number: string; name: string; serial: string }[]; items: { title: string; state: string }[]; material: { number: string; name: string; quantity: string; unit: string; place: string }[];
  tenant: PaperTenant; printedBy: string;
}
const TYPES: Record<string, string> = { remote: "Fernwartung", onsite: "Vor Ort", installation: "Installation", maintenance: "Wartung", project: "Projekteinsatz" };
const PRIORITY = ["", "1 Kritisch", "2 Hoch", "3 Mittel", "4 Niedrig"];

/** Arbeitsauftrag zum Mitnehmen: alles für den Einsatz, darunter Platz für Zeiten, Arbeiten und Unterschrift. Für den eigenen Gebrauch, nicht für Kunden. */
export function renderOrderSheet(o: OrderSheet): Promise<Buffer> {
  const zone = o.tenant.timeZone, now = new Date();
  const span = (a: { start: Date; end: Date }) => `${new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: zone }).format(a.start)} bis ${new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: zone }).format(a.end)} Uhr`;
  const form = createForm({ title: "Arbeitsauftrag", number: o.number, issuer: o.tenant.issuer, style: o.tenant.style, created: now });
  form.letterhead({
    recipient: [o.partner, o.contact, o.site === o.partner ? "" : o.site, o.street, o.city].filter(Boolean).join("\n"), subject: o.title,
    facts: [["Art", TYPES[o.type] ?? o.type], ["Priorität", PRIORITY[o.priority] ?? ""], ["Fällig am", germanDate(o.dueOn)], ["Zuständig", o.lead], ["Kunden-Nummer", o.customerNumber ?? ""], ["Ticket", o.ticket ?? ""]].filter(([, v]) => v) as [string, string][],
  });
  form.pairs(([
    ["Telefon", o.phone], ["Dauer geplant", `${o.plannedMinutes} Minuten`], ["Bestellung Kunde", o.customerOrderNo], ["Anwender", o.customerUser], ["Kostenstelle", o.customerCostCenter],
  ] as [string, string][]).filter(([, v]) => v));
  const wide = ([["Zugang", o.accessNote], ["Aufgabe", o.description], ["Interner Hinweis", o.internalNote], ["Termin", o.appointments.map((a) => `${span(a)}${a.people ? ` · ${a.people}` : ""}`).join("\n")]] as [string, string][]).filter(([, v]) => v);
  if (wide.length) { form.gap(6); form.fields(wide); }
  if (o.assets.length) { form.section("Geräte"); form.table([{ title: "Nummer", width: 0.2 }, { title: "Bezeichnung", width: 0.5, stack: true }, { title: "Seriennummer", width: 0.3 }], o.assets.map((a) => ({ cells: [a.number, a.name, a.serial] }))); }
  if (o.items.length) { form.section("Aufgaben"); form.choices(o.items.map((i) => [i.title, [["erledigt", i.state === "done"], ["entfällt", i.state === "not_applicable"]]])); }
  if (o.material.length) {
    form.section("Material");
    form.table([{ title: "Artikel", width: 0.14 }, { title: "Lagerplatz", width: 0.2 }, { title: "Bezeichnung", width: 0.5, stack: true }, { title: "Menge", width: 0.16, align: "right" }], o.material.map((m) => ({ cells: [m.number, m.place, m.name, `${m.quantity.replace(".", ",").replace(/,?0+$/, "")} ${m.unit}`] })));
  }
  form.section("Arbeitszeit");
  // Leere Zeilen zum Ausfüllen, bei mehreren Spalten mit Trennstrichen
  const blank = (rows: number, widths: number[]) => {
    const { doc, left, width } = form, height = 21;
    doc.y -= 5.5;
    for (let i = 0; i < rows; i++) {
      form.room(height);
      const y = doc.y;
      doc.lineWidth(0.35).strokeColor(INK).moveTo(left, y + height).lineTo(left + width, y + height).stroke();
      widths.slice(0, -1).reduce((x, w) => { doc.moveTo(x + w * width, y + 4).lineTo(x + w * width, y + height).stroke(); return x + w * width; }, left);
      doc.y = y + height;
    }
    form.gap(8);
  };
  form.table([{ title: "Datum", width: 0.16 }, { title: "Name", width: 0.28 }, { title: "Anfahrt", width: 0.16 }, { title: "Beginn", width: 0.13 }, { title: "Ende", width: 0.13 }, { title: "Pause", width: 0.14 }], []);
  blank(3, [0.16, 0.28, 0.16, 0.13, 0.13, 0.14]);
  form.section("Ausgeführte Arbeiten und zusätzliches Material");
  form.table([{ title: "Beschreibung", width: 0.8 }, { title: "Menge", width: 0.2, align: "right" }], []);
  blank(4, [0.8, 0.2]);
  form.signatures("", ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift Kunde"]);
  return form.finish(null, `Arbeitsauftrag für den Einsatz, gedruckt am ${new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(now)}${o.printedBy ? ` von ${o.printedBy}` : ""}`);
}
