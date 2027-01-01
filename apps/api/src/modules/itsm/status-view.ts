import type { FastifyInstance, FastifyRequest, RouteShorthandOptions } from "fastify";
import { componentState, FINAL_STATUS_STATES, worstState } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { maintenanceToIcs, type IcsMaintenance } from "../ics.ts";
import { idOf, uuid } from "../rest.ts";
import { uptimeOf } from "./uptime.ts";

// Was außerhalb des Teams von der Statusseite zu sehen ist, für Kunden mit Zugang und auf der öffentlichen Seite aus einer Hand.
// Wer was sieht, steht nur hier und in `visibleTo`.

/** Meldungen, die ein Kunde sehen darf: `partner` ist ein SQL-Ausdruck */
export const visibleTo = (partner: string) => `e.published AND (e.general OR EXISTS (SELECT 1 FROM status_event_scope s LEFT JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND ${partner} IN (s.partner_id, k.partner_id)))`;
/** Öffentliche Meldungen. Doppelt gesichert: Sobald eine einen einzelnen Kunden betrifft, verschwindet sie. */
export const PUBLIC_EVENT = `e.public AND e.published AND e.general AND NOT EXISTS (SELECT 1 FROM status_event_scope s LEFT JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND coalesce(s.partner_id, k.partner_id) IS NOT NULL)`;

export interface Audience { events: string; components: string; partner: string | null }
/** Ohne Kunde (Team) alles Veröffentlichte. $1 ist in jeder Abfrage der Kunde. */
export const customerAudience = (partner: string | null): Audience => ({ partner, events: partner ? visibleTo("$1") : "e.published AND $1::uuid IS NULL", components: "k.active AND ($1::uuid IS NULL OR k.partner_id IS NULL OR k.partner_id = $1)" });
export const PUBLIC_AUDIENCE: Audience = { partner: null, events: `${PUBLIC_EVENT} AND $1::uuid IS NULL`, components: "k.active AND k.public AND k.partner_id IS NULL AND $1::uuid IS NULL" };

interface Service { id: string; name: string; description: string; group: string | null; own: boolean; live: boolean }
export interface EventView {
  id: string; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; general: boolean; components: { id: string; name: string }[];
  updates: { state: string; body: string; at: string }[]; review: { cause: string; measures: string } | null;
}
const services = async (c: Client, a: Audience, id: string | null = null) => (await c.query(
  `SELECT k.id, k.name, k.description, g.name AS group, k.partner_id IS NOT NULL AS own, k.live FROM status_component k LEFT JOIN status_group g ON g.id = k.group_id WHERE ${a.components} AND ($2::uuid IS NULL OR k.id = $2) ORDER BY g.position NULLS LAST, lower(g.name), k.position, lower(k.name)`, [a.partner, id])).rows as Service[];

/** Interne Verweise, andere betroffene Kunden, fremde Dienste und eine nicht freigegebene Nachbetrachtung bleiben intern. */
export async function events(c: Client, a: Audience, where: string, values: unknown[], tail: string): Promise<EventView[]> {
  const { rows } = await c.query(
    `SELECT e.id, e.kind, e.title, e.state, e.severity, e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.state IN (${FINAL_STATUS_STATES.map((s) => `'${s}'`).join(", ")}) AS final, e.general,
       coalesce((SELECT json_agg(json_build_object('id', k.id, 'name', k.name) ORDER BY k.position, lower(k.name)) FROM status_event_scope s JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND ${a.components}), '[]') AS components,
       coalesce((SELECT json_agg(json_build_object('state', u.state, 'body', u.body, 'at', u.created_at) ORDER BY u.seq DESC) FROM status_event_update u WHERE u.event_id = e.id), '[]') AS updates,
       CASE WHEN e.review_published THEN json_build_object('cause', e.cause, 'measures', e.measures) END AS review
     FROM status_event e WHERE ${a.events} AND (${where}) ${tail}`, [a.partner, ...values]);
  return rows.map((e) => ({ ...e, startsAt: (e.startsAt as Date).toISOString(), endsAt: (e.endsAt as Date | null)?.toISOString() ?? null }));
}

interface Measured { state: string | null; checkedAt: string | null; responseMs: number | null; stale: boolean; checks: number }
const UNMEASURED: Measured = { state: null, checkedAt: null, responseMs: null, stale: false, checks: 0 };
/**
 * Stand eines Dienstes aus seinen aktiven Prüfungen: alle ausgefallen = Ausfall, einige = Teilausfall, langsam = eingeschränkt.
 * Ein überfälliges Ergebnis zählt nicht mehr; fehlen alle, heißt das „veraltet“ und nicht „in Betrieb“.
 */
export async function measuredOf(c: Client, ids: string[]): Promise<Map<string, Measured>> {
  const { rows } = await c.query(
    `SELECT x.component_id AS id, count(*)::int AS checks, count(*) FILTER (WHERE fresh)::int AS fresh, count(*) FILTER (WHERE fresh AND state = 'down')::int AS down, count(*) FILTER (WHERE fresh AND state = 'slow')::int AS slow, count(*) FILTER (WHERE checked_at IS NOT NULL)::int AS seen,
       max(checked_at) AS at, round(avg(response_ms) FILTER (WHERE fresh AND show_response))::int AS ms
     FROM (SELECT m.component_id, m.show_response, s.state, s.checked_at, s.response_ms, s.state <> 'pending' AND s.checked_at > now() - make_interval(secs => 2 * CASE m.kind WHEN 'heartbeat' THEN 60 ELSE m.interval_seconds END + 180) AS fresh
       FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id WHERE m.active AND m.component_id = ANY($1)) x GROUP BY 1`, [ids]);
  return new Map(rows.map((r) => [r.id as string, {
    state: !r.fresh ? null : r.down === r.fresh ? "major" : r.down ? "partial" : r.slow ? "degraded" : "operational",
    checkedAt: (r.at as Date | null)?.toISOString() ?? null, responseMs: r.ms as number | null, stale: !r.fresh && r.seen > 0, checks: r.checks as number,
  }]));
}
/** Während einer angekündigten Wartung gilt diese; sonst das Schlechtere aus Meldungen und Messung */
const stateOf = (k: Service, announced: string, m: Measured) => (announced === "maintenance" || !k.live || !m.state ? announced : worstState([announced, m.state]));
/** Kennzahlen der letzten 90 Tage für den Kopf der Seite */
async function summary(c: Client, a: Audience, list: { state: string; uptime: { percent: number | null } | null; checks: number }[]) {
  const r = (await c.query(
    `SELECT count(*)::int AS incidents, max(e.starts_at) AS last, round(avg(extract(epoch FROM e.ends_at - e.starts_at) / 60) FILTER (WHERE e.state = 'resolved'))::int AS minutes
     FROM status_event e WHERE ${a.events} AND e.kind = 'incident' AND e.starts_at > now() - interval '90 days'`, [a.partner])).rows[0];
  const measured = list.flatMap((k) => (k.uptime?.percent == null ? [] : [k.uptime.percent]));
  return {
    services: list.length, affected: list.filter((k) => k.state !== "operational").length, checks: list.reduce((n, k) => n + k.checks, 0),
    // Abgerundet wie jeder einzelne Wert
    uptime: measured.length ? Math.floor(measured.reduce((x, y) => x + y, 0) / measured.length * 100 + 1e-6) / 100 : null,
    incidents: r.incidents as number, lastIncidentAt: (r.last as Date | null)?.toISOString() ?? null, averageMinutes: r.minutes as number | null,
  };
}
/** Gesamtstand, Dienste mit Verfügbarkeit und Meldungen: laufende, geplante und die der letzten 30 Tage */
export async function overview(c: Client, a: Audience) {
  const list = await services(c, a), ids = list.map((k) => k.id), uptime = await uptimeOf(c, ids), measured = await measuredOf(c, ids);
  const shown = await events(c, a, "NOT e.state = ANY($2) OR coalesce(e.ends_at, e.updated_at) > now() - interval '30 days'", [FINAL_STATUS_STATES], "ORDER BY (e.state = ANY($2)), e.starts_at DESC LIMIT 100");
  const components = list.map((k) => {
    const { state, ...m } = measured.get(k.id) ?? UNMEASURED;
    return { ...k, ...m, state: stateOf(k, componentState(shown.filter((e) => e.components.some((x) => x.id === k.id))), { state, ...m }), uptime: uptime.get(k.id) ?? null };
  });
  return { overall: worstState([componentState(shown), ...components.map((k) => k.state)]), events: shown, components, summary: await summary(c, a, components) };
}

/** Ein Dienst: Ausfälle nur mit Zeiten, Antwortzeiten nur aus dafür freigegebenen Prüfungen. Grund, Ziel und Name der Prüfung stehen nirgends. */
async function service(c: Client, a: Audience, id: string) {
  const [found] = await services(c, a, id);
  if (!found) throw new AppError(404, "NOT_FOUND");
  // Zwei Prüfungen desselben Dienstes ergeben einen gemeinsamen Ausfall
  const outages = (await c.query(
    `SELECT lower(r) AS "startedAt", upper(r) AS "endedAt" FROM (SELECT unnest(range_agg(tstzrange(o.started_at, o.ended_at, '[]'))) AS r FROM monitor_outage o JOIN monitor m ON m.id = o.monitor_id
     WHERE m.component_id = $1 AND coalesce(o.ended_at, now()) > now() - interval '90 days') x ORDER BY 1 DESC LIMIT 100`, [id])).rows as { startedAt: Date; endedAt: Date | null }[];
  const shows = (await c.query("SELECT 1 FROM monitor WHERE component_id = $1 AND show_response", [id])).rowCount;
  const trend = async (slots: number, seconds: number) => (await c.query(
    `SELECT to_timestamp((l.last - $2 + 1 + i) * $3) AS at, round(x.ms)::int AS ms, coalesce(x.failed, false) AS failed
     FROM (SELECT floor(extract(epoch FROM now()) / $3)::bigint AS last) l, generate_series(0, $2::int - 1) i
     LEFT JOIN LATERAL (SELECT avg(s.response_ms) FILTER (WHERE s.ok) AS ms, bool_or(NOT s.ok) AS failed FROM monitor m JOIN monitor_sample s ON s.monitor_id = m.id
       WHERE m.component_id = $1 AND m.show_response AND s.at >= to_timestamp((l.last - $2 + 1 + i) * $3) AND s.at < to_timestamp((l.last - $2 + 2 + i) * $3)) x ON true ORDER BY i`, [id, slots, seconds])).rows
    .map((r: { at: Date; ms: number | null; failed: boolean }) => ({ ...r, at: r.at.toISOString() }));
  return {
    ...found, uptime: (await uptimeOf(c, [id])).get(id) ?? null, response: shows ? { day: await trend(96, 900), week: await trend(84, 7200) } : null,
    outages: outages.map((o) => ({ startedAt: o.startedAt.toISOString(), endedAt: o.endedAt?.toISOString() ?? null })),
    events: await events(c, a, "EXISTS (SELECT 1 FROM status_event_scope s WHERE s.event_id = e.id AND s.component_id = $2) AND coalesce(e.ends_at, now()) > now() - interval '90 days'", [id], "ORDER BY e.starts_at DESC LIMIT 50"),
  };
}

const MONTH = "to_char(e.starts_at AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = current_tenant()), 'YYYY-MM')";
/** Abgeschlossene Störungen und Wartungen nach dem Monat ihres Beginns, ohne abgesagte */
async function history(c: Client, a: Audience, month: string | undefined) {
  const ended = "e.state IN ('resolved', 'completed')";
  const months = (await c.query(
    `SELECT ${MONTH} AS month, count(*) FILTER (WHERE e.kind = 'incident')::int AS incidents, count(*) FILTER (WHERE e.kind = 'maintenance')::int AS maintenance FROM status_event e WHERE ${a.events} AND ${ended} GROUP BY 1 ORDER BY 1 DESC LIMIT 120`, [a.partner])).rows as { month: string; incidents: number; maintenance: number }[];
  const chosen = month ?? months[0]?.month ?? null;
  return { months, month: chosen, events: chosen ? await events(c, a, `${ended} AND ${MONTH} = $2`, [chosen], "ORDER BY e.starts_at DESC LIMIT 200") : [] };
}

/** Geplante und laufende Wartungen, dazu die der letzten 30 Tage, damit ein abonnierter Kalender Absagen mitbekommt */
const maintenance = async (c: Client, a: Audience, id: string | null) => (await c.query(
  `SELECT e.id, e.version, e.title, e.state, e.starts_at, e.ends_at, e.updated_at, coalesce((SELECT string_agg(k.name, ', ' ORDER BY k.position, lower(k.name)) FROM status_event_scope s JOIN status_component k ON k.id = s.component_id WHERE s.event_id = e.id AND ${a.components}), '') AS services,
     coalesce((SELECT u.body FROM status_event_update u WHERE u.event_id = e.id ORDER BY u.seq DESC LIMIT 1), '') AS text
   FROM status_event e WHERE ${a.events} AND e.kind = 'maintenance' AND e.ends_at IS NOT NULL AND ($2::uuid IS NULL AND e.ends_at > now() - interval '30 days' OR e.id = $2) ORDER BY e.starts_at LIMIT 200`, [a.partner, id])).rows as IcsMaintenance[];

// ── Antwortschemas: zugleich Filter. Was hier nicht steht, verlässt den Server nicht. ──
const str = { type: "string" } as const, time = { type: "string", format: "date-time" } as const, list = (properties: object) => ({ type: "array", items: { type: "object", properties } }) as const, orNull = { type: ["string", "null"] } as const;
const percent = (description: string) => ({ type: ["number", "null"], description }) as const;
export const EVENTS = list({
  id: str, kind: { ...str, description: "incident oder maintenance" }, title: str, state: { ...str, description: "investigating, identified, monitoring, resolved, scheduled, in_progress, completed oder cancelled" }, severity: str, startsAt: time, endsAt: { ...orNull, format: "date-time" }, final: { type: "boolean" },
  components: list({ id: str, name: str }), updates: list({ state: str, body: str, at: time }), review: { type: ["object", "null"], description: "veröffentlichte Nachbetrachtung", properties: { cause: str, measures: str } },
});
const service_ = {
  id: str, name: str, description: str, group: { ...orNull, description: "Gruppe des Dienstes" }, own: { type: "boolean", description: "nur für diesen Kunden eingerichtet" },
  uptime: {
    type: ["object", "null"], description: "nur bei Diensten, die Nexora selbst überwacht",
    properties: { percent: percent("Verfügbarkeit der letzten 90 Tage in Prozent"), percentDay: percent("letzte 24 Stunden"), percentWeek: percent("letzte 7 Tage"), percentMonth: percent("letzte 30 Tage"), days: list({ day: { type: "string", format: "date" }, percent: percent("null: keine Daten") }) },
  },
} as const;
const STATE = { ...str, description: "operational, maintenance, degraded, partial oder major" } as const;
export const OVERVIEW = {
  overall: STATE, events: EVENTS,
  components: list({
    ...service_, state: STATE, checkedAt: { ...orNull, format: "date-time", description: "letzte Messung" }, responseMs: { type: ["integer", "null"], description: "letzte Antwortzeit in Millisekunden; nur wenn der Betreiber sie zeigt" },
    stale: { type: "boolean", description: "Messung überfällig: Der Stand kann veraltet sein" }, checks: { type: "integer", description: "aktive Prüfungen" },
  }),
  summary: {
    type: "object", description: "letzte 90 Tage", properties: {
      services: { type: "integer" }, affected: { type: "integer" }, checks: { type: "integer" }, uptime: percent("Durchschnitt der gemessenen Dienste"), incidents: { type: "integer" }, lastIncidentAt: { ...orNull, format: "date-time" }, averageMinutes: { type: ["integer", "null"], description: "mittlere Dauer gelöster Störungen" },
    },
  },
} as const;
const TREND = list({ at: time, ms: { type: ["integer", "null"] }, failed: { type: "boolean" } });
const DETAIL = {
  type: "object", properties: {
    ...service_, response: { type: ["object", "null"], description: "Antwortzeiten in Millisekunden; nur wenn der Betreiber sie zeigt", properties: { day: TREND, week: TREND } }, outages: list({ startedAt: time, endedAt: { ...orNull, format: "date-time" } }), events: EVENTS,
  },
} as const;
const HISTORY = { type: "object", properties: { months: list({ month: str, incidents: { type: "integer" }, maintenance: { type: "integer" } }), month: orNull, events: EVENTS } } as const;

/** Lesende Aufrufe, die es im Kundenportal und auf der öffentlichen Seite gleich gibt */
export function statusViews(app: FastifyInstance, base: string, about: string, options: RouteShorthandOptions & { schema: { params?: { properties: object; required: readonly string[] } } }, open: <T>(req: FastifyRequest, fn: (c: Client, a: Audience) => Promise<T>) => Promise<T>) {
  const { schema, ...rest } = options, params = schema.params;
  const route = (summary: string, more: object = {}, id = false) => ({ ...rest, schema: { ...schema, summary: `${about}: ${summary}`, ...(id ? { params: { type: "object", required: [...params?.required ?? [], "id"], properties: { ...params?.properties, id: uuid } } } : {}), ...more } });
  app.get(`${base}/components/:id`, route("ein Dienst mit Verfügbarkeit, Antwortzeiten, Ausfällen und Meldungen der letzten 90 Tage", { response: { 200: DETAIL } }, true), (req) => open(req, (c, a) => service(c, a, idOf(req))));
  app.get(`${base}/history`, route("abgeschlossene Meldungen nach Monaten", { querystring: { type: "object", additionalProperties: false, properties: { month: { type: "string", pattern: "^\\d{4}-(0[1-9]|1[0-2])$", description: "ohne Angabe der jüngste Monat mit Meldungen" } } }, response: { 200: HISTORY } }), (req) => open(req, (c, a) => history(c, a, (req.query as { month?: string }).month)));
  app.get(`${base}/calendar`, route("alle Wartungen als Kalender zum Abonnieren (iCalendar)"), async (req, reply) => {
    const ics = await open(req, async (c, a) => maintenanceToIcs(await maintenance(c, a, null), (await c.query("SELECT name FROM tenant WHERE id = current_tenant()")).rows[0].name as string));
    return reply.type("text/calendar; charset=utf-8").header("content-disposition", 'inline; filename="wartungen.ics"').send(ics);
  });
  app.get(`${base}/events/:id/calendar`, route("eine Wartung als Kalendereintrag (iCalendar)", {}, true), async (req, reply) => {
    const rows = await open(req, (c, a) => maintenance(c, a, idOf(req)));
    if (!rows.length) throw new AppError(404, "NOT_FOUND");
    return reply.type("text/calendar; charset=utf-8").header("content-disposition", 'attachment; filename="wartung.ics"').send(maintenanceToIcs(rows));
  });
}
