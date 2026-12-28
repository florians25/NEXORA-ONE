import type { FastifyInstance, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { validatePassword } from "@nexora/domain";
import { portalUrl, siteUrl, type Config } from "../config.ts";
import { csrfToken, hashPassword, safeEqual, sha256, verifyPassword } from "../crypto.ts";
import { audit, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid, errorBody, pickLang } from "../errors.ts";
import { effectiveMode, loadSettings, queueAccountLink } from "./communication/mail.ts";
import { issueInvite } from "./provisioning.ts";
import { accountRoutes } from "./security/account.ts";
import { body, str, strict, type AuthState } from "./security/context.ts";
import { accountByEmail, assertAttemptsLeft, checkCode, clearFailures, factorMethods, hasFactor, recordFailure } from "./security/factors.ts";
import { requireFeature, tenantFeatures, type Feature } from "./security/features.ts";
import { enterTenant, notifyPerson, record } from "./security/notice.ts";
import { oauthRoutes } from "./security/oauth.ts";
import { passkeyResponse, passkeyRoutes, requestPasskey, verifyPasskey, type PasskeyAnswer } from "./security/passkeys.ts";
import { createSessions } from "./security/session.ts";
import { ssoRoutes } from "./security/sso.ts";
import { allowedWhileEnrolling, sensitive } from "./security/step-up.ts";

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal | null;
    sessionId: string | null;
    auth: AuthState | null;
  }
  interface FastifyContextConfig {
    /** ohne Anmeldung erreichbar */
    public?: boolean;
    permission?: string;
    /** nur bei eingeschaltetem Funktionsschalter des Mandanten */
    feature?: Feature;
    /** automatische Abfrage der Oberfläche: zählt nicht als Aktivität, die Sitzung läuft trotzdem ab */
    background?: boolean;
  }
}

export function requirePrincipal(req: FastifyRequest): Principal {
  if (!req.principal) throw new AppError(401, "AUTH_REQUIRED");
  return req.principal;
}

export function requirePermission(p: Principal, permission: string) {
  if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN");
}

export const authPlugin = fp(async (app: FastifyInstance, { db, config }: { db: Database; config: Config }) => {
  const sessions = createSessions(db, config);
  app.decorateRequest("principal", null);
  app.decorateRequest("sessionId", null);
  app.decorateRequest("auth", null);

  app.addHook("onRequest", async (req, reply) => {
    const isMutation = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    const origin = req.headers.origin;
    if (isMutation && ((origin && origin !== siteUrl(config).origin) || req.headers["sec-fetch-site"] === "cross-site"))
      throw new AppError(403, "CSRF");

    const sent = sessions.tokenOf(req);
    if (sent) await sessions.load(req, sent.token, sent.bearer);
    const route = req.routeOptions.config;
    // Default deny: Jede Route ohne "public" verlangt eine Sitzung.
    if (route.public || req.is404) return;

    const principal = requirePrincipal(req);
    const auth = req.auth!;
    // CSRF betrifft nur Cookies; ein Token im Authorization-Kopf sendet kein Browser von selbst mit
    if (!sent!.bearer) {
      const key = req.headers["x-csrf-token"];
      if (isMutation) {
        if (typeof key !== "string" || !safeEqual(key, csrfToken(sent!.token))) {
          reply.header("x-csrf-token", "Required"); // OpenUI5 holt daraufhin selbst ein neues Token
          throw new AppError(403, "CSRF");
        }
      } else if (typeof key === "string" && key.toLowerCase() === "fetch") {
        reply.header("x-csrf-token", csrfToken(sent!.token));
      }
    }
    const url = req.routeOptions.url;
    if (auth.enroll && !allowedWhileEnrolling(req.method, url)) throw new AppError(403, "MFA_ENROLL_REQUIRED");
    if (route.permission) requirePermission(principal, route.permission);
    const rule = sensitive(req.method, url);
    for (const feature of [route.feature, rule?.feature]) if (feature) requireFeature(auth.features, feature);
    if (rule && !auth.fresh) throw new AppError(403, "STEP_UP_REQUIRED");
  });

  // ── Anmelden ──
  app.post("/api/v1/auth/login", {
    config: { public: true, ...strict },
    schema: {
      tags: ["auth"], summary: "Anmelden mit Passwort; mit zweitem Faktor antwortet der erste Schritt MFA_REQUIRED und nennt die möglichen Wege",
      body: body(["email", "password"], { email: str(254), password: str(256) }, { code: str(20), passkey: passkeyResponse }),
    },
  }, async (req, reply) => {
    const { password, code, passkey, ...rest } = req.body as { email: string; password: string; code?: string; passkey?: PasskeyAnswer };
    const email = rest.email.trim().toLowerCase();
    const user = await db.asAuth(async (c) => {
      await assertAttemptsLeft(c, email, req.ip);
      return accountByEmail(c, email);
    });
    const passwordOk = await verifyPassword(password, user?.password_hash ?? null);
    if (passwordOk && hasFactor(user!) && !code && !passkey) {
      const request = user!.passkeys ? await db.asAuth((c) => requestPasskey(c, config, "factor", user!.id, null)) : undefined;
      return reply.code(401).send({ ...errorBody(new AppError(401, "MFA_REQUIRED"), pickLang(req.headers["accept-language"])), factor: { ...factorMethods(user!), ...(request ? { request } : {}) } });
    }

    const ok = await db.asAuth(async (c) => {
      let verified = passwordOk, how = "password";
      const memberships = user ? (await c.query("SELECT id, tenant_id FROM membership WHERE user_id = $1 AND active ORDER BY ($2::boolean IS NOT NULL AND (partner_id IS NOT NULL) = $2) DESC, created_at", [user.id, sessions.customersOnly])).rows : [];
      const home = memberships[0];
      if (passwordOk && hasFactor(user!)) {
        if (passkey) {
          const result = await verifyPasskey(c, config, "factor", passkey, null, user!.id);
          verified = !("refused" in result);
          if ("refused" in result && result.refused === "counter" && home) await notifyPerson(c, config, { tenantId: home.tenant_id, userId: user!.id }, "passkey_counter", result.name);
          how = "password+passkey";
        } else {
          const used = await checkCode(c, config, user!, code!);
          verified = used !== null;
          how = `password+${used ?? "code"}`;
          if (used === "recovery" && home) await notifyPerson(c, config, { tenantId: home.tenant_id, userId: user!.id }, "recovery_used");
        }
      }
      if (!verified || !home) {
        await recordFailure(c, email, req.ip);
        for (const m of memberships) await audit(c, m.tenant_id, null, "login_failed", "app_user", user!.id);
        return false;
      }
      await clearFailures(c, email, req.ip);
      await sessions.start(c, req, reply, { userId: user!.id, membershipId: home.id, method: "password", mfa: hasFactor(user!), confirmedAt: new Date() });
      await record(c, home.tenant_id, user!.id, "login", "app_user", user!.id, { method: how });
      return true;
    });
    if (!ok) throw new AppError(401, "AUTH_INVALID");
    return { ok: true };
  });

  app.post("/api/v1/auth/passkey/options", { config: { public: true, ...strict }, schema: { tags: ["auth"], summary: "Anmeldung mit Passkey, ohne E-Mail-Adresse und Passwort" } }, async () =>
    db.asAuth((c) => requestPasskey(c, config, "login", null, null)));

  app.post("/api/v1/auth/passkey", { config: { public: true, ...strict }, schema: { tags: ["auth"], summary: "Mit Passkey anmelden", body: passkeyResponse } }, async (req, reply) => {
    // Eine Ablehnung muss gespeichert bleiben, deshalb Ergebnis statt Ausnahme innerhalb der Transaktion
    const error = await db.asAuth(async (c): Promise<string | null> => {
      const result = await verifyPasskey(c, config, "login", req.body as PasskeyAnswer, null, null);
      const home = result.userId && (await c.query("SELECT m.id, m.tenant_id FROM membership m WHERE m.user_id = $1 AND m.active ORDER BY ($2::boolean IS NOT NULL AND (m.partner_id IS NOT NULL) = $2) DESC, m.created_at LIMIT 1", [result.userId, sessions.customersOnly])).rows[0];
      if ("refused" in result) {
        if (home) {
          await record(c, home.tenant_id, null, result.refused === "counter" ? "passkey_counter" : "login_failed", "app_user", result.userId, { method: "passkey" });
          if (result.refused === "counter") await notifyPerson(c, config, { tenantId: home.tenant_id, userId: result.userId! }, "passkey_counter", result.name);
        }
        return "PASSKEY_REJECTED";
      }
      if (!home) return "PASSKEY_REJECTED";
      requireFeature(await tenantFeatures(c, home.tenant_id), "passkey_login");
      // Besitz des Geräts und Benutzerprüfung (Fingerabdruck, Gesicht, PIN) sind zwei Faktoren
      await sessions.start(c, req, reply, { userId: result.userId, membershipId: home.id, method: "passkey", mfa: true, confirmedAt: new Date() });
      await record(c, home.tenant_id, result.userId, "login", "app_user", result.userId, { method: "passkey" });
      return null;
    });
    if (error) throw new AppError(401, error);
    return { ok: true };
  });

  app.post("/api/v1/auth/logout", { schema: { tags: ["auth"], summary: "Abmelden; in der App wird das Gerät getrennt" } }, async (req, reply) => {
    await db.asAuth(async (c) => {
      if (req.auth!.grantId) await c.query("DELETE FROM app_grant WHERE id = $1", [req.auth!.grantId]);
      else await c.query("DELETE FROM app_session WHERE id = $1", [req.sessionId]);
    });
    sessions.clear(reply);
    return { ok: true };
  });

  app.post("/api/v1/auth/switch-tenant", {
    schema: { tags: ["auth"], summary: "Mandant wechseln", body: body(["tenantId"], { tenantId: { type: "string", format: "uuid" } }) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), auth = req.auth!;
    // Eine Firmenanmeldung und eine App gelten nur für den Mandanten, der sie eingerichtet bzw. bestätigt hat
    if (auth.method === "sso") throw new AppError(403, "SSO_TENANT_BOUND");
    if (auth.grantId) throw new AppError(403, "FORBIDDEN");
    await db.asAuth(async (c) => {
      const { rows } = await c.query("SELECT id FROM membership WHERE user_id = $1 AND tenant_id = $2 AND active", [p.userId, (req.body as { tenantId: string }).tenantId]);
      if (!rows[0]) throw new AppError(404, "NOT_FOUND");
      const old = (await c.query("DELETE FROM app_session WHERE id = $1 RETURNING confirmed_at, mfa", [req.sessionId])).rows[0];
      await sessions.start(c, req, reply, { userId: p.userId, membershipId: rows[0].id, method: auth.method, mfa: old.mfa, confirmedAt: old.confirmed_at });
    });
    return { ok: true };
  });

  app.post("/api/v1/auth/forgot", {
    config: { public: true, rateLimit: { max: 10, timeWindow: "10 minutes" } },
    schema: { tags: ["auth"], summary: "Einmal-Link für ein neues Passwort an die eigene Adresse anfordern; die Antwort verrät nicht, ob es den Zugang gibt", body: body(["email"], { email: str(254) }) },
  }, async (req, reply) => {
    const email = (req.body as { email: string }).email.trim().toLowerCase();
    // Gleich lange Antwort mit und ohne Zugang
    const wait = new Promise((done) => setTimeout(done, 400));
    await db.asAuth((c) => sendResetLink(c, email)).catch((err: unknown) => req.log.error({ err }, "Link für neues Passwort"));
    await wait;
    return reply.code(202).send({ ok: true });
  });
  async function sendResetLink(c: Client, email: string) {
    // Sperre je Zugang: gleichzeitige Anfragen erzeugen nur einen Link
    const user = (await c.query("SELECT id FROM app_user WHERE email = $1 AND password_hash IS NOT NULL FOR UPDATE", [email])).rows[0] as { id: string } | undefined;
    if (!user) return;
    const members = (await c.query("SELECT tenant_id, partner_id FROM membership WHERE user_id = $1 AND active", [user.id])).rows as { tenant_id: string; partner_id: string | null }[];
    // Bei mehreren Mandanten könnte der Betreiber des einen Postausgangs den Zugang zum anderen übernehmen
    if (members.length !== 1 || (await c.query("SELECT 1 FROM auth_token WHERE user_id = $1 AND created_at > now() - interval '5 minutes'", [user.id])).rowCount) return;
    const { tenant_id: tenantId, partner_id: partnerId } = members[0]!;
    await enterTenant(c, tenantId);
    const settings = await loadSettings(c);
    if (!settings || effectiveMode(settings, config) !== "live") return;
    const token = await issueInvite(c, user.id, tenantId, 60);
    await queueAccountLink(c, config, tenantId, user.id, partnerId ? portalUrl(config, `invite/${token}`) : new URL(`/#/invite/${token}`, config.publicUrl).href, "password_reset");
    await audit(c, tenantId, null, "password_requested", "app_user", user.id);
  }

  app.post("/api/v1/auth/accept-invite", {
    config: { public: true, ...strict },
    schema: { tags: ["auth"], summary: "Passwort über Einmal-Link setzen", body: body(["token", "password"], { token: str(100), password: str(1000) }) },
  }, async (req) => {
    const { token, password } = req.body as { token: string; password: string };
    await db.asAuth(async (c) => {
      const { rows } = await c.query(
        `SELECT t.user_id, t.tenant_id, u.email, u.password_hash IS NOT NULL AS known FROM auth_token t JOIN app_user u ON u.id = t.user_id
         WHERE t.token_hash = $1 AND t.expires_at > now() FOR UPDATE OF t`, [sha256(token)]);
      if (!rows[0]) throw new AppError(400, "LINK_INVALID");
      assertValid(validatePassword(password, rows[0].email));
      const { user_id: userId, tenant_id: tenantId } = rows[0];
      await c.query("UPDATE app_user SET password_hash = $2 WHERE id = $1", [userId, await hashPassword(password)]);
      await c.query("DELETE FROM auth_token WHERE user_id = $1", [userId]);
      await c.query("DELETE FROM app_session WHERE user_id = $1", [userId]);
      await audit(c, tenantId, userId, "password_set", "app_user", userId);
      if (rows[0].known) await notifyPerson(c, config, { tenantId, userId }, "password_set");
    });
    return { ok: true };
  });

  // ── Eigenes Konto ──
  app.get("/api/v1/me", { schema: { tags: ["me"], summary: "Angemeldeter Benutzer, Mandant und Rechte" } }, async (req) => {
    const p = requirePrincipal(req), auth = req.auth!;
    return db.asAuth(async (c) => {
      const u = (await c.query("SELECT id, email, display_name, language, theme, totp_enabled, has_second_factor(id) AS factor FROM app_user WHERE id = $1", [p.userId])).rows[0];
      const tenants = (await c.query("SELECT t.id, t.name FROM membership m JOIN tenant t ON t.id = m.tenant_id WHERE m.user_id = $1 AND m.active ORDER BY t.name", [p.userId])).rows;
      const roles = (await c.query("SELECT r.key, r.name FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = $1 ORDER BY r.key", [p.membershipId])).rows as { key: string; name: string }[];
      const partner = p.partnerId ? (await c.query("SELECT id, name FROM business_partner WHERE id = $1 AND tenant_id = $2", [p.partnerId, p.tenantId])).rows[0] : undefined;
      return {
        id: u.id, email: u.email, displayName: u.display_name, language: u.language, theme: u.theme, mfaEnabled: u.totp_enabled,
        tenant: tenants.find((t) => t.id === p.tenantId), tenants, external: p.partnerId !== null, ...(partner ? { partner } : {}), roles: roles.map((r) => r.key), permissions: [...p.permissions].sort(),
        // Namen eigener Rollen; Standardrollen übersetzt die Oberfläche
        roleNames: Object.fromEntries(roles.filter((r) => r.name).map((r) => [r.key, r.name])),
        secondFactor: u.factor, mfaDeadline: u.factor ? null : auth.deadline, mfaEnroll: auth.enroll, features: [...auth.features].sort(),
      };
    }, p);
  });

  app.patch("/api/v1/me", {
    schema: { tags: ["me"], summary: "Eigene Einstellungen", body: body([], { language: { enum: ["de", "en"] }, theme: { enum: ["auto", "light", "dark"] }, displayName: str(200) }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { language?: string; theme?: string; displayName?: string };
    await db.asAuth((c) => c.query(
      "UPDATE app_user SET language = coalesce($2, language), theme = coalesce($3, theme), display_name = coalesce($4, display_name) WHERE id = $1",
      [p.userId, b.language, b.theme, b.displayName?.trim()]), p);
    return { ok: true };
  });

  const context = { db, config, sessions };
  await app.register(accountRoutes, context);
  await app.register(passkeyRoutes, context);
  await app.register(ssoRoutes, context);
  await app.register(oauthRoutes, context);
});

/** Rechte einer internen Person, wie sie jetzt gelten; null, wenn der Zugang fehlt oder gesperrt ist */
export async function staffPrincipal(c: Client, tenantId: string, userId: string): Promise<Principal | null> {
  const m = (await c.query("SELECT m.id, coalesce(array_agg(DISTINCT x) FILTER (WHERE x IS NOT NULL), '{}') AS permissions FROM membership m LEFT JOIN membership_role mr ON mr.membership_id = m.id LEFT JOIN role r ON r.id = mr.role_id LEFT JOIN LATERAL unnest(r.permissions) x ON true WHERE m.user_id = $1 AND m.active AND m.partner_id IS NULL GROUP BY m.id", [userId])).rows[0];
  return m ? { tenantId, userId, membershipId: m.id, partnerId: null, permissions: new Set(m.permissions as string[]) } : null;
}
