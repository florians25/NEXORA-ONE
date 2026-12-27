import { addDays, localDay, startOfDay } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";

/** Erfundene Aufträge, Termine und Zeiten für den Demo-Mandanten. */
export async function seedOrders(db: Database, p: Principal, technicianId: string, partnerIds: string[], ticketId: string, create: (p: Principal, body: object, url: string) => Promise<string>) {
  const [bakery, office] = partnerIds as [string, string];
  const tz = "Europe/Berlin";
  const today = localDay(Date.now(), tz);
  const at = (day: string, hours: number) => new Date(startOfDay(day, tz) + hours * 3_600_000);
  const network = await create(p, { Name: "Netzwerktechnik" }, "Qualifications");
  await create(p, { Name: "Kassensysteme" }, "Qualifications");
  await create(p, { UserID: technicianId, QualificationID: network }, "UserQualifications");
  const checklist = await create(p, { Name: "Serverwartung", Items: "!Datensicherung geprüft\n!Updates eingespielt\nSpeicherplatz kontrolliert\nEreignisprotokoll gesichtet" }, "ChecklistTemplates");
  const plan = await create(p, { PartnerID: bakery, Title: "Quartalswartung Server", Description: "Regelmäßige Wartung des Warenwirtschaftsservers.", ChecklistTemplateID: checklist, IntervalUnit: "month", IntervalCount: 3, FirstDue: addDays(today, 10), PlannedMinutes: 120 }, "MaintenancePlans");
  await db.asPrincipal(p, (c) => c.query("INSERT INTO maintenance_plan_qualification (tenant_id, plan_id, qualification_id) VALUES ($1,$2,$3)", [p.tenantId, plan, network]));
  const printer = await create(p, { PartnerID: bakery, TicketID: ticketId, Type: "onsite", Title: "Bondrucker in der Filiale prüfen", Description: "Drucker, Kabel und Treiber prüfen, bei Bedarf tauschen.", Priority: 2, PlannedMinutes: 120, LeadID: technicianId }, "ServiceOrders");
  for (const [Title, Required] of [["Fehlerbild vor Ort nachstellen", true], ["Testbon drucken", true], ["Kabelweg kontrollieren", false]] as const) await create(p, { OrderID: printer, Title, Required }, "ServiceOrderItems");
  const wifi = await create(p, { PartnerID: office, Type: "installation", Title: "WLAN im Besprechungsraum erweitern", Description: "Zusätzlichen Access Point montieren und einbinden.", PlannedMinutes: 180, DueOn: addDays(today, 14) }, "ServiceOrders");
  await create(p, { OrderID: wifi, QualificationID: network }, "ServiceOrderQualifications");
  await db.asPrincipal(p, async (c) => {
    const { rows } = await c.query(
      "INSERT INTO appointment (tenant_id, partner_id, order_id, starts_at, ends_at, note, override_reason) VALUES ($1,$2,$3,$4,$5,'Bitte Zugang zum Kassenbereich ermöglichen.','Demodaten') RETURNING id",
      [p.tenantId, bakery, printer, at(today, 9), at(today, 11)]);
    await c.query("INSERT INTO appointment_technician (tenant_id, partner_id, appointment_id, user_id) VALUES ($1,$2,$3,$4)", [p.tenantId, bakery, rows[0].id, technicianId]);
    await c.query("UPDATE service_order SET status = 'scheduled' WHERE id = $1", [printer]);
  });
}
