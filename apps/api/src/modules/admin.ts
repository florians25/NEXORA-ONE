import type { FastifyInstance } from "fastify";
import { isEmail, isPlausibleVatId, normalizeVatId, validateAddress, type Issue } from "@nexora/domain";
import { portalUrl, type Config } from "../config.ts";
import { audit, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { queueAccountLink } from "./communication/mail.ts";
import { addMembership, issueInvite } from "./provisioning.ts";
import { notifyPerson } from "./security/notice.ts";

const uuid = { type: "string", format: "uuid" } as const;
const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const roleIds = { type: "array", items: uuid, minItems: 1, maxItems: 20, uniqueItems: true } as const;

const USERS = `
  SELECT m.id, u.id AS "userId", u.email, u.display_name AS "displayName", has_second_factor(u.id) AS "mfaEnabled", mfa_deadline(m.id) AS "mfaDeadline",
         u.password_hash IS NULL AS pending, m.active, m.version, m.partner_id AS "partnerId", bp.name AS "partnerName",
         (SELECT coalesce(json_agg(json_build_object('id', r.id, 'key', r.key, 'name', r.name) ORDER BY r.key), '[]')
            FROM membership_role mr JOIN role r ON r.id = mr.role_id WHERE mr.membership_id = m.id) AS roles
  FROM membership m JOIN app_user u ON u.id = m.user_id LEFT JOIN business_partner bp ON bp.id = m.partner_id
  WHERE m.tenant_id = current_tenant()`;

export async function adminPlugin(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const inviteUrl = (token: string, external: boolean) => (external ? portalUrl(config, `invite/${token}`) : new URL(`/#/invite/${token}`, config.publicUrl).href);

  /** Rechte, die der Handelnde nicht selbst besitzt, darf er weder vergeben noch an anderen verwalten. */
  async function assertRoles(c: Client, p: Principal, ids: string[]) {
    const { rows } = await c.query("SELECT permissions FROM role WHERE id = ANY($1) AND tenant_id = $2", [ids, p.tenantId]);
    if (rows.length !== ids.length) throw new AppError(409, "REFERENCE_INVALID");
    if (rows.some((r) => r.permissions.some((x: string) => !p.permissions.has(x)))) throw new AppError(403, "ROLE_ESCALATION");
  }

  async function loadMember(c: Client, p: Principal, id: string) {
    // Sperrt alle Mitgliedschaften des Mandanten: schützt die Regel "letzter Inhaber" vor parallelen Änderungen
    await c.query("SELECT id FROM membership WHERE tenant_id = $1 ORDER BY id FOR UPDATE", [p.tenantId]);
    const { rows } = await c.query("SELECT * FROM membership WHERE id = $1 AND tenant_id = $2", [id, p.tenantId]);
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    const current = (await c.query("SELECT role_id FROM membership_role WHERE membership_id = $1", [id])).rows.map((r) => r.role_id);
    await assertRoles(c, p, current);
    return rows[0];
  }

  const manage = { permission: "user.manage" };

  app.get("/api/v1/users", { config: manage, schema: { tags: ["users"], summary: "Benutzer des Mandanten" } }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${USERS} ORDER BY lower(u.display_name), m.id`));
    return { value: rows };
  });

  app.post("/api/v1/users", {
    config: manage,
    schema: {
      tags: ["users"], summary: "Benutzer einladen; liefert den Einmal-Link",
      body: {
        type: "object", required: ["email", "displayName", "roleIds"], additionalProperties: false,
        properties: { email: { type: "string", maxLength: 254 }, displayName: { type: "string", maxLength: 200 }, roleIds, partnerId: { ...uuid, nullable: true } },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const b = req.body as { email: string; displayName: string; roleIds: string[]; partnerId?: string | null };
    const email = b.email.trim().toLowerCase();
    const issues: Issue[] = [];
    if (!isEmail(email)) issues.push({ field: "email", code: "INVALID_EMAIL" });
    if (!b.displayName.trim()) issues.push({ field: "displayName", code: "REQUIRED" });
    assertValid(issues);
    // Sichtbarkeit des Partners unter Mandantenregeln prüfen, bevor im Anmeldekontext geschrieben wird
    if (b.partnerId) {
      const { rowCount } = await db.asPrincipal(p, (c) => c.query("SELECT 1 FROM business_partner WHERE id = $1", [b.partnerId]));
      if (!rowCount) throw new AppError(409, "REFERENCE_INVALID");
    }
    const result = await db.asAuth(async (c) => {
      await assertRoles(c, p, b.roleIds);
      const { rows } = await c.query("INSERT INTO app_user (email, display_name) VALUES ($1,$2) RETURNING id", [email, b.displayName.trim()]);
      const id = await addMembership(c, p.tenantId, rows[0].id, b.roleIds, b.partnerId ?? null);
      const url = inviteUrl(await issueInvite(c, rows[0].id, p.tenantId), !!b.partnerId);
      return { id, inviteUrl: url, emailed: await queueAccountLink(c, config, p.tenantId, rows[0].id, url) };
    }, p);
    return reply.code(201).send(result);
  });

  app.patch("/api/v1/users/:id", {
    config: manage,
    schema: {
      tags: ["users"], summary: "Rollen oder Aktivstatus ändern", params: idParams,
      body: { type: "object", required: ["version"], additionalProperties: false, properties: { version: { type: "integer" }, active: { type: "boolean" }, roleIds } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { version: number; active?: boolean; roleIds?: string[] };
    await db.asAuth(async (c) => {
      const member = await loadMember(c, p, (req.params as { id: string }).id);
      if (member.version !== b.version) throw new AppError(412, "CONFLICT_VERSION");
      if (b.active === false && member.id === p.membershipId) throw new AppError(409, "SELF_LOCKOUT");
      await c.query("UPDATE membership SET active = coalesce($2, active) WHERE id = $1", [member.id, b.active ?? null]);
      if (b.roleIds) {
        await assertRoles(c, p, b.roleIds);
        await c.query("DELETE FROM membership_role WHERE membership_id = $1 AND role_id <> ALL($2)", [member.id, b.roleIds]);
        await c.query("INSERT INTO membership_role (tenant_id, membership_id, role_id) SELECT $1,$2,unnest($3::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, member.id, b.roleIds]);
      }
      if (b.active === false) await c.query("DELETE FROM app_session WHERE membership_id = $1", [member.id]);
      const owners = await c.query(
        `SELECT 1 FROM membership m JOIN membership_role mr ON mr.membership_id = m.id JOIN role r ON r.id = mr.role_id
         WHERE m.tenant_id = $1 AND m.active AND r.key = 'owner'`, [p.tenantId]);
      if (!owners.rowCount) throw new AppError(409, "LAST_OWNER");
    }, p);
    return { ok: true };
  });

  app.post("/api/v1/users/:id/invite", {
    config: manage,
    schema: { tags: ["users"], summary: "Neuen Einmal-Link zum Setzen des Passworts erzeugen", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asAuth(async (c) => {
      const member = await loadMember(c, p, (req.params as { id: string }).id);
      // Ein Mandant darf keine Zugänge übernehmen, die auch anderswo gelten
      const others = await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND tenant_id <> $2", [member.user_id, p.tenantId]);
      if (others.rowCount) throw new AppError(409, "USER_SHARED");
      await audit(c, p.tenantId, p.userId, "invite_issued", "app_user", member.user_id);
      const url = inviteUrl(await issueInvite(c, member.user_id, p.tenantId), member.partner_id !== null);
      return { inviteUrl: url, emailed: await queueAccountLink(c, config, p.tenantId, member.user_id, url) };
    }, p);
  });

  app.post("/api/v1/users/:id/mfa-reset", {
    config: manage, schema: { tags: ["users"], summary: "Zweiten Faktor eines Zugangs zurücksetzen; beendet seine Sitzungen und wird protokolliert", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    await db.asAuth(async (c) => {
      const member = await loadMember(c, p, (req.params as { id: string }).id);
      // Den eigenen Faktor ändert man im Profil; dort verlangt die Bestätigung den vorhandenen Faktor
      if (member.id === p.membershipId) throw new AppError(409, "MFA_RESET_SELF");
      if ((await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND tenant_id <> $2", [member.user_id, p.tenantId])).rowCount) throw new AppError(409, "USER_SHARED");
      if (!(await c.query("SELECT has_second_factor($1) AS x", [member.user_id])).rows[0].x) throw new AppError(409, "MFA_NOT_ACTIVE");
      await c.query("UPDATE app_user SET totp_enabled = false, totp_secret = NULL WHERE id = $1", [member.user_id]);
      for (const table of ["passkey", "recovery_code", "app_grant", "app_session"]) await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [member.user_id]);
      await audit(c, p.tenantId, p.userId, "mfa_reset", "app_user", member.user_id);
      await notifyPerson(c, config, { tenantId: p.tenantId, userId: member.user_id }, "mfa_reset");
    }, p);
    return { ok: true };
  });

  // ── Mandant ──
  const TENANT_FIELDS = {
    name: "name", legalName: "legal_name", street: "street", postalCode: "postal_code", city: "city", country: "country",
    federalState: "federal_state", email: "email", phone: "phone", vatId: "vat_id", taxNumber: "tax_number", fiscalYearStartMonth: "fiscal_year_start_month", estimateOverrunPercent: "estimate_overrun_percent",
  } as const;
  const tenantSelect = `SELECT ${Object.entries(TENANT_FIELDS).map(([k, v]) => `${v} AS "${k}"`).join(", ")}, currency, time_zone AS "timeZone", version FROM tenant WHERE id = current_tenant()`;

  app.get("/api/v1/tenant", { config: { permission: "tenant.read" }, schema: { tags: ["tenant"], summary: "Firmendaten" } }, async (req) =>
    (await db.asPrincipal(requirePrincipal(req), (c) => c.query(tenantSelect))).rows[0]);

  app.patch("/api/v1/tenant", {
    config: { permission: "tenant.write" },
    schema: {
      tags: ["tenant"], summary: "Firmendaten ändern",
      body: {
        type: "object", required: ["version"], additionalProperties: false,
        properties: {
          version: { type: "integer" }, fiscalYearStartMonth: { type: "integer", minimum: 1, maximum: 12 },
          estimateOverrunPercent: { type: "integer", minimum: 1, maximum: 100, description: "Ab wie viel Prozent über dem angenommenen Kostenvoranschlag gewarnt wird; Voreinstellung des Betriebs" },
          ...Object.fromEntries(Object.keys(TENANT_FIELDS).filter((k) => k !== "fiscalYearStartMonth" && k !== "estimateOverrunPercent").map((k) => [k, { type: "string", maxLength: 200, nullable: true }])),
        },
      },
    },
  }, async (req) => {
    const { version, ...input } = req.body as { version: number } & Record<string, string | number | null>;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const before = (await c.query(`${tenantSelect} FOR UPDATE`)).rows[0];
      if (before.version !== version) throw new AppError(412, "CONFLICT_VERSION");
      const nullable = ["federalState", "vatId", "taxNumber"];
      const next: Record<string, unknown> = { ...before };
      for (const [k, v] of Object.entries(input)) {
        const value = typeof v === "string" ? v.trim() : v;
        next[k] = nullable.includes(k) ? value || null : (value ?? "");
      }
      if (next.vatId) next.vatId = normalizeVatId(String(next.vatId));
      assertValid(validateTenant(next));
      const keys = Object.keys(input) as (keyof typeof TENANT_FIELDS)[];
      if (keys.length)
        await c.query(`UPDATE tenant SET ${keys.map((k, i) => `${TENANT_FIELDS[k]} = $${i + 1}`).join(", ")} WHERE id = current_tenant()`, keys.map((k) => next[k]));
      return (await c.query(tenantSelect)).rows[0];
    });
  });
}

function validateTenant(t: Record<string, unknown>): Issue[] {
  const address = validateAddress({ Country: t.country, PostalCode: t.postalCode, FederalState: t.federalState });
  const lower = (f: string) => f[0]!.toLowerCase() + f.slice(1);
  const issues = address.map((i) => ({ ...i, field: lower(i.field) }));
  if (!t.name) issues.push({ field: "name", code: "REQUIRED" });
  if (t.email && !isEmail(String(t.email))) issues.push({ field: "email", code: "INVALID_EMAIL" });
  if (t.vatId && !isPlausibleVatId(String(t.vatId))) issues.push({ field: "vatId", code: "INVALID_VAT_ID" });
  return issues;
}
