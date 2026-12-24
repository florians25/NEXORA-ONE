import type { Client } from "../../db.ts";

/** Hinweis an alle internen Personen mit dem Recht; abgeschaltete Ereignisse bleiben still. `route` öffnet die Oberfläche direkt. */
export async function notifyDocs(c: Client, tenantId: string, permission: string, event: "doc_alarm" | "doc_privacy", key: string, data: { number: string; title: string; route: string; reason: string }) {
  await c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, data) SELECT DISTINCT $1::uuid, m.user_id, $3, $4, $5::jsonb FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id
     WHERE m.tenant_id = $1 AND m.active AND m.partner_id IS NULL AND $2 = ANY(r.permissions) AND NOT EXISTS (SELECT 1 FROM notification_preference n WHERE n.user_id = m.user_id AND n.event = $3 AND NOT n.in_app)
     ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`, [tenantId, permission, event, key, JSON.stringify(data)]);
}
