import { randomUUID } from "node:crypto";
import type { MailLanguage } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import { audit, type Client } from "../../db.ts";
import { loadSettings, queueMail } from "../communication/mail.ts";

/** Sicherheitshinweise an die betroffene Person; nicht abwählbar. Texte der Oberfläche: comm.notice.security.<kind> */
const NOTICES = {
  new_device: ["Ihr Zugang wurde auf einem neuen Gerät angemeldet: {0}.", "Your account was signed in on a new device: {0}."],
  passkey_added: ["Für Ihren Zugang wurde ein Passkey hinzugefügt: {0}.", "A passkey was added to your account: {0}."],
  passkey_counter: ["Ein Passkey meldete einen zu niedrigen Zähler, die Anmeldung wurde abgelehnt. Der Passkey wurde möglicherweise kopiert: {0}.", "A passkey reported a counter that was too low, so the sign-in was refused. The passkey may have been copied: {0}."],
  mfa_disabled: ["Der zweite Faktor Ihres Zugangs wurde abgeschaltet.", "The second factor of your account was turned off."],
  mfa_reset: ["Die Verwaltung hat den zweiten Faktor Ihres Zugangs zurückgesetzt.", "An administrator reset the second factor of your account."],
  recovery_used: ["Zur Anmeldung wurde ein Wiederherstellungscode verwendet.", "A recovery code was used to sign in."],
  app_added: ["Eine App wurde mit Ihrem Zugang verbunden: {0}.", "An app was connected to your account: {0}."],
  token_reuse: ["Ein bereits verbrauchtes Anmeldetoken der App wurde erneut verwendet. Das Gerät wurde vorsorglich abgemeldet: {0}.", "An app token that had already been used was presented again. The device was signed out as a precaution: {0}."],
  password_set: ["Das Passwort Ihres Zugangs wurde über einen Einmal-Link neu festgelegt.", "The password of your account was reset using a one-time link."],
  sso_linked: ["Ihr Zugang wurde mit einer Firmenanmeldung verknüpft: {0}.", "Your account was linked to a company sign-in: {0}."],
} as const satisfies Record<string, readonly [string, string]>;
export type NoticeKind = keyof typeof NOTICES;

/** Setzt den Mandanten für den Rest der Anmeldetransaktion; vorher ist er dort nicht bekannt. */
export const enterTenant = (c: Client, tenantId: string, userId = "") =>
  c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenantId, userId]);

export async function notifyPerson(c: Client, config: Config, to: { tenantId: string; userId: string }, kind: NoticeKind, detail = "") {
  const before = (await c.query("SELECT current_setting('app.tenant_id', true) AS tenant, current_setting('app.user_id', true) AS actor")).rows[0];
  // Ohne handelnden Benutzer: der Hinweis geht an die betroffene Person, nicht an den Auslösenden
  await enterTenant(c, to.tenantId);
  const key = `security:${kind}:${randomUUID()}`;
  await c.query("INSERT INTO notification (tenant_id, user_id, event, event_key, data) VALUES ($1,$2,'security',$3,$4)",
    [to.tenantId, to.userId, key, JSON.stringify({ kind, detail, route: "profile" })]);
  const settings = await loadSettings(c);
  if (settings) {
    const user = (await c.query(
      `SELECT u.email, u.display_name, u.language, m.partner_id, t.name AS company FROM app_user u JOIN membership m ON m.user_id = u.id JOIN tenant t ON t.id = m.tenant_id WHERE u.id = $1 AND t.id = $2`,
      [to.userId, to.tenantId])).rows[0];
    const language = (user.language ?? settings.language) as MailLanguage;
    await queueMail(c, settings, config, {
      template: "security_notice", eventKey: key, recipient: { address: user.email, name: user.display_name, language },
      values: { "company.name": user.company, "notice.text": NOTICES[kind][language === "en" ? 1 : 0].replace("{0}", detail || "–"),
        "account.url": user.partner_id ? portalUrl(config, "account") : new URL("/#/profile", config.publicUrl).href },
    });
  }
  await enterTenant(c, before.tenant ?? "", before.actor ?? "");
}

/** Protokolleintrag mit Einzelwerten. Nie Token, Codes oder Passwörter übergeben. */
export const record = (c: Client, tenantId: string, actorId: string | null, action: string, entity: string, entityId: string | null, values: Record<string, unknown> = {}) =>
  audit(c, tenantId, actorId, action, entity, entityId, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { old: null, new: v }])));
