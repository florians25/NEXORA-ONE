import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { comparePlan, CsvError, decodeCsv, type BaselineItem, type PlanFile, type PlanFileItem, type PlanFileLink, planColumn, readPlan, writePlan } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, errorBody, message, pickLang, validationError, type Lang } from "../../errors.ts";
import { internalPrincipal } from "../contracts/store.ts";
import { idOf, idParams, uuid } from "../rest.ts";
import { addDependency, addItem } from "./plan.ts";
import { CLOSED, loadItems, lockProject, reschedule, saveBaseline, snapshot } from "./store.ts";

// Planstände festhalten und vergleichen, Plan als CSV ausgeben und einlesen.

const MAX_BYTES = 2 * 1024 * 1024, tags = ["projects"];

interface ImportRow { line: number; no: string; kind: string; name: string; status: "new" | "error"; messages: { field: string; column: string; message: string }[] }
interface Report { dryRun: boolean; encoding: string; unknownColumns: string[]; ignoredColumns: string[]; total: number; created: number; errors: number; importedAt: Date | null; rows: ImportRow[] }
class Rollback extends Error { report: Report; constructor(report: Report) { super("rollback"); this.report = report; } }

const STATUS: Record<string, [string, string]> = { open: ["Offen", "Open"], in_progress: ["In Arbeit", "In progress"], blocked: ["Blockiert", "Blocked"], done: ["Erledigt", "Done"], cancelled: ["Entfallen", "Cancelled"] };

export function planFileRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "project.read" }, write = { permission: "project.write" };

  app.get("/api/v1/projects/:id/baselines", { config: read, schema: { tags, summary: "Festgehaltene Planstände, neuester zuerst", params: idParams } }, async (req) => {
    const p = internalPrincipal(req);
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM project WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      return { value: (await c.query(`SELECT id, number, name, planned_end::text AS "plannedEnd", due_date::text AS "dueDate", created_by_name AS "createdBy", created_at AS "createdAt" FROM project_baseline WHERE project_id = $1 ORDER BY number DESC`, [idOf(req)])).rows };
    });
  });

  app.post("/api/v1/projects/:id/baselines", {
    config: write, schema: { tags, summary: "Aktuellen Plan als Planstand festhalten; er ändert sich danach nicht mehr", params: idParams, body: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", maxLength: 100 } } } },
  }, async (req, reply) => {
    const p = internalPrincipal(req), name = (req.body as { name: string }).name.trim();
    if (!name) throw validationError([{ field: "name", code: "REQUIRED" }]);
    const id = await db.asPrincipal(p, async (c) => {
      const j = await lockProject(c, idOf(req));
      if (CLOSED.includes(j.status)) throw new AppError(409, "PROJECT_CLOSED");
      return j.template ? null : saveBaseline(c, p, j, name);
    });
    if (!id) throw new AppError(409, "STATE_INVALID");
    return reply.code(201).send({ id });
  });

  app.get("/api/v1/projects/:id/baselines/:baselineId/comparison", {
    config: read, schema: { tags, summary: "Heutigen Plan einem Planstand gegenüberstellen: verschoben, neu, entfallen; Tage als Kalendertage", params: { type: "object", required: ["id", "baselineId"], properties: { id: uuid, baselineId: uuid } } },
  }, async (req) => {
    const p = internalPrincipal(req), { id, baselineId } = req.params as { id: string; baselineId: string };
    return db.asPrincipal(p, async (c) => {
      const base = (await c.query(`SELECT b.id, b.number, b.name, b.created_at AS "createdAt", b.planned_end::text AS "baseEnd", j.planned_end::text AS "end", j.planned_end - b.planned_end AS days, b.items FROM project_baseline b JOIN project j ON j.id = b.project_id WHERE b.id = $1 AND b.project_id = $2`, [baselineId, id])).rows[0];
      if (!base) throw new AppError(404, "NOT_FOUND");
      const { items, ...head } = base as { items: BaselineItem[] }, rows = comparePlan(items, (await loadItems(c, id)).map((i) => ({ ...snapshot(i), status: i.status })));
      const count = (change: string) => rows.filter((r) => r.change === change && (r.kind === "task" || r.kind === "milestone")).length;
      return { ...head, moved: count("moved"), added: count("added"), removed: count("removed"), items: rows };
    });
  });

  app.get("/api/v1/projects/:id/plan.csv", { config: read, schema: { tags, summary: "Projektplan als CSV mit Gliederung, Dauer, Vorgängern und errechneten Terminen", params: idParams } }, async (req, reply) => {
    const p = internalPrincipal(req), lang = pickLang(req.headers["accept-language"]);
    const file = await db.asPrincipal(p, async (c) => {
      const j = (await c.query("SELECT number FROM project WHERE id = $1", [idOf(req)])).rows[0] as { number: string } | undefined;
      if (!j) throw new AppError(404, "NOT_FOUND");
      const items: PlanFileItem[] = (await c.query(
        `SELECT i.id, i.parent_id AS "parentId", i.kind, i.name, i.description, i.duration_days AS "durationDays", i.effort_minutes AS "effortMinutes", i.not_before::text AS "notBefore", u.display_name AS assignee, i.priority, i.start_date::text AS start, i.end_date::text AS "end", i.status, i.progress
         FROM project_item i LEFT JOIN app_user u ON u.id = i.assignee_id WHERE i.project_id = $1 ORDER BY i.position, i.created_at, i.id`, [idOf(req)])).rows;
      const links: PlanFileLink[] = (await c.query(`SELECT from_id AS "fromId", to_id AS "toId", type, lag_days AS "lagDays" FROM project_dependency WHERE project_id = $1 ORDER BY created_at, id`, [idOf(req)])).rows;
      await audit(c, p.tenantId, p.userId, "export", "project", idOf(req), { rows: items.length });
      return { name: `${j.number}-plan.csv`, csv: writePlan(items, links, lang, (s) => STATUS[s]?.[lang === "en" ? 1 : 0] ?? s) };
    });
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${file.name}"`).send(`\uFEFF${file.csv}`);
  });

  /** Ergänzt den Plan um die Zeilen der Datei. Jede Zeile läuft durch dieselben Prüfungen wie die Eingabe von Hand. */
  async function run(c: Client, p: Principal, projectId: string, lang: Lang, bytes: Buffer, fileName: string, dryRun: boolean): Promise<Report> {
    const j = await lockProject(c, projectId);
    if (CLOSED.includes(j.status)) throw new AppError(409, "PROJECT_CLOSED");
    const { text, encoding } = decodeCsv(bytes), sha256 = createHash("sha256").update(bytes).digest("hex");
    let file: PlanFile;
    try { file = readPlan(text); } catch (e) { throw e instanceof CsvError ? new AppError(422, e.code, { hint: `line ${e.line}` }) : e; }
    const known = (await c.query("SELECT created_at FROM project_plan_import WHERE project_id = $1 AND sha256 = $2 ORDER BY created_at DESC LIMIT 1", [projectId, sha256])).rows[0];
    const people = (await c.query("SELECT u.id, lower(u.display_name) AS name, lower(u.email) AS email FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL AND m.active")).rows as { id: string; name: string; email: string }[];
    const say = (field: string, code: string) => ({ field, column: field && planColumn(field, lang), message: message(code, lang) });
    const rows: ImportRow[] = file.rows.map((r) => ({ line: r.line, no: r.no, kind: r.kind, name: r.name, status: "new", messages: r.issues.map((i) => say(i.field, i.code)) }));
    /** Eine abgelehnte Zeile wird gemeldet und stört die übrigen nicht. */
    const attempt = async <T>(n: number, field: string, action: () => Promise<T>): Promise<T | undefined> => {
      await c.query("SAVEPOINT plan_row");
      try { const done = await action(); await c.query("RELEASE SAVEPOINT plan_row"); return done; } catch (e) {
        await c.query("ROLLBACK TO SAVEPOINT plan_row");
        const code = e instanceof AppError ? e.code : ({ NX181: "PROJECT_CYCLE", NX182: "PROJECT_STRUCTURE", 23505: "DUPLICATE" } as Record<string, string>)[(e as { code?: string }).code ?? ""];
        if (!code) throw e;
        rows[n]!.messages.push(say(field, code));
        return undefined;
      }
    };
    const ids: (string | undefined)[] = [];
    for (const [n, r] of file.rows.entries()) {
      let assigneeId: string | null = null;
      if (r.assignee) {
        const wanted = r.assignee.toLowerCase(), found = people.filter((x) => x.email === wanted || x.name === wanted);
        if (found.length === 1) assigneeId = found[0]!.id; else rows[n]!.messages.push(say("assignee", "ASSIGNEE_UNKNOWN"));
        if (r.kind === "phase" || r.kind === "package") rows[n]!.messages.push(say("assignee", "INVALID_VALUE"));
      }
      if (r.notBefore && (r.kind === "phase" || r.kind === "package")) rows[n]!.messages.push(say("notBefore", "INVALID_VALUE"));
      // Unter einer fehlerhaften Zeile lässt sich nichts anlegen; gemeldet wird die Ursache
      if (rows[n]!.messages.length || (r.parent !== null && !ids[r.parent])) continue;
      ids[n] = await attempt(n, "level", () => addItem(c, p, projectId, {
        kind: r.kind, name: r.name, description: r.description, parentId: r.parent === null ? null : ids[r.parent]!, assigneeId, ...(r.durationDays ? { durationDays: r.durationDays } : {}), ...(r.effortMinutes === undefined ? {} : { effortMinutes: r.effortMinutes }),
        ...(r.notBefore ? { notBefore: r.notBefore } : {}), ...(r.priority ? { priority: r.priority } : {}),
      }));
    }
    for (const [n, r] of file.rows.entries()) for (const link of r.predecessors) {
      const from = ids[link.row], to = ids[n];
      if (from && to) await attempt(n, "predecessors", () => addDependency(c, p, projectId, { fromId: from, toId: to, type: link.type, lagDays: link.lagDays }));
    }
    for (const r of rows) if (r.messages.length) r.status = "error";
    const errors = rows.filter((r) => r.status === "error").length;
    const report: Report = { dryRun, encoding, unknownColumns: file.unknown, ignoredColumns: file.ignored, total: rows.length, created: rows.length - errors, errors, importedAt: known?.created_at ?? null, rows };
    if (!errors) {
      await reschedule(c, p, projectId);
      await c.query("INSERT INTO project_plan_import (tenant_id, project_id, file_name, sha256, rows) VALUES ($1, $2, $3, $4, $5)", [p.tenantId, projectId, fileName, sha256, rows.length]);
    }
    if (dryRun || errors) throw new Rollback(report);
    return report;
  }

  // Eigener Bereich, weil der Parser für text/csv nur für diese Route gilt
  app.register(async (csv) => {
    csv.addContentTypeParser("text/csv", { parseAs: "buffer", bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));
    csv.post("/api/v1/projects/:id/plan-import", {
      bodyLimit: MAX_BYTES, config: write,
      schema: {
        tags, summary: "Vorgänge aus CSV (text/csv) an den Plan anhängen; standardmäßig nur Probelauf. Bei einem Fehler wird nichts übernommen.", params: idParams,
        querystring: { type: "object", additionalProperties: false, properties: { dryRun: { type: "string", enum: ["true", "false"] }, fileName: { type: "string", maxLength: 200 } } },
      },
    }, async (req, reply) => {
      const p = internalPrincipal(req), q = req.query as { dryRun?: string; fileName?: string }, lang = pickLang(req.headers["accept-language"]);
      if (!Buffer.isBuffer(req.body)) throw new AppError(415, "BAD_REQUEST", { hint: "text/csv" });
      try { return await db.asPrincipal(p, (c) => run(c, p, idOf(req), lang, req.body as Buffer, q.fileName?.trim() || "plan.csv", q.dryRun !== "false")); } catch (e) {
        if (!(e instanceof Rollback)) throw e;
        if (e.report.dryRun) return e.report;
        return reply.code(422).send({ ...errorBody(new AppError(422, "IMPORT_HAS_ERRORS"), lang), report: { ...e.report, created: 0 } });
      }
    });
  });
}
