import { createForm, MUTED } from "../form.ts";
import type { PaperTenant } from "../letterhead.ts";

export interface TicketPaper {
  number: string; title: string; type: string; status: string; waitReason: string | null; priority: number; description: string; resolution: string; createdAt: Date; createdBy: string; resolvedAt: Date | null;
  partner: string; customerNumber: string | null; contact: string; site: string; street: string; city: string;
  messages: { at: Date; name: string; customer: boolean; visibility: string; body: string }[]; devices: { number: string; name: string; serial: string }[];
  /** Mit internen Notizen; dann trägt jede Seite einen Hinweis */
  internal: boolean; printedBy: string; tenant: PaperTenant;
}
const TYPES: Record<string, string> = { incident: "Störung", request: "Serviceanfrage", material: "Materialanforderung" };
const STATUS: Record<string, string> = { new: "Neu", approval: "Zur Genehmigung", in_progress: "In Arbeit", waiting: "Wartet", resolved: "Gelöst", closed: "Abgeschlossen", rejected: "Abgelehnt", cancelled: "Storniert" };

/** Ein Ticket zum Weitergeben: Meldung, Verlauf und Lösung. */
export function renderTicket(t: TicketPaper): Promise<Buffer> {
  const at = (d: Date) => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: t.tenant.timeZone }).format(d), now = new Date();
  const form = createForm({ title: t.internal ? "Ticketbericht – intern" : "Ticketbericht", number: t.number, issuer: t.tenant.issuer, style: t.tenant.style, created: now });
  form.letterhead({
    recipient: [t.partner, t.contact, t.site === t.partner ? "" : t.site, t.street, t.city].filter(Boolean).join("\n"), subject: t.title,
    facts: [["Gemeldet am", at(t.createdAt)], ["Art", TYPES[t.type] ?? t.type], ["Status", STATUS[t.status] ?? t.status], ...(t.resolvedAt ? [["Gelöst am", at(t.resolvedAt)] as [string, string]] : []), ["Kunden-Nummer", t.customerNumber ?? ""]],
  });
  form.section("Meldung");
  form.paragraph(t.description || "Keine Beschreibung.");
  if (t.createdBy) form.paragraph(`Gemeldet von ${t.createdBy}`, { size: 8, color: MUTED });
  if (t.devices.length) { form.section("Geräte"); form.table([{ title: "Nummer", width: 0.2 }, { title: "Bezeichnung", width: 0.5 }, { title: "Seriennummer", width: 0.3 }], t.devices.map((d) => ({ cells: [d.number, d.name, d.serial] }))); }
  if (t.resolution) { form.section("Lösung"); form.paragraph(t.resolution); }
  if (t.messages.length) {
    form.section("Verlauf");
    for (const m of t.messages) {
      form.room(34);
      form.paragraph(`${at(m.at)} · ${m.name} (${m.visibility === "internal" ? "interne Notiz" : m.customer ? "Kunde" : "Service"})`, { bold: true, size: 8 });
      form.paragraph(m.body);
      form.gap(4);
    }
  }
  return form.finish(null, `${t.internal ? "Enthält interne Notizen, nicht an Kunden weitergeben. " : ""}Erstellt am ${at(now)}${t.printedBy ? ` von ${t.printedBy}` : ""}`);
}
