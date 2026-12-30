import { startOfDay } from "@nexora/domain";
import { ticketPriority } from "../itsm/routing.ts";
import { nextNumber } from "../fields.ts";
import { partnerFinder, type Takeover } from "./read.ts";

const TYPE = { incident: ["Störung", "Incident"], request: ["Anfrage", "Service-Anfrage", "Serviceanfrage", "Request"], material: ["Materialanforderung", "Material", "Material request"] } as const;
const PRIORITY = { "1": ["Kritisch", "Sehr hoch", "Dringend", "P1", "Critical"], "2": ["Hoch", "P2", "High"], "3": ["Mittel", "Normal", "P3", "Medium"], "4": ["Niedrig", "Gering", "P4", "Low"] } as const;
/** Nur offene Zustände; Erledigtes bleibt im Altsystem */
const STATUS = { new: ["Neu", "Offen", "New", "Open"], in_progress: ["In Bearbeitung", "Aktiv", "In progress"], waiting_customer: ["Wartet auf Kunde", "Wartet", "Rückfrage", "Waiting for customer"], waiting_supplier: ["Wartet auf Lieferant", "Waiting for supplier"], waiting_appointment: ["Wartet auf Termin", "Geplant", "Waiting for appointment"] } as const;

/** Offene Tickets. Zusagefristen beginnen hier nicht: Das ursprüngliche Datum bleibt, eine Uhr würde sofort Alarm schlagen. */
export const tickets: Takeover = {
  kind: "tickets", permission: "ticket.write",
  columns: [
    ["Ticketnummer", "Number", "Ticket", "Ticket number"], ["Kunde", "Partner", "Customer", "Kundennummer"], ["Titel", "Title", "Betreff", "Title"], ["Beschreibung", "Description", "Description"], ["Art", "Type", "Type"],
    ["Priorität", "Priority", "Priority"], ["Status", "Status", "Status"], ["Erstellt am", "Date", "Datum", "Eröffnet am", "Created on"], ["Zuständig", "Assignee", "Bearbeiter", "Assignee"], ["Bisheriger Verlauf", "History", "Verlauf", "Notizen", "History"],
  ],
  example: { Number: "T-20817", Partner: "Beispiel GmbH", Title: "Drucker im Lager druckt nicht", Description: "Fehler 5B00 seit Montag", Type: "Störung", Priority: "Normal", Status: "In Bearbeitung", Date: "14.04.2026", Assignee: "", History: "15.04. Resttintenbehälter bestellt" },
  async start({ c, p, today, runId, fileName }) {
    const find = await partnerFinder(c), agents = (await c.query("SELECT a.id, lower(a.display_name) AS name, lower(u.email) AS email FROM agent a JOIN app_user u ON u.id = a.id WHERE a.active")).rows as { id: string; name: string; email: string }[];
    // Auswirkung und Dringlichkeit, die nach der Matrix des Betriebs diese Priorität ergeben
    const levels = new Map<number, [number, number]>();
    for (const [impact, urgency] of [[3, 3], [2, 2], [1, 1], [2, 3], [3, 2], [1, 2], [2, 1], [1, 3], [3, 1]] as [number, number][]) { const n = await ticketPriority(c, impact, urgency); if (!levels.has(n)) levels.set(n, [impact, urgency]); }
    const usual = await ticketPriority(c, 3, 3);
    return async ([row]) => {
      const x = row!, partner = find(x), number = x.required("Number", 50), title = x.required("Title"), description = x.text("Description", 5000), type = x.word("Type", TYPE) ?? "incident", wanted = x.word("Priority", PRIORITY), date = x.date("Date", true), history = x.text("History", 5000);
      const [status, reason = null] = (x.word("Status", STATUS) ?? "new").split(/_(?=customer|supplier|appointment)/) as [string, string?];
      x.number = number; x.name = title;
      const who = x.text("Assignee").toLowerCase(), found = who ? agents.filter((a) => a.name === who || a.email === who) : [];
      if (who && found.length !== 1) x.problem("Assignee", "IMPORT_PERSON_UNKNOWN");
      if (date && date > today) x.problem("Date", "INVALID_VALUE");
      if (partner && !partner.customer) x.problem("Partner", "NOT_A_CUSTOMER");
      if (x.messages.length || !partner || !date) return;
      if ((await c.query("SELECT 1 FROM task k WHERE k.partner_id = $1 AND lower(k.previous_number) = lower($2) AND k.import_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM import_withdrawal w WHERE w.run_id = k.import_id)", [partner.id, number])).rowCount) { x.problem("Number", "IMPORT_TICKET_KNOWN"); return; }
      const priority = wanted ? Number(wanted) : usual, [impact, urgency] = levels.get(priority) ?? [3, 3];
      const id = (await c.query(
        `INSERT INTO task (tenant_id, number, type, partner_id, title, description, status, wait_reason, impact, urgency, priority, assignee_id, previous_number, import_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,least($15::timestamptz, now())) RETURNING id`,
        [p.tenantId, await nextNumber(c, type), type, partner.id, title, description || title, status, reason, impact, urgency, priority, found[0]?.id ?? null, number, runId, new Date(startOfDay(date, "Europe/Berlin") + 12 * 3_600_000)])).rows[0].id as string;
      if (type !== "material") await c.query(`INSERT INTO ${type === "incident" ? "incident" : "service_request"} (id, tenant_id, partner_id) VALUES ($1,$2,$3)`, [id, p.tenantId, partner.id]);
      await c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal',$4)", [p.tenantId, partner.id, id, `Übernommen aus dem bisherigen System, Ticket ${number} (${fileName}).${history ? `\n\nBisheriger Verlauf:\n${history}` : ""}`]);
      x.ref = { partnerId: partner.id, taskId: id };
    };
  },
  async totals({ c, runId }) {
    const r = (await c.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE priority <= 2)::int AS urgent FROM task WHERE import_id = $1", [runId])).rows[0];
    return { tickets: r.n, urgent: r.urgent };
  },
};
