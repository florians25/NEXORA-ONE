import type { FastifyInstance } from "fastify";
import { elevated, type Client, type Database, type Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { loadPeriods, periodStep, previousPeriod, type Period } from "./period.ts";

const OPEN = "t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')";
/** Vorlauf in der Kundenakte */
const EXPIRY_DAYS = 60;
const idParams = { type: "object", required: ["id"], properties: { id: { type: "string", format: "uuid" } } } as const;
const rows = async (c: Client, sql: string, values: unknown[] = []) => (await c.query(sql, values)).rows;

/** Bestimmt, welche Bereiche die Startseite zunächst zeigt. Folgt den Rechten, nicht dem Rollennamen. */
export function workspaceOf(p: Principal): "customer" | "technician" | "desk" | "office" {
  if (p.partnerId) return "customer";
  if (!p.permissions.has("ticket.write")) return "office";
  return p.permissions.has("partner.internal") ? "desk" : "technician";
}

// Alle Abfragen laufen unter Row Level Security: Externe sehen ausschließlich ihre eigenen Vorgänge und Geräte.
// Spalten mit internen Angaben (Frist, Zuständigkeit) werden für sie gar nicht erst ausgewählt.
const TICKET = "t.id, t.number, t.title, t.status, t.wait_reason AS \"waitReason\", t.priority, b.name AS partner";
const FROM = "FROM task t JOIN business_partner b ON b.id = t.partner_id";

async function customerTickets(c: Client, p: Principal) {
  const [counts] = await rows(c,
    `SELECT count(*) FILTER (WHERE ${OPEN})::int AS open, count(*) FILTER (WHERE status = 'resolved')::int AS resolved,
            count(*) FILTER (WHERE status = 'approval')::int AS approval, count(*) FILTER (WHERE wait_reason = 'customer')::int AS "waitingCustomer" FROM task t`);
  const waiting = await rows(c,
    `SELECT ${TICKET}, CASE t.status WHEN 'approval' THEN 'approval' WHEN 'resolved' THEN 'confirm' ELSE 'answer' END AS reason ${FROM}
     WHERE (t.status = 'approval' AND $1) OR (t.status = 'resolved' AND $2) OR (t.wait_reason = 'customer' AND $2) ORDER BY t.updated_at DESC LIMIT 8`,
    [p.permissions.has("ticket.approve"), p.permissions.has("ticket.create")]);
  const latest = await rows(c, `SELECT ${TICKET}, t.updated_at AS "updatedAt" ${FROM} WHERE ${OPEN} ORDER BY t.updated_at DESC LIMIT 8`);
  return { counts, waiting, latest };
}

async function staffTickets(c: Client, p: Principal, zone: string, span: Period, slaSpan: Period) {
  const endOfDay = `(date_trunc('day', now() AT TIME ZONE $1) + interval '1 day') AT TIME ZONE $1`;
  const [counts] = await rows(c,
    `SELECT count(*) FILTER (WHERE o)::int AS open, count(*) FILTER (WHERE status = 'approval')::int AS approval, count(*) FILTER (WHERE status = 'resolved')::int AS resolved,
            count(*) FILTER (WHERE status = 'waiting')::int AS waiting, count(*) FILTER (WHERE o AND assignee_id IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE due_at < now())::int AS overdue, count(*) FILTER (WHERE due_at >= now() AND due_at < ${endOfDay})::int AS "dueToday",
            count(*) FILTER (WHERE o AND unanswered)::int AS unanswered, count(*) FILTER (WHERE o AND me)::int AS mine, count(*) FILTER (WHERE me AND due_at < now())::int AS "mineOverdue",
            count(*) FILTER (WHERE me AND due_at >= now() AND due_at < ${endOfDay})::int AS "mineDueToday", count(*) FILTER (WHERE o AND me AND unanswered)::int AS "mineUnanswered"
     FROM (SELECT *, ${OPEN} AS o, coalesce(assignee_id = current_actor(), false) AS me FROM task t) t`, [zone]);

  const flow = await rows(c,
    `WITH edge AS (SELECT $2::date::timestamp AT TIME ZONE $1 AS a, ($3::date + 1)::timestamp AT TIME ZONE $1 AS b),
     days AS (SELECT DISTINCT greatest(date_trunc($4, d)::date, $2::date) AS day FROM generate_series($2::date, $3::date, interval '1 day') d),
     created AS (SELECT greatest(date_trunc($4, created_at AT TIME ZONE $1)::date, $2::date) AS day, count(*)::int AS n FROM task, edge WHERE created_at >= a AND created_at < b GROUP BY 1),
     resolved AS (SELECT greatest(date_trunc($4, resolved_at AT TIME ZONE $1)::date, $2::date) AS day, count(*)::int AS n FROM task, edge WHERE resolved_at >= a AND resolved_at < b GROUP BY 1)
     SELECT days.day::text, coalesce(c.n, 0) AS created, coalesce(r.n, 0) AS resolved FROM days LEFT JOIN created c ON c.day = days.day LEFT JOIN resolved r ON r.day = days.day ORDER BY days.day`, [zone, span.from, span.to, periodStep(span)]);
  const before = previousPeriod(span);
  const [flowBefore] = await rows(c,
    `WITH edge AS (SELECT $2::date::timestamp AT TIME ZONE $1 AS a, ($3::date + 1)::timestamp AT TIME ZONE $1 AS b)
     SELECT count(*) FILTER (WHERE created_at >= a AND created_at < b)::int AS created, count(*) FILTER (WHERE resolved_at >= a AND resolved_at < b)::int AS resolved FROM task, edge`, [zone, before.from, before.to]);

  // Altersgruppen in Kalendertagen: 0 = heute, 1 = bis 3 Tage, 2 = bis 7, 3 = bis 30, 4 = älter
  const backlog = await rows(c,
    `SELECT CASE WHEN age < 1 THEN 0 WHEN age <= 3 THEN 1 WHEN age <= 7 THEN 2 WHEN age <= 30 THEN 3 ELSE 4 END AS age, priority, count(*)::int AS count
     FROM (SELECT priority, (now() AT TIME ZONE $1)::date - (created_at AT TIME ZONE $1)::date AS age FROM task t WHERE ${OPEN}) x GROUP BY 1, 2 ORDER BY 1, 2`, [zone]);

  // Verletzt ist auch, was noch läuft und schon überfällig ist; stornierte und abgelehnte Vorgänge zählen nicht
  const sla = await rows(c,
    `SELECT k.target, count(*) FILTER (WHERE k.stopped_at <= k.due_at)::int AS met, count(*) FILTER (WHERE k.stopped_at IS NULL OR k.stopped_at > k.due_at)::int AS missed
     FROM sla_clock k JOIN task t ON t.id = k.task_id
     WHERE t.status NOT IN ('rejected', 'cancelled') AND ((k.stopped_at >= $2::date::timestamp AT TIME ZONE $1 AND k.stopped_at < ($3::date + 1)::timestamp AT TIME ZONE $1)
       OR (k.stopped_at IS NULL AND k.paused_at IS NULL AND k.due_at < least(now(), ($3::date + 1)::timestamp AT TIME ZONE $1)))
     GROUP BY k.target ORDER BY k.target`, [zone, slaSpan.from, slaSpan.to]);

  const workload = await rows(c,
    `SELECT a.id, a.display_name AS name, count(*) FILTER (WHERE t.due_at < now())::int AS overdue, count(*) FILTER (WHERE t.status = 'waiting')::int AS waiting, count(*)::int AS open
     FROM task t LEFT JOIN agent a ON a.id = t.assignee_id WHERE ${OPEN} GROUP BY a.id, a.display_name ORDER BY a.id IS NULL, open DESC, lower(a.display_name) LIMIT 20`);

  const due = await rows(c, `SELECT ${TICKET}, t.due_at AS "dueAt", a.display_name AS assignee ${FROM} LEFT JOIN agent a ON a.id = t.assignee_id
     WHERE t.due_at IS NOT NULL ORDER BY t.due_at LIMIT 8`);

  const waiting = p.permissions.has("ticket.write") ? await rows(c,
    `SELECT * FROM (SELECT ${TICKET}, t.due_at AS "dueAt",
        CASE WHEN me AND t.due_at < now() THEN 'overdue' WHEN me AND t.unanswered THEN 'unanswered' WHEN me AND t.status = 'new' THEN 'new' WHEN t.status = 'approval' AND $1 THEN 'approval' END AS reason
      FROM (SELECT *, coalesce(assignee_id = current_actor(), false) AS me FROM task) t JOIN business_partner b ON b.id = t.partner_id WHERE ${OPEN}) x
     WHERE reason IS NOT NULL ORDER BY "dueAt" NULLS LAST, priority LIMIT 8`, [p.permissions.has("ticket.approve")]) : [];
  return { counts, flow, flowStep: periodStep(span), flowBefore: { ...before, ...flowBefore }, backlog, sla, workload, due, waiting };
}

const activity = (c: Client) => rows(c,
  `SELECT * FROM (
     (SELECT 'created' AS kind, t.created_at AS at, t.created_by_name AS actor, t.id, t.number, t.title FROM task t ORDER BY t.created_at DESC LIMIT 12)
     UNION ALL
     (SELECT 'resolved', t.resolved_at, '', t.id, t.number, t.title FROM task t WHERE t.resolved_at IS NOT NULL ORDER BY t.resolved_at DESC LIMIT 12)
     UNION ALL
     (SELECT CASE WHEN m.visibility = 'internal' THEN 'note' ELSE 'message' END, m.created_at, m.author_name, t.id, t.number, t.title
      FROM task_message m JOIN task t ON t.id = m.task_id ORDER BY m.seq DESC LIMIT 12)) x ORDER BY at DESC LIMIT 12`);

/** Abgelaufene Einträge bleiben sichtbar, bis jemand sie bereinigt; ausgelaufene Garantien nur 30 Tage lang. Ein eigener Zeitraum gilt dagegen genau von–bis. */
const expiring = (c: Client, zone: string, span: Period | null, partnerId: string | null = null) => rows(c,
  `WITH today AS (SELECT (now() AT TIME ZONE $1)::date AS d)
   SELECT i.id, i.name, i.number, i.type, coalesce(b.name, 'Eigenes Gerät') AS partner, x.kind, x.day::text AS day, x.day - today.d AS days
   FROM today, configuration_item i LEFT JOIN business_partner b ON b.id = i.partner_id
   CROSS JOIN LATERAL (VALUES ('expiry', i.expires_on), ('warranty', i.warranty_until)) x (kind, day)
   WHERE i.present AND x.day <= coalesce($4::date, today.d + ${EXPIRY_DAYS}) AND CASE WHEN $3::date IS NULL THEN x.kind = 'expiry' OR x.day >= today.d - 30 ELSE x.day >= $3 END AND ($2::uuid IS NULL OR i.partner_id = $2)
   ORDER BY x.day, lower(i.name) LIMIT 8`, [zone, partnerId, span?.preset === "own" ? span.from : null, span?.to ?? null]);

const timeZone = async (c: Client) => (await rows(c, "SELECT time_zone FROM tenant"))[0].time_zone as string;

/** Arbeitsplätze: aggregierte Kennzahlen für Startseite, Kundenkopf, Zeitachse und Service-Map. */
export async function cockpitPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/cockpit", {
    config: { permission: "partner.read" },
    schema: { tags: ["workspace"], summary: "Startseite: Kennzahlen und Listen passend zu den Rechten; Externe nur eigene Daten. Zeiträume folgen den Einstellungen `period:home-flow`, `period:home-sla` und `period:home-expiring`" },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const zone = await timeZone(c);
      const periods = await loadPeriods(c, ["home-flow", "home-sla", "home-expiring"]);
      const layout = (await rows(c, "SELECT value FROM user_preference WHERE key = 'home' AND user_id = current_actor()"))[0]?.value ?? null;
      const tickets = !p.permissions.has("ticket.read") ? {}
        : p.permissions.has("ticket.internal") && !p.partnerId ? await staffTickets(c, p, zone, periods["home-flow"], periods["home-sla"]) : await customerTickets(c, p);
      const devices = p.permissions.has("ci.read")
        ? { devices: (await rows(c, "SELECT count(*)::int AS n FROM configuration_item WHERE present"))[0].n, expiring: await expiring(c, zone, periods["home-expiring"]) } : {};
      return {
        workspace: workspaceOf(p), layout, generatedAt: new Date().toISOString(), periods: { flow: periods["home-flow"], sla: periods["home-sla"], expiring: periods["home-expiring"] },
        ...tickets, ...devices, ...(p.permissions.has("ticket.read") ? { activity: await activity(c) } : {}),
      };
    });
  });

  app.get("/api/v1/partners/:id/summary", {
    config: { permission: "partner.read" }, schema: { tags: ["workspace"], summary: "Kennzahlen eines Geschäftspartners für den Kopf der Kundenakte", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      const out: Record<string, unknown> = {};
      if (p.permissions.has("ticket.read")) {
        const { overdue, unanswered, ...common } = (await rows(c,
          `SELECT count(*) FILTER (WHERE ${OPEN})::int AS open, count(*) FILTER (WHERE status = 'resolved')::int AS resolved,
                  count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS "created30",
                  count(*) FILTER (WHERE due_at < now())::int AS overdue, count(*) FILTER (WHERE ${OPEN} AND unanswered)::int AS unanswered,
                  greatest(max(created_at), max(resolved_at), (SELECT max(m.created_at) FROM task_message m WHERE m.partner_id = $1)) AS "lastActivity"
           FROM task t WHERE partner_id = $1`, [id]))[0];
        Object.assign(out, common, p.permissions.has("ticket.internal") ? { overdue, unanswered } : {});
      }
      if (p.permissions.has("ci.read")) {
        out.devices = (await rows(c, "SELECT count(*)::int AS n FROM configuration_item WHERE partner_id = $1 AND present", [id]))[0].n;
        out.expiring = (await expiring(c, await timeZone(c), null, id)).length;
      }
      return out;
    });
  });

  app.get("/api/v1/tickets/:id/timeline", {
    config: { permission: "ticket.read" },
    schema: { tags: ["tickets"], summary: "Wechsel von Status und Priorität aus dem Änderungsprotokoll; Zuständigkeit nur intern", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { id } = req.params as { id: string };
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      const internal = p.permissions.has("ticket.internal") && !p.partnerId;
      const events = await elevated(c, p, () => rows(c,
        `SELECT e.id, e.at, e.actor_name AS actor, e.changes -> 'status' AS status, e.changes -> 'wait_reason' ->> 'new' AS "waitReason", e.changes -> 'priority' AS priority,
                e.changes -> 'state_name' ->> 'new' AS "ownState", e.changes ? 'assignee_id' AS assigned, (SELECT display_name FROM agent WHERE id = (e.changes -> 'assignee_id' ->> 'new')::uuid) AS assignee
         FROM audit_event e WHERE e.entity_id = $1 AND e.entity = 'task' AND e.action = 'update' AND e.changes ?| ARRAY['status', 'priority', 'assignee_id', 'state_name'] ORDER BY e.seq DESC LIMIT 200`, [id]));
      return {
        value: events
          .filter((e) => internal || e.status || e.priority)
          .map(({ assigned, assignee, ownState, ...e }) => ({ ...e, ...(internal && assigned ? { assignee: { new: assignee } } : {}), ...(internal && ownState ? { ownState } : {}) })),
      };
    });
  });

  app.get("/api/v1/configuration-items/:id/map", {
    config: { permission: "ci.read" }, schema: { tags: ["cmdb"], summary: "Umfeld eines Geräts: Nachbarn bis zwei Schritte entfernt, höchstens 40", params: idParams },
  }, async (req) => {
    const { id } = req.params as { id: string };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const nodes = await rows(c,
        `WITH RECURSIVE near (id, depth) AS (
           SELECT i.id, 0 FROM configuration_item i WHERE i.id = $1
           UNION SELECT CASE WHEN r.source_id = n.id THEN r.target_id ELSE r.source_id END, n.depth + 1
           FROM near n JOIN ci_relation r ON n.id IN (r.source_id, r.target_id) WHERE n.depth < 2)
         SELECT i.id, i.name, i.number, i.type, i.status, i.criticality, min(n.depth) AS depth FROM near n JOIN configuration_item i ON i.id = n.id
         GROUP BY i.id ORDER BY depth, lower(i.name), i.id LIMIT 41`, [id]);
      if (!nodes.length) throw new AppError(404, "NOT_FOUND");
      const truncated = nodes.length > 40;
      const ids = nodes.slice(0, 40).map((n) => n.id);
      return {
        nodes: nodes.slice(0, 40), truncated,
        edges: await rows(c, "SELECT id, source_id AS source, target_id AS target, kind FROM ci_relation WHERE source_id = ANY($1) AND target_id = ANY($1) ORDER BY kind, id", [ids]),
      };
    });
  });
}
