import type { FastifyInstance } from "fastify";
import { audit, type Client, type Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePermission, requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { body, ifMatch, requireAuth, type SecurityContext } from "./context.ts";
import { FEATURES } from "./features.ts";
import { APP_CLIENTS } from "./oauth.ts";
import { ACTIVE_SESSION, assertRowFound } from "./session.ts";
import { FRESH_MINUTES, SENSITIVE_ROUTES } from "./step-up.ts";
import { deviceLabel } from "./user-agent.ts";

/** Ereignisse des Sicherheitsprotokolls nach Bereich. Quelle ist das unveränderliche Änderungsprotokoll. */
export const EVENT_GROUPS = {
  login: { actions: ["login", "login_failed", "confirm_failed", "sso_refused", "session_ended"], entities: [] },
  factor: { actions: ["mfa_enabled", "mfa_disabled", "mfa_reset", "recovery_codes_issued", "passkey_added", "passkey_removed", "passkey_counter", "password_requested", "password_set", "password_changed", "access_reset", "invite_issued"], entities: [] },
  device: { actions: ["app_added", "app_removed", "app_token_reuse"], entities: [] },
  access: { actions: [], entities: ["role", "membership", "membership_role"] },
  policy: { actions: [], entities: ["security_policy", "mfa_role", "tenant_feature", "sso_provider", "sso_domain", "user_identity"] },
} as const;
const ALL_ACTIONS = Object.values(EVENT_GROUPS).flatMap((g) => g.actions), ALL_ENTITIES = Object.values(EVENT_GROUPS).flatMap((g) => g.entities);

export async function securityAdminRoutes(app: FastifyInstance, { db }: Pick<SecurityContext, "db">) {
  const tags = ["security"];
  const manage = { permission: "security.manage" };

  const policyOf = async (c: Client) => {
    const policy = (await c.query(`SELECT mfa_scope AS "mfaScope", mfa_grace_days AS "mfaGraceDays", mfa_since AS "mfaSince", version FROM security_policy`)).rows[0];
    return { ...policy, mfaRoles: (await c.query("SELECT role_id FROM mfa_role ORDER BY role_id")).rows.map((r) => r.role_id as string) };
  };
  const people = async (c: Client) => (await c.query(
    `SELECT m.id, u.display_name AS "displayName", u.email, bp.name AS "partnerName", has_second_factor(u.id) AS factor, mfa_deadline(m.id) AS deadline, u.password_hash IS NULL AS pending,
            ARRAY(SELECT x.role_id FROM membership_role x WHERE x.membership_id = m.id) AS roles, m.partner_id IS NOT NULL AS external
     FROM membership m JOIN app_user u ON u.id = m.user_id LEFT JOIN business_partner bp ON bp.id = m.partner_id WHERE m.active ORDER BY lower(u.display_name), m.id`)).rows;

  // ── Anmelderegeln ──
  app.get("/api/v1/security/overview", { config: manage, schema: { tags, summary: "Anmelderegeln, Abdeckung mit zweitem Faktor und feste Liste heikler Aktionen" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => {
      const members = await people(c);
      return {
        policy: await policyOf(c), people: members.map(({ roles: _roles, ...m }) => m),
        roles: (await c.query("SELECT id, key, name, external FROM role ORDER BY external, system DESC, key")).rows,
        failures: (await c.query("SELECT count(*)::int AS n FROM audit_event WHERE action = 'login_failed' AND at > now() - interval '7 days'")).rows[0].n as number,
        confirmation: { minutes: FRESH_MINUTES, routes: SENSITIVE_ROUTES.map(({ method, url, reason }) => ({ method, url, reason })) },
      };
    }));

  app.put("/api/v1/security/policy", {
    config: manage, schema: {
      tags, summary: "Pflicht zum zweiten Faktor festlegen; verlangt If-Match. Eine Ausweitung beginnt die Übergangsfrist neu",
      body: body(["mfaScope", "mfaGraceDays", "mfaRoles"], { mfaScope: { enum: ["off", "roles", "internal", "all"] }, mfaGraceDays: { type: "integer", minimum: 0, maximum: 90 }, mfaRoles: { type: "array", items: uuid, uniqueItems: true, maxItems: 100 } }),
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { mfaScope: string; mfaGraceDays: number; mfaRoles: string[] };
    if (b.mfaScope === "roles" && !b.mfaRoles.length) throw validationError([{ field: "mfaRoles", code: "REQUIRED" }]);
    return db.asPrincipal(p, async (c) => {
      await c.query("SELECT 1 FROM security_policy FOR UPDATE");
      const before = await policyOf(c);
      assertVersion(ifMatch(req), before.version);
      const bound = async () => new Set((await people(c)).filter((m) => m.deadline).map((m) => m.id as string));
      const old = await bound();
      const roles = b.mfaScope === "roles" ? b.mfaRoles : [];
      if ((await c.query("SELECT 1 FROM role WHERE id = ANY($1)", [roles])).rowCount !== roles.length) throw new AppError(409, "REFERENCE_INVALID");
      await c.query("DELETE FROM mfa_role WHERE role_id <> ALL($1)", [roles]);
      await c.query("INSERT INTO mfa_role (tenant_id, role_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, roles]);
      await c.query("UPDATE security_policy SET mfa_scope = $1, mfa_grace_days = $2, mfa_since = CASE WHEN $1 = 'off' THEN NULL ELSE coalesce(mfa_since, now()) END", [b.mfaScope, b.mfaGraceDays]);
      // Wer neu betroffen ist, bekommt die volle Frist; wer sie schon hatte, durch erneutes Sichern nicht
      const widened = [...(await bound())].some((id) => !old.has(id));
      if (widened || !before.mfaSince) await c.query("UPDATE security_policy SET mfa_since = now() WHERE mfa_scope <> 'off'");
      return policyOf(c);
    });
  });

  // ── Funktionsschalter ──
  app.get("/api/v1/security/features", { config: manage, schema: { tags, summary: "Funktionsschalter des Mandanten" } }, async (req) => {
    const stored = (await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT key, enabled, version FROM tenant_feature"))).rows;
    return { value: FEATURES.map((f) => { const own = stored.find((s) => s.key === f.key); return { key: f.key, enabled: own?.enabled ?? f.enabled, standard: f.enabled, version: own?.version ?? 0 }; }) };
  });
  app.put("/api/v1/security/features/:key", {
    config: manage, schema: { tags, summary: "Funktion ein- oder ausschalten; verlangt If-Match", params: { type: "object", required: ["key"], properties: { key: { type: "string", enum: FEATURES.map((f) => f.key) } } }, body: body(["enabled"], { enabled: { type: "boolean" } }) },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { key } = req.params as { key: string };
    const { enabled } = req.body as { enabled: boolean };
    return db.asPrincipal(p, async (c) => {
      const own = (await c.query("SELECT version FROM tenant_feature WHERE key = $1 FOR UPDATE", [key])).rows[0];
      assertVersion(ifMatch(req), own?.version ?? 0);
      const { rows } = own
        ? await c.query("UPDATE tenant_feature SET enabled = $2 WHERE key = $1 RETURNING version", [key, enabled])
        : await c.query("INSERT INTO tenant_feature (tenant_id, key, enabled) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING version", [p.tenantId, key, enabled]);
      if (!rows[0]) throw new AppError(412, "CONFLICT_VERSION");
      return { key, enabled, version: rows[0].version as number };
    });
  });

  // ── Sitzungen und Geräte aller Zugänge dieses Mandanten ──
  app.get("/api/v1/security/sessions", { config: manage, schema: { tags, summary: "Offene Sitzungen und verbundene Apps in diesem Mandanten" } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      const sessions = (await c.query(
        `SELECT s.id, m.id AS "memberId", u.display_name AS "displayName", u.email, bp.name AS "partnerName", s.user_agent, s.method, s.mfa, s.created_at AS "createdAt", s.last_seen_at AS "lastSeenAt", s.id = $2 AS current
         FROM app_session s JOIN membership m ON m.id = s.membership_id JOIN app_user u ON u.id = s.user_id LEFT JOIN business_partner bp ON bp.id = m.partner_id AND bp.tenant_id = m.tenant_id
         WHERE m.tenant_id = $1 AND s.grant_id IS NULL AND s.${ACTIVE_SESSION.replace("last_seen_at", "s.last_seen_at")} ORDER BY s.last_seen_at DESC LIMIT 500`, [p.tenantId, auth.sessionId])).rows;
      const devices = (await c.query(
        `SELECT g.id, m.id AS "memberId", u.display_name AS "displayName", u.email, g.client_id, g.device_name AS name, g.mfa, g.created_at AS "createdAt", g.last_used_at AS "lastSeenAt"
         FROM app_grant g JOIN membership m ON m.id = g.membership_id JOIN app_user u ON u.id = g.user_id WHERE m.tenant_id = $1 AND g.expires_at > now() ORDER BY g.last_used_at DESC LIMIT 500`, [p.tenantId])).rows;
      return { value: [
        ...sessions.map(({ user_agent: agent, ...s }) => ({ ...s, kind: "browser", device: deviceLabel(agent) })),
        ...devices.map(({ client_id: client, name, ...g }) => ({ ...g, kind: "app", method: "app", current: false, device: [APP_CLIENTS.find((a) => a.id === client)?.name ?? client, name].filter(Boolean).join(" · ") })),
      ] };
    }, p);
  });

  /** Fremde Sitzungen beendet nur, wer mindestens so viel darf wie die betroffene Person. */
  async function assertMayManage(c: Client, p: Principal, membershipId: string) {
    const { rows } = await c.query("SELECT r.permissions FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = $1", [membershipId]);
    if (rows.some((r) => r.permissions.some((x: string) => !p.permissions.has(x)))) throw new AppError(403, "ROLE_ESCALATION");
  }
  for (const [path, table] of [["sessions", "app_session"], ["devices", "app_grant"]] as const)
    app.delete(`/api/v1/security/${path}/:id`, { config: manage, schema: { tags, summary: path === "sessions" ? "Sitzung eines Zugangs beenden" : "Verbundene App eines Zugangs abmelden", params: idParams } }, async (req) => {
      const { p, auth } = requireAuth(req);
      if (idOf(req) === auth.sessionId) throw new AppError(409, "STATE_INVALID");
      await db.asAuth(async (c) => {
        const { rows } = await c.query(`SELECT s.user_id, s.membership_id FROM ${table} s JOIN membership m ON m.id = s.membership_id WHERE s.id = $1 AND m.tenant_id = $2`, [idOf(req), p.tenantId]);
        assertRowFound(rows.length);
        await assertMayManage(c, p, rows[0].membership_id);
        await c.query(`DELETE FROM ${table} WHERE id = $1`, [idOf(req)]);
        await audit(c, p.tenantId, p.userId, path === "sessions" ? "session_ended" : "app_removed", "app_user", rows[0].user_id);
      }, p);
      return { ok: true };
    });
  app.post("/api/v1/security/members/:id/sessions/end", { config: manage, schema: { tags, summary: "Alle Sitzungen und Apps eines Zugangs in diesem Mandanten beenden, die eigene laufende ausgenommen", params: idParams } }, async (req) => {
    const { p, auth } = requireAuth(req);
    return db.asAuth(async (c) => {
      const member = (await c.query("SELECT id, user_id FROM membership WHERE id = $1 AND tenant_id = $2", [idOf(req), p.tenantId])).rows[0];
      if (!member) throw new AppError(404, "NOT_FOUND");
      await assertMayManage(c, p, member.id);
      const devices = (await c.query("DELETE FROM app_grant WHERE membership_id = $1", [member.id])).rowCount!;
      const sessions = (await c.query("DELETE FROM app_session WHERE membership_id = $1 AND id <> $2", [member.id, auth.sessionId])).rowCount!;
      await audit(c, p.tenantId, p.userId, "session_ended", "app_user", member.user_id);
      return { ended: devices + sessions };
    }, p);
  });

  // ── Sicherheitsprotokoll ──
  app.get("/api/v1/security/events", {
    config: { permission: "audit.read" }, schema: {
      tags, summary: "Sicherheitsprotokoll, neueste zuerst; Auswahl nach Bereich, Person und Zeitraum",
      querystring: {
        type: "object", additionalProperties: false, properties: {
          group: { enum: Object.keys(EVENT_GROUPS) }, q: { type: "string", maxLength: 100 }, from: { type: "string", format: "date" }, to: { type: "string", format: "date" },
          before: { type: "string", pattern: "^\\d{1,18}$" },
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    requirePermission(p, "audit.read");
    const q = req.query as { group?: keyof typeof EVENT_GROUPS; q?: string; from?: string; to?: string; before?: string };
    const group = q.group && EVENT_GROUPS[q.group];
    const PAGE = 50;
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      `SELECT e.seq::text AS seq, e.at, e.actor_name AS "actorName", e.action, e.entity, e.changes, coalesce(u.display_name, mu.display_name, '') AS subject
       FROM audit_event e LEFT JOIN app_user u ON e.entity = 'app_user' AND u.id = e.entity_id
         LEFT JOIN membership m ON e.entity IN ('membership', 'membership_role') AND m.id = e.entity_id LEFT JOIN app_user mu ON mu.id = m.user_id
       WHERE (e.action = ANY($1) OR e.entity = ANY($2)) AND ($3::date IS NULL OR e.at >= $3::date::timestamp AT TIME ZONE 'Europe/Berlin')
         AND ($4::date IS NULL OR e.at < ($4::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin') AND ($5::bigint IS NULL OR e.seq < $5)
         AND ($6 = '' OR position(lower($6) IN lower(e.actor_name || ' ' || coalesce(u.display_name || ' ' || u.email, mu.display_name || ' ' || mu.email, ''))) > 0)
       ORDER BY e.seq DESC LIMIT ${PAGE + 1}`,
      [group?.actions ?? ALL_ACTIONS, group?.entities ?? ALL_ENTITIES, q.from ?? null, q.to ?? null, q.before ?? null, q.q?.trim() ?? ""]));
    const value = rows.slice(0, PAGE).map((r) => ({ ...r, changes: JSON.stringify(r.changes) }));
    return { value, next: rows.length > PAGE ? (value.at(-1)!.seq as string) : null };
  });
}
