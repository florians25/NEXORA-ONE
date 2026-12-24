import type { AssessmentInput } from "@nexora/domain";
import type { Client } from "../../db.ts";

// Verknüpfte Geräte und alles, was über depends_on oder runs_on (auch mittelbar) an ihnen hängt.
// "direct" kennzeichnet die Verknüpfung selbst. Zyklen enden, weil UNION Doppelte verwirft.
export const affectedItems = (change: string) => `WITH RECURSIVE hit AS (
    SELECT l.ci_id AS id, 0 AS depth FROM itsm_link l WHERE l.change_id = ${change} AND l.ci_id IS NOT NULL
    UNION SELECT r.source_id, h.depth + 1 FROM hit h JOIN ci_relation r ON r.target_id = h.id AND r.kind IN ('depends_on', 'runs_on') WHERE h.depth < 10
  ), closure AS (SELECT h.id, min(h.depth) AS depth FROM hit h JOIN configuration_item i ON i.id = h.id AND i.status <> 'retired' GROUP BY h.id)`;

export async function assessmentInput(c: Client, changeId: string, own: Pick<AssessmentInput, "impact" | "tested" | "reversible" | "routine">): Promise<AssessmentInput> {
  const { rows } = await c.query(
    `${affectedItems("$1")} SELECT min(i.criticality)::int AS criticality, count(*)::int AS affected, count(DISTINCT i.partner_id)::int AS partners FROM closure x JOIN configuration_item i ON i.id = x.id`, [changeId]);
  return { ...own, ...rows[0] };
}

export interface ChangeConflict { kind: "same_item" | "dependent_item" | "freeze" | "outside_window"; id: string; number: string; title: string; startsAt: string | null; endsAt: string | null; items: string[] }

/** Hinweise zur Planung: überschneidende Changes an gleichen oder abhängigen Geräten, Sperrzeiten und fehlende Wartungsfenster. */
export async function changeConflicts(c: Client, changeId: string): Promise<ChangeConflict[]> {
  const others = (await c.query(
    `${affectedItems("$1")},
     me AS (SELECT * FROM change_request WHERE id = $1 AND planned_start IS NOT NULL AND planned_end IS NOT NULL),
     other AS (SELECT o.* FROM change_request o, me WHERE o.id <> me.id AND o.status IN ('approval', 'approved', 'implementing') AND tstzrange(o.planned_start, o.planned_end) && tstzrange(me.planned_start, me.planned_end)),
     theirs AS (
       SELECT o.id AS change, l.ci_id AS id, 0 AS depth FROM other o JOIN itsm_link l ON l.change_id = o.id AND l.ci_id IS NOT NULL
       UNION SELECT t.change, r.source_id, t.depth + 1 FROM theirs t JOIN ci_relation r ON r.target_id = t.id AND r.kind IN ('depends_on', 'runs_on') WHERE t.depth < 10)
     SELECT o.id, o.number, o.title, o.planned_start AS "startsAt", o.planned_end AS "endsAt", bool_or(x.depth = 0 AND t.depth = 0) AS same, array_agg(DISTINCT i.name ORDER BY i.name) AS items
     FROM other o JOIN theirs t ON t.change = o.id JOIN closure x ON x.id = t.id JOIN configuration_item i ON i.id = x.id
     WHERE x.depth = 0 OR t.depth = 0 GROUP BY o.id, o.number, o.title, o.planned_start, o.planned_end ORDER BY o.planned_start`, [changeId])).rows;
  // Wochenfenster sind Ortszeit; ein Fenster über Mitternacht gehört zum Wochentag seines Beginns
  const plan = (await c.query(
    `${affectedItems("$1")},
     me AS (SELECT q.planned_start AT TIME ZONE n.time_zone AS s, q.planned_end AT TIME ZONE n.time_zone AS e, n.time_zone FROM change_request q JOIN tenant n ON n.id = q.tenant_id WHERE q.id = $1 AND q.planned_start IS NOT NULL AND q.planned_end IS NOT NULL),
     partners AS (SELECT DISTINCT i.partner_id AS id FROM closure x JOIN configuration_item i ON i.id = x.id),
     rules AS (SELECT w.* FROM maintenance_window w WHERE w.active AND (w.partner_id IS NULL OR w.partner_id IN (SELECT id FROM partners)))
     SELECT 'freeze' AS kind, w.id, w.name, (w.starts_on::timestamp AT TIME ZONE me.time_zone) AS "startsAt", ((w.ends_on + 1)::timestamp AT TIME ZONE me.time_zone) AS "endsAt"
     FROM rules w, me WHERE w.kind = 'freeze' AND tsrange(w.starts_on::timestamp, (w.ends_on + 1)::timestamp) && tsrange(me.s, me.e)
     UNION ALL
     SELECT 'outside_window', NULL, '', NULL, NULL FROM me WHERE EXISTS (SELECT 1 FROM rules WHERE kind = 'window') AND NOT EXISTS (
       SELECT 1 FROM rules w, generate_series((me.s::date - 1)::timestamp, me.s::date::timestamp, interval '1 day') d
       WHERE w.kind = 'window' AND extract(isodow FROM d) = w.weekday
         AND tsrange(d + w.starts_time::time, d + w.ends_time::time + CASE WHEN w.ends_time <= w.starts_time THEN interval '1 day' ELSE interval '0' END, '[]') @> tsrange(me.s, me.e, '[]'))`, [changeId])).rows;
  return [
    ...others.map((o) => ({ kind: o.same ? "same_item" as const : "dependent_item" as const, id: o.id, number: o.number, title: o.title, startsAt: o.startsAt, endsAt: o.endsAt, items: o.items })),
    ...plan.map((w) => ({ kind: w.kind, id: w.id ?? "", number: "", title: w.name, startsAt: w.startsAt, endsAt: w.endsAt, items: [] })),
  ];
}
