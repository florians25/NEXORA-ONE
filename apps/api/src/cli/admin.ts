import { parseArgs } from "node:util";
import { isEmail } from "@nexora/domain";
import { portalUrl } from "../config.ts";
import { audit } from "../db.ts";
import { addMembership, createTenant, issueInvite } from "../modules/provisioning.ts";
import { asOwner } from "./owner.ts";

const USAGE = `Betreiber-Konsole
  create-tenant --name "Firma" --email inhaber@example.org --user "Vorname Nachname"
      Neuer Mandant mit Inhaber. Existiert der Benutzer schon, erhält er eine weitere Mitgliedschaft.
  reset-access --email person@example.org
      Neuer Einmal-Link zum Setzen des Passworts; entfernt zweite Faktoren samt Passkeys und beendet alle Sitzungen.`;

const { positionals, values } = parseArgs({
  allowPositionals: true, options: { name: { type: "string" }, email: { type: "string" }, user: { type: "string" } },
});
const publicUrl = process.env.PUBLIC_URL ?? "http://localhost:3000";
const portalAddress = process.env.PORTAL_URL ? new URL(process.env.PORTAL_URL) : undefined;
const link = (token: string, external = false) =>
  console.log(`Einmal-Link (72 Stunden gültig):\n${external ? portalUrl({ publicUrl: new URL(publicUrl), portalAddress }, `invite/${token}`) : new URL(`/#/invite/${token}`, publicUrl).href}`);
const email = values.email?.trim().toLowerCase() ?? "";

if (positionals[0] === "create-tenant" && values.name && isEmail(email)) {
  await asOwner(process.env.MIGRATION_DATABASE_URL, async (c) => {
    const tenantId = await createTenant(c, values.name!);
    const existing = (await c.query("SELECT id FROM app_user WHERE email = $1", [email])).rows[0];
    const userId = existing?.id ?? (await c.query("INSERT INTO app_user (email, display_name) VALUES ($1,$2) RETURNING id", [email, values.user ?? email])).rows[0].id;
    const role = (await c.query("SELECT id FROM role WHERE tenant_id = $1 AND key = 'owner'", [tenantId])).rows[0];
    await addMembership(c, tenantId, userId, [role.id], null);
    console.log(`Mandant angelegt: ${values.name}`);
    if (existing) console.log("Benutzer existierte bereits und kann den Mandanten nach der Anmeldung wechseln.");
    else link(await issueInvite(c, userId, tenantId));
  });
} else if (positionals[0] === "reset-access" && email) {
  await asOwner(process.env.MIGRATION_DATABASE_URL, async (c) => {
    const { rows } = await c.query("SELECT u.id, m.tenant_id, m.partner_id FROM app_user u JOIN membership m ON m.user_id = u.id WHERE u.email = $1", [email]);
    if (!rows[0]) throw new Error("Benutzer nicht gefunden");
    await c.query("UPDATE app_user SET totp_enabled = false, totp_secret = NULL WHERE id = $1", [rows[0].id]);
    await c.query("DELETE FROM recovery_code WHERE user_id = $1", [rows[0].id]);
    await c.query("DELETE FROM passkey WHERE user_id = $1", [rows[0].id]);
    await c.query("DELETE FROM app_grant WHERE user_id = $1", [rows[0].id]);
    await c.query("DELETE FROM app_session WHERE user_id = $1", [rows[0].id]);
    for (const r of rows) await audit(c, r.tenant_id, null, "access_reset", "app_user", r.id);
    link(await issueInvite(c, rows[0].id, rows[0].tenant_id), rows.every((r) => r.partner_id !== null));
  });
} else {
  console.error(USAGE);
  process.exitCode = 1;
}
