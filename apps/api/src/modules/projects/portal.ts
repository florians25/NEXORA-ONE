import type { FastifyInstance } from "fastify";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, type Job } from "../communication/jobs.ts";
import { assertVersion, idOf, idParams, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import { lockProject, recordAcceptance, type AcceptanceInput } from "./store.ts";

// Kundensicht auf Projekte. Die Tabellen sind für Kunden gesperrt; hinaus geht nur, was am Projekt und je Eintrag ausdrücklich freigegeben ist.
const str = { type: "string" } as const, nullableText = { type: ["string", "null"] } as const;
const summary = {
  id: str, number: str, title: str, status: { type: "string", enum: ["active", "on_hold", "completed"] }, start: str, due: nullableText, progress: { type: "integer" }, lead: str, note: { type: "string", description: "freigegebener Text der Projektleitung" },
  openAcceptances: { type: "integer", description: "erreichte Meilensteine, deren Abnahme aussteht" },
} as const;
const acceptance = { type: ["object", "null"], properties: { result: str, name: str, note: str, at: str } } as const;
const detail = {
  type: "object", properties: {
    ...summary, etag: { type: "string", description: "Stand für die Gesamtabnahme" }, mayAccept: { type: "boolean" }, finalAcceptance: { type: "boolean", description: "Gesamtabnahme ist jetzt möglich" }, acceptance,
    phases: { type: "array", items: { type: "object", properties: { id: str, name: str, progress: { type: "integer" }, start: nullableText, end: nullableText, status: str } } },
    milestones: { type: "array", items: { type: "object", properties: { id: str, etag: str, name: str, description: str, date: nullableText, reached: { type: "boolean" }, acceptanceRequired: { type: "boolean" }, acceptable: { type: "boolean" }, acceptance } } },
    reports: { type: "array", items: { type: "object", properties: { id: str, number: { type: "integer" }, health: str, createdAt: str } } },
  },
} as const;

const LAST = (item: string) => `(SELECT json_build_object('result', a.result, 'name', a.name, 'note', a.note, 'at', a.created_at) FROM project_acceptance a WHERE a.project_id = j.id AND a.item_id IS NOT DISTINCT FROM ${item} ORDER BY a.seq DESC LIMIT 1)`;
const WAITING = `i.kind = 'milestone' AND i.portal_visible AND i.status = 'done' AND i.acceptance_required AND coalesce((SELECT a.result FROM project_acceptance a WHERE a.item_id = i.id ORDER BY a.seq DESC LIMIT 1), 'rejected') = 'rejected'`;
const HEAD = `SELECT j.id, j.version, j.number, j.title, j.status, j.start_date::text AS start, j.due_date::text AS due, j.progress, j.portal_note AS note, j.acceptance_required, coalesce((SELECT display_name FROM app_user WHERE id = j.lead_id), '') AS lead,
  (SELECT count(*)::int FROM project_item i WHERE i.project_id = j.id AND ${WAITING}) AS "openAcceptances" FROM project j
  WHERE j.partner_id = $1 AND j.portal_visible AND NOT j.template AND j.status IN ('active', 'on_hold', 'completed')`;

function requireCustomer(p: Principal): string {
  if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
  return p.partnerId;
}
const own = async (c: Client, partnerId: string, id: string) => {
  const row = (await c.query(`${HEAD} AND j.id = $2`, [partnerId, id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  return row;
};

export function portalProjectRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "project.read" };
  app.get("/api/v1/portal/projects", { config: read, schema: { tags: ["portal"], summary: "Eigene, freigegebene Projekte", querystring: pageQuery, response: { 200: { type: "object", properties: { value: { type: "array", items: { type: "object", properties: summary } }, more: { type: "boolean" } } } } } }, async (req) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => paged((await c.query(`${HEAD} ORDER BY j.status = 'completed', j.start_date DESC, j.id ${pageSql(req)}`, [partnerId])).rows)));
  });

  app.get("/api/v1/portal/projects/:id", { config: read, schema: { tags: ["portal"], summary: "Projektstand mit freigegebenen Phasen, Meilensteinen und Berichten", params: idParams, response: { 200: detail } } }, async (req) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const { version, acceptance_required: needed, ...head } = await own(c, partnerId, idOf(req));
      const mayAccept = p.permissions.has("project.accept") && head.status !== "completed";
      const items = (await c.query(
        `SELECT i.id, i.version, i.kind, i.name, i.description, i.progress, i.status, i.start_date::text AS start, i.end_date::text AS "end", i.acceptance_required, ${LAST("i.id")} AS acceptance, ${WAITING} AS waiting
         FROM project_item i JOIN project j ON j.id = i.project_id WHERE i.project_id = $1 AND i.portal_visible AND i.status <> 'cancelled' ORDER BY i.end_date NULLS LAST, i.position`, [head.id])).rows;
      const total = (await c.query(`SELECT ${LAST("NULL")} AS acceptance, NOT EXISTS (SELECT 1 FROM project_item i WHERE i.project_id = j.id AND i.kind = 'milestone' AND i.status NOT IN ('done', 'cancelled')) AS reached FROM project j WHERE j.id = $1`, [head.id])).rows[0];
      return {
        ...head, etag: `W/"${version}"`, mayAccept, acceptance: total.acceptance, finalAcceptance: mayAccept && needed && head.progress === 100 && total.reached && (!total.acceptance || total.acceptance.result === "rejected"),
        phases: items.filter((i) => i.kind === "phase").map((i) => ({ id: i.id, name: i.name, progress: i.progress, start: i.start, end: i.end, status: i.status })),
        milestones: items.filter((i) => i.kind === "milestone").map((i) => ({
          id: i.id, etag: `W/"${i.version}"`, name: i.name, description: i.description, date: i.end, reached: i.status === "done", acceptanceRequired: i.acceptance_required, acceptable: mayAccept && i.waiting, acceptance: i.acceptance,
        })),
        reports: (await c.query(`SELECT id, number, health, created_at AS "createdAt" FROM project_report WHERE project_id = $1 AND portal_visible ORDER BY number DESC`, [head.id])).rows,
      };
    }));
  });

  app.post("/api/v1/portal/projects/:id/acceptances", {
    config: { permission: "project.accept" },
    schema: {
      tags: ["portal"], summary: "Meilenstein oder ganzes Projekt abnehmen oder ablehnen",
      description: "If-Match trägt den Stand (etag) des angesehenen Meilensteins oder, ohne itemId, des Projekts. Die Abnahme wird mit Name und Zeitpunkt unveränderlich festgehalten; sie ist keine qualifizierte elektronische Signatur.", params: idParams,
      body: {
        type: "object", additionalProperties: false, required: ["result", "name"],
        properties: { itemId: { ...uuid, type: ["string", "null"] }, result: { type: "string", enum: ["accepted", "accepted_with_defects", "rejected"] }, name: { type: "string", maxLength: 200 }, note: { type: "string", maxLength: 5000 } },
      },
      response: { 201: { type: "object", properties: { id: str } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p), body = req.body as Omit<AcceptanceInput, "channel">;
    const id = await db.asPrincipal(p, (c) => elevated(c, p, async () => {
      await own(c, partnerId, idOf(req));
      const project = await lockProject(c, idOf(req));
      if (body.itemId) {
        const item = (await c.query("SELECT version, acceptance_required FROM project_item WHERE id = $1 AND project_id = $2 AND kind = 'milestone' AND portal_visible", [body.itemId, project.id])).rows[0];
        if (!item) throw new AppError(404, "NOT_FOUND");
        assertVersion(req.headers["if-match"], item.version);
        if (!item.acceptance_required) throw new AppError(409, "STATE_INVALID");
      } else {
        assertVersion(req.headers["if-match"], project.version);
        if (!project.acceptance_required || project.progress < 100) throw new AppError(409, "STATE_INVALID");
      }
      const created = await recordAcceptance(c, p, project, { ...body, channel: "portal" });
      await enqueue(c, p.tenantId, "project.acceptance", `project.acceptance:${created}`, created);
      return created;
    }));
    return reply.code(201).send({ id });
  });

  app.get("/api/v1/portal/project-reports/:id/pdf", { config: read, schema: { tags: ["portal"], summary: "Freigegebener Statusbericht", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req), partnerId = requireCustomer(p);
    const file = await db.asPrincipal(p, (c) => elevated(c, p, async () => (await c.query(
      "SELECT r.file, j.number || '-S' || r.number AS name FROM project_report r JOIN project j ON j.id = r.project_id WHERE r.id = $1 AND r.portal_visible AND j.portal_visible AND j.partner_id = $2 AND j.status IN ('active', 'on_hold', 'completed')", [idOf(req), partnerId])).rows[0]));
    if (!file) throw new AppError(404, "NOT_FOUND");
    return reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${file.name}.pdf"`).header("x-content-type-options", "nosniff").send(file.file);
  });
}

/** Der Kunde hat im Portal entschieden: Hinweis an die Projektleitung, sofern nicht abgeschaltet. */
export async function onProjectAcceptance(c: Client, job: Job) {
  await c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, data)
     SELECT j.tenant_id, j.lead_id, 'project_acceptance', 'project-acceptance:' || a.id, jsonb_build_object('number', j.number, 'title', a.subject, 'partner', b.name, 'result', a.result, 'route', 'projects/' || j.id)
     FROM project_acceptance a JOIN project j ON j.id = a.project_id JOIN business_partner b ON b.id = j.partner_id JOIN membership m ON m.user_id = j.lead_id AND m.active
     WHERE a.id = $1 AND NOT EXISTS (SELECT 1 FROM notification_preference n WHERE n.user_id = j.lead_id AND n.event = 'project_acceptance' AND NOT n.in_app) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`, [job.ref_id]);
}
