import { createHmac, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { isEmail, type MailLanguage } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import { sha256 } from "../../crypto.ts";
import type { Client, Database } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { systemPrincipal } from "../communication/jobs.ts";
import { effectiveMode, loadSettings, queueMail, type MailSettings } from "../communication/mail.ts";
import { idOf, idParams } from "../rest.ts";
import { strict } from "../security/context.ts";

// Meldungen der öffentlichen Statusseite per E-Mail, ohne Zugang. Erst der Klick in der Bestätigungsmail schaltet sie ein; jede Meldung trägt den Link zum Abmelden.
// Bestätigen und Abmelden verlangen eine Schaltfläche: Programme, die Links in E-Mails vorab abrufen, lösen nichts aus.

const MAX_SUBSCRIBERS = 5000, MAX_ASKED_PER_HOUR = 100, ASK_AGAIN_MINUTES = 30;
const secretOf = (config: Config, id: string) => createHmac("sha256", config.encryptionKey).update(`status-mail:${id}`).digest("base64url");
const linkOf = (config: Config, id: string) => portalUrl(config, `status-mail/${secretOf(config, id)}`);

/** Nur anbieten, was wirklich ankommt: echter Versand ohne Beschränkung auf bestimmte Empfänger */
export const canSubscribe = (settings: MailSettings | undefined, config: Config) => !!settings && effectiveMode(settings, config) === "live" && !settings.allowed_domains.length;

/** Merkt eine Anmeldung vor und bittet um Bestätigung. Der Aufrufer erfährt nie, was geschehen ist. */
export async function askSubscriber(c: Client, config: Config, tenantId: string, address: string, language: MailLanguage) {
  const settings = await loadSettings(c), email = address.trim().toLowerCase();
  if (!isEmail(email)) assertValid([{ field: "email", code: "INVALID_EMAIL" }]);
  if (!canSubscribe(settings, config)) throw new AppError(409, "STATE_INVALID");
  // Eine Anmeldung nach der anderen, sonst gälten die Obergrenzen nicht
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 95))", [tenantId]);
  const { asked, total } = (await c.query("SELECT count(*) FILTER (WHERE asked_at > now() - interval '1 hour')::int AS asked, count(*)::int AS total FROM status_subscriber")).rows[0] as { asked: number; total: number };
  if (asked >= MAX_ASKED_PER_HOUR || total >= MAX_SUBSCRIBERS) return;
  const known = (await c.query("SELECT id, confirmed_at IS NOT NULL OR asked_at > now() - make_interval(mins => $2) AS quiet FROM status_subscriber WHERE email = $1", [email, ASK_AGAIN_MINUTES])).rows[0] as { id: string; quiet: boolean } | undefined;
  if (known?.quiet) return;
  const id = known?.id ?? randomUUID();
  if (known) await c.query("UPDATE status_subscriber SET asked_at = now(), language = $2 WHERE id = $1", [id, language]);
  else await c.query("INSERT INTO status_subscriber (id, tenant_id, email, language, token_hash) VALUES ($1,$2,$3,$4,$5)", [id, tenantId, email, language, sha256(secretOf(config, id))]);
  const company = (await c.query("SELECT name FROM tenant WHERE id = $1", [tenantId])).rows[0].name as string;
  // Der Link belegt die Zustimmung; deshalb liegt er nicht lesbar in der Versandliste
  await queueMail(c, settings, config, { template: "status_confirm", eventKey: `status-confirm:${randomUUID()}`, secret: true, recipient: { address: email, name: "", language }, values: { "company.name": company, "confirm.url": linkOf(config, id) } });
}

/** Meldung an alle bestätigten Adressen, solange es die öffentliche Seite gibt. Wer dieselbe Meldung schon als Kunde bekommt, erhält sie nicht doppelt. */
export async function mailSubscribers(c: Client, config: Config, settings: MailSettings, eventKey: string, values: (language: MailLanguage) => Record<string, string>) {
  if (!canSubscribe(settings, config) || !(await c.query("SELECT 1 FROM itsm_settings WHERE status_page_enabled")).rowCount) return;
  for (const s of (await c.query("SELECT id, email, language FROM status_subscriber WHERE confirmed_at IS NOT NULL ORDER BY id")).rows as { id: string; email: string; language: MailLanguage }[])
    await queueMail(c, settings, config, { template: "status_public", eventKey, recipient: { address: s.email, name: "", language: s.language }, values: { ...values(s.language), "unsubscribe.url": linkOf(config, s.id) } });
}

export function statusMailRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["itsm"], manage = { permission: "tenant.write" }, S = "/api/v1/itsm/status-subscribers", M = "/api/v1/status-mail";
  app.get(S, { config: manage, schema: { tags, summary: "Bestätigte und wartende E-Mail-Adressen der öffentlichen Statusseite" } }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`SELECT id, email, language, confirmed_at AS "confirmedAt", created_at AS "createdAt" FROM status_subscriber ORDER BY confirmed_at IS NULL, email LIMIT ${MAX_SUBSCRIBERS}`))).rows,
  }));
  app.delete(`${S}/:id`, { config: manage, schema: { tags, summary: "Adresse austragen und löschen", params: idParams } }, async (req, reply) => {
    if (!(await db.asPrincipal(requirePrincipal(req), (c) => c.query("DELETE FROM status_subscriber WHERE id = $1", [idOf(req)]))).rowCount) throw new AppError(404, "NOT_FOUND");
    return reply.code(204).send();
  });

  // ── Seite hinter den Links in den E-Mails: ohne Anmeldung. Das Geheimnis steht im Rumpf, nie in der Adresse ──
  const token = { type: "object", required: ["token"], additionalProperties: false, properties: { token: { type: "string", pattern: "^[\\w-]{43}$" } } } as const, open = { public: true, ...strict };
  const viaLink = async <T>(body: unknown, fn: (c: Client, id: string) => Promise<T>) => {
    const found = (await db.pool.query("SELECT tenant_id, subscriber_id FROM status_subscriber_by_token($1)", [sha256((body as { token: string }).token)])).rows[0] as { tenant_id: string; subscriber_id: string } | undefined;
    if (!found) throw new AppError(404, "LINK_INVALID");
    return db.asPrincipal(systemPrincipal(found.tenant_id), (c) => fn(c, found.subscriber_id));
  };
  app.post(`${M}/open`, { config: open, schema: { tags, security: [], summary: "Stand eines Abonnements hinter einem Link", body: token } }, (req) => viaLink(req.body, async (c, id) =>
    (await c.query("SELECT n.name AS company, s.confirmed_at IS NOT NULL AS confirmed FROM status_subscriber s JOIN tenant n ON n.id = s.tenant_id WHERE s.id = $1", [id])).rows[0]));
  app.post(`${M}/confirm`, { config: open, schema: { tags, security: [], summary: "Anmeldung bestätigen", body: token } }, async (req, reply) => {
    await viaLink(req.body, (c, id) => c.query("UPDATE status_subscriber SET confirmed_at = coalesce(confirmed_at, now()) WHERE id = $1", [id]));
    return reply.code(204).send();
  });
  app.post(`${M}/stop`, { config: open, schema: { tags, security: [], summary: "Abmelden; die Adresse wird gelöscht", body: token } }, async (req, reply) => {
    await viaLink(req.body, (c, id) => c.query("DELETE FROM status_subscriber WHERE id = $1", [id]));
    return reply.code(204).send();
  });
}
