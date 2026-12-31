import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePermission, requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { idOf, idParams } from "../rest.ts";
import { releaseEntry } from "../time.ts";
import { agreedWork, laborRate, lockRepair, requireOpen, settled, touch, type RepairRow } from "./core.ts";
import { create } from "./intake.ts";

// Reparatur vor Ort: Der Termin ist ein Serviceauftrag, die Reparatur bleibt die Akte. Zeit und Teile rechnet allein sie ab.

/** Serviceauftrag für Termine beim Kunden. Ein offener wird weiterverwendet, denn er kann mehrere Termine tragen. */
export async function openVisit(odata: ODataService, c: Client, p: Principal, repairId: string): Promise<{ id: string; number: string; created: boolean }> {
  const o = await lockRepair(c, repairId, null);
  requireOpen(o);
  const known = (await c.query("SELECT id, number FROM service_order WHERE repair_id = $1 AND status NOT IN ('completed', 'closed', 'cancelled') ORDER BY created_at DESC LIMIT 1", [o.id])).rows[0];
  if (known) return { ...known, created: false };
  const siteId = o.site_id ?? (await c.query("SELECT id FROM site WHERE partner_id = $1 ORDER BY is_primary DESC, created_at LIMIT 1", [o.partner_id])).rows[0]?.id ?? null;
  const id = await create(odata, c, p, "ServiceOrders", {
    PartnerID: o.partner_id, SiteID: siteId, ContactID: o.contact_id, TicketID: o.task_id, Type: "onsite", Title: `Reparatur vor Ort: ${o.device_name}`.slice(0, 200), Description: o.symptom, InternalNote: o.diagnosis.slice(0, 5000), Priority: o.priority,
    LeadID: o.assignee_id, CustomerOrderNo: o.customer_order_no, CustomerUser: o.customer_user, CustomerCostCenter: o.customer_cost_center,
  }, "");
  const { rows } = await c.query("UPDATE service_order SET repair_id = $2 WHERE id = $1 RETURNING id, number", [id, o.id]);
  if (o.ci_id) await c.query(
    "INSERT INTO service_order_ci (tenant_id, partner_id, order_id, ci_id) SELECT $1,$2,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM service_order_ci WHERE order_id = $3 AND ci_id = $4)", [p.tenantId, o.partner_id, id, o.ci_id]);
  await linkDocuments(c, p, { type: "repair", id: o.id }, { type: "service_order", id });
  await touch(c, o.id);
  return { ...rows[0], created: true };
}

/** Übernimmt freigegebene Zeit eines Termins in die Reparatur. Liefert deren Nummer, null, wenn die Zeit für sich abgerechnet wird. */
export async function bookVisitTime(c: Client, p: Principal, e: { id: string; order_id: string; user_id: string; day: string; billable_minutes: number; description: string }): Promise<string | null> {
  const repairId = (await c.query("SELECT repair_id FROM service_order WHERE id = $1", [e.order_id])).rows[0]?.repair_id as string | null;
  if (!repairId) return null;
  const o = await lockRepair(c, repairId, null);
  if (o.status === "cancelled") return null;
  // Nach dem Abschluss steht die Reparatur fest: Pauschale, Garantie und Voranschlag decken die Zeit, sonst wird sie am Serviceauftrag berechnet
  if (settled(o)) return o.billing !== "effort" || ((await agreedWork(c, o))?.mode ?? "effort") !== "effort" ? o.number : null;
  const { rate, cost } = await laborRate(c, o, e.user_id, e.day);
  await c.query("INSERT INTO repair_labor (tenant_id, partner_id, order_id, user_id, kind, description, work_on, minutes, hourly_rate, cost_rate, time_entry_id, visit) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true) ON CONFLICT (tenant_id, time_entry_id) DO NOTHING",
    [p.tenantId, o.partner_id, o.id, e.user_id, ["registered", "received", "diagnosis"].includes(o.status) ? "diagnosis" : "repair", e.description.trim(), e.day, Math.min(e.billable_minutes, 1440), rate, cost, e.id]);
  await touch(c, o.id);
  return o.number;
}
/** Nimmt die Übernahme mit der Freigabe zurück; nach dem Abschluss der Reparatur geht das nicht mehr. */
export async function dropVisitTime(c: Client, entryId: string): Promise<void> {
  const found = (await c.query("SELECT order_id FROM repair_labor WHERE time_entry_id = $1 AND visit", [entryId])).rows[0];
  if (!found) return;
  requireOpen(await lockRepair(c, found.order_id, null));
  await c.query("DELETE FROM repair_labor WHERE time_entry_id = $1 AND visit", [entryId]);
  await touch(c, found.order_id);
}
/** Vor der Abrechnung der Reparatur: Zeiten ihrer Termine, über die noch niemand entschieden hat, zählen jetzt mit. */
export async function takeVisitTime(c: Client, p: Principal, o: RepairRow): Promise<void> {
  const { rows } = await c.query("SELECT e.id, e.status, e.billable, e.work_seconds, e.travel_seconds FROM time_entry e JOIN service_order s ON s.id = e.order_id WHERE s.repair_id = $1 AND e.status IN ('running', 'paused', 'recorded') AND e.decided_at IS NULL ORDER BY e.id FOR UPDATE OF e", [o.id]);
  if (rows.some((e) => e.status !== "recorded")) throw new AppError(409, "ORDER_TIMER_ACTIVE");
  for (const e of rows) await releaseEntry(c, p, e, "");
}

export async function repairVisitRoutes(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
  app.post("/api/v1/repairs/:id/visit", {
    config: { permission: "order.write" },
    schema: { tags: ["repair"], summary: "Reparatur vor Ort: Serviceauftrag für den Termin beim Kunden anlegen oder den offenen liefern. Kunde, Gerät, Ticket und Angaben für die Rechnung kommen aus der Reparatur; Zeit und Teile rechnet sie ab", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "repair.write");
    const visit = await db.asPrincipal(p, (c) => openVisit(odata, c, p, idOf(req)));
    return reply.code(visit.created ? 201 : 200).send(visit);
  });
}
