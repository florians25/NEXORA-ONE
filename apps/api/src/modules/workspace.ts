import type { FastifyInstance } from "fastify";
import { normalizeVatId } from "@nexora/domain";
import type { Database } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";

/** Arbeitsplatz: Startseite, Favoriten, zuletzt geöffnet, Dublettenhinweis. */
export async function workspacePlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "partner.read" };

  app.get("/api/v1/home", { config: read, schema: { tags: ["workspace"], summary: "Kennzahlen, Favoriten und zuletzt geöffnete Partner" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => {
      const counts = (await c.query(
        `SELECT count(*) FILTER (WHERE is_customer)::int AS customers, count(*) FILTER (WHERE is_prospect)::int AS prospects,
                count(*) FILTER (WHERE is_supplier)::int AS suppliers, count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
                count(*) FILTER (WHERE is_customer AND NOT EXISTS (SELECT 1 FROM site s WHERE s.partner_id = b.id AND s.is_billing))::int AS "withoutBillingAddress"
         FROM business_partner b WHERE status <> 'archived'`)).rows[0];
      const objects = async (where: string) => (await c.query(
        `SELECT b.id, b.name, b.number FROM user_object o JOIN business_partner b ON b.id = o.partner_id
         WHERE o.user_id = current_actor() AND ${where} LIMIT 10`)).rows;
      return { counts, favorites: await objects("o.favorite ORDER BY lower(b.name)"), recent: await objects("true ORDER BY o.opened_at DESC") };
    }));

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

  app.put("/api/v1/me/objects/:id", {
    config: read,
    schema: {
      tags: ["workspace"], summary: "Partner als geöffnet vermerken und optional als Favorit setzen",
      params: { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } },
      body: { type: "object", additionalProperties: false, properties: { favorite: { type: "boolean" } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO user_object (tenant_id, user_id, partner_id, favorite) VALUES ($1,$2,$3,coalesce($4,false))
         ON CONFLICT (tenant_id, user_id, partner_id) DO UPDATE SET opened_at = now(), favorite = coalesce($4, user_object.favorite) RETURNING favorite`,
        [p.tenantId, p.userId, (req.params as { id: string }).id, (req.body as { favorite?: boolean }).favorite ?? null]);
      return { favorite: rows[0].favorite };
    });
  });
}
