import type { FastifyReply, FastifyRequest } from "fastify";
import { createHmac, hkdfSync } from "node:crypto";
import net from "node:net";
import { siteUrl, type Config } from "../../config.ts";
import { newToken, sha256 } from "../../crypto.ts";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { AuthState, LoginMethod } from "./context.ts";
import { effectiveFeatures, requireFeature, tenantFeatures } from "./features.ts";
import { notifyPerson } from "./notice.ts";
import { FRESH_MINUTES } from "./step-up.ts";
import { deviceLabel } from "./user-agent.ts";

const IDLE_HOURS = 8;
const ABSOLUTE_DAYS = 7;
/** Zugriffstoken der App; danach braucht sie das Erneuerungstoken */
export const ACCESS_MINUTES = 15;
const DEVICE_DAYS = 400;

export const ACTIVE_SESSION = `expires_at > now() AND last_seen_at > now() - interval '${IDLE_HOURS} hours'`;

export interface NewSession {
  userId: string; membershipId: string; method: LoginMethod; mfa: boolean;
  /** Zeitpunkt der letzten Bestätigung; null, wenn der Anbieter keine frische Anmeldung zugesichert hat */
  confirmedAt: Date | null;
  providerId?: string | null;
}
export type Sessions = ReturnType<typeof createSessions>;

/** Netz statt Adresse: Anschlüsse wechseln die letzten Stellen, ein fremdes Netz bleibt erkennbar. */
function networkOf(ip: string): string {
  if (net.isIPv4(ip)) return ip.split(".").slice(0, 3).join(".");
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head.split(":").filter(Boolean), right = tail.split(":").filter(Boolean);
  return [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right].slice(0, 4).join(":");
}

export function createSessions(db: Database, config: Config) {
  // Kasse: nur Mitarbeitende. Getrenntes Portal: hier nur Kunden (true), dort nur Mitarbeitende (false); gemeinsam betrieben gilt beides (null)
  const customersOnly = config.site === "pos" ? false : config.portalAddress ? config.site === "portal" : null;
  const isWelcome = (partnerId: string | null) => customersOnly === null || customersOnly === (partnerId !== null);
  const secure = siteUrl(config).protocol === "https:";
  const prefix = secure ? "__Host-" : "";
  // Cookies gelten je Rechnername, nicht je Port: Ohne eigenen Namen überschrieben sich beide Anmeldungen
  const base = `${prefix}nexora${config.site ? `-${config.site}` : ""}`;
  const cookieName = base;
  const deviceCookie = `${base}-device`;
  const cookieOptions = { path: "/", httpOnly: true, sameSite: "strict", secure } as const;
  const networkKey = Buffer.from(hkdfSync("sha256", config.encryptionKey, "", "nexora known device", 32));

  /** Token aus Cookie (Oberfläche) oder Authorization (App). Ein Kopf schließt das Cookie aus, damit CSRF nur Cookies betrifft. */
  function tokenOf(req: FastifyRequest): { token: string; bearer: boolean } | null {
    const header = req.headers.authorization;
    if (header !== undefined) {
      const token = /^Bearer ([\w-]{20,200})$/i.exec(header)?.[1];
      return token ? { token, bearer: true } : null;
    }
    const token = req.cookies[cookieName];
    return token ? { token, bearer: false } : null;
  }

  async function load(req: FastifyRequest, token: string, bearer: boolean) {
    await db.asAuth(async (c) => {
      // Läuft bei jeder Anfrage: mit Namen plant PostgreSQL sie nur einmal je Verbindung
      const { rows } = await c.query({ name: "session", text:
        `SELECT s.id, s.user_id, s.method, s.mfa, s.grant_id, s.provider_id, s.last_seen_at < now() - interval '1 minute' AS stale,
                coalesce(s.confirmed_at > now() - make_interval(mins => $3), false) AS fresh, m.id AS membership_id, m.tenant_id, m.partner_id,
                CASE WHEN NOT s.mfa THEN mfa_deadline(m.id) END AS deadline,
                (SELECT jsonb_object_agg(f.key, f.enabled) FROM tenant_feature f WHERE f.tenant_id = m.tenant_id) AS features,
                ARRAY(SELECT DISTINCT unnest(r.permissions) FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id) AS permissions
         FROM app_session s JOIN membership m ON m.id = s.membership_id AND m.active
         WHERE s.token_hash = $1 AND (s.grant_id IS NOT NULL) = $2 AND s.${ACTIVE_SESSION.replace("last_seen_at", "s.last_seen_at")}`,
        values: [sha256(token), bearer, FRESH_MINUTES] });
      const s = rows[0];
      if (!s || !isWelcome(s.partner_id)) return;
      const features = effectiveFeatures(s.features);
      if ((s.partner_id && !features.has("customer_portal")) || (bearer && !features.has("mobile_app"))) return;
      if (s.stale && !req.routeOptions.config.background) await c.query("UPDATE app_session SET last_seen_at = now() WHERE id = $1", [s.id]);
      req.sessionId = s.id;
      req.principal = { tenantId: s.tenant_id, userId: s.user_id, membershipId: s.membership_id, partnerId: s.partner_id, permissions: new Set(s.permissions) };
      req.auth = {
        sessionId: s.id, method: s.method, mfa: s.mfa, fresh: s.fresh, deadline: s.deadline, enroll: s.deadline !== null && s.deadline <= new Date(),
        grantId: s.grant_id, providerId: s.provider_id, features,
      } satisfies AuthState;
    });
  }

  /** Neuer Browser? Bekannt ist ein Gerät am eigenen Cookie oder am gleichen Browser im gleichen Netz. */
  async function rememberDevice(c: Client, req: FastifyRequest, reply: FastifyReply, tenantId: string, userId: string) {
    const agent = (req.headers["user-agent"] ?? "").slice(0, 300);
    const network = createHmac("sha256", networkKey).update(networkOf(req.ip)).digest("hex");
    const sent = req.cookies[deviceCookie];
    const token = sent && /^[\w-]{43}$/.test(sent) ? sent : newToken();
    await c.query("DELETE FROM known_device WHERE user_id = $1 AND last_seen_at < now() - make_interval(days => $2)", [userId, DEVICE_DAYS]);
    const { rows } = await c.query(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE token_hash = $2 OR (network_hash = $3 AND user_agent = $4))::int AS known FROM known_device WHERE user_id = $1`,
      [userId, sha256(token), network, agent]);
    await c.query(
      `INSERT INTO known_device (user_id, token_hash, network_hash, user_agent) VALUES ($1,$2,$3,$4)
       ON CONFLICT (user_id, token_hash) DO UPDATE SET network_hash = excluded.network_hash, user_agent = excluded.user_agent, last_seen_at = now()`,
      [userId, sha256(token), network, agent]);
    reply.setCookie(deviceCookie, token, { ...cookieOptions, sameSite: "lax", maxAge: DEVICE_DAYS * 86400 });
    if (rows[0].n > 0 && !rows[0].known) await notifyPerson(c, config, { tenantId, userId }, "new_device", deviceLabel(agent));
  }

  async function start(c: Client, req: FastifyRequest, reply: FastifyReply, s: NewSession) {
    const member = (await c.query("SELECT tenant_id, partner_id FROM membership WHERE id = $1", [s.membershipId])).rows[0];
    if (!isWelcome(member.partner_id)) throw new AppError(403, member.partner_id ? "LOGIN_PORTAL" : "LOGIN_STAFF");
    if (member.partner_id) requireFeature(await tenantFeatures(c, member.tenant_id), "customer_portal");
    const token = newToken();
    await c.query("DELETE FROM app_session WHERE user_id = $1 AND expires_at < now()", [s.userId]);
    await c.query(
      `INSERT INTO app_session (token_hash, user_id, membership_id, user_agent, expires_at, method, mfa, confirmed_at, provider_id)
       VALUES ($1,$2,$3,$4, now() + make_interval(days => $5), $6,$7,$8,$9)`,
      [sha256(token), s.userId, s.membershipId, (req.headers["user-agent"] ?? "").slice(0, 300), ABSOLUTE_DAYS, s.method, s.mfa, s.confirmedAt, s.providerId ?? null]);
    reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: ABSOLUTE_DAYS * 86400 });
    await rememberDevice(c, req, reply, member.tenant_id, s.userId);
    return member.tenant_id as string;
  }

  return {
    secure, base, customersOnly, tokenOf, load, start,
    clear: (reply: FastifyReply) => reply.clearCookie(cookieName, cookieOptions),
  };
}

/** Nach dem Anlegen oder Prüfen eines Faktors in der laufenden Sitzung. */
export const markConfirmed = (c: Client, sessionId: string, mfa: boolean) =>
  c.query("UPDATE app_session SET confirmed_at = now(), mfa = mfa OR $2 WHERE id = $1", [sessionId, mfa]);

export const assertRowFound = (count: number | null) => { if (!count) throw new AppError(404, "NOT_FOUND"); };
