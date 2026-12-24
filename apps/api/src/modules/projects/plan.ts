import type { FastifyInstance } from "fastify";
import { DEPENDENCY_TYPES, localDay, PROJECT_ITEM_KINDS, PROJECT_ITEM_STATUSES, type Issue, type ProjectItemStatus } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { internalPrincipal } from "../contracts/store.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { loadTenant } from "../scheduling.ts";
import { CLOSED, lockItem, lockProject, reschedule, type ItemRow } from "./store.ts";

// Strukturplan und Abhängigkeiten. Jede Änderung rechnet den Terminplan in derselben Transaktion neu.

const optionalId = { ...uuid, type: ["string", "null"] } as const, optionalDay = { ...day, type: ["string", "null"] } as const;
const fields = {
  parentId: optionalId, name: { type: "string", maxLength: 200 }, description: { type: "string", maxLength: 10_000 }, position: { type: "integer", minimum: 1, maximum: 100_000 },
  assigneeId: optionalId, effortMinutes: { type: "integer", minimum: 0, maximum: 6_000_000 }, durationDays: { type: "integer", minimum: 0, maximum: 2000, description: "Arbeitstage; Meilensteine haben keine" }, notBefore: optionalDay,
  priority: { type: "integer", minimum: 1, maximum: 4 }, acceptanceRequired: { type: "boolean" }, portalVisible: { type: "boolean", description: "im Kundenportal zeigen; nur Phasen und Meilensteine" },
} as const;
interface ItemInput {
  kind?: ItemRow["kind"]; parentId?: string | null; name?: string; description?: string; position?: number; assigneeId?: string | null; effortMinutes?: number; durationDays?: number; notBefore?: string | null; priority?: number;
  acceptanceRequired?: boolean; portalVisible?: boolean;
}
function check(kind: ItemRow["kind"], x: ItemInput): Issue[] {
  const summary = kind === "phase" || kind === "package", issues: Issue[] = [];
  if (x.name !== undefined && !x.name.trim()) issues.push({ field: "name", code: "REQUIRED" });
  if (summary && x.assigneeId) issues.push({ field: "assigneeId", code: "INVALID_VALUE" });
  if ((summary || kind === "milestone") && x.effortMinutes) issues.push({ field: "effortMinutes", code: "INVALID_VALUE" });
  if (kind === "task" && x.durationDays === 0) issues.push({ field: "durationDays", code: "INVALID_VALUE" });
  if (kind === "milestone" && x.durationDays) issues.push({ field: "durationDays", code: "INVALID_VALUE" });
  if (summary && x.notBefore) issues.push({ field: "notBefore", code: "INVALID_VALUE" });
  if (kind !== "milestone" && x.acceptanceRequired) issues.push({ field: "acceptanceRequired", code: "INVALID_VALUE" });
  if (kind !== "milestone" && kind !== "phase" && x.portalVisible) issues.push({ field: "portalVisible", code: "INVALID_VALUE" });
  return issues;
}
async function open(c: Client, projectId: string) {
  const project = await lockProject(c, projectId);
  if (CLOSED.includes(project.status)) throw new AppError(409, "PROJECT_CLOSED");
  return project;
}

/** Legt einen Vorgang an, ohne neu zu terminieren. */
export async function addItem(c: Client, p: Principal, projectId: string, x: ItemInput & { kind: ItemRow["kind"]; name: string }): Promise<string> {
  assertValid(check(x.kind, x));
  const task = x.kind === "task";
  const { rows } = await c.query(
    `INSERT INTO project_item (tenant_id, project_id, parent_id, kind, position, name, description, assignee_id, effort_minutes, duration_days, not_before, priority, acceptance_required, portal_visible)
     VALUES ($1,$2,$3,$4,coalesce($5, (SELECT coalesce(max(position), 0) + 1 FROM project_item WHERE project_id = $2 AND parent_id IS NOT DISTINCT FROM $3::uuid)),$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [p.tenantId, projectId, x.parentId ?? null, x.kind, x.position ?? null, x.name.trim(), x.description?.trim() ?? "", x.assigneeId ?? null, x.effortMinutes ?? 0, task ? x.durationDays ?? 1 : x.kind === "milestone" ? 0 : 1, x.notBefore ?? null, x.priority ?? 3,
      x.acceptanceRequired ?? false, x.portalVisible ?? false]);
  return rows[0].id;
}
export const addDependency = async (c: Client, p: Principal, projectId: string, x: { fromId: string; toId: string; type?: string; lagDays?: number }): Promise<string> =>
  (await c.query("INSERT INTO project_dependency (tenant_id, project_id, from_id, to_id, type, lag_days) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, projectId, x.fromId, x.toId, x.type ?? "FS", x.lagDays ?? 0])).rows[0].id;

/** Meldet Fortschritt. Beim Abschluss werden die tatsächlichen Tage festgehalten. */
export async function setItemStatus(c: Client, p: Principal, item: ItemRow, x: { status?: ProjectItemStatus; progress?: number; note?: string }) {
  if (item.kind === "phase" || item.kind === "package") throw new AppError(409, "PROJECT_STRUCTURE"); // ergibt sich aus den Teilen
  let status = x.status ?? (x.progress === 100 ? "done" : x.progress && item.status === "open" ? "in_progress" : item.status);
  if (item.kind === "milestone" && !["open", "done", "cancelled"].includes(status)) throw new AppError(409, "TRANSITION_INVALID");
  if (item.kind === "milestone" && x.progress !== undefined && x.progress !== 0 && x.progress !== 100) status = item.status;
  if (status === "blocked" && !(x.note ?? item.status_note).trim()) assertValid([{ field: "note", code: "REQUIRED" }]);
  if (item.status === "done" && status !== "done" && (await c.query("SELECT 1 FROM project_billing WHERE item_id = $1 AND status = 'billed'", [item.id])).rowCount) throw new AppError(409, "PROJECT_BILLED");
  const today = localDay(Date.now(), (await loadTenant(c, p)).time_zone), done = status === "done";
  const progress = done ? 100 : item.kind === "milestone" ? 0 : x.progress ?? (item.status === "done" ? 90 : item.progress);
  const finished = done && item.status !== "done";
  const start = finished ? (item.kind === "milestone" || !item.start_date || item.start_date > today ? today : item.start_date) : item.start_date;
  await c.query("UPDATE project_item SET status = $2, progress = $3, status_note = $4, done_at = $5, start_date = $6, end_date = $7 WHERE id = $1",
    [item.id, status, Math.min(progress, done ? 100 : 99), (x.note ?? (status === item.status ? item.status_note : "")).trim(), done ? item.done_at ?? new Date() : null, start, finished ? today : item.end_date]);
}

export function planRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const write = { permission: "project.write" }, tags = ["projects"];

  app.post("/api/v1/projects/:id/items", {
    config: write, schema: { tags, summary: "Phase, Arbeitspaket, Aufgabe oder Meilenstein anlegen", params: idParams, body: { type: "object", additionalProperties: false, required: ["kind", "name"], properties: { kind: { type: "string", enum: PROJECT_ITEM_KINDS }, ...fields } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as ItemInput & { kind: ItemRow["kind"]; name: string };
    const id = await db.asPrincipal(p, async (c) => {
      await open(c, idOf(req));
      const created = await addItem(c, p, idOf(req), x);
      await reschedule(c, p, idOf(req));
      return created;
    });
    return reply.code(201).send({ id });
  });

  app.patch("/api/v1/project-items/:id", { config: write, schema: { tags, summary: "Vorgang ändern oder verschieben; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: fields } } }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as ItemInput;
    await db.asPrincipal(p, async (c) => {
      const { project, item } = await lockItem(c, idOf(req), req.headers["if-match"]);
      if (CLOSED.includes(project.status)) throw new AppError(409, "PROJECT_CLOSED");
      assertValid(check(item.kind, x));
      const next = {
        parent_id: x.parentId, name: x.name?.trim(), description: x.description?.trim(), position: x.position, assignee_id: x.assigneeId, effort_minutes: x.effortMinutes, duration_days: item.kind === "task" ? x.durationDays : undefined, not_before: x.notBefore,
        priority: x.priority, acceptance_required: x.acceptanceRequired, portal_visible: x.portalVisible,
      };
      const set = Object.entries(next).filter(([, v]) => v !== undefined);
      if (set.length) await c.query(`UPDATE project_item SET ${set.map(([k], i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [item.id, ...set.map(([, v]) => v)]);
      await reschedule(c, p, project.id);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/project-items/:id/status", {
    config: { permission: "project.read" }, // zuständige Personen melden ohne project.write
    schema: {
      tags, summary: "Stand und Fortschritt melden; verlangt If-Match. Ohne project.write nur für eigene Aufgaben.", params: idParams,
      body: { type: "object", additionalProperties: false, minProperties: 1, properties: { status: { type: "string", enum: PROJECT_ITEM_STATUSES }, progress: { type: "integer", minimum: 0, maximum: 100 }, note: { type: "string", maxLength: 2000, description: "Pflicht bei blockiert" } } },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req), x = req.body as { status?: ProjectItemStatus; progress?: number; note?: string };
    await db.asPrincipal(p, async (c) => {
      const { project, item } = await lockItem(c, idOf(req));
      if (!p.permissions.has("project.write") && item.assignee_id !== p.userId) throw new AppError(403, "FORBIDDEN");
      assertVersion(req.headers["if-match"], item.version);
      if (project.template) throw new AppError(409, "STATE_INVALID");
      if (CLOSED.includes(project.status)) throw new AppError(409, "PROJECT_CLOSED");
      await setItemStatus(c, p, item, x);
      await reschedule(c, p, project.id);
    });
    return reply.code(204).send();
  });

  app.delete("/api/v1/project-items/:id", { config: write, schema: { tags, summary: "Vorgang ohne Zeiten, Raten und Unterpunkte löschen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const { project, item } = await lockItem(c, idOf(req), req.headers["if-match"]);
      if (CLOSED.includes(project.status)) throw new AppError(409, "PROJECT_CLOSED");
      await c.query("DELETE FROM project_item WHERE id = $1", [item.id]).catch((e: { code?: string }) => { throw e.code === "23503" ? new AppError(409, "IN_USE") : e; });
      await reschedule(c, p, project.id);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/projects/:id/dependencies", {
    config: write,
    schema: {
      tags, summary: "Abhängigkeit anlegen: Ende-Anfang (FS), Anfang-Anfang (SS), Ende-Ende (FF), Anfang-Ende (SF); Kreise lehnt die Datenbank ab", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["fromId", "toId"], properties: { fromId: uuid, toId: uuid, type: { type: "string", enum: DEPENDENCY_TYPES }, lagDays: { type: "integer", minimum: -365, maximum: 365 } } },
    },
  }, async (req, reply) => {
    const p = internalPrincipal(req);
    const id = await db.asPrincipal(p, async (c) => {
      await open(c, idOf(req));
      const x = req.body as { fromId: string; toId: string; type?: string; lagDays?: number };
      if (x.fromId === x.toId) throw new AppError(409, "PROJECT_CYCLE");
      const created = await addDependency(c, p, idOf(req), x);
      await reschedule(c, p, idOf(req));
      return created;
    });
    return reply.code(201).send({ id });
  });

  app.delete("/api/v1/project-dependencies/:id", { config: write, schema: { tags, summary: "Abhängigkeit lösen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT project_id, version FROM project_dependency WHERE id = $1", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      await open(c, row.project_id);
      assertVersion(req.headers["if-match"], row.version);
      await c.query("DELETE FROM project_dependency WHERE id = $1", [idOf(req)]);
      await reschedule(c, p, row.project_id);
    });
    return reply.code(204).send();
  });
}
