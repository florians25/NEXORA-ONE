import type { Client } from "../db.ts";
import { addMembership } from "../modules/provisioning.ts";

/** Weitere erfundene Portalbenutzer mit eingeschränkten Rollen, damit die Unterschiede in der Vorführung sichtbar sind. */
export async function seedPortal(c: Client, tenantId: string, partnerId: string, passwordHash: string) {
  for (const [email, name, key] of [["jonas@lindental.example", "Jonas Kern", "customer_contact"], ["rechnung@lindental.example", "Petra Blum", "customer_billing"]] as const) {
    const role = (await c.query("SELECT id FROM role WHERE tenant_id = $1 AND key = $2", [tenantId, key])).rows[0].id;
    const user = (await c.query("INSERT INTO app_user (email, display_name, password_hash) VALUES ($1,$2,$3) RETURNING id", [email, name, passwordHash])).rows[0].id;
    await addMembership(c, tenantId, user, [role], partnerId);
  }
}
