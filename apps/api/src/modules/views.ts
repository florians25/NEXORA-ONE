import type { FastifyInstance } from "fastify";
import type { Database } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { assertChoice } from "./period.ts";

const LIST = { type: "string", pattern: "^[a-z][a-z-]{0,39}$" } as const;
const idParams = { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } as const;
const keyParams = { type: "object", required: ["key"], properties: { key: { type: "string", maxLength: 80, pattern: "^[a-z][a-z-]*(:[a-z][a-z-]*)?$" } } } as const;
const VIEW = `v.id, v.list, v.name, v.shared, v.state, v.version, v.user_id = current_actor() AS own,
  coalesce((SELECT display_name FROM app_user u WHERE u.id = v.user_id), '') AS author FROM saved_view v`;
const body = {
  type: "object", additionalProperties: false, required: ["name", "shared", "state"],
  properties: {
    name: { type: "string", maxLength: 100 }, shared: { type: "boolean", description: "für das interne Team sichtbar; nicht für Externe" },
    state: { type: "object", maxProperties: 40, propertyNames: { maxLength: 40 }, additionalProperties: { type: "string", maxLength: 1000 }, description: "URL-Parameter der Liste" },
  },
} as const;
interface ViewBody { name: string; shared: boolean; state: Record<string, string> }

/** Gespeicherte Listenansichten und persönliche Einstellungen. `list` und `key` sind frei wählbar: neue Module brauchen hier nichts zu ergänzen. */
export async function viewsPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/views", {
    schema: { tags: ["workspace"], summary: "Eigene und geteilte Ansichten einer Liste samt persönlichem Standard; ohne `list` alle Ansichten", querystring: { type: "object", additionalProperties: false, properties: { list: LIST } } },
  }, async (req) => {
    const { list = null } = req.query as { list?: string };
    return db.asPrincipal(requirePrincipal(req), async (c) => ({
      value: (await c.query(`SELECT ${VIEW} WHERE $1::text IS NULL OR v.list = $1 ORDER BY v.list, lower(v.name), v.id`, [list])).rows,
      defaultId: (await c.query("SELECT value FROM user_preference WHERE user_id = current_actor() AND key = $1", [`view:${list ?? ""}`])).rows[0]?.value ?? null,
    }));
  });

  const check = (external: boolean, b: ViewBody) => {
    if (external && b.shared) throw new AppError(403, "FORBIDDEN");
    assertValid(b.name.trim() ? [] : [{ field: "name", code: "REQUIRED" }]);
  };
  app.post("/api/v1/views", {
    schema: { tags: ["workspace"], summary: "Ansicht speichern", body: { ...body, required: [...body.required, "list"], properties: { ...body.properties, list: LIST } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const b = req.body as ViewBody & { list: string };
    check(p.partnerId !== null, b);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query("INSERT INTO saved_view (tenant_id, list, name, shared, state) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, b.list, b.name.trim(), b.shared, b.state]);
      return (await c.query(`SELECT ${VIEW} WHERE v.id = $1`, [rows[0].id])).rows[0];
    }));
  });
  app.put("/api/v1/views/:id", { schema: { tags: ["workspace"], summary: "Eigene Ansicht ändern; verlangt If-Match", params: idParams, body } }, async (req) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    const b = req.body as ViewBody;
    check(p.partnerId !== null, b);
    return db.asPrincipal(p, async (c) => {
      // FOR UPDATE verlangt das Schreibrecht der Datenbank: fremde geteilte Ansichten fallen hier heraus
      const seen = (await c.query("SELECT user_id = current_actor() AS own FROM saved_view WHERE id = $1", [id])).rows[0];
      if (!seen) throw new AppError(404, "NOT_FOUND");
      if (!seen.own) throw new AppError(403, "FORBIDDEN");
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM saved_view WHERE id = $1 FOR UPDATE", [id])).rows[0]?.version);
      await c.query("UPDATE saved_view SET name = $2, shared = $3, state = $4 WHERE id = $1", [id, b.name.trim(), b.shared, b.state]);
      return (await c.query(`SELECT ${VIEW} WHERE v.id = $1`, [id])).rows[0];
    });
  });
  app.delete("/api/v1/views/:id", {
    schema: { tags: ["workspace"], summary: "Eigene Ansicht löschen, geteilte auch mit dem Recht tenant.write; verlangt If-Match", params: idParams },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    await db.asPrincipal(p, async (c) => {
      const seen = (await c.query("SELECT version, user_id = current_actor() AS own FROM saved_view WHERE id = $1", [id])).rows[0];
      if (!seen) throw new AppError(404, "NOT_FOUND");
      if (!seen.own && !p.permissions.has("tenant.write")) throw new AppError(403, "FORBIDDEN");
      assertVersion(req.headers["if-match"], seen.version);
      // Version in der Bedingung: eine zwischenzeitliche Änderung verhindert das Löschen
      if (!(await c.query("DELETE FROM saved_view WHERE id = $1 AND version = $2", [id, seen.version])).rowCount) throw new AppError(412, "CONFLICT_VERSION");
    });
    return reply.code(204).send();
  });

  // Persönlich und ohne If-Match: niemand außer dem Benutzer selbst schreibt hier, der letzte Stand gilt
  app.get("/api/v1/me/preferences/:key", { schema: { tags: ["workspace"], summary: "Persönliche Einstellung lesen", params: keyParams } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({
      value: (await c.query("SELECT value FROM user_preference WHERE user_id = current_actor() AND key = $1", [(req.params as { key: string }).key])).rows[0]?.value ?? null,
    })));
  app.put("/api/v1/me/preferences/:key", {
    bodyLimit: 20_000,
    schema: { tags: ["workspace"], summary: "Persönliche Einstellung speichern; `period:<Auswertung>` nimmt einen geprüften Zeitraum", params: keyParams, body: { type: "object", additionalProperties: false, required: ["value"], properties: { value: {} } } },
  }, async (req) => {
    const p = requirePrincipal(req), { key } = req.params as { key: string };
    if (key.startsWith("period:")) assertChoice(key.slice(7), (req.body as { value: unknown }).value);
    const value = JSON.stringify((req.body as { value: unknown }).value);
    return db.asPrincipal(p, async (c) => {
      await c.query(
        `INSERT INTO user_preference (tenant_id, key, value) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, user_id, key) DO UPDATE SET value = excluded.value`,
        [p.tenantId, key, value]);
      return { value: JSON.parse(value) };
    });
  });
}

function assertVersion(ifMatch: string | undefined, version: number | undefined) {
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== "*" && ifMatch !== `W/"${version}"`) throw new AppError(412, "CONFLICT_VERSION");
}
