import { applyRules, priorityFromMatrix, type AssignmentRule, type RuleTicket } from "@nexora/domain";
import type { Client } from "../../db.ts";

// Alle Funktionen erwarten internen Zugriff (siehe `elevated`).

export async function ticketPriority(c: Client, impact: number, urgency: number): Promise<number> {
  return priorityFromMatrix((await c.query("SELECT priority_matrix FROM itsm_settings")).rows[0].priority_matrix, impact, urgency);
}

export const loadRules = async (c: Client): Promise<AssignmentRule[]> => (await c.query(
  `SELECT id, name, stop, category_id AS "categoryId", partner_id AS "partnerId", sender, keywords, set_queue_id AS "setQueueId", set_assignee_id AS "setAssigneeId", set_priority AS "setPriority", set_tag_id AS "setTagId"
   FROM assignment_rule WHERE active ORDER BY position, lower(name)`)).rows;

/** Absender sind der Ansprechpartner, der anlegende Benutzer und bei E-Mail die geprüfte Absenderadresse. */
export const RULE_TICKETS = `SELECT t.id, t.number, t.category_id AS "categoryId", t.partner_id AS "partnerId", t.title, t.description,
  array_remove(ARRAY[nullif(k.email, ''), u.email, (SELECT from_address FROM mail_inbound m WHERE m.task_id = t.id AND m.status = 'accepted' ORDER BY created_at LIMIT 1)], NULL)::text[] AS senders
  FROM task t LEFT JOIN contact k ON k.id = t.contact_id LEFT JOIN app_user u ON u.id = t.created_by`;

/** Wendet die Regeln auf ein neues Ticket an. Was beim Anlegen ausdrücklich gesetzt wurde, bleibt unverändert. */
export async function applyAssignmentRules(c: Client, tenantId: string, taskId: string) {
  const ticket: RuleTicket = (await c.query(`${RULE_TICKETS} WHERE t.id = $1`, [taskId])).rows[0];
  // Beim Übernehmen einer E-Mail steht deren Eintrag noch nicht in der Datenbank
  const address = (await c.query("SELECT nullif(current_setting('app.mail_address', true), '') AS address")).rows[0].address;
  if (address) ticket.senders.push(address);
  const { result, applied } = applyRules(await loadRules(c), ticket);
  const own = (await c.query("SELECT partner_id, queue_id, assignee_id FROM task WHERE id = $1", [taskId])).rows[0];
  // Ein inzwischen ausgeschiedener Mitarbeiter darf das Anlegen nicht verhindern
  const assignee = result.assigneeId && (await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND partner_id IS NULL AND active", [result.assigneeId])).rowCount ? result.assigneeId : null;
  await c.query(
    `UPDATE task t SET queue_id = coalesce(t.queue_id, $2, (SELECT k.default_queue_id FROM ticket_category k JOIN ticket_queue q ON q.id = k.default_queue_id AND q.active WHERE k.id = t.category_id)),
            assignee_id = coalesce(t.assignee_id, $3), priority = coalesce($4, t.priority)
     WHERE id = $1 AND (t.queue_id IS NULL OR $3::uuid IS NOT NULL OR $4::smallint IS NOT NULL)`, [taskId, result.queueId, assignee, result.priority]);
  if (result.tagIds.length) await c.query("INSERT INTO task_tag (tenant_id, partner_id, task_id, tag_id) SELECT $1,$2,$3,unnest($4::uuid[]) ON CONFLICT DO NOTHING", [tenantId, own.partner_id, taskId, result.tagIds]);
  for (const { rule, actions } of applied) {
    // Protokolliert wird, was tatsächlich wirkte
    const effective = { ...actions, ...(own.queue_id ? { queueId: undefined } : {}), ...(own.assignee_id || !assignee ? { assigneeId: undefined } : {}) };
    await c.query("INSERT INTO assignment_log (tenant_id, partner_id, task_id, rule_id, rule_name, actions) VALUES ($1,$2,$3,$4,$5,$6)", [tenantId, own.partner_id, taskId, rule.id, rule.name, JSON.stringify(effective)]);
  }
}
