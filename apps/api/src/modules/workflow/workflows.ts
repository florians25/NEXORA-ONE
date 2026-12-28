import type { FastifyInstance } from "fastify";
import { asIssues, walk, WF_ACTIONS, WF_CATALOG, WF_OBJECTS, WF_OPERATORS, WF_STEP_KINDS, WF_TEMPLATES, permissionFor, type WfDefinition, type WfIssue, type WfObject } from "@nexora/domain";
import type { Config } from "../../config.ts";
import { encrypt, newToken } from "../../crypto.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, message, pickLang, validationError, type Lang } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { OutboundError, parseOutboundUrl } from "../../outbound.ts";
import { requirePrincipal } from "../auth.ts";
import { loadPeriod } from "../period.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { checkDefinition, simulate } from "./check.ts";
import { cancelRun, endpointContext, matches, nextRunAt, retryRun, sendWebhook, startRun } from "./engine.ts";
import { clock, fieldsOf, loadRecord, permissionsOf } from "./records.ts";

const tags = ["workflow"], short = (n: number) => ({ type: "string", maxLength: n }) as const;
const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
// Aufbau und Werte prüft die Fachregel; hier nur Grenzen gegen Überlast
const definitionSchema = { type: "object", additionalProperties: false, required: ["object", "trigger", "condition", "steps"], properties: { object: { type: "string", enum: WF_OBJECTS }, trigger: { type: "object", required: ["kind"], properties: { kind: { type: "string" } } }, condition: { type: ["object", "null"] }, steps: { type: "array", maxItems: 60, items: { type: "object" } } } } as const;
const lang2 = (lang: Lang): 0 | 1 => (lang === "en" ? 1 : 0);

/** Verwirft Unbekanntes aus dem Arbeitsstand, damit nur geprüfte Formen gespeichert werden. */
function clean(d: WfDefinition): WfDefinition {
  const depth = (v: unknown, n: number): boolean => n > 30 ? false : v && typeof v === "object" ? Object.values(v).every((x) => depth(x, n + 1)) : true;
  if (JSON.stringify(d).length > 100_000 || !depth(d, 0)) throw validationError([{ field: "definition", code: "WF_TOO_MANY" }]);
  const steps = (list: unknown): WfDefinition["steps"] => (Array.isArray(list) ? list : []).filter((s) => s && typeof s === "object").map((s) => ({
    id: String(s.id ?? ""), kind: s.kind, name: String(s.name ?? "").trim(), config: s.config && typeof s.config === "object" && !Array.isArray(s.config) ? s.config : {},
    ...(s.kind === "branch" ? { when: s.when ?? null } : {}), ...(s.kind === "branch" || s.kind === "approval" ? { then: steps(s.then), else: steps(s.else) } : {}),
  }));
  return { object: d.object, trigger: d.trigger, condition: d.condition ?? null, steps: steps(d.steps) };
}
const withText = (issues: WfIssue[], lang: Lang) => issues.map((i) => ({ ...i, message: message(i.code, lang) }));
const readable = (p: Principal) => WF_OBJECTS.filter((o) => p.permissions.has(WF_CATALOG[o].read));
const LIST = `SELECT w.id, w.version, w.name, w.description, w.active, w.archived, w.current_version AS "currentVersion", w.draft ->> 'object' AS object, w.draft -> 'trigger' AS trigger, w.next_run_at AS "nextRunAt", w.created_by_name AS "createdByName", w.updated_at AS "updatedAt",
    v.published_by_name AS "publishedByName", v.created_at AS "publishedAt", v.definition IS NOT NULL AND v.definition <> w.draft AS changed,
    v.published_by IS NULL OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = v.published_by AND m.active) AS "publisherActive",
    (SELECT count(*)::int FROM workflow_run r WHERE r.workflow_id = w.id AND (r.created_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $2::date AND $3::date AND r.status <> 'skipped') AS runs,
    (SELECT count(*)::int FROM workflow_run r WHERE r.workflow_id = w.id AND r.status = 'failed') AS failed,
    (SELECT count(*)::int FROM workflow_run r WHERE r.workflow_id = w.id AND r.status IN ('running', 'waiting')) AS open, (SELECT max(r.created_at) FROM workflow_run r WHERE r.workflow_id = w.id) AS "lastRunAt"
  FROM workflow w LEFT JOIN workflow_version v ON v.workflow_id = w.id AND v.number = w.current_version`;
const RUNS = `SELECT r.id, r.version, r.workflow_id AS "workflowId", w.name AS "workflowName", v.number AS "workflowVersion", r.object, r.record_id AS "recordId", r.number, r.title, r.cause, r.started_by_name AS "startedByName", r.parent_id AS "parentId", r.depth, r.status, r.step_id AS "stepId",
    r.wait_kind AS "waitKind", r.due_at AS "dueAt", r.error, r.finished_at AS "finishedAt", r.created_at AS "createdAt" FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id JOIN workflow_version v ON v.id = r.version_id`;

async function lock(c: Client, id: string, ifMatch: string | undefined) {
  const row = (await c.query("SELECT * FROM workflow WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, row.version);
  return row;
}

export function workflowRoutes(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const read = { permission: "workflow.read" }, write = { permission: "workflow.write" }, service = new ODataService(model, db);
  const etag = (id: string, c: Client) => c.query("SELECT version FROM workflow WHERE id = $1", [id]).then((r) => ({ id, version: r.rows[0].version }));

  app.get("/api/v1/workflows/catalog", { config: read, schema: { tags, summary: "Feste Kataloge: Datensatzarten, Felder, Ereignisse, Aktionen, Vorlagen und Auswahllisten" } }, async (req) => {
    const p = requirePrincipal(req), l = lang2(pickLang(req.headers["accept-language"]));
    return db.asPrincipal(p, async (c) => {
      const list = async (sql: string) => (await c.query(sql)).rows;
      const objects = [];
      for (const key of readable(p)) {
        const def = WF_CATALOG[key], { all } = await fieldsOf(c, key);
        objects.push({
          key, label: def.label[l], route: def.route, events: def.events.map((e) => ({ key: e.key, label: e.label[l] })), actions: WF_STEP_KINDS.filter((k) => !(k in WF_ACTIONS) || WF_ACTIONS[k as keyof typeof WF_ACTIONS].objects.includes(key))
            .map((kind) => { const need = permissionFor(kind, key); return { kind, allowed: !need || p.permissions.has(need) }; }),
          fields: all.filter((f) => !f.permission || p.permissions.has(f.permission)).map((f) => ({ key: f.key, label: f.label[l], type: f.type, internal: Boolean(f.internal), ref: f.ref ?? null, options: (f.options ?? []).map((o) => ({ key: o[0], text: o[l + 1] })) })),
        });
      }
      return {
        objects, operators: WF_OPERATORS, templates: WF_TEMPLATES.filter((t) => readable(p).includes(t.definition(0).object)).map((t) => ({ key: t.key, name: t.name[l], description: t.description[l], object: t.definition(0).object })),
        lists: {
          user: await list("SELECT id AS key, display_name AS text FROM agent WHERE active ORDER BY display_name"),
          role: await list("SELECT id AS key, key AS text FROM role WHERE NOT external ORDER BY key"),
          queue: await list("SELECT id AS key, name AS text FROM ticket_queue WHERE active ORDER BY name"), category: await list("SELECT id AS key, name AS text FROM ticket_category WHERE active ORDER BY name"),
          tag: await list("SELECT id AS key, name AS text FROM ticket_tag WHERE active ORDER BY name"), endpoint: await list("SELECT id AS key, name AS text FROM workflow_endpoint WHERE active ORDER BY name"),
          policy: await list("SELECT id AS key, name AS text FROM approval_policy WHERE active AND binding = 'workflow' ORDER BY name"),
        },
      };
    });
  });

  app.get("/api/v1/workflows", { config: read, schema: { tags, summary: "Abläufe mit Kennzahlen; die Zahl der Läufe gilt für den gewählten Zeitraum (`period:workflows`)" } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const period = await loadPeriod(c, "workflows");
      return { period, value: (await c.query(`${LIST} WHERE w.draft ->> 'object' = ANY($1) ORDER BY w.archived, lower(w.name)`, [readable(p), period.from, period.to])).rows };
    });
  });
  app.post("/api/v1/workflows", { config: write, schema: { tags, summary: "Ablauf anlegen, leer oder aus einer Vorlage", body: body({ name: { ...short(100), minLength: 1 }, description: short(1000), template: short(40), definition: definitionSchema }, ["name"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { name: string; description?: string; template?: string; definition?: WfDefinition }, l = lang2(pickLang(req.headers["accept-language"]));
    const template = b.template ? WF_TEMPLATES.find((t) => t.key === b.template) : null;
    if (b.template && !template) throw validationError([{ field: "template", code: "INVALID_VALUE" }]);
    if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    const draft = b.definition ? clean(b.definition) : template?.definition(l) ?? { object: "ticket", trigger: { kind: "event", event: "ticket.created" }, condition: null, steps: [] };
    if (!readable(p).includes(draft.object)) throw new AppError(403, "FORBIDDEN");
    const row = await db.asPrincipal(p, async (c) => (await c.query("INSERT INTO workflow (tenant_id, name, description, draft) VALUES ($1,$2,$3,$4) RETURNING id, version", [p.tenantId, b.name.trim(), b.description?.trim() ?? template?.description[l] ?? "", JSON.stringify(draft)])).rows[0]);
    return reply.code(201).send(row);
  });
  app.get("/api/v1/workflows/:id", { config: read, schema: { tags, summary: "Ablauf mit Arbeitsstand, Prüfung und Fassungen", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), lang = pickLang(req.headers["accept-language"]);
    return db.asPrincipal(p, async (c) => {
      const period = await loadPeriod(c, "workflows"), w = (await c.query(`${LIST} WHERE w.id = $1`, [idOf(req), period.from, period.to])).rows[0];
      if (!w || !readable(p).includes(w.object)) throw new AppError(404, "NOT_FOUND");
      const { draft } = (await c.query("SELECT draft FROM workflow WHERE id = $1", [w.id])).rows[0];
      return {
        ...w, period, definition: draft, issues: withText(await checkDefinition(c, p, config, draft), lang),
        versions: (await c.query(`SELECT number, note, published_by_name AS "publishedByName", created_at AS "createdAt", definition FROM workflow_version WHERE workflow_id = $1 ORDER BY number DESC`, [w.id])).rows,
      };
    });
  });
  app.put("/api/v1/workflows/:id", { config: write, schema: { tags, summary: "Arbeitsstand speichern; die veröffentlichte Fassung bleibt unverändert. Verlangt If-Match", params: idParams, body: body({ name: { ...short(100), minLength: 1 }, description: short(1000), definition: definitionSchema }, ["name", "definition"]) } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { name: string; description?: string; definition: WfDefinition }, definition = clean(b.definition), lang = pickLang(req.headers["accept-language"]);
    if (!b.name.trim()) throw validationError([{ field: "name", code: "REQUIRED" }]);
    return db.asPrincipal(p, async (c) => {
      const w = await lock(c, idOf(req), req.headers["if-match"]);
      if (w.archived) throw new AppError(409, "STATE_INVALID");
      if (!readable(p).includes(definition.object)) throw new AppError(403, "FORBIDDEN");
      await c.query("UPDATE workflow SET name = $2, description = $3, draft = $4 WHERE id = $1", [w.id, b.name.trim(), b.description?.trim() ?? "", JSON.stringify(definition)]);
      return { ...(await etag(w.id, c)), issues: withText(await checkDefinition(c, p, config, definition), lang) };
    });
  });
  app.post("/api/v1/workflows/:id/publish", { config: write, schema: { tags, summary: "Arbeitsstand als neue, unveränderliche Fassung veröffentlichen und einschalten. Verlangt If-Match", params: idParams, body: body({ note: short(500) }) } }, async (req) => {
    const p = requirePrincipal(req), note = (req.body as { note?: string }).note?.trim() ?? "";
    return db.asPrincipal(p, async (c) => {
      const w = await lock(c, idOf(req), req.headers["if-match"]), d = w.draft as WfDefinition;
      if (w.archived) throw new AppError(409, "STATE_INVALID");
      const errors = (await checkDefinition(c, p, config, d)).filter((i) => i.level === "error");
      if (errors.length) throw validationError(asIssues(errors));
      const number = (await c.query("SELECT coalesce(max(number), 0) + 1 AS n FROM workflow_version WHERE workflow_id = $1", [w.id])).rows[0].n;
      await c.query("INSERT INTO workflow_version (tenant_id, workflow_id, number, definition, note) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, w.id, number, JSON.stringify(d), note]);
      const { time_zone, now } = await clock(c);
      await c.query("UPDATE workflow SET active = true, current_version = $2, object = $3, trigger_kind = $4, trigger_event = $5, next_run_at = $6 WHERE id = $1",
        [w.id, number, d.object, d.trigger.kind, d.trigger.kind === "event" ? d.trigger.event : null, d.trigger.kind === "schedule" ? nextRunAt(d.trigger, time_zone, now.getTime()) : null]);
      return { ...(await etag(w.id, c)), number };
    });
  });
  app.post("/api/v1/workflows/:id/state", { config: write, schema: { tags, summary: "Ein- oder ausschalten oder archivieren. Laufende Ausführungen gehen weiter. Verlangt If-Match", params: idParams, body: body({ active: { type: "boolean" }, archived: { type: "boolean" } }) } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => {
      const w = await lock(c, idOf(req), req.headers["if-match"]), b = req.body as { active?: boolean; archived?: boolean };
      const archived = b.archived ?? w.archived, active = archived ? false : b.active ?? w.active;
      if (active && !w.current_version) throw new AppError(409, "WORKFLOW_INACTIVE");
      let next = w.next_run_at;
      if (active && w.trigger_kind === "schedule") {
        // Verpasste Termine werden nach einer Pause nicht nachgeholt
        const { definition } = (await c.query("SELECT definition FROM workflow_version WHERE workflow_id = $1 AND number = $2", [w.id, w.current_version])).rows[0], { time_zone, now } = await clock(c);
        next = nextRunAt(definition.trigger, time_zone, now.getTime());
      }
      await c.query("UPDATE workflow SET active = $2, archived = $3, next_run_at = $4 WHERE id = $1", [w.id, active, archived, next]);
      return etag(w.id, c);
    }));
  app.post("/api/v1/workflows/:id/simulate", { config: write, schema: { tags, summary: "Testlauf an einem echten Datensatz ohne Wirkung", params: idParams, body: body({ recordId: uuid, definition: definitionSchema, approvals: { type: "object", additionalProperties: { type: "boolean" } } }, ["recordId"]) } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { recordId: string; definition?: WfDefinition; approvals?: Record<string, boolean> }, lang = pickLang(req.headers["accept-language"]);
    return db.asPrincipal(p, async (c) => {
      const w = (await c.query("SELECT name, draft FROM workflow WHERE id = $1", [idOf(req)])).rows[0];
      if (!w) throw new AppError(404, "NOT_FOUND");
      const d = b.definition ? clean(b.definition) : (w.draft as WfDefinition), blocking = (await checkDefinition(c, p, config, d)).filter((i) => i.level === "error");
      if (blocking.length) throw validationError(asIssues(blocking));
      return simulate(c, p, config, service, d, w.name, b.recordId, b.approvals ?? {}, lang);
    });
  });
  app.get("/api/v1/workflows/records", { config: write, schema: { tags, summary: "Datensätze für den Testlauf suchen", querystring: body({ object: { type: "string", enum: WF_OBJECTS }, search: short(100) }, ["object"]) } }, async (req) => {
    const p = requirePrincipal(req), q = req.query as { object: WfObject; search?: string };
    if (!readable(p).includes(q.object)) throw new AppError(403, "FORBIDDEN");
    const T: Record<WfObject, [string, string, string]> = { ticket: ["task", "title", ""], order: ["service_order", "title", ""], contract: ["contract", "title", ""], quote: ["sales_document", "title", "AND kind = 'quote'"], asset: ["configuration_item", "name", ""], partner: ["business_partner", "name", ""], project: ["project", "title", "AND NOT template"],
      purchase_order: ["purchase_order", "(SELECT name FROM business_partner b WHERE b.id = supplier_id)", ""], supplier_invoice: ["supplier_invoice", "(SELECT name FROM business_partner b WHERE b.id = supplier_id)", ""] };
    const [table, title, more] = T[q.object];
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(`SELECT id, number, ${title} AS title FROM ${table} WHERE (position(lower($1) in lower(number)) > 0 OR position(lower($1) in lower(${title})) > 0) ${more} ORDER BY created_at DESC, id LIMIT 20`, [q.search?.trim() ?? ""])).rows }));
  });

  // ── Start von Hand am Datensatz ──
  const available = async (c: Client, p: Principal, object: WfObject, id: string) => {
    const { all } = await fieldsOf(c, object), { now, today } = await clock(c), result = [];
    for (const w of (await c.query(`SELECT w.id, w.name, w.description, v.id AS version_id, v.definition, v.published_by FROM workflow w JOIN workflow_version v ON v.workflow_id = w.id AND v.number = w.current_version WHERE w.active AND w.trigger_kind = 'manual' AND w.object = $1 ORDER BY lower(w.name)`, [object])).rows) {
      const d = w.definition as WfDefinition, record = await loadRecord(c, object, id, (await permissionsOf(c, w.published_by)) ?? new Set());
      // Wer von Hand startet, braucht jedes Recht, das der Ablauf nutzt
      const missing = [...walk(d.steps)].some(({ step }) => { const need = permissionFor(step.kind, object); return need && need !== "workflow.write" && !p.permissions.has(need); });
      if (record && !missing) result.push({ ...w, record, applies: matches(d.condition, record, all, now, today) });
    }
    return result;
  };
  const startConfig = { permission: "tenant.read" };
  const target = { type: "object", required: ["object", "id"], properties: { object: { type: "string", enum: WF_OBJECTS }, id: uuid } } as const;
  app.get("/api/v1/workflows/for/:object/:id", { config: startConfig, schema: { tags, summary: "Von Hand startbare Abläufe und letzte Ausführungen eines Datensatzes", params: target } }, async (req) => {
    const p = requirePrincipal(req), t = req.params as { object: WfObject; id: string };
    if (p.partnerId || !readable(p).includes(t.object)) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => ({
      startable: (await available(c, p, t.object, t.id)).map(({ id, name, description, applies }) => ({ id, name, description, applies })),
      runs: p.permissions.has("workflow.read") ? (await c.query(`${RUNS} WHERE r.record_id = $1 ORDER BY r.created_at DESC LIMIT 20`, [t.id])).rows : [],
    }));
  });
  app.post("/api/v1/workflows/:id/start", { config: startConfig, schema: { tags, summary: "Ablauf von Hand starten; es gelten die Rechte beider Personen. Eine Wiederholung mit derselben Vorgangskennung startet nichts doppelt", params: idParams, body: body({ object: { type: "string", enum: WF_OBJECTS }, recordId: uuid, operationId: uuid }, ["object", "recordId", "operationId"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { object: WfObject; recordId: string; operationId: string };
    if (p.partnerId || !readable(p).includes(b.object)) throw new AppError(403, "FORBIDDEN");
    const run = await db.asPrincipal(p, async (c) => {
      const w = (await available(c, p, b.object, b.recordId)).find((x) => x.id === idOf(req));
      if (!w) throw new AppError(409, "WORKFLOW_INACTIVE");
      if (!w.applies) throw new AppError(409, "WORKFLOW_NOT_MATCHING");
      return await startRun(c, p.tenantId, { workflowId: w.id, versionId: w.version_id, object: b.object, record: w.record, key: `manual:${b.operationId}`, cause: "manual", startedBy: p.userId })
        ?? (await c.query("SELECT id FROM workflow_run WHERE workflow_id = $1 AND trigger_key = $2", [w.id, `manual:${b.operationId}`])).rows[0].id;
    });
    return reply.code(201).send({ id: run });
  });

  // ── Ausführungen und Fehlerwarteschlange ──
  app.get("/api/v1/workflow-runs", { config: read, schema: { tags, summary: "Ausführungen, neueste zuerst", querystring: body({ status: { type: "string", enum: ["running", "waiting", "done", "failed", "cancelled", "skipped"] }, workflow: uuid, search: short(100), offset: { type: "string", pattern: "^\\d{1,6}$" } }) } }, async (req) => {
    const p = requirePrincipal(req), q = req.query as { status?: string; workflow?: string; search?: string; offset?: string }, objects = readable(p);
    return db.asPrincipal(p, async (c) => ({
      counts: Object.fromEntries((await c.query("SELECT status, count(*)::int AS n FROM workflow_run WHERE object = ANY($1) AND ($2::uuid IS NULL OR workflow_id = $2) GROUP BY status", [objects, q.workflow ?? null])).rows.map((r) => [r.status, r.n])),
      value: (await c.query(`${RUNS} WHERE r.object = ANY($1) AND ($2::text IS NULL OR r.status = $2) AND ($3::uuid IS NULL OR r.workflow_id = $3) AND ($4 = '' OR position(lower($4) in lower(concat_ws(' ', w.name, r.number, r.title))) > 0) ORDER BY r.created_at DESC, r.id LIMIT 100 OFFSET $5`,
        [objects, q.status ?? null, q.workflow ?? null, q.search?.trim() ?? "", Number(q.offset ?? 0)])).rows,
    }));
  });
  const runOf = async (c: Client, p: Principal, id: string) => {
    const run = (await c.query(`${RUNS} WHERE r.id = $1`, [id])).rows[0];
    if (!run || !readable(p).includes(run.object)) throw new AppError(404, "NOT_FOUND");
    return run;
  };
  app.get("/api/v1/workflow-runs/:id", { config: read, schema: { tags, summary: "Ausführung mit vollständigem Schrittprotokoll", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const run = await runOf(c, p, idOf(req));
      return {
        ...run,
        steps: (await c.query(`SELECT id, step_id AS "stepId", kind, name, result, detail, created_at AS "createdAt" FROM workflow_run_step WHERE run_id = $1 ORDER BY seq`, [run.id])).rows,
        definition: (await c.query("SELECT v.definition FROM workflow_run r JOIN workflow_version v ON v.id = r.version_id WHERE r.id = $1", [run.id])).rows[0].definition,
        deliveries: (await c.query(`SELECT d.id, e.name AS endpoint, d.status, d.attempts, d.http_status AS "httpStatus", d.detail, d.created_at AS "createdAt", d.delivered_at AS "deliveredAt" FROM workflow_delivery d JOIN workflow_endpoint e ON e.id = d.endpoint_id WHERE d.run_id = $1 ORDER BY d.created_at`, [run.id])).rows,
        children: (await c.query(`${RUNS} WHERE r.parent_id = $1 AND r.object = ANY($2) ORDER BY r.created_at`, [run.id, readable(p)])).rows,
      };
    });
  });
  for (const [action, summary, run] of [["retry", "Fehlgeschlagenen Schritt erneut versuchen", retryRun], ["cancel", "Ausführung abbrechen; bereits Erledigtes bleibt bestehen", cancelRun]] as const)
    app.post(`/api/v1/workflow-runs/:id/${action}`, { config: write, schema: { tags, summary, params: idParams } }, async (req, reply) => {
      const p = requirePrincipal(req);
      await db.asPrincipal(p, async (c) => { const r = await runOf(c, p, idOf(req)); assertVersion(req.headers["if-match"], r.version); await run(c, p.tenantId, r.id); });
      return reply.code(204).send();
    });

  // ── Webhook-Ziele ── Das Geheimnis erscheint nur in der Antwort auf Anlegen und Erneuern.
  const manage = { permission: "tenant.write" };
  const endpointBody = body({ name: { ...short(100), minLength: 1 }, url: { ...short(500), minLength: 1 }, active: { type: "boolean" } }, ["name", "url"]);
  const urlOf = (text: string) => { const url = parseOutboundUrl(text, config); if (!url) throw validationError([{ field: "url", code: "OUTBOUND_URL" }]); return url.href; };
  app.get("/api/v1/workflow-endpoints", { config: manage, schema: { tags, summary: "Webhook-Ziele mit letzter Zustellung" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT e.id, e.version, e.name, e.url, e.active, e.created_at AS "createdAt", d.status AS "lastStatus", d.created_at AS "lastAt", d.detail AS "lastDetail" FROM workflow_endpoint e
      LEFT JOIN LATERAL (SELECT status, created_at, detail FROM workflow_delivery d WHERE d.endpoint_id = e.id ORDER BY created_at DESC LIMIT 1) d ON true ORDER BY lower(e.name)`)).rows,
  })));
  app.post("/api/v1/workflow-endpoints", { config: manage, schema: { tags, summary: "Webhook-Ziel anlegen; liefert das Geheimnis einmalig", body: endpointBody } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { name: string; url: string; active?: boolean }, secret = newToken();
    const row = await db.asPrincipal(p, async (c) => (await c.query("INSERT INTO workflow_endpoint (tenant_id, name, url, secret, active) VALUES ($1,$2,$3,$4,$5) RETURNING id, version", [p.tenantId, b.name.trim(), urlOf(b.url), encrypt(secret, config.encryptionKey, endpointContext(p.tenantId)), b.active ?? true])).rows[0]);
    return reply.code(201).send({ ...row, secret });
  });
  const endpoint = async (c: Client, id: string, ifMatch?: string) => {
    const e = (await c.query("SELECT * FROM workflow_endpoint WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!e) throw new AppError(404, "NOT_FOUND");
    if (ifMatch !== "-") assertVersion(ifMatch, e.version);
    return e;
  };
  app.put("/api/v1/workflow-endpoints/:id", { config: manage, schema: { tags, summary: "Webhook-Ziel ändern. Verlangt If-Match", params: idParams, body: endpointBody } }, async (req) => {
    const b = req.body as { name: string; url: string; active?: boolean };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const e = await endpoint(c, idOf(req), req.headers["if-match"]);
      return (await c.query("UPDATE workflow_endpoint SET name = $2, url = $3, active = $4 WHERE id = $1 RETURNING id, version", [e.id, b.name.trim(), urlOf(b.url), b.active ?? e.active])).rows[0];
    });
  });
  app.post("/api/v1/workflow-endpoints/:id/secret", { config: manage, schema: { tags, summary: "Geheimnis erneuern; das alte gilt sofort nicht mehr. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), secret = newToken();
    return db.asPrincipal(p, async (c) => {
      const e = await endpoint(c, idOf(req), req.headers["if-match"]);
      const { rows } = await c.query("UPDATE workflow_endpoint SET secret = $2 WHERE id = $1 RETURNING id, version", [e.id, encrypt(secret, config.encryptionKey, endpointContext(p.tenantId))]);
      await audit(c, p.tenantId, p.userId, "secret_changed", "workflow_endpoint", e.id);
      return { ...rows[0], secret };
    });
  });
  app.post("/api/v1/workflow-endpoints/:id/test", { config: { ...manage, rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags, summary: "Signierte Testnachricht ohne Fachdaten senden", params: idParams } }, async (req) => {
    const p = requirePrincipal(req), e = await db.asPrincipal(p, (c) => endpoint(c, idOf(req), "-")), text = JSON.stringify({ test: true });
    const { rows } = await db.asPrincipal(p, (c) => c.query("INSERT INTO workflow_delivery (tenant_id, endpoint_id, body, attempts) VALUES ($1,$2,$3,1) RETURNING id", [p.tenantId, e.id, text]));
    let status: number | null = null, detail = "";
    try { status = await sendWebhook(config, p.tenantId, e, rows[0].id, text); if (status < 200 || status >= 300) detail = `HTTP ${status}`; } catch (x) { if (!(x instanceof OutboundError)) throw x; detail = x.message; }
    await db.asPrincipal(p, (c) => c.query("UPDATE workflow_delivery SET status = $2, http_status = $3, detail = $4, delivered_at = CASE WHEN $2 = 'delivered' THEN now() END WHERE id = $1", [rows[0].id, detail ? "failed" : "delivered", status, detail]));
    return { ok: !detail, status, detail };
  });
}
