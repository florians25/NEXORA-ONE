import { randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import type { Config } from "../../config.ts";
import { decrypt, sha256, verifyPassword } from "../../crypto.ts";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { AuthState } from "./context.ts";

const MAX_FAILURES_PER_SOURCE = 5;
const MAX_FAILURES_PER_ACCOUNT = 30;

export interface Account { id: string; email: string; password_hash: string | null; totp_secret: string | null; totp_enabled: boolean; passkeys: number }
const ACCOUNT = `SELECT u.id, u.email, u.password_hash, u.totp_secret, u.totp_enabled, (SELECT count(*)::int FROM passkey k WHERE k.user_id = u.id) AS passkeys FROM app_user u`;
export const accountByEmail = async (c: Client, email: string) => (await c.query(`${ACCOUNT} WHERE u.email = $1`, [email])).rows[0] as Account | undefined;
export const accountById = async (c: Client, id: string) => (await c.query(`${ACCOUNT} WHERE u.id = $1`, [id])).rows[0] as Account;
export const hasFactor = (a: Account) => a.totp_enabled || a.passkeys > 0;
/** Welche Wege die Oberfläche für den zweiten Schritt anbieten kann */
export const factorMethods = (a: Account) => ({ code: hasFactor(a), passkey: a.passkeys > 0 });

export const totp = (secret: string, label?: string) => new TOTP({ issuer: "Nexora One", ...(label ? { label } : {}), secret: Secret.fromBase32(secret) });

export type FactorUsed = "totp" | "recovery" | null;
/** Prüft TOTP (jeder Zeitschritt nur einmal) oder verbraucht einen Wiederherstellungscode. */
export async function checkCode(c: Client, config: Config, user: Pick<Account, "id" | "totp_secret">, code: string): Promise<FactorUsed> {
  const clean = code.replace(/[\s-]/g, "").toLowerCase();
  if (/^\d{6}$/.test(clean)) {
    if (!user.totp_secret) return null;
    const delta = totp(decrypt(user.totp_secret, config.encryptionKey, user.id)).validate({ token: clean, window: 1 });
    if (delta === null) return null;
    const step = Math.floor(Date.now() / 30_000) + delta;
    const used = await c.query("UPDATE app_user SET totp_last_step = $2 WHERE id = $1 AND totp_last_step < $2", [user.id, step]);
    return used.rowCount === 1 ? "totp" : null;
  }
  const recovery = await c.query("DELETE FROM recovery_code WHERE user_id = $1 AND code_hash = $2", [user.id, sha256(clean)]);
  return recovery.rowCount === 1 ? "recovery" : null;
}

/** Zehn neue Codes; frühere verfallen. Gespeichert werden nur Prüfsummen, die Klartexte sieht die Person genau einmal. */
export async function issueRecoveryCodes(c: Client, userId: string): Promise<string[]> {
  const codes = Array.from({ length: 10 }, () => randomBytes(8).toString("hex").replace(/(.{4})(?=.)/g, "$1-"));
  await c.query("DELETE FROM recovery_code WHERE user_id = $1", [userId]);
  await c.query("INSERT INTO recovery_code (user_id, code_hash) SELECT $1, unnest($2::text[])", [userId, codes.map((r) => sha256(r.replaceAll("-", "")))]);
  return codes;
}

// ── Schutz vor Durchprobieren: gemeinsam für Passwort, Code und erneute Bestätigung ──
export async function assertAttemptsLeft(c: Client, email: string, ip: string) {
  const { rows } = await c.query(
    `SELECT count(*) FILTER (WHERE ip = $2)::int AS source, count(*)::int AS account FROM login_failure
     WHERE email = $1 AND at > now() - interval '15 minutes'`, [email, ip]);
  if (rows[0].source >= MAX_FAILURES_PER_SOURCE || rows[0].account >= MAX_FAILURES_PER_ACCOUNT) throw new AppError(429, "TOO_MANY_ATTEMPTS");
}
export async function recordFailure(c: Client, email: string, ip: string) {
  await c.query("INSERT INTO login_failure (email, ip) VALUES ($1,$2)", [email, ip]);
  await c.query("DELETE FROM login_failure WHERE at < now() - interval '30 days'");
}
export const clearFailures = (c: Client, email: string, ip: string) => c.query("DELETE FROM login_failure WHERE email = $1 AND ip = $2", [email, ip]);

/** Sensible Kontoänderungen verlangen das aktuelle Passwort (Versuche begrenzt das Rate-Limit der Route). */
export async function verifyOwnPassword(c: Client, p: Principal, password: string): Promise<Account> {
  await c.query("SELECT 1 FROM app_user WHERE id = $1 FOR UPDATE", [p.userId]);
  const u = await accountById(c, p.userId);
  if (!(await verifyPassword(password, u.password_hash))) throw new AppError(403, "PASSWORD_WRONG");
  return u;
}

/** Passwort, wenn mitgesendet; sonst genügt eine frische Bestätigung (Konten der Firmenanmeldung haben oft kein Passwort). */
export async function ownAccount(c: Client, p: Principal, auth: AuthState, password?: string): Promise<Account> {
  if (password !== undefined) return verifyOwnPassword(c, p, password);
  if (!auth.fresh) throw new AppError(403, "STEP_UP_REQUIRED");
  await c.query("SELECT 1 FROM app_user WHERE id = $1 FOR UPDATE", [p.userId]);
  return accountById(c, p.userId);
}

/**
 * Den Anbieter der Firmenanmeldung bestimmt ein einzelner Mandant. Gehört das Konto auch zu anderen, darf eine solche Sitzung
 * keine Anmeldemittel ändern: sonst käme dieser Mandant über seinen Anbieter in die übrigen.
 */
export async function assertAccountControl(c: Client, p: Principal, auth: AuthState) {
  if (auth.method === "sso" && (await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND tenant_id <> $2", [p.userId, p.tenantId])).rowCount)
    throw new AppError(403, "SSO_ACCOUNT_SHARED");
}

/** Der letzte Faktor bleibt, solange irgendeine Mitgliedschaft ihn verlangt. */
export async function assertFactorRemovable(c: Client, userId: string) {
  if ((await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND active AND mfa_deadline(id) IS NOT NULL", [userId])).rowCount) throw new AppError(409, "MFA_MANDATORY");
}

/** Andere Browser ohne den neuen Faktor müssen sich neu anmelden. */
export const endOtherSessions = (c: Client, userId: string, sessionId: string) =>
  c.query("DELETE FROM app_session WHERE user_id = $1 AND id <> $2 AND grant_id IS NULL", [userId, sessionId]);

