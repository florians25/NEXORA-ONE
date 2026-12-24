import type { FastifyInstance } from "fastify";
import { validatePassword } from "@nexora/domain";
import { Secret } from "otpauth";
import QRCode from "qrcode";
import { encrypt, hashPassword, verifyPassword } from "../../crypto.ts";
import { audit } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { idOf, idParams } from "../rest.ts";
import { body, requireAuth, str, strict, type SecurityContext } from "./context.ts";
import {
  accountById, assertAccountControl, assertAttemptsLeft, assertFactorRemovable, checkCode, clearFailures, endOtherSessions, factorMethods, hasFactor, issueRecoveryCodes, ownAccount, recordFailure, totp,
  verifyOwnPassword,
} from "./factors.ts";
import { APP_CLIENTS } from "./oauth.ts";
import { notifyPerson } from "./notice.ts";
import { passkeyResponse, requestPasskey, verifyPasskey, type PasskeyAnswer } from "./passkeys.ts";
import { ACTIVE_SESSION, assertRowFound, markConfirmed } from "./session.ts";
import { FRESH_MINUTES } from "./step-up.ts";
import { deviceLabel } from "./user-agent.ts";

/** Eigene Anmeldemittel, Sitzungen und die erneute Bestätigung vor heiklen Aktionen. */
export async function accountRoutes(app: FastifyInstance, { db, config }: SecurityContext) {
  const tags = ["me"];

  app.get("/api/v1/me/security", { schema: { tags, summary: "Eigene Anmeldemittel: Passwort, zweiter Faktor, Passkeys, Firmenanmeldung, verbundene Geräte" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      const account = await accountById(c, p.userId);
      const rows = async (sql: string, values: unknown[]) => (await c.query(sql, values)).rows;
      return {
        password: account.password_hash !== null, totp: account.totp_enabled, method: auth.method, mandatory: (await rows("SELECT mfa_deadline($1) IS NOT NULL AS x", [p.membershipId]))[0].x as boolean,
        deadline: auth.deadline, enroll: auth.enroll, recoveryCodes: (await rows("SELECT count(*)::int AS n FROM recovery_code WHERE user_id = $1", [p.userId]))[0].n as number,
        passkeys: await rows(`SELECT id, name, synced, created_at AS "createdAt", last_used_at AS "lastUsedAt" FROM passkey WHERE user_id = $1 ORDER BY created_at`, [p.userId]),
        devices: (await rows(`SELECT g.id, g.client_id, g.device_name AS name, g.created_at AS "createdAt", g.last_used_at AS "lastUsedAt", g.expires_at AS "expiresAt" FROM app_grant g WHERE g.user_id = $1 AND g.expires_at > now() ORDER BY g.last_used_at DESC`, [p.userId]))
          .map(({ client_id: client, ...g }) => ({ ...g, app: APP_CLIENTS.find((a) => a.id === client)?.name ?? client })),
        providers: await rows(
          `SELECT s.id, s.name, s.kind, i.id IS NOT NULL AS linked, i.email, i.last_login_at AS "lastLoginAt" FROM sso_provider s LEFT JOIN user_identity i ON i.provider_id = s.id AND i.user_id = $1
           WHERE s.tenant_id = $2 AND s.active ORDER BY s.name`, [p.userId, p.tenantId]),
      };
    }, p);
  });

  app.post("/api/v1/me/password", {
    config: strict, schema: { tags, summary: "Passwort ändern; beendet alle anderen Sitzungen und verbundene Apps", body: body(["currentPassword", "newPassword"], { currentPassword: str(256), newPassword: str(1000) }) },
  }, async (req) => {
    const { p, auth } = requireAuth(req);
    const b = req.body as { currentPassword: string; newPassword: string };
    await db.asAuth(async (c) => {
      const u = await verifyOwnPassword(c, p, b.currentPassword);
      assertValid(validatePassword(b.newPassword, u.email).map((i) => ({ ...i, field: "newPassword" })));
      await c.query("DELETE FROM app_session WHERE user_id = $1 AND id <> $2", [p.userId, auth.sessionId]);
      await c.query("UPDATE app_user SET password_hash = $2 WHERE id = $1", [p.userId, await hashPassword(b.newPassword)]);
      await c.query("DELETE FROM auth_token WHERE user_id = $1", [p.userId]);
      await audit(c, p.tenantId, p.userId, "password_changed", "app_user", p.userId);
    }, p);
    return { ok: true };
  });

  // ── Authenticator-App ──
  app.post("/api/v1/me/mfa/setup", {
    config: strict, schema: { tags, summary: "Authenticator-App vorbereiten; mit Passwort oder nach frischer Bestätigung", body: body([], { password: str(256) }) },
  }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      const u = await ownAccount(c, p, auth, (req.body as { password?: string }).password);
      if (u.totp_enabled) throw new AppError(409, "MFA_ALREADY_ACTIVE");
      const secret = new Secret({ size: 20 }).base32;
      await c.query("UPDATE app_user SET totp_secret = $2 WHERE id = $1", [p.userId, encrypt(secret, config.encryptionKey, p.userId)]);
      const uri = totp(secret, u.email).toString();
      return { secret, uri, qrCode: await QRCode.toDataURL(uri, { margin: 2, width: 220 }) };
    }, p);
  });

  app.post("/api/v1/me/mfa/activate", { config: strict, schema: { tags, summary: "Authenticator-App aktivieren", body: body(["code"], { code: str(20) }) } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      await c.query("SELECT 1 FROM app_user WHERE id = $1 FOR UPDATE", [p.userId]);
      const u = await accountById(c, p.userId);
      if (u.totp_enabled) throw new AppError(409, "MFA_ALREADY_ACTIVE");
      const code = (req.body as { code: string }).code;
      if (!u.totp_secret || !/^\s*[\d\s]+$/.test(code) || (await checkCode(c, config, u, code)) !== "totp")
        throw new AppError(422, "VALIDATION", { issues: [{ field: "code", code: "MFA_CODE_INVALID" }] });
      const recoveryCodes = await issueRecoveryCodes(c, p.userId);
      await c.query("UPDATE app_user SET totp_enabled = true WHERE id = $1", [p.userId]);
      await audit(c, p.tenantId, p.userId, "mfa_enabled", "app_user", p.userId);
      await markConfirmed(c, auth.sessionId, true);
      if (!hasFactor(u)) await endOtherSessions(c, p.userId, auth.sessionId);
      return { recoveryCodes };
    }, p);
  });

  app.post("/api/v1/me/mfa/disable", { config: strict, schema: { tags, summary: "Authenticator-App abschalten; verlangt eine frische Bestätigung mit dem zweiten Faktor", body: body([], { password: str(256) }) } }, async (req) => {
    const { p, auth } = requireAuth(req);
    await db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      if (!(await ownAccount(c, p, auth, (req.body as { password?: string }).password)).totp_enabled) throw new AppError(409, "MFA_NOT_ACTIVE");
      await c.query("UPDATE app_user SET totp_enabled = false, totp_secret = NULL WHERE id = $1", [p.userId]);
      if (!hasFactor(await accountById(c, p.userId))) {
        await assertFactorRemovable(c, p.userId);
        await c.query("DELETE FROM recovery_code WHERE user_id = $1", [p.userId]);
      }
      await audit(c, p.tenantId, p.userId, "mfa_disabled", "app_user", p.userId);
      await notifyPerson(c, config, p, "mfa_disabled");
    }, p);
    return { ok: true };
  });

  app.post("/api/v1/me/mfa/recovery-codes", { config: strict, schema: { tags, summary: "Neue Wiederherstellungscodes; die alten verfallen" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      if (!hasFactor(await accountById(c, p.userId))) throw new AppError(409, "MFA_NOT_ACTIVE");
      await audit(c, p.tenantId, p.userId, "recovery_codes_issued", "app_user", p.userId);
      return { recoveryCodes: await issueRecoveryCodes(c, p.userId) };
    }, p);
  });

  // ── Erneute Bestätigung ──
  app.get("/api/v1/me/confirm", { schema: { tags, summary: "Ist die Bestätigung noch frisch, und womit lässt sie sich erneuern?" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      const a = await accountById(c, p.userId);
      const sso = (await c.query("SELECT s.id, s.name FROM user_identity i JOIN sso_provider s ON s.id = i.provider_id WHERE i.user_id = $1 AND i.tenant_id = $2 AND s.active ORDER BY s.name", [p.userId, p.tenantId])).rows;
      // Ein Anbieter allein genügt nicht, sobald das Konto hier einen eigenen zweiten Faktor hat
      return { fresh: auth.fresh, minutes: FRESH_MINUTES, password: a.password_hash !== null, code: hasFactor(a), passkey: a.passkeys > 0, sso: hasFactor(a) ? [] : sso };
    }, p);
  });

  app.post("/api/v1/me/confirm/passkey", { config: strict, schema: { tags, summary: "Bestätigung mit einem Passkey anfordern" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth((c) => requestPasskey(c, config, "confirm", p.userId, auth.sessionId), p);
  });

  app.post("/api/v1/me/confirm", {
    config: strict, schema: { tags, summary: "Erneut bestätigen: Passkey, oder Passwort und – falls eingerichtet – zweiter Faktor", body: body([], { password: str(256), code: str(20), passkey: passkeyResponse }) },
  }, async (req) => {
    const { p, auth } = requireAuth(req);
    const b = req.body as { password?: string; code?: string; passkey?: PasskeyAnswer };
    const account = await db.asAuth(async (c) => {
      const a = await accountById(c, p.userId);
      await assertAttemptsLeft(c, a.email, req.ip);
      return a;
    });
    // Passwortprüfung rechnet lange und bleibt deshalb außerhalb der Transaktion
    // Ohne Passwort (Firmenanmeldung) genügt der zweite Faktor zusammen mit der laufenden Sitzung
    const passwordOk = !b.passkey && (account.password_hash === null ? hasFactor(account) : b.password !== undefined && (await verifyPassword(b.password, account.password_hash)));
    const failure = await db.asAuth(async (c): Promise<string | null> => {
      let error: string | null = null;
      if (b.passkey) {
        const result = await verifyPasskey(c, config, "confirm", b.passkey, auth.sessionId, p.userId);
        if ("refused" in result) error = "PASSKEY_REJECTED";
      } else if (!passwordOk) error = "PASSWORD_WRONG";
      else if (hasFactor(account) && !b.code) return "MFA_REQUIRED";
      else if (hasFactor(account)) {
        const used = await checkCode(c, config, account, b.code!);
        if (!used) error = "MFA_CODE_INVALID";
        if (used === "recovery") await notifyPerson(c, config, p, "recovery_used");
      }
      if (error) {
        await recordFailure(c, account.email, req.ip);
        await audit(c, p.tenantId, p.userId, "confirm_failed", "app_user", p.userId);
        return error;
      }
      await clearFailures(c, account.email, req.ip);
      await markConfirmed(c, auth.sessionId, hasFactor(account) || b.passkey !== undefined);
      return null;
    }, p);
    if (failure) throw new AppError(403, failure);
    return { ok: true, methods: factorMethods(account) };
  });

  // ── Eigene Sitzungen und Geräte ──
  app.get("/api/v1/me/sessions", { schema: { tags, summary: "Aktive Sitzungen im Browser" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    const { rows } = await db.asAuth((c) => c.query(
      `SELECT id, user_agent AS "userAgent", method, mfa, created_at AS "createdAt", last_seen_at AS "lastSeenAt", id = $2 AS current
       FROM app_session WHERE user_id = $1 AND grant_id IS NULL AND ${ACTIVE_SESSION} ORDER BY last_seen_at DESC`, [p.userId, auth.sessionId]));
    return { value: rows.map((r) => ({ ...r, device: deviceLabel(r.userAgent) })) };
  });

  app.delete("/api/v1/me/sessions/:id", { schema: { tags, summary: "Sitzung beenden", params: idParams } }, async (req) => {
    const { p } = requireAuth(req);
    await db.asAuth(async (c) => {
      assertRowFound((await c.query("DELETE FROM app_session WHERE id = $1 AND user_id = $2", [idOf(req), p.userId])).rowCount);
      await audit(c, p.tenantId, p.userId, "session_ended", "app_user", p.userId);
    }, p);
    return { ok: true };
  });

  app.post("/api/v1/me/sessions/end-others", { schema: { tags, summary: "Alle anderen Sitzungen beenden" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    const ended = await db.asAuth(async (c) => {
      const n = (await endOtherSessions(c, p.userId, auth.sessionId)).rowCount;
      if (n) await audit(c, p.tenantId, p.userId, "session_ended", "app_user", p.userId);
      return n;
    }, p);
    return { ended };
  });

  app.delete("/api/v1/me/devices/:id", { schema: { tags, summary: "Verbundene App abmelden", params: idParams } }, async (req) => {
    const { p } = requireAuth(req);
    await db.asAuth(async (c) => {
      const { rows } = await c.query("DELETE FROM app_grant WHERE id = $1 AND user_id = $2 RETURNING device_name", [idOf(req), p.userId]);
      assertRowFound(rows.length);
      await audit(c, p.tenantId, p.userId, "app_removed", "app_user", p.userId);
    }, p);
    return { ok: true };
  });
}
