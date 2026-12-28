import type { FastifyInstance } from "fastify";
import { resolveTxt } from "node:dns/promises";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { newToken } from "../../crypto.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { body, ifMatch, str, strict, type SecurityContext } from "./context.ts";
import { providerUrlAllowed } from "./net.ts";
import { callbackUrl, connect, entraIssuer, sealSecret, type Provider } from "./sso.ts";

const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const txtName = (domain: string) => `_nexora-one.${domain}`;
export const txtValue = (token: string) => `nexora-one=${token}`;

/** Der Anbieter entscheidet, wer sich anmelden kann. Ihn einzurichten bleibt deshalb dem Inhaber vorbehalten. */
async function assertOwner(c: Client, p: Principal) {
  if (!(await c.query("SELECT 1 FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = $1 AND r.key = 'owner'", [p.membershipId])).rowCount) throw new AppError(403, "OWNER_REQUIRED");
}

export async function ssoAdminRoutes(app: FastifyInstance, { db, config }: Pick<SecurityContext, "db" | "config">) {
  const tags = ["security"];
  const manage = { permission: "security.manage" };
  const asOwner = <T>(p: Principal, fn: (c: Client) => Promise<T>) => db.asPrincipal(p, async (c) => { await assertOwner(c, p); return fn(c); });
  const provider = async (c: Client, id: string): Promise<Provider & { version: number }> => {
    const { rows } = await c.query("SELECT * FROM sso_provider WHERE id = $1 FOR UPDATE", [id]);
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return rows[0];
  };

  app.get("/api/v1/security/sso", { config: manage, schema: { tags, summary: "Firmenanmeldungen mit Domänen, ohne Geheimnis" } }, async (req) => asOwner(requirePrincipal(req), async (c) => {
    const domains = (await c.query(`SELECT id, provider_id, domain, token, confirmed_at AS "confirmedAt" FROM sso_domain ORDER BY domain`)).rows;
    const { rows } = await c.query(
      `SELECT s.id, s.kind, s.name, s.issuer, s.directory_id AS "directoryId", s.client_id AS "clientId", s.trust_mfa AS "trustMfa", s.active, s.version, (SELECT count(*)::int FROM user_identity i WHERE i.provider_id = s.id) AS linked
       FROM sso_provider s ORDER BY s.name`);
    return {
      redirectUri: callbackUrl(config), portalRedirectUri: config.portalAddress ? callbackUrl({ ...config, site: "portal" }) : null,
      value: rows.map((r) => ({ ...r, startUrl: new URL(`/api/v1/auth/sso/${r.id}/start`, config.publicUrl).href,
        domains: domains.filter((d) => d.provider_id === r.id).map(({ provider_id: _p, token, ...d }) => ({ ...d, txtName: txtName(d.domain), txtValue: txtValue(token) })) })),
    };
  }));

  app.post("/api/v1/security/sso", {
    config: { ...manage, ...strict }, schema: {
      tags, summary: "Firmenanmeldung anlegen (nur Inhaber); zunächst ausgeschaltet",
      body: body(["kind", "name", "clientId", "clientSecret"], { kind: { enum: ["entra", "oidc"] }, name: str(60), clientId: str(200), clientSecret: str(500), directoryId: uuid, issuer: str(500), trustMfa: { type: "boolean" } }),
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const b = req.body as { kind: "entra" | "oidc"; name: string; clientId: string; clientSecret: string; directoryId?: string; issuer?: string; trustMfa?: boolean };
    // Sammelverzeichnisse wie "common" oder "organizations" sind keine Kennung und damit ausgeschlossen
    if (b.kind === "entra" && !b.directoryId) throw validationError([{ field: "directoryId", code: "REQUIRED" }]);
    const issuer = b.kind === "entra" ? entraIssuer(b.directoryId!.toLowerCase()) : (b.issuer ?? "").trim();
    if (!providerUrlAllowed(issuer, config)) throw validationError([{ field: "issuer", code: "SSO_ISSUER" }]);
    if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    const { rows } = await asOwner(p, (c) => c.query(
      "INSERT INTO sso_provider (tenant_id, kind, name, issuer, directory_id, client_id, client_secret, trust_mfa) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [p.tenantId, b.kind, b.name.trim(), issuer, b.kind === "entra" ? b.directoryId!.toLowerCase() : null, b.clientId.trim(), sealSecret(b.clientSecret, p.tenantId, config), b.trustMfa ?? false]));
    return reply.code(201).send(rows[0]);
  });

  app.patch("/api/v1/security/sso/:id", {
    config: { ...manage, ...strict }, schema: {
      tags, summary: "Firmenanmeldung ändern; verlangt If-Match. Einschalten prüft den Anbieter", params: idParams,
      body: { ...body([], { name: str(60), clientId: str(200), clientSecret: str(500), trustMfa: { type: "boolean" }, active: { type: "boolean" } }), minProperties: 1 },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { name?: string; clientId?: string; clientSecret?: string; trustMfa?: boolean; active?: boolean };
    const next = await asOwner(p, async (c) => {
      const s = await provider(c, idOf(req));
      assertVersion(ifMatch(req), s.version);
      return { ...s, client_id: b.clientId?.trim() ?? s.client_id, client_secret: b.clientSecret ? sealSecret(b.clientSecret, p.tenantId, config) : s.client_secret };
    });
    if (b.active) await connect(next, config);
    return asOwner(p, async (c) => {
      assertVersion(ifMatch(req), (await provider(c, idOf(req))).version);
      const { rows } = await c.query(
        "UPDATE sso_provider SET name = coalesce($2, name), client_id = $3, client_secret = $4, trust_mfa = coalesce($5, trust_mfa), active = coalesce($6, active) WHERE id = $1 RETURNING version",
        [next.id, b.name?.trim() || null, next.client_id, next.client_secret, b.trustMfa ?? null, b.active ?? null]);
      return { version: rows[0].version as number };
    });
  });

  app.delete("/api/v1/security/sso/:id", { config: manage, schema: { tags, summary: "Firmenanmeldung mit Domänen und Verknüpfungen löschen; verlangt If-Match", params: idParams } }, async (req) => {
    await asOwner(requirePrincipal(req), async (c) => {
      assertVersion(ifMatch(req), (await provider(c, idOf(req))).version);
      await c.query("DELETE FROM sso_provider WHERE id = $1", [idOf(req)]);
    });
    return { ok: true };
  });

  app.post("/api/v1/security/sso/:id/test", { config: { ...manage, ...strict }, schema: { tags, summary: "Beschreibung des Anbieters abrufen und prüfen; meldet niemanden an", params: idParams } }, async (req) => {
    const s = await asOwner(requirePrincipal(req), (c) => provider(c, idOf(req)));
    const server = (await connect(s, config)).serverMetadata();
    return { issuer: server.issuer, authorizationEndpoint: server.authorization_endpoint ?? null, pkce: server.code_challenge_methods_supported?.includes("S256") ?? null };
  });

  app.post("/api/v1/security/sso/:id/domains", { config: { ...manage, ...strict }, schema: { tags, summary: "E-Mail-Domäne eintragen; wirkt erst nach Bestätigung über DNS", params: idParams, body: body(["domain"], { domain: str(253) }) } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const domain = (req.body as { domain: string }).domain.trim().toLowerCase().replace(/^@/, "");
    if (!DOMAIN.test(domain)) throw validationError([{ field: "domain", code: "SSO_DOMAIN" }]);
    const { rows } = await asOwner(p, async (c) => {
      await provider(c, idOf(req));
      return c.query("INSERT INTO sso_domain (tenant_id, provider_id, domain, token) VALUES ($1,$2,$3,$4) RETURNING id", [p.tenantId, idOf(req), domain, newToken().slice(0, 32)]);
    });
    return reply.code(201).send(rows[0]);
  });
  app.post("/api/v1/security/sso-domains/:id/verify", { config: { ...manage, ...strict }, schema: { tags, summary: "Domäne über den TXT-Eintrag im DNS bestätigen", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    const d = await asOwner(p, async (c) => (await c.query("SELECT domain, token FROM sso_domain WHERE id = $1", [idOf(req)])).rows[0] as { domain: string; token: string } | undefined);
    if (!d) throw new AppError(404, "NOT_FOUND");
    const found = await (config.resolveTxt ?? resolveTxt)(txtName(d.domain)).catch(() => [] as string[][]);
    if (!found.some((parts) => parts.join("").trim() === txtValue(d.token))) throw new AppError(409, "SSO_DOMAIN_UNCONFIRMED");
    await asOwner(p, (c) => c.query("UPDATE sso_domain SET confirmed_at = now() WHERE id = $1", [idOf(req)]));
    return { ok: true };
  });
  app.delete("/api/v1/security/sso-domains/:id", { config: manage, schema: { tags, summary: "Domäne entfernen", params: idParams } }, async (req) => {
    await asOwner(requirePrincipal(req), async (c) => { if (!(await c.query("DELETE FROM sso_domain WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND"); });
    return { ok: true };
  });
}
