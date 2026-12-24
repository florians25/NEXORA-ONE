import type { Client } from "../../db.ts";

/** Hinweis in der Anwendung für einzelne Personen; je Ereignis und Person höchstens einmal, abbestellte Ereignisse entfallen. */
export async function notifyUsers(c: Client, tenantId: string, n: { event: string; key: string; userIds: readonly string[]; data: Record<string, unknown>; taskId?: string | null }) {
  await c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, task_id, data) SELECT $1, u, $3, $4, $5, $6 FROM unnest($2::uuid[]) u
     WHERE NOT EXISTS (SELECT 1 FROM notification_preference x WHERE x.user_id = u AND x.event = $3 AND NOT x.in_app) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`,
    [tenantId, [...new Set(n.userIds)], n.event, n.key, n.taskId ?? null, JSON.stringify(n.data)]);
}

/** Aktive interne Personen mit einem Recht. */
export async function staffWith(c: Client, permission: string): Promise<string[]> {
  return (await c.query(
    `SELECT m.user_id FROM membership m WHERE m.tenant_id = current_tenant() AND m.active AND m.partner_id IS NULL
       AND EXISTS (SELECT 1 FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id AND $1 = ANY(r.permissions))`, [permission])).rows.map((r) => r.user_id as string);
}
