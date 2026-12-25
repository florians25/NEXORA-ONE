import type { Client } from "../../db.ts";
import type { Job, JobContext } from "../communication/jobs.ts";
import { notifyDecision } from "../communication/notices.ts";

/** Hinweis in der Anwendung, sofern die Person das Ereignis nicht abgeschaltet hat. `route` öffnet die Oberfläche direkt. */
async function notifySales(c: Client, tenantId: string, userId: string, event: "sales_followup", key: string, data: { number: string; title: string; route: string; [more: string]: unknown }) {
  await c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, data) SELECT $1, $2, $3, $4, $5
     WHERE EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.active) AND NOT EXISTS (SELECT 1 FROM notification_preference n WHERE n.user_id = $2 AND n.event = $3 AND NOT n.in_app)
     ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`, [tenantId, userId, event, key, JSON.stringify(data)]);
}

/** Läuft je Mandant, sobald etwas fällig ist: abgelaufene Angebote schließen, an Wiedervorlagen erinnern. */
export async function onSalesDue(c: Client, job: Job) {
  await c.query(
    `UPDATE sales_document d SET status = 'expired' FROM tenant t WHERE t.id = d.tenant_id AND d.kind = 'quote' AND d.status = 'sent' AND d.valid_until < (now() AT TIME ZONE t.time_zone)::date`);
  const { rows } = await c.query(
    `UPDATE crm_activity a SET reminded_at = now() WHERE a.id IN (SELECT id FROM crm_activity WHERE done_at IS NULL AND reminded_at IS NULL AND due_at <= now() AND owner_id IS NOT NULL ORDER BY due_at LIMIT 500)
     RETURNING a.id, a.owner_id, a.subject, a.due_at, coalesce((SELECT name FROM business_partner b WHERE b.id = a.partner_id), (SELECT coalesce(nullif(l.company, ''), l.last_name) FROM sales_lead l WHERE l.id = a.lead_id)) AS partner`);
  for (const a of rows)
    await notifySales(c, job.tenant_id, a.owner_id, "sales_followup", `sales-followup:${a.id}:${new Date(a.due_at).getTime()}`, { number: a.partner ?? "", title: a.subject, route: "sales-activities" });
}

/** Der Kunde hat im Portal entschieden: Hinweis an die zuständige Person, sonst an den Vertrieb. */
export async function onQuoteDecision(c: Client, job: Job, { config }: JobContext) {
  const d = (await c.query(
    `SELECT d.id, d.tenant_id, d.partner_id, d.owner_id, d.title, d.estimate, d.number || CASE WHEN d.revision > 1 THEN '-F' || d.revision ELSE '' END AS number, b.name AS partner, x.decision FROM quote_decision x
     JOIN sales_document d ON d.id = x.document_id JOIN business_partner b ON b.id = d.partner_id WHERE d.id = $1`, [job.ref_id])).rows[0];
  if (d) await notifyDecision(c, config, {
    tenantId: d.tenant_id, partnerId: d.partner_id, event: "sales_decision", key: `sales-decision:${d.id}`, subject: d.estimate ? "cost_estimate" : "quote", accepted: d.decision === "accept", ownerId: d.owner_id, permission: "sales.write",
    number: d.number, title: d.title, partner: d.partner, route: `quotes/${d.id}`,
  });
}
