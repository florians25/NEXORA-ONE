import { ROLE_TEMPLATES } from "@nexora/domain";
import { newToken, sha256 } from "../crypto.ts";
import type { Client } from "../db.ts";

const TERMS = [
  ["sofort", "Sofort fällig", 0, 0, 0],
  ["14T", "14 Tage netto", 14, 0, 0],
  ["30T", "30 Tage netto", 30, 0, 0],
  ["30T2S10", "30 Tage netto, 10 Tage 2 % Skonto", 30, 10, 2],
] as const;

/** Legt einen Mandanten mit Rollen, Nummernkreisen und Zahlungsbedingungen an. Läuft als Eigentümerrolle (CLI). */
export async function createTenant(c: Client, name: string): Promise<string> {
  const { rows } = await c.query("INSERT INTO tenant (name, legal_name) VALUES ($1, $1) RETURNING id", [name]);
  const tenantId: string = rows[0].id;
  for (const r of ROLE_TEMPLATES)
    await c.query("INSERT INTO role (tenant_id, key, external, permissions) VALUES ($1,$2,$3,$4)", [tenantId, r.key, r.external, r.permissions]);
  // Debitoren/Kreditoren folgen der in SKR03/SKR04 üblichen Aufteilung der Personenkonten
  await c.query(
    `INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
     ($1,'partner','GP-',100001,999999), ($1,'customer','',10001,69999), ($1,'supplier','',70001,99999), ($1,'material','MAT-',1,999999), ($1,'cash_slip','KZ-',1,999999), ($1,'cash_pickup','AB-',1,999999), ($1,'invoice_credit','KO-',100001,999999)`, [tenantId]);
  for (const [code, label, net, days, percent] of TERMS)
    await c.query("INSERT INTO payment_term (tenant_id, code, name, net_days, discount_days, discount_percent) VALUES ($1,$2,$3,$4,$5,$6)",
      [tenantId, code, label, net, days, percent]);
  await c.query("SELECT provision_service_desk($1)", [tenantId]);
  await c.query("SELECT provision_cmdb($1)", [tenantId]);
  await c.query("SELECT provision_knowledge($1)", [tenantId]);
  await c.query("SELECT provision_communication($1)", [tenantId]);
  await c.query("SELECT provision_service_orders($1)", [tenantId]);
  await c.query("SELECT provision_erp($1)", [tenantId]);
  await c.query("SELECT provision_itsm($1)", [tenantId]);
  await c.query("SELECT provision_sales($1)", [tenantId]);
  await c.query("SELECT provision_contracts($1)", [tenantId]);
  await c.query("SELECT provision_finance($1)", [tenantId]);
  await c.query("SELECT provision_supply($1)", [tenantId]);
  await c.query("SELECT provision_repair($1)", [tenantId]);
  await c.query("SELECT provision_documents($1)", [tenantId]);
  await c.query("SELECT provision_processing_2027($1)", [tenantId]);
  await c.query("SELECT provision_security($1)", [tenantId]);
  await c.query("SELECT provision_projects($1)", [tenantId]);
  await c.query("SELECT provision_controlling($1)", [tenantId]);
  await c.query("SELECT provision_workflow($1)", [tenantId]);
  await c.query("SELECT provision_inventory($1)", [tenantId]);
  await c.query("SELECT provision_notices($1)", [tenantId]);
  await c.query("SELECT provision_operations($1)", [tenantId]);
  await c.query("SELECT provision_accounting($1)", [tenantId]);
  await c.query("SELECT provision_receipts($1)", [tenantId]);
  await c.query("SELECT provision_inbound($1)", [tenantId]);
  await c.query("SELECT provision_inquiry($1)", [tenantId]);
  await c.query("SELECT provision_agreement($1)", [tenantId]);
  await c.query("SELECT provision_worktime($1)", [tenantId]);
  await c.query("SELECT provision_claims($1)", [tenantId]);
  return tenantId;
}

export async function addMembership(c: Client, tenantId: string, userId: string, roleIds: string[], partnerId: string | null): Promise<string> {
  const { rows } = await c.query("INSERT INTO membership (tenant_id, user_id, partner_id) VALUES ($1,$2,$3) RETURNING id", [tenantId, userId, partnerId]);
  await c.query("INSERT INTO membership_role (tenant_id, membership_id, role_id) SELECT $1,$2,unnest($3::uuid[])", [tenantId, rows[0].id, roleIds]);
  return rows[0].id;
}

/** Einmal-Link zum Setzen des Passworts; ältere Links verfallen. */
export async function issueInvite(c: Client, userId: string, tenantId: string, minutes = 72 * 60): Promise<string> {
  const token = newToken();
  await c.query("DELETE FROM auth_token WHERE user_id = $1", [userId]);
  await c.query("INSERT INTO auth_token (token_hash, user_id, tenant_id, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))", [sha256(token), userId, tenantId, minutes]);
  return token;
}
