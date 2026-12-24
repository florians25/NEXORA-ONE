import type { FastifyInstance } from "fastify";
import { EXTERNAL_PERMISSIONS, PERMISSIONS } from "@nexora/domain";
import { randomBytes } from "node:crypto";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { body, ifMatch, str, type SecurityContext } from "./context.ts";

const permissions = { type: "array", minItems: 1, maxItems: PERMISSIONS.length, uniqueItems: true, items: { enum: [...PERMISSIONS] } };

interface Role { id: string; key: string; name: string; description: string; external: boolean; system: boolean; permissions: string[]; version: number }

/** Niemand legt Rechte an, die er nicht selbst hat, und niemand ändert Rollen, die mehr dürfen als er. */
function assertWithin(p: Principal, wanted: readonly string[]) {
  if (wanted.some((x) => !p.permissions.has(x))) throw new AppError(403, "ROLE_ESCALATION");
}
function assertAudience(external: boolean, wanted: readonly string[]) {
  if (external && wanted.some((x) => !(EXTERNAL_PERMISSIONS as readonly string[]).includes(x))) throw validationError([{ field: "permissions", code: "ROLE_EXTERNAL_LIMIT" }]);
}

async function load(c: Client, id: string): Promise<Role> {
  const { rows } = await c.query("SELECT id, key, name, description, external, system, permissions, version FROM role WHERE id = $1", [id]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  return rows[0];
}
/** Zum Ändern gesperrt; Standardrollen gibt die Datenbank dafür gar nicht erst heraus. */
async function loadCustom(c: Client, id: string): Promise<Role> {
  if ((await load(c, id)).system) throw new AppError(409, "ROLE_SYSTEM");
  await c.query("SELECT 1 FROM role WHERE id = $1 FOR UPDATE", [id]);
  return load(c, id);
}

/** Wer durch die Änderung etwas gewinnt oder verliert: maßgeblich ist die Summe aller Rollen einer Person. */
export async function effect(c: Client, roleId: string, next: readonly string[]) {
  const { rows } = await c.query(
    `SELECT m.id, u.display_name AS "displayName", u.email, bp.name AS "partnerName",
            ARRAY(SELECT DISTINCT unnest(r.permissions) FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id AND r.id <> $1) AS others,
            (SELECT permissions FROM role WHERE id = $1) AS current
     FROM membership_role mr JOIN membership m ON m.id = mr.membership_id JOIN app_user u ON u.id = m.user_id LEFT JOIN business_partner bp ON bp.id = m.partner_id
     WHERE mr.role_id = $1 AND m.active ORDER BY lower(u.display_name), m.id`, [roleId]);
  return rows.map(({ others, current, ...person }) => {
    const before = new Set<string>([...others, ...current]), after = new Set<string>([...others, ...next]);
    return { ...person, gains: PERMISSIONS.filter((x) => after.has(x) && !before.has(x)), losses: PERMISSIONS.filter((x) => before.has(x) && !after.has(x)) };
  });
}

export async function roleRoutes(app: FastifyInstance, { db }: Pick<SecurityContext, "db">) {
  const tags = ["users"];
  const manage = { permission: "security.manage" };
  const fields = { name: str(100), description: { type: "string", maxLength: 500 }, permissions };

  app.get("/api/v1/roles", { config: { permission: "user.manage" }, schema: { tags, summary: "Rollen des Mandanten mit Rechten und Anzahl der Zugänge" } }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT r.id, r.key, r.name, r.description, r.external, r.system, r.permissions, r.version,
              (SELECT count(*)::int FROM membership_role mr JOIN membership m ON m.id = mr.membership_id AND m.active WHERE mr.role_id = r.id) AS members
       FROM role r ORDER BY r.external, r.system DESC, r.key`));
    return { value: rows };
  });

  app.get("/api/v1/permissions", { config: { permission: "user.manage" }, schema: { tags, summary: "Berechtigungskatalog; vergebbar ist nur, was man selbst besitzt" } }, async (req) => {
    const p = requirePrincipal(req);
    return { value: PERMISSIONS.map((key) => ({ key, area: key.split(".")[0], external: EXTERNAL_PERMISSIONS.includes(key), grantable: p.permissions.has(key) })) };
  });

  app.post("/api/v1/roles", {
    config: manage, schema: { tags, summary: "Eigene Rolle anlegen, auf Wunsch als Kopie", body: body(["name", "external", "permissions"], { ...fields, external: { type: "boolean" } }) },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const b = req.body as { name: string; description?: string; external: boolean; permissions: string[] };
    if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    assertWithin(p, b.permissions);
    assertAudience(b.external, b.permissions);
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      "INSERT INTO role (tenant_id, key, name, description, external, permissions, system) VALUES ($1,$2,$3,$4,$5,$6,false) RETURNING id",
      [p.tenantId, `custom_${randomBytes(6).toString("hex")}`, b.name.trim(), b.description?.trim() ?? "", b.external, PERMISSIONS.filter((x) => b.permissions.includes(x))]));
    return reply.code(201).send(rows[0]);
  });

  app.post("/api/v1/roles/:id/preview", {
    config: manage, schema: { tags, summary: "Wirkung einer Rollenänderung: wer gewinnt oder verliert welche Rechte", params: idParams, body: body(["permissions"], { permissions: { ...permissions, minItems: 0 } }) },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const role = await load(c, idOf(req));
    return { value: await effect(c, role.id, (req.body as { permissions: string[] }).permissions) };
  }));

  app.patch("/api/v1/roles/:id", { config: manage, schema: { tags, summary: "Eigene Rolle ändern; verlangt If-Match", params: idParams, body: { ...body([], fields), minProperties: 1 } } }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { name?: string; description?: string; permissions?: string[] };
    if (b.name !== undefined && !b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    return db.asPrincipal(p, async (c) => {
      const role = await loadCustom(c, idOf(req));
      assertVersion(ifMatch(req), role.version);
      assertWithin(p, role.permissions);
      if (b.permissions) { assertWithin(p, b.permissions); assertAudience(role.external, b.permissions); }
      const next = b.permissions && PERMISSIONS.filter((x) => b.permissions!.includes(x));
      const { rows } = await c.query(
        "UPDATE role SET name = coalesce($2, name), description = coalesce($3, description), permissions = coalesce($4, permissions) WHERE id = $1 RETURNING version", [role.id, b.name?.trim() ?? null, b.description?.trim() ?? null, next ?? null]);
      return { version: rows[0].version as number };
    });
  });

  app.delete("/api/v1/roles/:id", { config: manage, schema: { tags, summary: "Unbenutzte eigene Rolle löschen; verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const role = await loadCustom(c, idOf(req));
      assertVersion(ifMatch(req), role.version);
      assertWithin(p, role.permissions);
      if ((await c.query("SELECT 1 FROM membership_role WHERE role_id = $1 LIMIT 1", [role.id])).rowCount) throw new AppError(409, "IN_USE");
      await c.query("DELETE FROM role WHERE id = $1", [role.id]);
    });
    return { ok: true };
  });
}
