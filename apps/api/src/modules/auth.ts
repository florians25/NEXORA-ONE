import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { validatePassword } from "@nexora/domain";
import { Secret, TOTP } from "otpauth";
import QRCode from "qrcode";
import { randomBytes } from "node:crypto";
import type { Config } from "../config.ts";
import { csrfToken, decrypt, encrypt, hashPassword, newToken, safeEqual, sha256, verifyPassword } from "../crypto.ts";
import { audit, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal | null;
    sessionId: string | null;
  }
  interface FastifyContextConfig {
    /** ohne Anmeldung erreichbar */
    public?: boolean;
    permission?: string;
    /** automatische Abfrage der Oberfläche: zählt nicht als Aktivität, die Sitzung läuft trotzdem ab */
    background?: boolean;
  }
}

const IDLE_HOURS = 8;
const ABSOLUTE_DAYS = 7;
const MAX_FAILURES_PER_SOURCE = 5;
const MAX_FAILURES_PER_ACCOUNT = 30;

export function requirePrincipal(req: FastifyRequest): Principal {
  if (!req.principal) throw new AppError(401, "AUTH_REQUIRED");
  return req.principal;
}

export function requirePermission(p: Principal, permission: string) {
  if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN");
}

const str = (maxLength: number, minLength = 1) => ({ type: "string", minLength, maxLength });
const body = (required: string[], properties: object, optional: object = {}) => ({
  type: "object", required, additionalProperties: false, properties: { ...properties, ...optional },
});

export const authPlugin = fp(async (app: FastifyInstance, { db, config }: { db: Database; config: Config }) => {
  const secure = config.publicUrl.protocol === "https:";
  const cookieName = secure ? "__Host-nexora" : "nexora";
  const cookieOptions = { path: "/", httpOnly: true, sameSite: "strict", secure } as const;

  app.decorateRequest("principal", null);
  app.decorateRequest("sessionId", null);

  app.addHook("onRequest", async (req, reply) => {
    const isMutation = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    const origin = req.headers.origin;
    if (isMutation && ((origin && origin !== config.publicUrl.origin) || req.headers["sec-fetch-site"] === "cross-site"))
      throw new AppError(403, "CSRF");

    const token = req.cookies[cookieName];
    if (token) await loadSession(req, token);
    const route = req.routeOptions.config;
    // Default deny: Jede Route ohne "public" verlangt eine Sitzung.
    if (route.public || req.is404) return;

    const principal = requirePrincipal(req);
    const sent = req.headers["x-csrf-token"];
    if (isMutation) {
      if (typeof sent !== "string" || !safeEqual(sent, csrfToken(token!))) {
        reply.header("x-csrf-token", "Required"); // OpenUI5 holt daraufhin selbst ein neues Token
        throw new AppError(403, "CSRF");
      }
    } else if (typeof sent === "string" && sent.toLowerCase() === "fetch") {
      reply.header("x-csrf-token", csrfToken(token!));
    }
    if (route.permission) requirePermission(principal, route.permission);
  });

  async function loadSession(req: FastifyRequest, token: string) {
    await db.asAuth(async (c) => {
      const { rows } = await c.query(
        `SELECT s.id, s.user_id, s.last_seen_at < now() - interval '1 minute' AS stale, m.id AS membership_id, m.tenant_id, m.partner_id,
                ARRAY(SELECT DISTINCT unnest(r.permissions) FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id) AS permissions
         FROM app_session s JOIN membership m ON m.id = s.membership_id AND m.active
         WHERE s.token_hash = $1 AND s.expires_at > now() AND s.last_seen_at > now() - make_interval(hours => $2)`,
        [sha256(token), IDLE_HOURS]);
      const s = rows[0];
      if (!s) return;
      if (s.stale && !req.routeOptions.config.background) await c.query("UPDATE app_session SET last_seen_at = now() WHERE id = $1", [s.id]);
      req.sessionId = s.id;
      req.principal = {
        tenantId: s.tenant_id, userId: s.user_id, membershipId: s.membership_id, partnerId: s.partner_id, permissions: new Set(s.permissions),
      };
    });
  }

  async function startSession(c: Client, req: FastifyRequest, reply: FastifyReply, userId: string, membershipId: string) {
    const token = newToken();
    await c.query("DELETE FROM app_session WHERE user_id = $1 AND expires_at < now()", [userId]);
    await c.query(
      "INSERT INTO app_session (token_hash, user_id, membership_id, user_agent, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5))",
      [sha256(token), userId, membershipId, (req.headers["user-agent"] ?? "").slice(0, 300), ABSOLUTE_DAYS]);
    reply.setCookie(cookieName, token, { ...cookieOptions, maxAge: ABSOLUTE_DAYS * 86400 });
  }

  const totp = (secret: string) => new TOTP({ issuer: "Nexora One", secret: Secret.fromBase32(secret) });

  /** Prüft TOTP (jeder Zeitschritt nur einmal) oder einen Wiederherstellungscode. */
  async function checkSecondFactor(c: Client, user: { id: string; totp_secret: string }, code: string): Promise<boolean> {
    const clean = code.replace(/[\s-]/g, "").toLowerCase();
    if (/^\d{6}$/.test(clean)) {
      const delta = totp(decrypt(user.totp_secret, config.encryptionKey, user.id)).validate({ token: clean, window: 1 });
      if (delta === null) return false;
      const step = Math.floor(Date.now() / 30_000) + delta;
      const used = await c.query("UPDATE app_user SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2", [user.id, step]);
      return used.rowCount === 1;
    }
    const recovery = await c.query("DELETE FROM recovery_code WHERE user_id = $1 AND code_hash = $2", [user.id, sha256(clean)]);
    return recovery.rowCount === 1;
  }

  const strict = { rateLimit: { max: 30, timeWindow: "1 minute" } };

  app.post("/api/v1/auth/login", {
    config: { public: true, ...strict },
    schema: { tags: ["auth"], summary: "Anmelden", body: body(["email", "password"], { email: str(254), password: str(256) }, { code: str(20) }) },
  }, async (req, reply) => {
    const { password, code, ...rest } = req.body as { email: string; password: string; code?: string };
    const email = rest.email.trim().toLowerCase();
    const user = await db.asAuth(async (c) => {
      const failures = await c.query(
        `SELECT count(*) FILTER (WHERE ip = $2)::int AS source, count(*)::int AS account FROM login_failure
         WHERE email = $1 AND at > now() - interval '15 minutes'`, [email, req.ip]);
      if (failures.rows[0].source >= MAX_FAILURES_PER_SOURCE || failures.rows[0].account >= MAX_FAILURES_PER_ACCOUNT)
        throw new AppError(429, "TOO_MANY_ATTEMPTS");
      return (await c.query("SELECT id, password_hash, totp_secret, totp_enabled FROM app_user WHERE email = $1", [email])).rows[0];
    });
    const passwordOk = await verifyPassword(password, user?.password_hash ?? null);
    if (passwordOk && user.totp_enabled && !code) throw new AppError(401, "MFA_REQUIRED");

    const ok = await db.asAuth(async (c) => {
      const verified = passwordOk && (!user.totp_enabled || (await checkSecondFactor(c, user, code!)));
      const memberships = user
        ? (await c.query("SELECT id, tenant_id FROM membership WHERE user_id = $1 AND active ORDER BY created_at", [user.id])).rows
        : [];
      if (!verified || !memberships.length) {
        await c.query("INSERT INTO login_failure (email, ip) VALUES ($1,$2)", [email, req.ip]);
        await c.query("DELETE FROM login_failure WHERE at < now() - interval '30 days'");
        for (const m of memberships) await audit(c, m.tenant_id, null, "login_failed", "app_user", user.id);
        return false;
      }
      await c.query("DELETE FROM login_failure WHERE email = $1 AND ip = $2", [email, req.ip]);
      await startSession(c, req, reply, user.id, memberships[0].id);
      await audit(c, memberships[0].tenant_id, user.id, "login", "app_user", user.id);
      return true;
    });
    if (!ok) throw new AppError(401, "AUTH_INVALID");
    return { ok: true };
  });

  app.post("/api/v1/auth/logout", { schema: { tags: ["auth"], summary: "Abmelden" } }, async (req, reply) => {
    await db.asAuth((c) => c.query("DELETE FROM app_session WHERE id = $1", [req.sessionId]));
    reply.clearCookie(cookieName, cookieOptions);
    return { ok: true };
  });

  app.post("/api/v1/auth/switch-tenant", {
    schema: { tags: ["auth"], summary: "Mandant wechseln", body: body(["tenantId"], { tenantId: { type: "string", format: "uuid" } }) },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asAuth(async (c) => {
      const { rows } = await c.query("SELECT id FROM membership WHERE user_id = $1 AND tenant_id = $2 AND active", [p.userId, (req.body as { tenantId: string }).tenantId]);
      if (!rows[0]) throw new AppError(404, "NOT_FOUND");
      await c.query("DELETE FROM app_session WHERE id = $1", [req.sessionId]);
      await startSession(c, req, reply, p.userId, rows[0].id);
    });
    return { ok: true };
  });

  app.post("/api/v1/auth/accept-invite", {
    config: { public: true, ...strict },
    schema: { tags: ["auth"], summary: "Passwort über Einmal-Link setzen", body: body(["token", "password"], { token: str(100), password: str(1000) }) },
  }, async (req) => {
    const { token, password } = req.body as { token: string; password: string };
    await db.asAuth(async (c) => {
      const { rows } = await c.query(
        `SELECT t.user_id, t.tenant_id, u.email FROM auth_token t JOIN app_user u ON u.id = t.user_id
         WHERE t.token_hash = $1 AND t.expires_at > now() FOR UPDATE OF t`, [sha256(token)]);
      if (!rows[0]) throw new AppError(400, "LINK_INVALID");
      assertValid(validatePassword(password, rows[0].email));
      const { user_id: userId, tenant_id: tenantId } = rows[0];
      await c.query("UPDATE app_user SET password_hash = $2 WHERE id = $1", [userId, await hashPassword(password)]);
      await c.query("DELETE FROM auth_token WHERE user_id = $1", [userId]);
      await c.query("DELETE FROM app_session WHERE user_id = $1", [userId]);
      await audit(c, tenantId, userId, "password_set", "app_user", userId);
    });
    return { ok: true };
  });

  // ── Eigenes Konto ──
  app.get("/api/v1/me", { schema: { tags: ["me"], summary: "Angemeldeter Benutzer, Mandant und Rechte" } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asAuth(async (c) => {
      const u = (await c.query("SELECT id, email, display_name, language, theme, totp_enabled FROM app_user WHERE id = $1", [p.userId])).rows[0];
      const tenants = (await c.query("SELECT t.id, t.name FROM membership m JOIN tenant t ON t.id = m.tenant_id WHERE m.user_id = $1 AND m.active ORDER BY t.name", [p.userId])).rows;
      const roles = (await c.query("SELECT r.key FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = $1 ORDER BY r.key", [p.membershipId])).rows.map((r) => r.key as string);
      const partner = p.partnerId ? (await c.query("SELECT id, name FROM business_partner WHERE id = $1 AND tenant_id = $2", [p.partnerId, p.tenantId])).rows[0] : undefined;
      return {
        id: u.id, email: u.email, displayName: u.display_name, language: u.language, theme: u.theme, mfaEnabled: u.totp_enabled,
        tenant: tenants.find((t) => t.id === p.tenantId), tenants, external: p.partnerId !== null, ...(partner ? { partner } : {}), roles, permissions: [...p.permissions].sort(),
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

  /** Sensible Kontoänderungen verlangen das aktuelle Passwort (Versuche begrenzt das Rate-Limit der Route). */
  async function reauthenticate(c: Client, p: Principal, password: string) {
    const u = (await c.query("SELECT id, email, password_hash, totp_secret, totp_enabled FROM app_user WHERE id = $1 FOR UPDATE", [p.userId])).rows[0];
    if (!(await verifyPassword(password, u.password_hash))) throw new AppError(403, "PASSWORD_WRONG");
    return u;
  }

  app.post("/api/v1/me/password", {
    config: strict,
    schema: { tags: ["me"], summary: "Passwort ändern", body: body(["currentPassword", "newPassword"], { currentPassword: str(256), newPassword: str(1000) }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { currentPassword: string; newPassword: string };
    await db.asAuth(async (c) => {
      const u = await reauthenticate(c, p, b.currentPassword);
      assertValid(validatePassword(b.newPassword, u.email).map((i) => ({ ...i, field: "newPassword" })));
      await c.query("UPDATE app_user SET password_hash = $2 WHERE id = $1", [p.userId, await hashPassword(b.newPassword)]);
      await c.query("DELETE FROM app_session WHERE user_id = $1 AND id <> $2", [p.userId, req.sessionId]);
      await c.query("DELETE FROM auth_token WHERE user_id = $1", [p.userId]);
      await audit(c, p.tenantId, p.userId, "password_changed", "app_user", p.userId);
    }, p);
    return { ok: true };
  });

  app.post("/api/v1/me/mfa/setup", {
    config: strict,
    schema: { tags: ["me"], summary: "Zwei-Faktor-Anmeldung vorbereiten", body: body(["password"], { password: str(256) }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asAuth(async (c) => {
      const u = await reauthenticate(c, p, (req.body as { password: string }).password);
      if (u.totp_enabled) throw new AppError(409, "MFA_ALREADY_ACTIVE");
      const secret = new Secret({ size: 20 }).base32;
      await c.query("UPDATE app_user SET totp_secret = $2 WHERE id = $1", [p.userId, encrypt(secret, config.encryptionKey, p.userId)]);
      const uri = new TOTP({ issuer: "Nexora One", label: u.email, secret: Secret.fromBase32(secret) }).toString();
      return { secret, uri, qrCode: await QRCode.toDataURL(uri, { margin: 2, width: 220 }) };
    }, p);
  });

  app.post("/api/v1/me/mfa/activate", {
    config: strict,
    schema: { tags: ["me"], summary: "Zwei-Faktor-Anmeldung aktivieren", body: body(["code"], { code: str(20) }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asAuth(async (c) => {
      const u = (await c.query("SELECT id, totp_secret, totp_enabled FROM app_user WHERE id = $1 FOR UPDATE", [p.userId])).rows[0];
      if (u.totp_enabled) throw new AppError(409, "MFA_ALREADY_ACTIVE");
      const code = (req.body as { code: string }).code;
      if (!u.totp_secret || !/^\s*[\d\s]+$/.test(code) || !(await checkSecondFactor(c, u, code)))
        throw new AppError(422, "VALIDATION", { issues: [{ field: "code", code: "MFA_CODE_INVALID" }] });
      const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(8).toString("hex").replace(/(.{4})(?=.)/g, "$1-"));
      await c.query("DELETE FROM recovery_code WHERE user_id = $1", [p.userId]);
      await c.query("INSERT INTO recovery_code (user_id, code_hash) SELECT $1, unnest($2::text[])", [p.userId, recoveryCodes.map((r) => sha256(r.replaceAll("-", "")))]);
      await c.query("UPDATE app_user SET totp_enabled = true WHERE id = $1", [p.userId]);
      await audit(c, p.tenantId, p.userId, "mfa_enabled", "app_user", p.userId);
      return { recoveryCodes };
    }, p);
  });

  app.post("/api/v1/me/mfa/disable", {
    config: strict,
    schema: { tags: ["me"], summary: "Zwei-Faktor-Anmeldung abschalten", body: body(["password"], { password: str(256) }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    await db.asAuth(async (c) => {
      await reauthenticate(c, p, (req.body as { password: string }).password);
      await c.query("UPDATE app_user SET totp_enabled = false, totp_secret = NULL WHERE id = $1", [p.userId]);
      await c.query("DELETE FROM recovery_code WHERE user_id = $1", [p.userId]);
      await audit(c, p.tenantId, p.userId, "mfa_disabled", "app_user", p.userId);
    }, p);
    return { ok: true };
  });

  app.get("/api/v1/me/sessions", { schema: { tags: ["me"], summary: "Aktive Sitzungen" } }, async (req) => {
    const p = requirePrincipal(req);
    const { rows } = await db.asAuth((c) => c.query(
      `SELECT id, user_agent AS "userAgent", created_at AS "createdAt", last_seen_at AS "lastSeenAt", id = $2 AS current
       FROM app_session WHERE user_id = $1 AND expires_at > now() AND last_seen_at > now() - make_interval(hours => $3) ORDER BY last_seen_at DESC`,
      [p.userId, req.sessionId, IDLE_HOURS]));
    return { value: rows };
  });

  app.delete("/api/v1/me/sessions/:id", {
    schema: { tags: ["me"], summary: "Sitzung beenden", params: body(["id"], { id: { type: "string", format: "uuid" } }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { rowCount } = await db.asAuth((c) => c.query("DELETE FROM app_session WHERE id = $1 AND user_id = $2", [(req.params as { id: string }).id, p.userId]));
    if (!rowCount) throw new AppError(404, "NOT_FOUND");
    return { ok: true };
  });
});
