import type { FastifyInstance } from "fastify";
import { portalUrl } from "../../config.ts";
import { FINAL_STATUS_STATES, STATUS_SEVERITIES, STATUS_STATES } from "@nexora/domain";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, assertValid } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, type Job, type JobContext } from "../communication/jobs.ts";
import { loadSettings } from "../communication/mail.ts";
import { notify, pick, type Person } from "../communication/notify.ts";
import { assertVersion, idOf, idParams, instant, uuid } from "../rest.ts";
import { customerAudience, overview, PUBLIC_EVENT, statusViews, visibleTo } from "./status-view.ts";
import { mailSubscribers } from "./status-mail.ts";

const tags = ["itsm"];
const ids = { type: "array", maxItems: 500, uniqueItems: true, items: uuid } as const;
const body = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
const nullableId = { type: ["string", "null"], format: "uuid" } as const;

const EVENT = `SELECT e.id, e.version, e.kind, e.title, e.state, e.severity, e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.published, e.general, e.public, e.major_id AS "majorId", e.change_id AS "changeId", e.updated_at AS "updatedAt", e.cause, e.measures, e.review_published AS "reviewPublished",
  coalesce((SELECT json_agg(json_build_object('id', k.id, 'name', k.name) ORDER BY k.position, k.name) FROM status_event_scope s JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id), '[]') AS components,
  coalesce((SELECT json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY b.name) FROM status_event_scope s JOIN business_partner b ON b.id = s.partner_id WHERE s.event_id = e.id), '[]') AS partners,
  coalesce((SELECT json_agg(json_build_object('state', u.state, 'body', u.body, 'at', u.created_at) ORDER BY u.seq DESC) FROM status_event_update u WHERE u.event_id = e.id), '[]') AS updates
  FROM status_event e`;
/** `partner` darf nicht mit e, s oder k beginnen, diese Namen sind hier vergeben. Kunde $1 sieht: allgemein freigegeben, ihn ausdrücklich betreffend oder einen nur für ihn eingerichteten Dienst betreffend. */

interface EventBody { kind: "incident" | "maintenance"; title: string; severity?: string; state?: string; startsAt?: string; endsAt?: string | null; published?: boolean; general?: boolean; public?: boolean; componentIds?: string[]; partnerIds?: string[]; majorId?: string | null; changeId?: string | null; body?: string }
const eventProperties = {
  title: { type: "string", minLength: 1, maxLength: 200 }, severity: { type: "string", enum: [...STATUS_SEVERITIES, "maintenance"] }, startsAt: instant, endsAt: { type: ["string", "null"], format: "date-time" },
  published: { type: "boolean" }, general: { type: "boolean", description: "für alle Kunden sichtbar" }, public: { type: "boolean", description: "auch auf der Statusseite ohne Anmeldung; nur für allgemein freigegebene Meldungen" }, componentIds: ids, partnerIds: ids,
} as const;

const announce = (c: Client, { tenantId }: Pick<Principal, "tenantId">, id: string, updateId: string) => enqueue(c, tenantId, "itsm.status", `itsm.status:${updateId}`, id, { updateId });
const addUpdate = async (c: Client, { tenantId }: Pick<Principal, "tenantId">, id: string, state: string, text: string): Promise<string> =>
  (await c.query("INSERT INTO status_event_update (tenant_id, event_id, state, body) VALUES ($1,$2,$3,$4) RETURNING id", [tenantId, id, state, text])).rows[0].id;

/** Störung aus der eigenen Überwachung: sichtbar für genau die, die auch den Dienst sehen. */
export async function openIncident(c: Client, p: Pick<Principal, "tenantId">, service: { id: string; partnerId: string | null; public: boolean }, startsAt: Date, title: string, text: string): Promise<string> {
  const general = !service.partnerId;
  const id: string = (await c.query("INSERT INTO status_event (tenant_id, kind, title, state, severity, starts_at, published, general, public) VALUES ($1,'incident',$2,'investigating','major',$3,true,$4,$5) RETURNING id", [p.tenantId, title, startsAt, general, general && service.public])).rows[0].id;
  await c.query("INSERT INTO status_event_scope (tenant_id, event_id, component_id) VALUES ($1,$2,$3)", [p.tenantId, id, service.id]);
  await announce(c, p, id, await addUpdate(c, p, id, "investigating", text));
  return id;
}
/** Schließt sie wieder, falls das nicht schon jemand getan hat. */
export async function resolveIncident(c: Client, p: Pick<Principal, "tenantId">, id: string, text: string) {
  const { rows } = await c.query("UPDATE status_event SET state = 'resolved', ends_at = greatest(now(), starts_at) WHERE id = $1 AND NOT state = ANY($2) RETURNING published", [id, FINAL_STATUS_STATES]);
  if (!rows[0]) return;
  const update = await addUpdate(c, p, id, "resolved", text);
  if (rows[0].published) await announce(c, p, id, update);
}

export function statusRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "ticket.internal" }, write = { permission: "ticket.write" };

  app.get("/api/v1/itsm/status-events", { config: read, schema: { tags, summary: "Störungen und Wartungen der Statusseite mit Verlauf" } }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${EVENT} ORDER BY (e.state = ANY($1)), e.starts_at DESC LIMIT 200`, [FINAL_STATUS_STATES]))).rows,
  }));

  async function scope(c: Client, p: Principal, id: string, b: Pick<EventBody, "componentIds" | "partnerIds">) {
    for (const [column, list] of [["component_id", b.componentIds], ["partner_id", b.partnerIds]] as const) {
      if (!list) continue;
      await c.query(`DELETE FROM status_event_scope WHERE event_id = $1 AND ${column} IS NOT NULL AND NOT ${column} = ANY($2)`, [id, list]);
      await c.query(`INSERT INTO status_event_scope (tenant_id, event_id, ${column}) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING`, [p.tenantId, id, list]);
    }
    // Veröffentlicht, aber für niemanden sichtbar, wäre ein Irrtum
    const lost = (await c.query("SELECT 1 FROM status_event e WHERE e.id = $1 AND e.published AND NOT e.general AND NOT EXISTS (SELECT 1 FROM status_event_scope s LEFT JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND coalesce(s.partner_id, k.partner_id) IS NOT NULL)", [id])).rowCount;
    if (lost) assertValid([{ field: "general", code: "STATUS_NO_AUDIENCE" }]);
    const personal = (await c.query("SELECT 1 FROM status_event e JOIN status_event_scope s ON s.event_id = e.id LEFT JOIN status_component k ON k.id = s.component_id WHERE e.id = $1 AND e.public AND coalesce(s.partner_id, k.partner_id) IS NOT NULL", [id])).rowCount;
    if (personal) assertValid([{ field: "public", code: "STATUS_PUBLIC_CUSTOMER" }]);
  }
  /** Nicht veröffentlicht oder nur für einzelne Kunden heißt auch: nicht öffentlich */
  const isPublic = (b: Partial<EventBody>) => !!b.public && !!b.published && !!b.general;
  const load = async (c: Client, id: string) => (await c.query(`${EVENT} WHERE e.id = $1`, [id])).rows[0];

  app.post("/api/v1/itsm/status-events", {
    config: write, schema: {
      tags, summary: "Störung oder geplante Wartung anlegen",
      body: body({ ...eventProperties, kind: { type: "string", enum: ["incident", "maintenance"] }, state: { type: "string" }, majorId: nullableId, changeId: nullableId, body: { type: "string", minLength: 1, maxLength: 5000 } }, ["kind", "title", "body"]),
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as EventBody;
    const state = b.state ?? (b.kind === "incident" ? "investigating" : "scheduled");
    if (!(STATUS_STATES[b.kind] as readonly string[]).includes(state)) assertValid([{ field: "state", code: "INVALID_VALUE" }]);
    if (!b.title.trim() || !b.body!.trim()) assertValid([{ field: b.title.trim() ? "body" : "title", code: "REQUIRED" }]);
    if (b.kind === "maintenance" && (!b.startsAt || !b.endsAt)) assertValid([{ field: b.startsAt ? "endsAt" : "startsAt", code: "REQUIRED" }]);
    const event = await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO status_event (tenant_id, kind, title, state, severity, starts_at, ends_at, published, general, major_id, change_id, public) VALUES ($1,$2,$3,$4,$5,coalesce($6, now()),$7,$8,$9,$10,$11,$12) RETURNING id`,
        [p.tenantId, b.kind, b.title.trim(), state, b.kind === "maintenance" ? "maintenance" : b.severity ?? "degraded", b.startsAt ?? null, b.endsAt ?? null, b.published ?? false, b.general ?? false, b.majorId ?? null, b.changeId ?? null, isPublic(b)]);
      const id: string = rows[0].id;
      await scope(c, p, id, { componentIds: b.componentIds ?? [], partnerIds: b.partnerIds ?? [] });
      const update = await addUpdate(c, p, id, state, b.body!.trim());
      if (b.published) await announce(c, p, id, update);
      return load(c, id);
    });
    return reply.code(201).send(event);
  });

  app.put("/api/v1/itsm/status-events/:id", { config: write, schema: { tags, summary: "Angaben ändern oder veröffentlichen; verlangt If-Match", params: idParams, body: body(eventProperties, ["title", "published", "general"]) } }, async (req) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as EventBody;
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM status_event WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (!b.title.trim()) assertValid([{ field: "title", code: "REQUIRED" }]);
      await c.query("UPDATE status_event SET title = $2, severity = $3, starts_at = coalesce($4, starts_at), ends_at = $5, published = $6, general = $7, public = $8 WHERE id = $1",
        [id, b.title.trim(), row.kind === "maintenance" ? "maintenance" : b.severity ?? row.severity, b.startsAt ?? null, b.endsAt === undefined ? row.ends_at : b.endsAt, b.published, b.general, isPublic({ ...b, public: b.public ?? row.public })]);
      await scope(c, p, id, b);
      // Beim ersten Veröffentlichen erfahren die Abonnenten den letzten Stand
      if (b.published && !row.published) await announce(c, p, id, (await c.query("SELECT id FROM status_event_update WHERE event_id = $1 ORDER BY seq DESC LIMIT 1", [id])).rows[0].id);
      return load(c, id);
    });
  });

  app.post("/api/v1/itsm/status-events/:id/updates", { config: write, schema: { tags, summary: "Stand fortschreiben; Abonnenten werden benachrichtigt", params: idParams, body: body({ state: { type: "string" }, body: { type: "string", minLength: 1, maxLength: 5000 } }, ["state", "body"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { state: string; body: string };
    const event = await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT * FROM status_event WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      if (FINAL_STATUS_STATES.includes(row.state)) throw new AppError(409, "ITSM_CLOSED");
      if (!(STATUS_STATES[row.kind as "incident"] as readonly string[]).includes(b.state)) assertValid([{ field: "state", code: "INVALID_VALUE" }]);
      if (!b.body.trim()) assertValid([{ field: "body", code: "REQUIRED" }]);
      await c.query("UPDATE status_event SET state = $2, ends_at = CASE WHEN $2 IN ('resolved', 'completed') AND starts_at < now() THEN now() ELSE ends_at END WHERE id = $1", [id, b.state]);
      const update = await addUpdate(c, p, id, b.state, b.body.trim());
      if (row.published) await announce(c, p, id, update);
      return load(c, id);
    });
    return reply.code(201).send(event);
  });

  app.put("/api/v1/itsm/status-events/:id/review", {
    config: write, schema: { tags, summary: "Nachbetrachtung einer gelösten Störung; Kunden sehen sie nur, wenn sie veröffentlicht ist. Verlangt If-Match", params: idParams, body: body({ cause: { type: "string", maxLength: 5000 }, measures: { type: "string", maxLength: 5000 }, published: { type: "boolean" } }, ["cause", "measures", "published"]) },
  }, async (req) => {
    const id = idOf(req), b = req.body as { cause: string; measures: string; published: boolean };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const row = (await c.query("SELECT version, kind, state FROM status_event WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (row.kind !== "incident" || row.state !== "resolved") throw new AppError(409, "STATE_INVALID");
      if (b.published && !b.cause.trim()) assertValid([{ field: "cause", code: "REQUIRED" }]);
      await c.query("UPDATE status_event SET cause = $2, measures = $3, review_published = $4 WHERE id = $1", [id, b.cause.trim(), b.measures.trim(), b.published]);
      return load(c, id);
    });
  });

  // ── Kundensicht ──
  const customer = { permission: "partner.read" };
  app.get("/api/v1/portal/status", { config: customer, schema: { tags: ["portal"], summary: "Statusseite: nur eigene und allgemein freigegebene Dienste, Störungen und Wartungen" } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const { components, ...view } = await overview(c, customerAudience(p.partnerId));
      const subscriptions = (await c.query("SELECT component_id FROM status_subscription WHERE user_id = $1", [p.userId])).rows.map((s) => s.component_id);
      const byMail = (await c.query("SELECT email FROM notification_preference WHERE event = 'itsm_status' AND user_id = $1", [p.userId])).rows[0]?.email ?? false;
      return { ...view, byMail, subscribedAll: subscriptions.includes(null), components: components.map((k) => ({ ...k, subscribed: subscriptions.includes(k.id) })) };
    }));
  });
  statusViews(app, "/api/v1/portal/status", "Statusseite des Kunden", { config: customer, schema: { tags: ["portal"] } }, (req, fn) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => elevated(c, p, () => fn(c, customerAudience(p.partnerId))));
  });
  app.put("/api/v1/portal/status/subscription", { config: customer, schema: { tags: ["portal"], summary: "Eigenes Abonnement: alle sichtbaren Dienste oder einzelne, auf Wunsch auch per E-Mail", body: body({ all: { type: "boolean" }, componentIds: ids, byMail: { type: "boolean", description: "ohne Angabe bleibt die Einstellung, wie sie ist" } }, ["all", "componentIds"]) } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { all: boolean; componentIds: string[]; byMail?: boolean };
    await db.asPrincipal(p, (c) => elevated(c, p, async () => {
      const allowed = (await c.query("SELECT count(*)::int AS n FROM status_component WHERE id = ANY($1) AND active AND ($2::uuid IS NULL OR partner_id IS NULL OR partner_id = $2)", [b.componentIds, p.partnerId])).rows[0].n;
      if (allowed !== b.componentIds.length) throw new AppError(404, "NOT_FOUND");
      await c.query("DELETE FROM status_subscription WHERE user_id = $1", [p.userId]);
      await c.query("INSERT INTO status_subscription (tenant_id, user_id, component_id) SELECT $1, $2, x FROM (SELECT unnest($3::uuid[]) AS x UNION ALL SELECT NULL WHERE $4) s", [p.tenantId, p.userId, b.all ? [] : b.componentIds, b.all]);
      if (b.byMail !== undefined)
        await c.query("INSERT INTO notification_preference (tenant_id, user_id, event, in_app, email) VALUES ($1, $2, 'itsm_status', true, $3) ON CONFLICT (tenant_id, user_id, event) DO UPDATE SET email = excluded.email", [p.tenantId, p.userId, b.byMail]);
    }));
    return reply.code(204).send();
  });

  // ── Kundenzufriedenheit ──
  const RATING = "SELECT score, comment, created_at AS \"createdAt\" FROM ticket_rating WHERE task_id = $1 AND resolved_at = $2";
  app.get("/api/v1/portal/tickets/:id/rating", { config: { permission: "ticket.read" }, schema: { tags: ["portal"], summary: "Bewertung der aktuellen Lösung und ob sie noch möglich ist", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT status, resolved_at FROM task WHERE id = $1", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      const rating = t.resolved_at ? (await c.query(RATING, [idOf(req), t.resolved_at])).rows[0] ?? null : null;
      return { possible: !!p.partnerId && !!t.resolved_at && !rating, rating };
    });
  });
  app.post("/api/v1/portal/tickets/:id/rating", {
    config: { permission: "ticket.read" }, schema: { tags: ["portal"], summary: "Lösung bewerten, einmal je Lösung", params: idParams, body: body({ score: { type: "integer", minimum: 1, maximum: 5 }, comment: { type: "string", maxLength: 2000 } }, ["score"]) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), b = req.body as { score: number; comment?: string };
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    await db.asPrincipal(p, async (c) => {
      const t = (await c.query("SELECT partner_id, resolved_at FROM task WHERE id = $1", [id])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      if (!t.resolved_at) throw new AppError(409, "RATING_NOT_RESOLVED");
      const done = await elevated(c, p, () => c.query("INSERT INTO ticket_rating (tenant_id, partner_id, task_id, resolved_at, score, comment) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", [p.tenantId, t.partner_id, id, t.resolved_at, b.score, b.comment?.trim() ?? ""]));
      if (!done.rowCount) throw new AppError(409, "RATING_EXISTS");
    });
    return reply.code(201).send({ score: b.score, comment: b.comment?.trim() ?? "" });
  });
}

export const STATE_TEXT: Record<string, [string, string]> = {
  investigating: ["Wird untersucht", "Investigating"], identified: ["Ursache erkannt", "Identified"], monitoring: ["Wird beobachtet", "Monitoring"], resolved: ["Gelöst", "Resolved"],
  scheduled: ["Wartung geplant", "Maintenance scheduled"], in_progress: ["Wartung läuft", "Maintenance in progress"], completed: ["Wartung beendet", "Maintenance completed"], cancelled: ["Wartung abgesagt", "Maintenance cancelled"],
};
/**
 * Benachrichtigt Abonnenten und Ansprechpartner, für die Statusmeldungen per E-Mail eingeschaltet sind.
 * Ob sie die Meldung sehen dürfen, entscheidet dieselbe Bedingung wie in der Kundensicht.
 */
export async function notifySubscribers(c: Client, job: Job, { config }: JobContext) {
  const { updateId } = job.payload as { updateId: string };
  const e = (await c.query(`SELECT e.id, e.title, e.kind, ${PUBLIC_EVENT} AS public, u.state, u.body, n.name AS company FROM status_event_update u JOIN status_event e ON e.id = u.event_id JOIN tenant n ON n.id = e.tenant_id WHERE u.id = $1 AND e.published`, [updateId])).rows[0];
  if (!e) return;
  const rows = (await c.query(
    `SELECT DISTINCT m.partner_id, u.id AS "userId", u.email, u.display_name AS name, u.language FROM status_subscription a JOIN membership m ON m.user_id = a.user_id AND m.active JOIN app_user u ON u.id = m.user_id, status_event e
     WHERE e.id = $1 AND (m.partner_id IS NULL OR (${visibleTo("m.partner_id")})) AND (a.component_id IS NULL OR EXISTS (SELECT 1 FROM status_event_scope s WHERE s.event_id = e.id AND s.component_id = a.component_id))
     UNION ALL SELECT p.partner_id, NULL, lower(p.email), trim(p.first_name || ' ' || p.last_name), NULL FROM contact p JOIN business_partner b ON b.id = p.partner_id AND b.status = 'active', status_event e
     WHERE e.id = $1 AND p.status_mail AND p.email <> '' AND (${visibleTo("p.partner_id")})
       -- Wer einen Zugang hat, stellt es dort selbst ein
       AND NOT EXISTS (SELECT 1 FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id = p.partner_id AND m.active AND lower(u.email) = lower(p.email))`, [e.id])).rows as (Person & { partner_id: string | null })[];
  const settings = await loadSettings(c), groups = new Map<string | null, Person[]>();
  for (const { partner_id: partner, ...person } of rows) groups.set(partner, [...groups.get(partner) ?? [], person]);
  for (const [partner, people] of groups)
    await notify(c, {
      event: "itsm_status", key: `status-page:${updateId}`, tenantId: job.tenant_id, people, settings, config, template: "customer_service_status", partnerId: partner ?? undefined, data: { route: "status", title: e.title, state: e.state, kind: e.kind },
      values: (language) => ({
        "company.name": e.company, "status.title": e.title, "status.state": pick(STATE_TEXT[e.state], language, e.state), "message.text": e.body,
        "status.url": partner ? portalUrl(config, "status") : new URL("/#/status", config.publicUrl).href,
      }),
    });
  if (e.public) await mailSubscribers(c, config, settings, `status-page:${updateId}`, (language) => ({ "company.name": e.company, "status.title": e.title, "status.state": pick(STATE_TEXT[e.state], language, e.state), "message.text": e.body }));
}
