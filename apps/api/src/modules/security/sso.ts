import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as oidc from "openid-client";
import type { Config } from "../../config.ts";
import { decrypt, encrypt, newToken, sha256 } from "../../crypto.ts";
import { audit, type Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { domainOf } from "../communication/mail.ts";
import { idOf, idParams } from "../rest.ts";
import { body, requireAuth, str, strict, type SecurityContext } from "./context.ts";
import { accountById, assertAccountControl, assertAttemptsLeft, checkCode, clearFailures, factorMethods, hasFactor, recordFailure } from "./factors.ts";
import { guardedFetch } from "./net.ts";
import { enterTenant, notifyPerson, record } from "./notice.ts";
import { passkeyResponse, requestPasskey, verifyPasskey, type PasskeyAnswer } from "./passkeys.ts";
import { markConfirmed } from "./session.ts";

const FLOW_MINUTES = 10;
/** Höchstes Alter der Anmeldung beim Anbieter, wenn sie als frische Bestätigung zählen soll */
const CONFIRM_SECONDS = 300;

export interface Provider { id: string; tenant_id: string; kind: "entra" | "oidc"; name: string; issuer: string; directory_id: string | null; client_id: string; client_secret: string; trust_mfa: boolean; active: boolean }
type Mode = "login" | "invite" | "link" | "confirm";
interface Flow { id: string; provider_id: string; mode: Mode; nonce: string; verifier: string; user_id: string | null; session_id: string | null; invite_hash: string | null }

const secretContext = (tenantId: string) => `${tenantId}:sso`;
export const sealSecret = (value: string, tenantId: string, config: Config) => encrypt(value, config.encryptionKey, secretContext(tenantId));
export const callbackUrl = (config: Config) => new URL("/api/v1/auth/sso/callback", config.publicUrl).href;
export const entraIssuer = (directoryId: string) => `https://login.microsoftonline.com/${directoryId}/v2.0`;

/** Lädt die Beschreibung des Anbieters und richtet den Client ein. Wirft SSO_UNREACHABLE ohne Einzelheiten aus fremden Antworten. */
export async function connect(provider: Provider, config: Config): Promise<oidc.Configuration> {
  const secret = decrypt(provider.client_secret, config.encryptionKey, secretContext(provider.tenant_id));
  const fetcher = guardedFetch(config) as oidc.CustomFetch;
  try {
    const found = await oidc.discovery(new URL(provider.issuer), provider.client_id, secret, undefined, {
      [oidc.customFetch]: fetcher, timeout: 10, ...(config.ssoPrivateHosts ? { execute: [oidc.allowInsecureRequests] } : {}),
    });
    const server = found.serverMetadata();
    const methods = server.token_endpoint_auth_methods_supported;
    const auth = methods && !methods.includes("client_secret_post") ? oidc.ClientSecretBasic(secret) : oidc.ClientSecretPost(secret);
    const client = new oidc.Configuration(server, provider.client_id, secret, auth);
    client[oidc.customFetch] = fetcher;
    client.timeout = 10;
    if (config.ssoPrivateHosts) oidc.allowInsecureRequests(client);
    // Ohne diese Zeile verlässt sich die Bibliothek beim Code-Ablauf auf TLS und prüft die Signatur des ID-Tokens nicht
    oidc.enableNonRepudiationChecks(client);
    return client;
  } catch { throw new AppError(502, "SSO_UNREACHABLE"); }
}

interface Identity { subject: string; email: string; emailTrusted: boolean; authTime: Date | null }
/** Fachliche Prüfung nach Signatur, Aussteller, Empfänger, Ablauf und nonce (die prüft die Bibliothek). */
function identityOf(provider: Provider, claims: oidc.IDToken): Identity {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const authTime = typeof claims.auth_time === "number" ? new Date(claims.auth_time * 1000) : null;
  if (provider.kind === "entra") {
    // Aussteller allein genügt nicht: das Token muss aus genau diesem Verzeichnis stammen
    if (text(claims.tid).toLowerCase() !== provider.directory_id || !text(claims.oid)) throw new AppError(401, "SSO_REJECTED");
    return { subject: text(claims.oid), email: (text(claims.preferred_username) || text(claims.email)).toLowerCase(), emailTrusted: true, authTime };
  }
  return { subject: claims.sub, email: text(claims.email).toLowerCase(), emailTrusted: claims.email_verified === true, authTime };
}

export async function ssoRoutes(app: FastifyInstance, { db, config, sessions }: SecurityContext) {
  const tags = ["auth"];
  const cookieName = `${sessions.prefix}nexora-sso`;
  // Lax: die Rückkehr vom Anbieter ist ein Seitenwechsel von einer fremden Adresse
  const cookieOptions = { path: "/", httpOnly: true, sameSite: "lax", secure: sessions.secure, maxAge: FLOW_MINUTES * 60 } as const;

  const providerById = async (c: Client, id: string, tenantId?: string) => {
    const { rows } = await c.query("SELECT * FROM sso_provider WHERE id = $1 AND active AND ($2::uuid IS NULL OR tenant_id = $2)", [id, tenantId ?? null]);
    if (!rows[0]) throw new AppError(404, "SSO_UNKNOWN");
    return rows[0] as Provider;
  };

  /** Beginnt den Umweg über den Anbieter und liefert dessen Adresse. */
  async function begin(reply: FastifyReply, provider: Provider, mode: Mode, extra: { userId?: string; sessionId?: string; inviteHash?: string; loginHint?: string } = {}): Promise<string> {
    const client = await connect(provider, config);
    const state = newToken(), browser = newToken(), nonce = newToken(), verifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(client, {
      redirect_uri: callbackUrl(config), scope: "openid email profile", state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
      ...(mode === "confirm" ? { prompt: "login", max_age: "0" } : {}), ...(extra.loginHint ? { login_hint: extra.loginHint } : {}),
    });
    if (url.protocol !== "https:" && !config.ssoPrivateHosts) throw new AppError(502, "SSO_UNREACHABLE");
    await db.asAuth(async (c) => {
      await c.query("DELETE FROM sso_flow WHERE expires_at < now()");
      await c.query(
        `INSERT INTO sso_flow (provider_id, mode, state_hash, browser_hash, nonce, verifier, user_id, session_id, invite_hash, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(mins => $10))`,
        [provider.id, mode, sha256(state), sha256(browser), nonce, encrypt(verifier, config.encryptionKey, `sso-flow:${provider.id}`), extra.userId ?? null, extra.sessionId ?? null, extra.inviteHash ?? null, FLOW_MINUTES]);
    });
    reply.setCookie(cookieName, browser, cookieOptions);
    return url.href;
  }

  app.get("/api/v1/auth/methods", { config: { public: true, background: true }, schema: { tags, summary: "Welche Wege die Anmeldeseite anbieten soll, dazu Impressum und Datenschutzhinweise des Betreibers" } }, async () =>
    ({ sso: (await db.asAuth((c) => c.query("SELECT 1 FROM sso_provider WHERE active LIMIT 1"))).rowCount! > 0, imprintUrl: config.legalLinks?.imprint ?? null, privacyUrl: config.legalLinks?.privacy ?? null }));

  app.post("/api/v1/auth/sso/lookup", { config: { public: true, ...strict }, schema: { tags, summary: "Firmenanmeldung zur E-Mail-Domäne; nur bestätigte Domänen", body: body(["email"], { email: str(254) }) } }, async (req, reply) => {
    const email = (req.body as { email: string }).email.trim().toLowerCase();
    const provider = await db.asAuth(async (c) => (await c.query(
      "SELECT p.* FROM sso_domain d JOIN sso_provider p ON p.id = d.provider_id WHERE d.domain = $1 AND d.confirmed_at IS NOT NULL AND p.active", [domainOf(email)])).rows[0] as Provider | undefined);
    if (!provider) throw new AppError(404, "SSO_UNKNOWN");
    return { location: await begin(reply, provider, "login", { loginHint: email }) };
  });

  // Als Lesezeichen oder Verknüpfung im Firmenportal gedacht
  app.get("/api/v1/auth/sso/:id/start", { config: { public: true, ...strict }, schema: { tags, summary: "Firmenanmeldung über einen festen Link beginnen", params: idParams } }, async (req, reply) => {
    try { return await reply.redirect(await begin(reply, await db.asAuth((c) => providerById(c, idOf(req))), "login")); } catch (e) { return failed(reply, e); }
  });

  // ── Einladung über die Firmenanmeldung annehmen ──
  const invited = async (c: Client, token: string) => {
    const { rows } = await c.query("SELECT t.tenant_id, t.user_id, u.email FROM auth_token t JOIN app_user u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.expires_at > now()", [sha256(token)]);
    if (!rows[0]) throw new AppError(400, "LINK_INVALID");
    return rows[0] as { tenant_id: string; user_id: string; email: string };
  };
  app.post("/api/v1/auth/sso/invite", { config: { public: true, ...strict }, schema: { tags, summary: "Firmenanmeldungen zu einem Einmal-Link", body: body(["token"], { token: str(100) }) } }, async (req) => db.asAuth(async (c) => {
    const invite = await invited(c, (req.body as { token: string }).token);
    return { value: (await c.query("SELECT id, name, kind FROM sso_provider WHERE tenant_id = $1 AND active ORDER BY name", [invite.tenant_id])).rows };
  }));
  app.post("/api/v1/auth/sso/:id/invite", { config: { public: true, ...strict }, schema: { tags, summary: "Einladung mit der Firmenanmeldung annehmen", params: idParams, body: body(["token"], { token: str(100) }) } }, async (req, reply) => {
    const { token } = req.body as { token: string };
    const { provider, invite } = await db.asAuth(async (c) => { const invite = await invited(c, token); return { invite, provider: await providerById(c, idOf(req), invite.tenant_id) }; });
    return { location: await begin(reply, provider, "invite", { inviteHash: sha256(token), userId: invite.user_id, loginHint: invite.email }) };
  });

  // ── Eigenes Konto ──
  app.post("/api/v1/me/sso/:id/link", { config: strict, schema: { tags: ["me"], summary: "Eigenen Zugang mit der Firmenanmeldung verknüpfen; verlangt eine frische Bestätigung", params: idParams } }, async (req, reply) => {
    const { p, auth } = requireAuth(req);
    const provider = await db.asAuth((c) => providerById(c, idOf(req), p.tenantId));
    return { location: await begin(reply, provider, "link", { userId: p.userId, sessionId: auth.sessionId }) };
  });
  app.delete("/api/v1/me/sso/:id", { config: strict, schema: { tags: ["me"], summary: "Verknüpfung mit der Firmenanmeldung lösen", params: idParams } }, async (req) => {
    const { p, auth } = requireAuth(req);
    await db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      const a = await accountById(c, p.userId);
      // Sonst bliebe kein Weg mehr hinein
      if (a.password_hash === null && a.passkeys === 0) throw new AppError(409, "SSO_ONLY_LOGIN");
      if (!(await c.query("DELETE FROM user_identity WHERE provider_id = $1 AND user_id = $2 AND tenant_id = $3", [idOf(req), p.userId, p.tenantId])).rowCount) throw new AppError(404, "NOT_FOUND");
      await c.query("DELETE FROM app_session WHERE user_id = $1 AND provider_id = $2 AND id <> $3", [p.userId, idOf(req), auth.sessionId]);
    }, p);
    return { ok: true };
  });
  app.post("/api/v1/me/confirm/sso", { config: strict, schema: { tags: ["me"], summary: "Durch neue Anmeldung beim Anbieter bestätigen", body: body(["id"], { id: { type: "string", format: "uuid" } }) } }, async (req, reply) => {
    const { p, auth } = requireAuth(req);
    const provider = await db.asAuth((c) => providerById(c, (req.body as { id: string }).id, p.tenantId));
    return { location: await begin(reply, provider, "confirm", { userId: p.userId, sessionId: auth.sessionId }) };
  });

  // ── Rückkehr vom Anbieter ──
  const failed = (reply: FastifyReply, error: unknown) => {
    const code = error instanceof AppError ? error.code : "SSO_REJECTED";
    return reply.redirect(`/?sso=${code}`);
  };

  app.get("/api/v1/auth/sso/callback", { config: { public: true, ...strict }, schema: { tags, summary: "Rücksprung vom Anbieter der Firmenanmeldung", querystring: { type: "object", additionalProperties: true } } }, async (req, reply) => {
    try {
      const { state } = req.query as { state?: unknown };
      const browser = req.cookies[cookieName];
      reply.clearCookie(cookieName, cookieOptions);
      if (typeof state !== "string" || !browser) throw new AppError(400, "SSO_EXPIRED");
      const found = await db.asAuth(async (c) => {
        const { rows } = await c.query("DELETE FROM sso_flow WHERE state_hash = $1 AND browser_hash = $2 AND NOT waiting AND expires_at > now() RETURNING *", [sha256(state), sha256(browser)]);
        if (!rows[0]) throw new AppError(400, "SSO_EXPIRED");
        return { flow: rows[0] as Flow, provider: await providerById(c, rows[0].provider_id) };
      });
      return await reply.redirect(await finish(req, reply, found.flow, found.provider, state));
    } catch (e) {
      if (!(e instanceof AppError)) req.log.warn({ reason: (e as Error).name }, "Firmenanmeldung abgelehnt");
      return failed(reply, e);
    }
  });

  async function finish(req: FastifyRequest, reply: FastifyReply, flow: Flow, provider: Provider, state: string): Promise<string> {
    const client = await connect(provider, config);
    const current = new URL(req.url, config.publicUrl);
    const tokens = await oidc.authorizationCodeGrant(client, current, {
      expectedState: state, expectedNonce: flow.nonce, pkceCodeVerifier: decrypt(flow.verifier, config.encryptionKey, `sso-flow:${provider.id}`), idTokenExpected: true,
      ...(flow.mode === "confirm" ? { maxAge: CONFIRM_SECONDS } : {}),
    });
    const identity = identityOf(provider, tokens.claims()!);
    // Ablehnungen gehören ins Protokoll, das ein geworfener Fehler wieder verwerfen würde
    const outcome = await db.asAuth(async (c): Promise<{ location: string } | { refused: string }> => {
      await enterTenant(c, provider.tenant_id);
      const refuse = async (code: string, userId: string | null = null) => {
        await record(c, provider.tenant_id, userId, "sso_refused", "app_user", userId, { provider: provider.name, reason: code });
        return { refused: code };
      };
      const known = (await c.query("SELECT user_id FROM user_identity WHERE provider_id = $1 AND subject = $2", [provider.id, identity.subject])).rows[0]?.user_id as string | undefined;

      if (flow.mode === "confirm") {
        if (!known || known !== flow.user_id) return refuse("SSO_OTHER_PERSON", flow.user_id);
        await markConfirmed(c, flow.session_id!, provider.trust_mfa);
        return { location: "/?sso=confirmed" };
      }
      if (flow.mode === "link") {
        if (known && known !== flow.user_id) return refuse("SSO_ALREADY_LINKED", flow.user_id);
        if (!known) await link(c, provider, flow.user_id!, identity);
        return { location: "/#/profile" };
      }

      let userId = known;
      if (flow.mode === "invite") {
        const invite = (await c.query(
          "SELECT t.user_id, u.email FROM auth_token t JOIN app_user u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.tenant_id = $2 AND t.expires_at > now() FOR UPDATE OF t", [flow.invite_hash, provider.tenant_id])).rows[0];
        if (!invite) return refuse("LINK_INVALID");
        if (known && known !== invite.user_id) return refuse("SSO_ALREADY_LINKED", invite.user_id);
        // Schutz vor Versehen: mit dem falschen Firmenkonto angemeldet
        if (identity.email !== invite.email) return refuse("SSO_EMAIL_MISMATCH", invite.user_id);
        if (!known) await link(c, provider, invite.user_id, identity);
        await c.query("DELETE FROM auth_token WHERE user_id = $1", [invite.user_id]);
        userId = invite.user_id;
      }
      if (!userId) {
        const open = await pendingInvitation(c, provider, identity);
        if (!open) return refuse("SSO_NOT_LINKED");
        await link(c, provider, open, identity);
        await c.query("DELETE FROM auth_token WHERE user_id = $1", [open]);
        userId = open;
      }
      const member = (await c.query("SELECT id FROM membership WHERE user_id = $1 AND tenant_id = $2 AND active", [userId, provider.tenant_id])).rows[0];
      if (!member) return refuse("SSO_NOT_LINKED", userId);
      await c.query("UPDATE user_identity SET last_login_at = now(), email = $3 WHERE provider_id = $1 AND user_id = $2", [provider.id, userId, identity.email]);

      if (hasFactor(await accountById(c, userId)) && !provider.trust_mfa) {
        const browser = newToken();
        await c.query(
          "INSERT INTO sso_flow (provider_id, mode, state_hash, browser_hash, nonce, verifier, user_id, waiting, expires_at) VALUES ($1,'login',$2,$3,'','',$4,true, now() + make_interval(mins => $5))",
          [provider.id, sha256(newToken()), sha256(browser), userId, FLOW_MINUTES]);
        reply.setCookie(cookieName, browser, cookieOptions);
        return { location: "/?sso=MFA_REQUIRED" };
      }
      await login(c, req, reply, provider, userId, member.id, provider.trust_mfa, identity.authTime);
      return { location: "/" };
    });
    if ("refused" in outcome) throw new AppError(401, outcome.refused);
    return outcome.location;
  }

  async function login(c: Client, req: FastifyRequest, reply: FastifyReply, provider: Provider, userId: string, membershipId: string, mfa: boolean, confirmedAt: Date | null) {
    await sessions.start(c, req, reply, { userId, membershipId, method: "sso", mfa, confirmedAt: confirmedAt && confirmedAt < new Date() ? confirmedAt : null, providerId: provider.id });
    await record(c, provider.tenant_id, userId, "login", "app_user", userId, { method: "sso", provider: provider.name });
  }

  async function link(c: Client, provider: Provider, userId: string, identity: Identity) {
    await enterTenant(c, provider.tenant_id, userId);
    await c.query("INSERT INTO user_identity (tenant_id, provider_id, user_id, subject, email) VALUES ($1,$2,$3,$4,$5)", [provider.tenant_id, provider.id, userId, identity.subject, identity.email.slice(0, 254)]);
    await notifyPerson(c, config, { tenantId: provider.tenant_id, userId }, "sso_linked", provider.name);
  }

  /**
   * Ohne Einmal-Link nur für nie benutzte Einladungen: bestätigte Domäne, vom Anbieter zugesicherte Adresse, kein Passwort, kein Passkey, kein anderer Mandant.
   * Ein Konto, das schon jemand benutzt, wird nie still verknüpft; das geht nur angemeldet im eigenen Profil.
   */
  async function pendingInvitation(c: Client, provider: Provider, identity: Identity): Promise<string | null> {
    if (!identity.email || !identity.emailTrusted) return null;
    const { rows } = await c.query(
      `SELECT u.id FROM app_user u JOIN membership m ON m.user_id = u.id AND m.tenant_id = $1 AND m.active
       WHERE u.email = $2 AND u.password_hash IS NULL
         AND EXISTS (SELECT 1 FROM auth_token t WHERE t.user_id = u.id AND t.tenant_id = $1 AND t.expires_at > now())
         AND EXISTS (SELECT 1 FROM sso_domain d WHERE d.provider_id = $3 AND d.domain = $4 AND d.confirmed_at IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM passkey k WHERE k.user_id = u.id) AND NOT EXISTS (SELECT 1 FROM user_identity i WHERE i.user_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM membership x WHERE x.user_id = u.id AND x.tenant_id <> $1)`, [provider.tenant_id, identity.email, provider.id, domainOf(identity.email)]);
    return rows[0]?.id ?? null;
  }

  // ── Zweiter Faktor nach der Firmenanmeldung ──
  const waiting = async (c: Client, req: FastifyRequest) => {
    const { rows } = await c.query("SELECT f.id, f.user_id, f.provider_id FROM sso_flow f WHERE f.browser_hash = $1 AND f.waiting AND f.expires_at > now()", [sha256(req.cookies[cookieName] ?? "")]);
    if (!rows[0]) throw new AppError(401, "SSO_EXPIRED");
    return { ...rows[0], provider: await providerById(c, rows[0].provider_id) } as { id: string; user_id: string; provider: Provider };
  };
  app.post("/api/v1/auth/sso/pending", { config: { public: true, ...strict }, schema: { tags, summary: "Ausstehender zweiter Faktor nach der Firmenanmeldung" } }, async (req) => db.asAuth(async (c) => {
    const flow = await waiting(c, req);
    const a = await accountById(c, flow.user_id);
    return { ...factorMethods(a), ...(a.passkeys ? { request: await requestPasskey(c, config, "factor", a.id, null) } : {}) };
  }));
  app.post("/api/v1/auth/sso/complete", { config: { public: true, ...strict }, schema: { tags, summary: "Firmenanmeldung mit dem zweiten Faktor abschließen", body: body([], { code: str(20), passkey: passkeyResponse }) } }, async (req, reply) => {
    const b = req.body as { code?: string; passkey?: PasskeyAnswer };
    const ok = await db.asAuth(async (c) => {
      const flow = await waiting(c, req);
      const a = await accountById(c, flow.user_id);
      await assertAttemptsLeft(c, a.email, req.ip);
      let passed: boolean;
      if (b.passkey) {
        const result = await verifyPasskey(c, config, "factor", b.passkey, null, a.id);
        passed = !("refused" in result);
      } else {
        const used = await checkCode(c, config, a, b.code ?? "");
        passed = used !== null;
        if (used === "recovery") await notifyPerson(c, config, { tenantId: flow.provider.tenant_id, userId: a.id }, "recovery_used");
      }
      const member = (await c.query("SELECT id FROM membership WHERE user_id = $1 AND tenant_id = $2 AND active", [a.id, flow.provider.tenant_id])).rows[0];
      if (!passed || !member) {
        await recordFailure(c, a.email, req.ip);
        await audit(c, flow.provider.tenant_id, null, "login_failed", "app_user", a.id);
        return false;
      }
      await c.query("DELETE FROM sso_flow WHERE id = $1", [flow.id]);
      await clearFailures(c, a.email, req.ip);
      await login(c, req, reply, flow.provider, a.id, member.id, true, new Date(Date.now() - 1000));
      return true;
    });
    if (!ok) throw new AppError(401, "AUTH_INVALID");
    reply.clearCookie(cookieName, cookieOptions);
    return { ok: true };
  });
}
