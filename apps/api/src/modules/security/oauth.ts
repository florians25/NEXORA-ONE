import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { newToken, safeEqual, sha256 } from "../../crypto.ts";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { idOf, idParams } from "../rest.ts";
import { requireAuth, strict, type SecurityContext } from "./context.ts";
import { requireFeature, tenantFeatures } from "./features.ts";
import { notifyPerson, record } from "./notice.ts";
import { ACCESS_MINUTES } from "./session.ts";

/**
 * Öffentliche Clients sind fest eingetragen: keine Selbstregistrierung, Rücksprungadressen nur exakt aus dieser Liste.
 * Ein eigenes URL-Schema schützt nicht vor einer fremden App mit gleichem Schema; deshalb ist PKCE Pflicht.
 */
export const APP_CLIENTS: readonly { id: string; name: string; redirectUris: readonly string[] }[] = [
  { id: "nexora-ios", name: "Nexora One für iPhone und iPad", redirectUris: ["nexoraone://oauth/callback"] },
];

const REQUEST_MINUTES = 10;
const CODE_SECONDS = 60;
/** Ohne Nutzung verfällt ein Gerät nach 30 Tagen, spätestens nach 180 Tagen ist eine neue Anmeldung nötig. */
const REFRESH_DAYS = 30;
const GRANT_DAYS = 180;

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

type Params = Record<string, string | undefined>;
/** Fehlerformat nach RFC 6749 statt des sonst üblichen */
class OAuthError extends Error {
  error: string;
  constructor(error: string) { super(error); this.error = error; }
}

/** Neues Paar aus kurzlebigem Zugriffs- und einmaligem Erneuerungstoken. Das Zugriffstoken ist eine Sitzung mit denselben Rechten. */
async function issueTokens(c: Client, req: FastifyRequest, grant: { id: string; user_id: string; membership_id: string; mfa: boolean; expires_at: Date }) {
  const access = newToken(), refresh = newToken();
  await c.query("DELETE FROM app_session WHERE grant_id = $1", [grant.id]);
  await c.query(
    `INSERT INTO app_session (token_hash, user_id, membership_id, user_agent, expires_at, method, mfa, grant_id) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5), 'app', $6, $7)`,
    [sha256(access), grant.user_id, grant.membership_id, (req.headers["user-agent"] ?? "").slice(0, 300), ACCESS_MINUTES, grant.mfa, grant.id]);
  await c.query("INSERT INTO app_refresh (token_hash, grant_id, expires_at) VALUES ($1,$2, least(now() + make_interval(days => $3), $4))", [sha256(refresh), grant.id, REFRESH_DAYS, grant.expires_at]);
  await c.query("UPDATE app_grant SET last_used_at = now() WHERE id = $1", [grant.id]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_MINUTES * 60, refresh_token: refresh };
}

const GRANT = "SELECT g.*, m.tenant_id FROM app_grant g JOIN membership m ON m.id = g.membership_id AND m.active";

export async function oauthRoutes(app: FastifyInstance, { db, config }: SecurityContext) {
  const tags = ["oauth"];
  const base = config.publicUrl.origin;

  app.get("/.well-known/oauth-authorization-server", { config: { public: true }, schema: { tags, summary: "Beschreibung des Anmeldedienstes für Apps (RFC 8414)" } }, async () => ({
    issuer: base, authorization_endpoint: `${base}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"], authorization_response_iss_parameter_supported: true,
  }));

  app.get("/oauth/authorize", { config: { public: true, ...strict }, schema: { tags, summary: "Anmeldung einer App beginnen (Authorization Code mit PKCE)", querystring: { type: "object", additionalProperties: true } } }, async (req, reply) => {
    const q = req.query as Params;
    const client = APP_CLIENTS.find((a) => a.id === q.client_id);
    // Unbekannte Rücksprungadressen nie ansteuern, auch nicht mit einer Fehlermeldung
    if (!client || !client.redirectUris.includes(String(q.redirect_uri))) throw new AppError(400, "OAUTH_CLIENT");
    const back = (error: string) => reply.redirect(`${q.redirect_uri}?${new URLSearchParams({ error, iss: base, ...(typeof q.state === "string" ? { state: q.state.slice(0, 500) } : {}) }).toString()}`);
    if (q.response_type !== "code") return back("unsupported_response_type");
    if (typeof q.state !== "string" || q.state.length < 8 || q.state.length > 500 || q.code_challenge_method !== "S256" || !CHALLENGE.test(String(q.code_challenge))) return back("invalid_request");
    const id = await db.asAuth(async (c) => {
      await c.query("DELETE FROM oauth_request WHERE expires_at < now()");
      return (await c.query(
        "INSERT INTO oauth_request (client_id, redirect_uri, code_challenge, state, device_name, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(mins => $6)) RETURNING id",
        [client.id, q.redirect_uri, q.code_challenge, q.state, String(q.device_name ?? "").replace(/[^\p{L}\p{N} .,'’()_-]/gu, "").trim().slice(0, 60), REQUEST_MINUTES])).rows[0].id as string;
    });
    return reply.redirect(`/#/authorize/${id}`);
  });

  const pending = async (c: Client, id: string) => {
    const { rows } = await c.query("SELECT * FROM oauth_request WHERE id = $1 AND code_hash IS NULL AND expires_at > now() FOR UPDATE", [id]);
    if (!rows[0]) throw new AppError(404, "OAUTH_EXPIRED");
    return rows[0];
  };
  const target = (r: { redirect_uri: string; state: string }, values: Record<string, string>) => ({ location: `${r.redirect_uri}?${new URLSearchParams({ ...values, state: r.state, iss: base }).toString()}` });

  app.get("/api/v1/oauth/requests/:id", { schema: { tags, summary: "Was eine App verlangt, zur Bestätigung in der Oberfläche", params: idParams } }, async (req) => {
    const { auth } = requireAuth(req);
    requireFeature(auth.features, "mobile_app");
    return db.asAuth(async (c) => {
      const r = await pending(c, idOf(req));
      return { id: r.id, app: APP_CLIENTS.find((a) => a.id === r.client_id)!.name, deviceName: r.device_name, expiresAt: r.expires_at };
    });
  });

  app.post("/api/v1/oauth/requests/:id/approve", { config: strict, schema: { tags, summary: "App mit dem eigenen Zugang verbinden; liefert die Rücksprungadresse", params: idParams } }, async (req) => {
    const { p, auth } = requireAuth(req);
    requireFeature(auth.features, "mobile_app");
    // Eine App darf sich nicht selbst weitere Geräte freischalten; Kunden nutzen das Portal
    if (auth.grantId || p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asAuth(async (c) => {
      const r = await pending(c, idOf(req));
      const code = newToken();
      await c.query("UPDATE oauth_request SET code_hash = $2, user_id = $3, membership_id = $4, mfa = $5, expires_at = now() + make_interval(secs => $6) WHERE id = $1",
        [r.id, sha256(code), p.userId, p.membershipId, auth.mfa, CODE_SECONDS]);
      return target(r, { code });
    }, p);
  });

  app.post("/api/v1/oauth/requests/:id/deny", { schema: { tags, summary: "Anfrage einer App ablehnen", params: idParams } }, async (req) => {
    requireAuth(req);
    return db.asAuth(async (c) => {
      const r = await pending(c, idOf(req));
      await c.query("DELETE FROM oauth_request WHERE id = $1", [r.id]);
      return target(r, { error: "access_denied" });
    });
  });

  await app.register(async (scope) => {
    // Nur hier: die Vorgabe verlangt Formulardaten. Mehrfach gesendete Felder sind ungültig
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 10_000 }, (_req, raw, done) => {
      const entries = [...new URLSearchParams(raw as string)];
      const parsed = Object.fromEntries(entries);
      if (Object.keys(parsed).length !== entries.length) done(new AppError(400, "BAD_REQUEST")); else done(null, parsed);
    });
    const answer = async (reply: FastifyReply, work: () => Promise<object>) => {
      reply.header("cache-control", "no-store");
      try { return await work(); } catch (e) {
        if (!(e instanceof OAuthError)) throw e;
        return reply.code(400).send({ error: e.error });
      }
    };
    const limit = { rateLimit: { max: 60, timeWindow: "1 minute" } };

    scope.post("/oauth/token", { config: { public: true, ...limit }, schema: { tags, summary: "Code einlösen oder Token erneuern", consumes: ["application/x-www-form-urlencoded"], body: { type: "object", additionalProperties: true } } }, async (req, reply) => {
      const b = req.body as Params;
      return answer(reply, async () => {
        if (!APP_CLIENTS.some((a) => a.id === b.client_id)) throw new OAuthError("invalid_client");
        // Widerruf muss bestehen bleiben, auch wenn die Anfrage abgelehnt wird: Ergebnis zurückgeben statt werfen
        const result = await db.asAuth(async (c): Promise<object | string> => {
          if (b.grant_type === "authorization_code") return redeemCode(c, req, b);
          if (b.grant_type === "refresh_token") return refresh(c, req, b);
          return "unsupported_grant_type";
        });
        if (typeof result === "string") throw new OAuthError(result);
        return result;
      });
    });

    async function redeemCode(c: Client, req: FastifyRequest, b: Params): Promise<object | string> {
      const r = (await c.query("SELECT * FROM oauth_request WHERE code_hash = $1 FOR UPDATE", [sha256(String(b.code ?? ""))])).rows[0];
      if (!r || r.client_id !== b.client_id) return "invalid_grant";
      if (r.used_at) {
        // Code zweimal vorgelegt: jemand hat ihn abgefangen
        if (r.grant_id) await revokeForReuse(c, r.grant_id);
        return "invalid_grant";
      }
      const verifier = String(b.code_verifier ?? "");
      const matches = VERIFIER.test(verifier) && safeEqual(createHash("sha256").update(verifier).digest("base64url"), r.code_challenge);
      await c.query("UPDATE oauth_request SET used_at = now() WHERE id = $1", [r.id]);
      if (!matches || r.expires_at <= new Date() || b.redirect_uri !== r.redirect_uri) return "invalid_grant";
      const member = (await c.query("SELECT tenant_id FROM membership WHERE id = $1 AND active", [r.membership_id])).rows[0];
      if (!member || !(await tenantFeatures(c, member.tenant_id)).has("mobile_app")) return "invalid_grant";
      const grant = (await c.query(
        "INSERT INTO app_grant (user_id, membership_id, client_id, device_name, mfa, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6)) RETURNING *",
        [r.user_id, r.membership_id, r.client_id, r.device_name, r.mfa, GRANT_DAYS])).rows[0];
      // Bleibt bis zum Ablauf des Geräts stehen, damit eine zweite Vorlage auffällt
      await c.query("UPDATE oauth_request SET grant_id = $2, expires_at = $3 WHERE id = $1", [r.id, grant.id, grant.expires_at]);
      const name = r.device_name || APP_CLIENTS.find((a) => a.id === r.client_id)!.name;
      await record(c, member.tenant_id, r.user_id, "app_added", "app_user", r.user_id, { device: name });
      await notifyPerson(c, config, { tenantId: member.tenant_id, userId: r.user_id }, "app_added", name);
      return issueTokens(c, req, grant);
    }

    async function refresh(c: Client, req: FastifyRequest, b: Params): Promise<object | string> {
      const t = (await c.query("SELECT token_hash, grant_id, used_at, expires_at FROM app_refresh WHERE token_hash = $1 FOR UPDATE", [sha256(String(b.refresh_token ?? ""))])).rows[0];
      if (!t) return "invalid_grant";
      if (t.used_at) { await revokeForReuse(c, t.grant_id); return "invalid_grant"; }
      const grant = (await c.query(`${GRANT} WHERE g.id = $1 AND g.expires_at > now()`, [t.grant_id])).rows[0];
      if (!grant || t.expires_at <= new Date() || grant.client_id !== b.client_id || !(await tenantFeatures(c, grant.tenant_id)).has("mobile_app")) return "invalid_grant";
      await c.query("UPDATE app_refresh SET used_at = now() WHERE token_hash = $1", [t.token_hash]);
      return issueTokens(c, req, grant);
    }

    async function revokeForReuse(c: Client, grantId: string) {
      const grant = (await c.query(`${GRANT} WHERE g.id = $1`, [grantId])).rows[0];
      if (!grant) return;
      await c.query("DELETE FROM app_grant WHERE id = $1", [grantId]);
      await record(c, grant.tenant_id, null, "app_token_reuse", "app_user", grant.user_id, { device: grant.device_name });
      await notifyPerson(c, config, { tenantId: grant.tenant_id, userId: grant.user_id }, "token_reuse", grant.device_name);
    }

    scope.post("/oauth/revoke", { config: { public: true, ...limit }, schema: { tags, summary: "Gerät abmelden (RFC 7009); antwortet immer gleich", consumes: ["application/x-www-form-urlencoded"], body: { type: "object", additionalProperties: true } } }, async (req) => {
      const hash = sha256(String((req.body as Params).token ?? ""));
      await db.asAuth(async (c) => {
        const { rows } = await c.query(
          `DELETE FROM app_grant g USING membership m WHERE m.id = g.membership_id AND g.id = (SELECT grant_id FROM app_refresh WHERE token_hash = $1 UNION SELECT grant_id FROM app_session WHERE token_hash = $1 AND grant_id IS NOT NULL LIMIT 1)
           RETURNING g.user_id, m.tenant_id, g.device_name`, [hash]);
        if (rows[0]) await record(c, rows[0].tenant_id, rows[0].user_id, "app_removed", "app_user", rows[0].user_id, { device: rows[0].device_name });
      });
      return {};
    });
  });
}
