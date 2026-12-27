import type { FastifyInstance } from "fastify";
import { normalizeVatId } from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { SEARCH_TYPES } from "./search.ts";

/** Ansprechpartner und Standorte haben keine eigene Seite, sie stehen am Geschäftspartner */
const SHORTCUT_TYPES = SEARCH_TYPES.filter((t) => t.key !== "contact" && t.key !== "site");
const KEPT = 50;
/** Favoriten nach Art und Bezeichnung, sonst zuletzt Geöffnetes; nur Arten, die das Recht der Person noch zulässt */
async function shortcuts(c: Client, p: Principal, where: "k.favorite" | "true") {
  const types = p.partnerId ? [] : SHORTCUT_TYPES.filter((t) => t.permissions.every((x) => p.permissions.has(x)));
  if (!types.length) return [];
  const sql = types.map((t, i) => `SELECT ${i} AS g, k.object AS type, k.record_id AS id, k.opened_at AS at, d.* FROM user_shortcut k CROSS JOIN LATERAL (${t.sql} WHERE x.id = k.record_id) d ("partnerId", number, title, subtitle, status)
    WHERE k.user_id = current_actor() AND k.object = '${t.key}' AND ${where}`).join("\nUNION ALL\n");
  return (await c.query(`SELECT * FROM (${sql}) r ORDER BY ${where === "true" ? "at DESC" : 'g, lower(title), id'} LIMIT ${where === "true" ? 10 : 100}`)).rows.map(({ g: _g, at: _at, ...r }) => r);
}

/** Arbeitsplatz: Startseite, Favoriten, zuletzt geöffnet, Dublettenhinweis. */
export async function workspacePlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "partner.read" };

  app.get("/api/v1/home", { config: read, schema: { tags: ["workspace"], summary: "Kennzahlen, Favoriten und zuletzt geöffnete Datensätze" } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const counts = (await c.query(
        `SELECT count(*) FILTER (WHERE is_customer)::int AS customers, count(*) FILTER (WHERE is_prospect)::int AS prospects,
                count(*) FILTER (WHERE is_supplier)::int AS suppliers, count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
                count(*) FILTER (WHERE is_customer AND NOT EXISTS (SELECT 1 FROM site s WHERE s.partner_id = b.id AND s.is_billing))::int AS "withoutBillingAddress"
         FROM business_partner b WHERE status <> 'archived'`)).rows[0];
      return { counts, favorites: await shortcuts(c, p, "k.favorite"), recent: await shortcuts(c, p, "true") };
    });
  });

  app.get("/api/v1/partners/duplicates", {
    config: { permission: "partner.write" },
    schema: {
      tags: ["workspace"], summary: "Mögliche Dubletten zu Name, E-Mail oder USt-IdNr.",
      querystring: { type: "object", properties: { name: { type: "string", maxLength: 200 }, email: { type: "string", maxLength: 254 }, vatId: { type: "string", maxLength: 30 } } },
    },
  }, async (req) => {
    const q = req.query as { name?: string; email?: string; vatId?: string };
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT id, number, name FROM business_partner
       WHERE ($1 <> '' AND similarity(lower(name), lower($1)) >= 0.5) OR ($2 <> '' AND lower(email) = lower($2)) OR ($3 <> '' AND vat_id = $3)
       ORDER BY similarity(lower(name), lower($1)) DESC LIMIT 5`,
      [q.name?.trim() ?? "", q.email?.trim() ?? "", normalizeVatId(q.vatId ?? "")]));
    return { value: rows };
  });

  app.put("/api/v1/me/objects/:type/:id", {
    config: read,
    schema: {
      tags: ["workspace"], summary: "Datensatz als geöffnet vermerken und optional als Favorit setzen",
      params: { type: "object", required: ["type", "id"], properties: { type: { type: "string", enum: SHORTCUT_TYPES.map((t) => t.key) }, id: { type: "string", format: "uuid" } } },
      body: { type: "object", additionalProperties: false, properties: { favorite: { type: "boolean" } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), { type, id } = req.params as { type: string; id: string };
    const kind = SHORTCUT_TYPES.find((t) => t.key === type)!;
    if (p.partnerId || !kind.permissions.every((x) => p.permissions.has(x))) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query(`${kind.sql} WHERE x.id = $1`, [id])).rows[0]) throw new AppError(404, "NOT_FOUND");
      const { rows } = await c.query(
        `INSERT INTO user_shortcut (tenant_id, user_id, object, record_id, favorite) VALUES ($1,$2,$3,$4,coalesce($5,false))
         ON CONFLICT (tenant_id, user_id, object, record_id) DO UPDATE SET opened_at = clock_timestamp(), favorite = coalesce($5, user_shortcut.favorite) RETURNING favorite`,
        [p.tenantId, p.userId, type, id, (req.body as { favorite?: boolean }).favorite ?? null]);
      // Der Verlauf bleibt kurz: Älteres ohne Stern verschwindet
      await c.query(`DELETE FROM user_shortcut WHERE user_id = $1 AND NOT favorite AND opened_at <
        (SELECT opened_at FROM user_shortcut WHERE user_id = $1 AND NOT favorite ORDER BY opened_at DESC OFFSET $2 LIMIT 1)`, [p.userId, KEPT - 1]);
      return { favorite: rows[0].favorite };
    });
  });
}
