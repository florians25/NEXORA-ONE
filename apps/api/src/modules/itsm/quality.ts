import type { FastifyInstance } from "fastify";
import { toCsv } from "@nexora/domain";
import { audit, type Client, type Database } from "../../db.ts";
import { pickLang } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertPeriod } from "../period.ts";
import { day, uuid } from "../rest.ts";

type Query = { from: string; to: string; group?: "month" | "partner" | "category"; partnerId?: string; categoryId?: string };
const querystring = {
  type: "object", additionalProperties: false, required: ["from", "to"],
  properties: { from: day, to: day, group: { type: "string", enum: ["month", "partner", "category"] }, partnerId: uuid, categoryId: uuid },
} as const;

// Jede Kennzahl nennt Zähler und Nenner, damit die Oberfläche beides zeigen und in die Liste springen kann.
// Erstlösung: gelöst, ohne dass das Ticket die Person oder Warteschlange wechselte und ohne Wiedereröffnung.
const METRICS = `
  count(*) FILTER (WHERE s.created)::int AS created, count(*) FILTER (WHERE s.resolved)::int AS resolved,
  count(*) FILTER (WHERE s.resolved AND t.response_met IS NOT NULL)::int AS "responseTotal", count(*) FILTER (WHERE s.resolved AND t.response_met)::int AS "responseMet",
  count(*) FILTER (WHERE s.resolved AND t.resolution_met IS NOT NULL)::int AS "resolutionTotal", count(*) FILTER (WHERE s.resolved AND t.resolution_met)::int AS "resolutionMet",
  count(*) FILTER (WHERE s.resolved AND t.reopen_count = 0 AND t.handoff_count = 0)::int AS "firstTime", count(*) FILTER (WHERE s.resolved AND t.reopen_count > 0)::int AS reopened,
  count(*) FILTER (WHERE s.backlog)::int AS backlog, count(s.score)::int AS ratings, round(avg(s.score), 2)::text AS "averageScore"`;

async function report(c: Client, q: Query) {
  const params = [q.from, q.to, q.partnerId ?? null, q.categoryId ?? null];
  // Tage gelten in der Zeitzone des Mandanten; der Bis-Tag zählt mit
  const base = `WITH range AS (SELECT $1::date::timestamp AT TIME ZONE n.time_zone AS a, ($2::date + 1)::timestamp AT TIME ZONE n.time_zone AS b, n.time_zone FROM tenant n WHERE n.id = current_tenant()),
    s AS (SELECT t.id, r.time_zone, t.created_at >= r.a AND t.created_at < r.b AS created, t.resolved_at >= r.a AND t.resolved_at < r.b AS resolved,
        t.created_at < r.b AND coalesce(t.resolved_at, t.closed_at, 'infinity') >= r.b AS backlog,
        (SELECT avg(x.score) FROM ticket_rating x WHERE x.task_id = t.id AND x.created_at >= r.a AND x.created_at < r.b) AS score
      FROM task t, range r WHERE t.created_at < r.b AND ($3::uuid IS NULL OR t.partner_id = $3) AND ($4::uuid IS NULL OR t.category_id = $4) AND t.duplicate_of IS NULL)`;
  const total = (await c.query(`${base} SELECT ${METRICS} FROM s JOIN task t ON t.id = s.id`, params)).rows[0];
  const group = q.group ?? "month";
  const rows = group === "month"
    // Je Monat eigene Grenzen, damit der Rückstand zum Monatsende stimmt
    ? (await c.query(
      `WITH months AS (SELECT m::date AS first, greatest(m::date, $1::date)::timestamp AT TIME ZONE n.time_zone AS a, (least((m + interval '1 month')::date, $2::date + 1))::timestamp AT TIME ZONE n.time_zone AS b
         FROM tenant n, generate_series(date_trunc('month', $1::date), $2::date, interval '1 month') m WHERE n.id = current_tenant()),
       s AS (SELECT t.id, r.first, t.created_at >= r.a AND t.created_at < r.b AS created, t.resolved_at >= r.a AND t.resolved_at < r.b AS resolved, t.created_at < r.b AND coalesce(t.resolved_at, t.closed_at, 'infinity') >= r.b AS backlog,
           (SELECT avg(x.score) FROM ticket_rating x WHERE x.task_id = t.id AND x.created_at >= r.a AND x.created_at < r.b) AS score
         FROM months r JOIN task t ON t.created_at < r.b AND ($3::uuid IS NULL OR t.partner_id = $3) AND ($4::uuid IS NULL OR t.category_id = $4) AND t.duplicate_of IS NULL)
       SELECT m.first::text AS key, to_char(m.first, 'MM/YYYY') AS label, greatest(m.first, $1::date)::text AS from, least((m.first + interval '1 month')::date - 1, $2::date)::text AS to, ${METRICS}
       FROM months m LEFT JOIN s ON s.first = m.first LEFT JOIN task t ON t.id = s.id GROUP BY m.first ORDER BY m.first`, params)).rows
    : (await c.query(
      `${base} SELECT ${group === "partner" ? "g.id::text AS key, g.name AS label" : "coalesce(g.id::text, '') AS key, coalesce(g.name, '') AS label"}, $1::text AS from, $2::text AS to, ${METRICS}
       FROM s JOIN task t ON t.id = s.id LEFT JOIN ${group === "partner" ? "business_partner g ON g.id = t.partner_id" : "ticket_category g ON g.id = t.category_id"}
       GROUP BY g.id, g.name HAVING bool_or(s.created OR s.resolved OR s.backlog) OR count(s.score) > 0 ORDER BY lower(g.name) NULLS LAST`, params)).rows;
  // Grenzen als Zeitpunkte für den Absprung in die Ticketliste
  const range = (await c.query("SELECT $1::date::timestamp AT TIME ZONE time_zone AS start, ($2::date + 1)::timestamp AT TIME ZONE time_zone AS end FROM tenant", [q.from, q.to])).rows[0];
  const scores = (await c.query(
    `SELECT x.score, count(*)::int AS n FROM ticket_rating x JOIN task t ON t.id = x.task_id WHERE x.created_at >= $1 AND x.created_at < $2 AND ($3::uuid IS NULL OR t.partner_id = $3) AND ($4::uuid IS NULL OR t.category_id = $4) GROUP BY x.score`,
    [range.start, range.end, q.partnerId ?? null, q.categoryId ?? null])).rows;
  const outcomes = (await c.query(
    `SELECT coalesce(t.outcome, 'none') AS outcome, count(*)::int AS count FROM task t WHERE t.resolved_at >= $1 AND t.resolved_at < $2 AND ($3::uuid IS NULL OR t.partner_id = $3) AND ($4::uuid IS NULL OR t.category_id = $4) AND t.duplicate_of IS NULL GROUP BY 1 ORDER BY 2 DESC, 1`,
    [range.start, range.end, q.partnerId ?? null, q.categoryId ?? null])).rows;
  return { group, range, outcomes, total, rows, scores: [5, 4, 3, 2, 1].map((score) => ({ score, count: scores.find((s) => s.score === score)?.n ?? 0 })) };
}
function check(q: Query) {
  assertPeriod(q.from, q.to);
}

export function qualityRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const config = { permission: "ticket.internal" };
  app.get("/api/v1/itsm/quality", { config, schema: { tags: ["itsm"], summary: "Fristerfüllung, Erstlösung, Wiedereröffnung, Rückstand und Zufriedenheit", querystring } }, async (req) => {
    const q = req.query as Query;
    check(q);
    return db.asPrincipal(requirePrincipal(req), (c) => report(c, q));
  });
  app.get("/api/v1/itsm/quality.csv", { config, schema: { tags: ["itsm"], summary: "Qualitätsbericht als CSV", querystring } }, async (req, reply) => {
    const p = requirePrincipal(req), q = req.query as Query;
    check(q);
    const en = pickLang(req.headers["accept-language"]) === "en";
    const { rows, total, group } = await db.asPrincipal(p, async (c) => {
      const r = await report(c, q);
      await audit(c, p.tenantId, p.userId, "export", "task", null, { report: "quality", from: q.from, to: q.to, rows: r.rows.length });
      return r;
    });
    const percent = (part: number, all: number) => (all ? (Math.round((part * 1000) / all) / 10).toFixed(1).replace(".", en ? "." : ",") : "");
    const score = (v: string | null) => (v ?? "").replace(".", en ? "." : ",");
    const head = en
      ? [{ month: "Month", partner: "Customer", category: "Category" }[group], "Created", "Resolved", "Response met %", "Resolution met %", "First time fix %", "Reopened %", "Backlog", "Ratings", "Average score"]
      : [{ month: "Monat", partner: "Kunde", category: "Kategorie" }[group], "Angelegt", "Gelöst", "Reaktionsfrist erfüllt %", "Lösungsfrist erfüllt %", "Erstlösung %", "Wiedereröffnet %", "Rückstand", "Bewertungen", "Durchschnitt"];
    const line = (label: string, r: typeof total) => [label, r.created, r.resolved, percent(r.responseMet, r.responseTotal), percent(r.resolutionMet, r.resolutionTotal), percent(r.firstTime, r.resolved), percent(r.reopened, r.resolved), r.backlog, r.ratings, score(r.averageScore)].map(String);
    const csv = toCsv([head, ...rows.map((r) => line(r.label || (en ? "No category" : "Ohne Kategorie"), r)), line(en ? "Total" : "Gesamt", total)]);
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="service-qualitaet-${q.from}-${q.to}.csv"`).send(`\uFEFF${csv}`);
  });
}
