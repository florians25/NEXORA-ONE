import type { FastifyInstance } from "fastify";
import { FINAL_STATUS_STATES } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { requirePrincipal } from "../auth.ts";
import { WORKER_SILENT_MINUTES } from "../operations/health.ts";
import { watchState } from "../operations/monitor.ts";
import { customerAudience, overview } from "./status-view.ts";
import { PERCENT, TODAY } from "./uptime.ts";

// Zentrale für das Team: alle Kunden, Anwendungen und Nexora selbst auf einen Blick. Nur intern, mit Gründen und Namen.

const LATE = "s.checked_at IS NOT NULL AND s.checked_at < now() - make_interval(secs => 2 * CASE m.kind WHEN 'heartbeat' THEN 60 ELSE m.interval_seconds END + 180)";
const CERT_DAYS = 30;

export function statusCenterRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  app.get("/api/v1/itsm/status-center", {
    config: { permission: "ticket.internal" }, schema: { tags: ["itsm"], summary: "Zentrale: Lage aller Prüfungen, Dienste und Kunden, offene Probleme, letzte Ereignisse und Nexora selbst" },
  }, async (req) => {
    const p = requirePrincipal(req), watch = p.permissions.has("system.read") ? await watchState(config) : null;
    return db.asPrincipal(p, async (c) => {
      const rows = async (sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows;
      const totals = (await rows(
        `SELECT count(*) FILTER (WHERE m.active)::int AS checks, count(*) FILTER (WHERE m.active AND s.state = 'up')::int AS up, count(*) FILTER (WHERE m.active AND s.state = 'slow')::int AS slow, count(*) FILTER (WHERE m.active AND s.state = 'down')::int AS down,
           count(*) FILTER (WHERE m.active AND s.state = 'maintenance')::int AS maintenance, count(*) FILTER (WHERE m.active AND s.state = 'pending')::int AS waiting, count(*) FILTER (WHERE NOT m.active)::int AS paused, count(*) FILTER (WHERE m.active AND ${LATE})::int AS late,
           max(s.checked_at) AS "checkedAt", round(avg(s.response_ms) FILTER (WHERE m.active AND m.kind = 'http'))::int AS "responseMs"
         FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id`))[0];
      const uptime = (await rows(
        `SELECT ${PERCENT("sum(d.measured_seconds) FILTER (WHERE d.day = t.today)", "sum(d.down_seconds) FILTER (WHERE d.day = t.today)")} AS day, ${PERCENT("sum(d.measured_seconds) FILTER (WHERE d.day > t.today - 30)", "sum(d.down_seconds) FILTER (WHERE d.day > t.today - 30)")} AS month, ${PERCENT("sum(d.measured_seconds)", "sum(d.down_seconds)")} AS quarter
         FROM monitor_day d, (SELECT ${TODAY} AS today) t WHERE d.day > t.today - 90`))[0];
      const page = await overview(c, customerAudience(null));
      const outages = await rows(
        `SELECT 'outage' AS kind, m.id AS "monitorId", m.name, o.started_at AS at, o.error AS failure, o.detail, b.id AS "partnerId", b.name AS customer, k.name AS service, t.id AS "ticketId", t.number AS "ticketNumber"
         FROM monitor_outage o JOIN monitor m ON m.id = o.monitor_id LEFT JOIN status_component k ON k.id = m.component_id LEFT JOIN business_partner b ON b.id = coalesce(m.partner_id, k.partner_id) LEFT JOIN task t ON t.id = o.task_id WHERE o.ended_at IS NULL ORDER BY o.started_at LIMIT 100`);
      const late = await rows(
        `SELECT 'late' AS kind, m.id AS "monitorId", m.name, s.checked_at AS at, '' AS failure, '' AS detail, b.id AS "partnerId", b.name AS customer, k.name AS service FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id LEFT JOIN status_component k ON k.id = m.component_id LEFT JOIN business_partner b ON b.id = coalesce(m.partner_id, k.partner_id)
         WHERE m.active AND ${LATE} AND s.state <> 'down' ORDER BY s.checked_at LIMIT 50`);
      const certificates = await rows(
        `SELECT 'cert' AS kind, m.id AS "monitorId", m.name, s.cert_expires_at AS at, '' AS failure, '' AS detail, b.id AS "partnerId", b.name AS customer, k.name AS service FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id LEFT JOIN status_component k ON k.id = m.component_id LEFT JOIN business_partner b ON b.id = coalesce(m.partner_id, k.partner_id)
         WHERE m.active AND s.cert_expires_at < now() + make_interval(days => ${CERT_DAYS}) ORDER BY s.cert_expires_at LIMIT 50`);
      const customers = await rows(
        `WITH x AS (SELECT coalesce(m.partner_id, k.partner_id) AS partner, m.id, s.state, s.since FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id LEFT JOIN status_component k ON k.id = m.component_id WHERE m.active)
         SELECT x.partner AS id, b.name, count(*)::int AS checks, count(*) FILTER (WHERE x.state = 'down')::int AS down, count(*) FILTER (WHERE x.state = 'slow')::int AS slow, count(*) FILTER (WHERE x.state = 'maintenance')::int AS maintenance, count(*) FILTER (WHERE x.state = 'pending')::int AS waiting,
           (SELECT ${PERCENT("sum(d.measured_seconds)", "sum(d.down_seconds)")} FROM monitor_day d JOIN x y ON y.id = d.monitor_id WHERE y.partner IS NOT DISTINCT FROM x.partner AND d.day > ${TODAY} - 30) AS "uptimeMonth",
           (SELECT count(*)::int FROM monitor_outage o JOIN x y ON y.id = o.monitor_id WHERE y.partner IS NOT DISTINCT FROM x.partner AND o.started_at > now() - interval '30 days') AS "outagesMonth",
           (SELECT count(*)::int FROM task t WHERE t.partner_id = x.partner AND t.type = 'incident' AND t.status NOT IN ('resolved', 'closed', 'cancelled', 'rejected')) AS tickets
         FROM x LEFT JOIN business_partner b ON b.id = x.partner GROUP BY x.partner, b.name ORDER BY count(*) FILTER (WHERE x.state = 'down') DESC, count(*) FILTER (WHERE x.state = 'slow') DESC, b.name IS NOT NULL, lower(b.name) LIMIT 200`);
      const log = await rows(
        `SELECT * FROM (SELECT o.started_at AS at, 'down' AS kind, m.id AS "monitorId", m.name, b.name AS customer, o.error AS failure, o.detail, NULL::int AS minutes FROM monitor_outage o JOIN monitor m ON m.id = o.monitor_id LEFT JOIN business_partner b ON b.id = m.partner_id
           UNION ALL SELECT o.ended_at, 'up', m.id, m.name, b.name, '', '', ceil(extract(epoch FROM o.ended_at - o.started_at) / 60)::int FROM monitor_outage o JOIN monitor m ON m.id = o.monitor_id LEFT JOIN business_partner b ON b.id = m.partner_id WHERE o.ended_at IS NOT NULL) x ORDER BY at DESC, kind LIMIT 15`);
      const announced = await rows(
        `SELECT e.id, e.kind, e.title, e.state, e.severity, e.starts_at AS "startsAt", e.ends_at AS "endsAt", e.published FROM status_event e WHERE NOT e.state = ANY($1) ORDER BY e.state = 'scheduled', e.starts_at LIMIT 20`, [FINAL_STATUS_STATES]);
      let system = null;
      if (p.permissions.has("system.read")) {
        const pulse = (await rows("SELECT at FROM worker_pulse"))[0].at as Date, alerts = await rows("SELECT kind, subject, since FROM system_alert WHERE resolved_at IS NULL AND notified_at IS NOT NULL ORDER BY since");
        const state = (kinds: string[], known = true) => (alerts.some((a) => kinds.includes(a.kind as string)) ? "major" : known ? "operational" : "unknown");
        system = {
          parts: [
            // Diese Antwort kommt aus der Datenbank, also ist sie erreichbar
            { key: "database", state: state(["database"]) }, { key: "worker", state: Date.now() - pulse.getTime() < WORKER_SILENT_MINUTES * 60_000 ? state(["worker"]) : "major", at: pulse }, { key: "jobs", state: state(["jobs"]) }, { key: "mail", state: state(["mail"]) },
            // Ohne Betriebsüberwachung ist darüber nichts bekannt
            { key: "backup", state: state(["backup"], !!watch?.fresh), at: watch?.state?.backup.success?.at ?? null }, { key: "offsite", state: state(["offsite"], !!watch?.fresh && !!watch.state?.offsite.type), at: watch?.state?.offsite.success?.at ?? null }, { key: "disk", state: state(["disk"], !!watch?.fresh && !!watch.state?.disk) },
          ],
        };
      }
      return { at: new Date(), overall: page.overall, totals, uptime, services: { total: page.summary.services, affected: page.summary.affected, incidents: page.summary.incidents, averageMinutes: page.summary.averageMinutes }, problems: [...outages, ...late, ...certificates], customers, log, announced, system };
    });
  });
}
