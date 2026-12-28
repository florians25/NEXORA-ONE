import type { FastifyInstance } from "fastify";
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { siteUrl, type Config } from "../../config.ts";
import type { Client } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { idOf, idParams } from "../rest.ts";
import { body, requireAuth, str, strict, type SecurityContext } from "./context.ts";
import { assertAccountControl, assertFactorRemovable, endOtherSessions, issueRecoveryCodes, accountById, hasFactor } from "./factors.ts";
import { notifyPerson, record } from "./notice.ts";
import { assertRowFound, markConfirmed } from "./session.ts";

const CHALLENGE_MINUTES = 5;
const MAX_PASSKEYS = 20;
type Purpose = "register" | "login" | "factor" | "confirm";

/** Antwort des Browsers; Inhalt prüft die Bibliothek, hier nur Form und Größe. */
export const passkeyResponse = {
  type: "object", required: ["challengeId", "response"], additionalProperties: false,
  properties: {
    challengeId: { type: "string", format: "uuid" },
    response: {
      type: "object", required: ["id", "rawId", "type", "response"], additionalProperties: true, maxProperties: 10,
      properties: { id: str(1500), rawId: str(1500), type: { const: "public-key" }, response: { type: "object", maxProperties: 12, additionalProperties: true } },
    },
  },
} as const;
export interface PasskeyAnswer { challengeId: string; response: AuthenticationResponseJSON }

const rp = (config: Config) => ({ id: siteUrl(config).hostname, origin: siteUrl(config).origin });

async function storeChallenge(c: Client, purpose: Purpose, challenge: string, userId: string | null, sessionId: string | null): Promise<string> {
  await c.query("DELETE FROM auth_challenge WHERE expires_at < now()");
  return (await c.query(
    "INSERT INTO auth_challenge (purpose, challenge, user_id, session_id, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5)) RETURNING id",
    [purpose, challenge, userId, sessionId, CHALLENGE_MINUTES])).rows[0].id;
}
/** Jede Aufforderung gilt genau einmal, nur für ihren Zweck und nur in der Sitzung, die sie angefordert hat. */
async function takeChallenge(c: Client, id: string, purpose: Purpose, sessionId: string | null) {
  const { rows } = await c.query(
    "DELETE FROM auth_challenge WHERE id = $1 AND purpose = $2 AND session_id IS NOT DISTINCT FROM $3 AND expires_at > now() RETURNING challenge, user_id", [id, purpose, sessionId]);
  if (!rows[0]) throw new AppError(401, "PASSKEY_EXPIRED");
  return rows[0] as { challenge: string; user_id: string | null };
}

const credentials = async (c: Client, userId: string) =>
  (await c.query("SELECT credential_id AS id, transports FROM passkey WHERE user_id = $1", [userId])).rows as { id: string; transports: AuthenticatorTransport[] }[];

/** Aufforderung zur Bestätigung; ohne Benutzer wählt die Person ihren Passkey selbst (Anmeldung ohne E-Mail-Adresse). */
export async function requestPasskey(c: Client, config: Config, purpose: Exclude<Purpose, "register">, userId: string | null, sessionId: string | null) {
  const options = await generateAuthenticationOptions({
    rpID: rp(config).id, userVerification: "required", timeout: CHALLENGE_MINUTES * 60_000, allowCredentials: userId ? await credentials(c, userId) : [],
  });
  return { challengeId: await storeChallenge(c, purpose, options.challenge, userId, sessionId), options };
}

export type PasskeyResult = { userId: string } | { refused: "unknown" | "counter"; userId: string | null; name: string };

/**
 * `account` ist das Konto, für das der Passkey gelten muss; null nur bei der Anmeldung ohne E-Mail-Adresse. Sonst könnte jemand
 * mit dem eigenen Passkey den zweiten Faktor eines fremden Kontos erfüllen.
 * Prüft Signatur, Herkunft, Benutzerprüfung und Zähler. Schreibt den Zähler; Ablehnungen meldet der Aufrufer außerhalb.
 */
export async function verifyPasskey(c: Client, config: Config, purpose: Exclude<Purpose, "register">, answer: PasskeyAnswer, sessionId: string | null, account: string | null): Promise<PasskeyResult> {
  const { challenge, user_id: expected } = await takeChallenge(c, answer.challengeId, purpose, sessionId);
  const key = (await c.query("SELECT id, user_id, credential_id, public_key, counter, transports, name FROM passkey WHERE credential_id = $1 FOR UPDATE", [answer.response.id])).rows[0];
  if (expected !== account || !key || (account && key.user_id !== account)) return { refused: "unknown", userId: account, name: "" };
  let counter: number;
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: answer.response, expectedChallenge: challenge, expectedOrigin: rp(config).origin, expectedRPID: rp(config).id, requireUserVerification: true,
      // Den Zähler prüft die Zeile unten, damit ein Rückschritt als eigenes Ereignis sichtbar wird
      credential: { id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: 0, transports: key.transports },
    });
    if (!verified) return { refused: "unknown", userId: key.user_id, name: key.name };
    counter = authenticationInfo.newCounter;
  } catch { return { refused: "unknown", userId: key.user_id, name: key.name }; }
  // Synchronisierte Passkeys melden dauerhaft 0; jeder andere Zähler muss steigen
  const stored = Number(key.counter);
  if ((counter > 0 || stored > 0) && counter <= stored) return { refused: "counter", userId: key.user_id, name: key.name };
  await c.query("UPDATE passkey SET counter = $2, last_used_at = now() WHERE id = $1", [key.id, counter]);
  return { userId: key.user_id };
}

export async function passkeyRoutes(app: FastifyInstance, { db, config }: SecurityContext) {
  const tags = ["me"];
  app.post("/api/v1/me/passkeys/options", { config: strict, schema: { tags, summary: "Passkey hinzufügen: Aufforderung für den Browser; verlangt eine frische Bestätigung" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      const user = (await c.query("SELECT email, display_name FROM app_user WHERE id = $1", [p.userId])).rows[0];
      const existing = await credentials(c, p.userId);
      if (existing.length >= MAX_PASSKEYS) throw new AppError(409, "PASSKEY_LIMIT");
      const options = await generateRegistrationOptions({
        rpName: "Nexora One", rpID: rp(config).id, userID: new TextEncoder().encode(p.userId), userName: user.email, userDisplayName: user.display_name,
        attestationType: "none", excludeCredentials: existing, authenticatorSelection: { residentKey: "required", userVerification: "required" }, timeout: CHALLENGE_MINUTES * 60_000,
      });
      return { challengeId: await storeChallenge(c, "register", options.challenge, p.userId, auth.sessionId), options };
    }, p);
  });

  app.post("/api/v1/me/passkeys", {
    config: strict, schema: { tags, summary: "Passkey sichern; der erste zweite Faktor liefert Wiederherstellungscodes", body: { ...passkeyResponse, required: ["challengeId", "response", "name"], properties: { ...passkeyResponse.properties, name: str(60) } } },
  }, async (req, reply) => {
    const { p, auth } = requireAuth(req);
    const b = req.body as { challengeId: string; response: RegistrationResponseJSON; name: string };
    const name = b.name.trim();
    if (!name) throw validationError([{ field: "name", code: "REQUIRED" }]);
    const result = await db.asAuth(async (c) => {
      const { challenge } = await takeChallenge(c, b.challengeId, "register", auth.sessionId);
      const verified = await verifyRegistrationResponse({
        response: b.response, expectedChallenge: challenge, expectedOrigin: rp(config).origin, expectedRPID: rp(config).id, requireUserVerification: true,
      }).catch(() => null);
      if (!verified?.verified) throw new AppError(422, "PASSKEY_INVALID");
      const { credential, credentialBackedUp } = verified.registrationInfo;
      await c.query("SELECT 1 FROM app_user WHERE id = $1 FOR UPDATE", [p.userId]);
      const first = !hasFactor(await accountById(c, p.userId));
      const { rows } = await c.query(
        "INSERT INTO passkey (user_id, credential_id, public_key, counter, transports, name, synced) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [p.userId, credential.id, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? [], name, credentialBackedUp]);
      await record(c, p.tenantId, p.userId, "passkey_added", "app_user", p.userId, { passkey: name });
      await notifyPerson(c, config, p, "passkey_added", name);
      await markConfirmed(c, auth.sessionId, true);
      if (!first) return { id: rows[0].id as string };
      await endOtherSessions(c, p.userId, auth.sessionId);
      return { id: rows[0].id as string, recoveryCodes: await issueRecoveryCodes(c, p.userId) };
    }, p);
    return reply.code(201).send(result);
  });

  app.patch("/api/v1/me/passkeys/:id", { schema: { tags, summary: "Passkey umbenennen", params: idParams, body: body(["name"], { name: str(60) }) } }, async (req) => {
    const { p } = requireAuth(req);
    const name = (req.body as { name: string }).name.trim();
    if (!name) throw validationError([{ field: "name", code: "REQUIRED" }]);
    await db.asAuth(async (c) => assertRowFound((await c.query("UPDATE passkey SET name = $3 WHERE id = $1 AND user_id = $2", [idOf(req), p.userId, name])).rowCount), p);
    return { ok: true };
  });

  app.delete("/api/v1/me/passkeys/:id", { config: strict, schema: { tags, summary: "Passkey entfernen; verlangt eine frische Bestätigung", params: idParams } }, async (req) => {
    const { p, auth } = requireAuth(req);
    await db.asAuth(async (c) => {
      await assertAccountControl(c, p, auth);
      await c.query("SELECT 1 FROM app_user WHERE id = $1 FOR UPDATE", [p.userId]);
      const { rows } = await c.query("DELETE FROM passkey WHERE id = $1 AND user_id = $2 RETURNING name", [idOf(req), p.userId]);
      assertRowFound(rows.length);
      if (!hasFactor(await accountById(c, p.userId))) {
        await assertFactorRemovable(c, p.userId);
        await c.query("DELETE FROM recovery_code WHERE user_id = $1", [p.userId]);
        await notifyPerson(c, config, p, "mfa_disabled");
      }
      await record(c, p.tenantId, p.userId, "passkey_removed", "app_user", p.userId, { passkey: rows[0].name });
    }, p);
    return { ok: true };
  });
}
