import type { Client } from "../../db.ts";

export const UPTIME_DAYS = 90;
/** Verfügbarkeit aus gemessener Zeit und Ausfallzeit; abgerundet, damit ein kurzer Ausfall nie als 100 % erscheint. */
export const PERCENT = (measured: string, down: string) => `(CASE WHEN ${measured} > 0 THEN floor(10000 * greatest(0, 1 - ${down} / ${measured})) / 100 END)::float8`;
/** Heutiger Tag im Kalender des Mandanten */
export const TODAY = "(SELECT (now() AT TIME ZONE n.time_zone)::date FROM tenant n WHERE n.id = current_tenant())";

export interface Uptime { percent: number | null; days: { day: string; percent: number | null }[] }

/**
 * Verfügbarkeit je Dienst der Statusseite für die letzten 90 Tage; Dienste ohne Prüfung fehlen.
 * Hat ein Dienst mehrere Prüfungen, zählt je Tag die mit der geringsten Verfügbarkeit.
 */
export async function uptimeOf(c: Client, componentIds: string[]): Promise<Map<string, Uptime>> {
  const { rows } = await c.query(
    `WITH worst AS (
       SELECT DISTINCT ON (m.component_id, d.day) m.component_id, d.day, d.measured_seconds AS measured, d.down_seconds AS down
       FROM monitor m JOIN monitor_day d ON d.monitor_id = m.id AND d.day > ${TODAY} - $2::int AND d.measured_seconds > 0 WHERE m.component_id = ANY($1)
       ORDER BY m.component_id, d.day, d.down_seconds / d.measured_seconds DESC)
     SELECT k.id, (SELECT ${PERCENT("sum(w.measured)", "sum(w.down)")} FROM worst w WHERE w.component_id = k.id) AS percent,
       (SELECT json_agg(json_build_object('day', to_char(g, 'YYYY-MM-DD'), 'percent', ${PERCENT("w.measured", "w.down")}) ORDER BY g)
        FROM generate_series((${TODAY} - $2::int + 1)::timestamp, ${TODAY}::timestamp, interval '1 day') g LEFT JOIN worst w ON w.component_id = k.id AND w.day = g::date) AS days
     FROM status_component k WHERE k.id = ANY($1) AND EXISTS (SELECT 1 FROM monitor m WHERE m.component_id = k.id)`, [componentIds, UPTIME_DAYS]);
  return new Map(rows.map((r) => [r.id as string, { percent: r.percent as number | null, days: r.days as Uptime["days"] }]));
}
