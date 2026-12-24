import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { isEmail, type Issue } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { decrypt, encrypt, newToken, sha256 } from "../../crypto.ts";
import { audit, type Client, type Database } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { outbound, OutboundError } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { describe, PermanentError, systemPrincipal } from "./jobs.ts";
import type { MailSettings } from "./mail.ts";
import { notifyUsers, staffWith } from "./notice.ts";

export type MailProvider = "microsoft" | "google";
interface Server { host: string; port: number; security: "tls" | "starttls" | "none" }
/** Feste Adressen je Anbieter. Quellen in docs/module/kommunikation.md. */
export interface ProviderEndpoints { authorize: string; token: string; revoke?: string; smtp: Server; imap: Server; scopes: string[]; extra: Record<string, string> }
interface Registration { tenant_id: string; provider: MailProvider; directory: string; client_id: string; client_secret: string; account: string; version: number }
interface TokenRow {
  status: "disconnected" | "connected" | "reauth"; error: string; bound_origin: string; refresh_token: string | null; access_token: string | null; access_expires_at: Date | null;
  flow_state: string | null; flow_browser: string | null; flow_verifier: string | null; flow_user: string | null; flow_expires_at: Date | null;
}
/** Zugang für genau eine Verbindung. Server und Token gehören zusammen: das Token geht nie an einen selbst eingetragenen Server. */
export interface MailAccess { user: string; accessToken: string; smtp: Server; imap: Server }

const FLOW_MINUTES = 10;
/** Vor dem Ablauf erneuern, damit das Token auch einen langen Abruf übersteht */
const MARGIN_SECONDS = 300;

export function endpointsOf(provider: MailProvider, directory: string, config: Config): ProviderEndpoints {
  const own = config.mailOauthEndpoints?.[provider];
  if (own) return own;
  if (provider === "google") return {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", revoke: "https://oauth2.googleapis.com/revoke",
    smtp: { host: "smtp.gmail.com", port: 587, security: "starttls" }, imap: { host: "imap.gmail.com", port: 993, security: "tls" },
    // Ohne beides gibt Google nur beim ersten Mal ein Aktualisierungstoken heraus
    scopes: ["https://mail.google.com/"], extra: { access_type: "offline", prompt: "consent" },
  };
  const base = `https://login.microsoftonline.com/${encodeURIComponent(directory)}/oauth2/v2.0`;
  return {
    authorize: `${base}/authorize`, token: `${base}/token`,
    smtp: { host: "smtp.office365.com", port: 587, security: "starttls" }, imap: { host: "outlook.office365.com", port: 993, security: "tls" },
    scopes: ["https://outlook.office.com/SMTP.Send", "https://outlook.office.com/IMAP.AccessAsUser.All", "offline_access"], extra: { response_mode: "query" },
  };
}
export const redirectUri = (config: Config) => new URL("/api/v1/communication/oauth/callback", config.publicUrl).href;

type Purpose = "client" | "refresh" | "access" | "verifier";
const context = (tenantId: string, purpose: Purpose) => `${tenantId}:mail-oauth:${purpose}`;
const seal = (value: string, tenantId: string, purpose: Purpose, config: Config) => encrypt(value, config.encryptionKey, context(tenantId, purpose));
const unseal = (value: string, tenantId: string, purpose: Purpose, config: Config) => decrypt(value, config.encryptionKey, context(tenantId, purpose));

const registration = async (c: Client) => (await c.query("SELECT * FROM mail_oauth")).rows[0] as Registration | undefined;
const tokenRow = async (c: Client, lock = "") => (await c.query(`SELECT * FROM mail_oauth_token ${lock}`)).rows[0] as TokenRow | undefined;

interface Granted { refresh: string | null; access: string; seconds: number; scope: string | null }
/** Ablehnung des Anbieters; `code` ist nur der genormte Fehlerschlüssel. */
class Refused extends Error {
  code: string;
  constructor(code: string) { super(`Anmeldung abgelehnt (${code})`); this.code = code; }
}
async function tokenRequest(r: Registration, config: Config, form: Record<string, string>): Promise<Granted> {
  const res = await outbound(config, endpointsOf(r.provider, r.directory, config).token, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: r.client_id, client_secret: unseal(r.client_secret, r.tenant_id, "client", config), ...form }).toString(),
  });
  let data: Record<string, unknown>;
  try { data = JSON.parse(res.body) as Record<string, unknown>; } catch { data = {}; }
  if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new Refused(typeof data.error === "string" && /^[a-z_]{1,60}$/.test(data.error) ? data.error : "rejected");
  if (res.status !== 200 || typeof data.access_token !== "string" || !data.access_token) throw new OutboundError(`Der Anbieter antwortet nicht wie erwartet (${res.status})`);
  return {
    access: data.access_token, refresh: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
    seconds: Math.min(Math.max(Number(data.expires_in) || 0, 0), 86_400), scope: typeof data.scope === "string" ? data.scope : null,
  };
}

/** Beim Anbieter ungültig gewordene Anmeldungen; alles andere (Netz, Überlastung) ist vorübergehend. */
const LOST = new Set(["invalid_grant", "interaction_required", "consent_required", "login_required", "invalid_client", "unauthorized_client", "access_denied"]);
export const REAUTH_MESSAGE = "Die Anmeldung am Postfach ist abgelaufen; bitte unter Kommunikation neu anmelden";

/**
 * Liefert ein gültiges Zugriffstoken und erneuert es bei Bedarf. Die Zeilensperre hält Doppelläufe auf: Manche Anbieter
 * tauschen das Aktualisierungstoken bei jeder Erneuerung aus, ein zweiter Lauf mit dem alten würde die Verbindung verlieren.
 */
export async function mailAccess(db: Database, tenantId: string, config: Config): Promise<MailAccess> {
  const outcome = await db.asPrincipal(systemPrincipal(tenantId), async (c): Promise<MailAccess | Error> => {
    const r = await registration(c), t = await tokenRow(c, "FOR UPDATE");
    if (!r || !t || t.status === "disconnected") return new PermanentError("Es ist keine Anmeldung am Postfach eingerichtet");
    if (t.bound_origin !== config.publicUrl.origin) return new PermanentError("Die Anmeldung am Postfach gehört zu einer anderen Installation");
    if (t.status === "reauth" || !t.refresh_token) return new Error(REAUTH_MESSAGE);
    const { smtp, imap } = endpointsOf(r.provider, r.directory, config), base = { user: r.account, smtp, imap };
    if (t.access_token && t.access_expires_at && t.access_expires_at.getTime() - Date.now() > MARGIN_SECONDS * 1000) return { ...base, accessToken: unseal(t.access_token, tenantId, "access", config) };
    try {
      const granted = await tokenRequest(r, config, { grant_type: "refresh_token", refresh_token: unseal(t.refresh_token, tenantId, "refresh", config) });
      await c.query("UPDATE mail_oauth_token SET access_token = $1, access_expires_at = now() + make_interval(secs => $2), refresh_token = coalesce($3, refresh_token), error = ''",
        [seal(granted.access, tenantId, "access", config), granted.seconds, granted.refresh && seal(granted.refresh, tenantId, "refresh", config)]);
      return { ...base, accessToken: granted.access };
    } catch (e) {
      if (!(e instanceof Refused) || !LOST.has(e.code)) return e as Error;
      await c.query("UPDATE mail_oauth_token SET status = 'reauth', error = $1, access_token = NULL, access_expires_at = NULL, smtp_verified_at = NULL, imap_verified_at = NULL", [e.code]);
      await notifyUsers(c, tenantId, { event: "mail_reauth", key: `mail_reauth:${newToken().slice(0, 12)}`, userIds: await staffWith(c, "tenant.write"), data: { title: r.account, route: "communication/account" } });
      return new Error(REAUTH_MESSAGE);
    }
  });
  if (outcome instanceof Error) throw outcome;
  return outcome;
}
/** Zugang zu den gesicherten Einstellungen; ohne OAuth gilt das Kennwort aus den Einstellungen. */
export const accessFor = async (db: Database, s: MailSettings, config: Config) => (s.auth_method === "oauth" ? mailAccess(db, s.tenant_id, config) : undefined);
/** Lehnt der Mailserver das Token ab, holt der nächste Versuch ein neues. */
export const dropAccess = (db: Database, tenantId: string) =>
  db.asPrincipal(systemPrincipal(tenantId), (c) => c.query("UPDATE mail_oauth_token SET access_token = NULL, access_expires_at = NULL"));

const LOGIN = { status: "disconnected", error: "", refresh_token: null, access_token: null, access_expires_at: null, connected_by: null, connected_at: null, smtp_verified_at: null, imap_verified_at: null };
const setToken = (c: Client, values: Record<string, unknown>) => {
  const keys = Object.keys(values);
  return c.query(`UPDATE mail_oauth_token SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")}`, Object.values(values));
};
const NO_FLOW = { flow_state: null, flow_browser: null, flow_verifier: null, flow_user: null, flow_expires_at: null };

interface RegistrationBody { provider: MailProvider; directory: string; clientId: string; clientSecret?: string; account: string }
const DIRECTORY = /^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|([a-z0-9-]+\.)+[a-z]{2,})$/;

export type ConnectionTest = (settings: MailSettings, access: MailAccess) => Promise<unknown>;
/** Anmeldung des Postfachs bei Microsoft 365 oder Google: Autorisierungscode mit PKCE (RFC 7636). */
export function oauthRoutes(app: FastifyInstance, { db, config, tests }: { db: Database; config: Config; tests: { smtp: ConnectionTest; imap: ConnectionTest } }) {
  const manage = { permission: "tenant.write" }, strict = { ...manage, rateLimit: { max: 10, timeWindow: "1 minute" } }, tags = ["communication"];
  const secure = config.publicUrl.protocol === "https:";
  const cookieName = `${secure ? "__Host-" : ""}nexora-mailbox`;
  // Lax: die Rückkehr vom Anbieter ist ein Seitenwechsel von einer fremden Adresse
  const cookie = { path: "/", httpOnly: true, sameSite: "lax", secure, maxAge: FLOW_MINUTES * 60 } as const;

  async function view(c: Client) {
    const r = await registration(c), t = await tokenRow(c);
    const server = (s: Server) => `${s.host}:${s.port}`;
    const by = r && (await c.query("SELECT u.display_name AS name, t.connected_at, t.smtp_verified_at, t.imap_verified_at FROM mail_oauth_token t LEFT JOIN app_user u ON u.id = t.connected_by")).rows[0];
    const e = r && endpointsOf(r.provider, r.directory, config);
    return {
      version: r?.version ?? 0, provider: r?.provider ?? "microsoft", directory: r?.directory ?? "", clientId: r?.client_id ?? "", clientSecretSet: Boolean(r), account: r?.account ?? "", redirectUri: redirectUri(config),
      status: !r ? "none" : t!.bound_origin && t!.bound_origin !== config.publicUrl.origin ? "suspended" : t!.status, error: t?.error ?? "",
      connectedBy: by?.name ?? "", connectedAt: by?.connected_at ?? null, smtpVerifiedAt: by?.smtp_verified_at ?? null, imapVerifiedAt: by?.imap_verified_at ?? null,
      smtpServer: e ? server(e.smtp) : "", imapServer: e ? server(e.imap) : "",
    };
  }

  app.get("/api/v1/communication/oauth", { config: manage, schema: { tags, summary: "Anmeldung des Postfachs beim Mailanbieter, ohne Geheimnis und Token" } }, async (req) => db.asPrincipal(requirePrincipal(req), view));

  app.put("/api/v1/communication/oauth", {
    config: manage,
    schema: {
      tags, summary: "Eigene Client-Kennung für Microsoft 365 oder Google sichern; verlangt If-Match (W/\"0\" beim ersten Mal). Geänderte Angaben trennen die Verbindung",
      body: {
        type: "object", additionalProperties: false, required: ["provider", "directory", "clientId", "account"],
        properties: {
          provider: { type: "string", enum: ["microsoft", "google"] }, directory: { type: "string", maxLength: 253 }, clientId: { type: "string", maxLength: 300 },
          clientSecret: { type: "string", maxLength: 500, description: "Fehlt = unverändert. Wird nie ausgeliefert." }, account: { type: "string", maxLength: 254 },
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as RegistrationBody;
    const next = { provider: b.provider, directory: b.provider === "google" ? "" : b.directory.trim().toLowerCase(), client_id: b.clientId.trim(), account: b.account.trim().toLowerCase() };
    return db.asPrincipal(p, async (c) => {
      const before = (await c.query("SELECT * FROM mail_oauth FOR UPDATE")).rows[0] as Registration | undefined;
      if (!req.headers["if-match"]) throw new AppError(428, "PRECONDITION_REQUIRED");
      if (req.headers["if-match"] !== `W/"${before?.version ?? 0}"`) throw new AppError(412, "CONFLICT_VERSION");
      const issues: Issue[] = [];
      if (!next.client_id) issues.push({ field: "clientId", code: "REQUIRED" });
      if (!isEmail(next.account)) issues.push({ field: "account", code: "INVALID_EMAIL" });
      if (next.provider === "microsoft" && !DIRECTORY.test(next.directory)) issues.push({ field: "directory", code: "MAIL_DIRECTORY" });
      // Ein Geheimnis gehört zu genau einer Client-Kennung
      if (!b.clientSecret?.trim() && (!before || before.client_id !== next.client_id || before.provider !== next.provider)) issues.push({ field: "clientSecret", code: "MAIL_SECRET_AGAIN" });
      assertValid(issues);
      const secret = b.clientSecret?.trim() ? seal(b.clientSecret.trim(), p.tenantId, "client", config) : before!.client_secret;
      const values = [next.provider, next.directory, next.client_id, secret, next.account];
      if (!before) {
        await c.query("INSERT INTO mail_oauth (provider, directory, client_id, client_secret, account, tenant_id) VALUES ($1,$2,$3,$4,$5,$6)", [...values, p.tenantId]);
        await c.query("INSERT INTO mail_oauth_token (tenant_id) VALUES ($1)", [p.tenantId]);
      } else {
        await c.query("UPDATE mail_oauth SET provider = $1, directory = $2, client_id = $3, client_secret = $4, account = $5", values);
        const t = (await tokenRow(c, "FOR UPDATE"))!;
        const moved = (["provider", "directory", "client_id", "account"] as const).some((k) => before[k] !== next[k]);
        if (moved) await setToken(c, { ...LOGIN, ...NO_FLOW });
        // War nur das Geheimnis abgelaufen, gilt die erteilte Zustimmung weiter
        else if (b.clientSecret && t.status === "reauth" && t.error === "invalid_client" && t.refresh_token) await setToken(c, { status: "connected", error: "" });
      }
      if (b.clientSecret?.trim()) await audit(c, p.tenantId, p.userId, "password_changed", "mail_oauth", null, { channel: { new: "OAuth 2" } });
      return view(c);
    });
  });

  app.post("/api/v1/communication/oauth/start", { config: strict, schema: { tags, summary: "Anmeldung beim Mailanbieter beginnen; liefert die Adresse, die der Browser öffnet" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const state = `${p.tenantId}.${newToken()}`, browser = newToken(), verifier = newToken();
    const location = await db.asPrincipal(p, async (c) => {
      const r = await registration(c);
      if (!r) throw new AppError(409, "MAIL_OAUTH_MISSING");
      await setToken(c, { flow_state: sha256(state), flow_browser: sha256(browser), flow_verifier: seal(verifier, p.tenantId, "verifier", config), flow_user: p.userId, flow_expires_at: new Date(Date.now() + FLOW_MINUTES * 60_000) });
      const e = endpointsOf(r.provider, r.directory, config), url = new URL(e.authorize);
      for (const [key, value] of Object.entries({
        client_id: r.client_id, response_type: "code", redirect_uri: redirectUri(config), scope: e.scopes.join(" "), state, login_hint: r.account,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...e.extra,
      })) url.searchParams.set(key, value);
      return url.href;
    });
    reply.setCookie(cookieName, browser, cookie);
    return { location };
  });

  /**
   * Rückkehr vom Anbieter. Das Sitzungscookie (SameSite=Strict) fehlt bei diesem Seitenwechsel; Beleg sind der einmalige state
   * und das eigene Cookie desselben Browsers. Der Mandant steht im state, sein Geheimnis prüft die Datenbankzeile dieses Mandanten.
   */
  app.get("/api/v1/communication/oauth/callback", {
    config: { public: true, rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: { tags, summary: "Rücksprung vom Mailanbieter", querystring: { type: "object", additionalProperties: true } },
  }, async (req, reply) => {
    const { state, code, error } = req.query as Record<string, unknown>, browser = req.cookies[cookieName];
    reply.clearCookie(cookieName, cookie);
    const back = (result: string) => reply.redirect(new URL(`/#/communication/account?oauth=${result}`, config.publicUrl).href);
    const tenantId = typeof state === "string" ? /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.[\w-]{43}$/.exec(state)?.[1] : undefined;
    if (!tenantId || !browser) return back("expired");
    const system = systemPrincipal(tenantId);
    const flow = await db.asPrincipal(system, async (c) => {
      const t = await tokenRow(c, "FOR UPDATE");
      if (!t?.flow_state || t.flow_state !== sha256(state as string) || t.flow_browser !== sha256(browser) || t.flow_expires_at! < new Date()) return null;
      await setToken(c, NO_FLOW);
      // Wer in der Zwischenzeit das Recht verloren hat, verbindet nichts mehr
      if (!(await staffWith(c, "tenant.write")).includes(t.flow_user!)) return null;
      return { user: t.flow_user!, verifier: unseal(t.flow_verifier!, tenantId, "verifier", config), registration: (await registration(c))! };
    });
    if (!flow) return back("expired");
    if (error !== undefined || typeof code !== "string" || !code) return back("denied");
    const r = flow.registration;
    let granted: Granted;
    try { granted = await tokenRequest(r, config, { grant_type: "authorization_code", code, redirect_uri: redirectUri(config), code_verifier: flow.verifier }); }
    catch (e) {
      req.log.warn({ reason: e instanceof Refused ? e.code : "Netz" }, "Anmeldung am Postfach fehlgeschlagen");
      return back(e instanceof Refused ? (e.code === "invalid_client" ? "secret" : "refused") : "unreachable");
    }
    // Die Person kann beim Anbieter einzelne Berechtigungen abwählen
    const got = new Set((granted.scope ?? "").toLowerCase().split(/\s+/));
    if (granted.scope !== null && endpointsOf(r.provider, r.directory, config).scopes.some((s) => s !== "offline_access" && !got.has(s.toLowerCase()))) return back("scope");
    if (!granted.refresh) return back("offline");
    const stored = await db.asPrincipal(system, async (c) => {
      await c.query("SELECT set_config('app.user_id', $1, true)", [flow.user]); // im Protokoll der Person zuordnen
      if ((await registration(c))!.version !== r.version) return false;
      await setToken(c, {
        ...LOGIN, status: "connected", bound_origin: config.publicUrl.origin, refresh_token: seal(granted.refresh!, tenantId, "refresh", config), access_token: seal(granted.access, tenantId, "access", config),
        access_expires_at: new Date(Date.now() + granted.seconds * 1000), connected_by: flow.user, connected_at: new Date(),
      });
      // Wartende Nachrichten nicht erst nach Ablauf ihrer Pause senden
      await c.query("UPDATE job SET run_at = now() WHERE kind = 'mail.send' AND status = 'queued' AND run_at > now()");
      return true;
    });
    return back(stored ? "ok" : "expired");
  });

  app.post("/api/v1/communication/oauth/test", { config: strict, schema: { tags, summary: "Mit dem Zugriffstoken bei SMTP und IMAP anmelden; sendet nichts" } }, async (req) => {
    const p = requirePrincipal(req);
    const settings = (await db.asPrincipal(p, (c) => c.query("SELECT * FROM mail_settings"))).rows[0] as MailSettings;
    let access: MailAccess;
    try { access = await mailAccess(db, p.tenantId, config); } catch (e) { const failed = { ok: false, detail: describe(e) }; return { smtp: failed, imap: failed }; }
    const attempt = async (run: ConnectionTest) => { try { await run({ ...settings, auth_method: "oauth" }, access); return { ok: true, detail: "" }; } catch (e) { return { ok: false, detail: describe(e) }; } };
    const [smtp, imap] = await Promise.all([attempt(tests.smtp), attempt(tests.imap)]);
    await db.asPrincipal(p, (c) => c.query("UPDATE mail_oauth_token SET smtp_verified_at = CASE WHEN $1 THEN now() END, imap_verified_at = CASE WHEN $2 THEN now() END WHERE status = 'connected'", [smtp.ok, imap.ok]));
    if (!smtp.ok && !imap.ok) await dropAccess(db, p.tenantId);
    return { smtp, imap };
  });

  app.post("/api/v1/communication/oauth/disconnect", { config: strict, schema: { tags, summary: "Verbindung trennen: Token löschen und, wo der Anbieter das vorsieht, widerrufen" } }, async (req) => {
    const p = requirePrincipal(req);
    const old = await db.asPrincipal(p, async (c) => {
      const r = await registration(c), t = await tokenRow(c, "FOR UPDATE");
      if (!r || !t) throw new AppError(404, "NOT_FOUND");
      await setToken(c, { ...LOGIN, ...NO_FLOW });
      const revoke = endpointsOf(r.provider, r.directory, config).revoke;
      return revoke && t.refresh_token && t.bound_origin === config.publicUrl.origin ? { revoke, token: unseal(t.refresh_token, p.tenantId, "refresh", config) } : null;
    });
    // Gelöscht ist es in jedem Fall; ob der Widerruf ankam, sagt die Antwort
    const revoked = old ? await outbound(config, old.revoke, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: old.token }).toString() }).then((r) => r.status === 200, () => false) : null;
    return { ...(await db.asPrincipal(p, view)), revoked };
  });
}
