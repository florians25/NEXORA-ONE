import { add, ctlAllocate, subtract, type CtlAllocBasis, type CtlAllocLine } from "@nexora/domain";
import type { Client } from "../../db.ts";

// Umlagezyklen und ihre Rechnung für einen Monat, gleich für Ist und Plan.

export interface Cycle { id: string; name: string; position: number; senderId: string; percent: string; basis: CtlAllocBasis; statisticId: string | null; validFrom: string; validTo: string | null; active: boolean; note: string; receivers: { costCenterId: string; percent: string | null }[] }
export const loadCycles = async (c: Client): Promise<(Cycle & { etag: string; statistic: string | null; used: boolean })[]> => (await c.query(
  `SELECT z.id, 'W/"' || z.version || '"' AS etag, z.name, z.position, z.sender_id AS "senderId", z.percent, z.basis, z.statistic_id AS "statisticId", s.name AS statistic, to_char(z.valid_from, 'YYYY-MM') AS "validFrom", to_char(z.valid_to, 'YYYY-MM') AS "validTo", z.active, z.note,
     EXISTS (SELECT 1 FROM ctl_alloc_line l WHERE l.cycle_id = z.id) AS used,
     (SELECT coalesce(jsonb_agg(jsonb_build_object('costCenterId', r.cost_center_id, 'percent', r.percent::text) ORDER BY k.code), '[]') FROM ctl_alloc_receiver r JOIN cost_center k ON k.id = r.cost_center_id WHERE r.cycle_id = z.id) AS receivers
   FROM ctl_alloc_cycle z LEFT JOIN ctl_statistic s ON s.id = z.statistic_id ORDER BY z.position, z.name`)).rows;

export interface Line extends CtlAllocLine { name: string; position: number; basis: CtlAllocBasis }
export const cyclesIn = <T extends Cycle>(cycles: T[], month: string): T[] => cycles.filter((x) => x.active && x.validFrom <= month && (!x.validTo || x.validTo >= month));

/** Verteilt die Kosten eines Monats. `size` liefert die Bezugsgröße einer Kostenstelle nach Umsatz oder Stunden; `empty` nennt Zyklen ohne jede Bezugsgröße. */
export async function allocateMonth(c: Client, month: string, cycles: Cycle[], costs: ReadonlyMap<string | null, string>, size: (center: string, basis: "revenue" | "hours") => string): Promise<{ lines: Line[]; empty: string[] }> {
  const values = new Map((await c.query(`SELECT DISTINCT ON (statistic_id, cost_center_id) statistic_id || '/' || cost_center_id AS key, value::text AS value FROM ctl_statistic_value WHERE valid_from <= $1 ORDER BY statistic_id, cost_center_id, valid_from DESC`, [`${month}-01`])).rows.map((r) => [r.key as string, r.value as string]));
  const weight = (x: Cycle, r: Cycle["receivers"][number]) => (x.basis === "percent" ? r.percent! : x.basis === "statistic" ? values.get(`${x.statisticId}/${r.costCenterId}`) ?? "0" : size(r.costCenterId, x.basis));
  const done = ctlAllocate(costs, cycles.map((x) => ({ id: x.id, sender: x.senderId, percent: x.percent, receivers: x.receivers.map((r) => ({ center: r.costCenterId, weight: weight(x, r) })) }))), byId = new Map(cycles.map((x) => [x.id, x]));
  return { lines: done.lines.map((l): Line => { const x = byId.get(l.cycle)!; return { ...l, name: x.name, position: x.position, basis: x.basis }; }), empty: done.empty.map((id) => byId.get(id)!.name) };
}

interface PlanCenter { month: string; id: string | null; revenue: string; hours: string; overhead: string; internal: string }
/**
 * Umlage der freigegebenen Planwerte je Monat, mit denselben Zyklen und derselben Rechnung wie im Ist. Der Plan kennt keine Stunden:
 * Zyklen nach Stunden verteilen nach den geplanten Personalkosten. Läufe des Ists bleiben unberührt, gespeichert wird nichts.
 */
export async function planAllocations(c: Client, months: string[]) {
  const values = (await c.query(
    `SELECT p.year || '-' || lpad(v.month::text, 2, '0') AS month, v.cost_center_id AS id, coalesce(sum(v.amount) FILTER (WHERE v.metric = 'revenue'), 0)::text AS revenue, coalesce(sum(v.amount) FILTER (WHERE v.metric IN ('labour', 'labour_internal')), 0)::text AS hours,
            coalesce(sum(v.amount) FILTER (WHERE v.metric = 'overhead'), 0)::text AS overhead, coalesce(sum(v.amount) FILTER (WHERE v.metric = 'labour_internal'), 0)::text AS internal
     FROM ctl_plan_value v JOIN ctl_plan p ON p.id = v.plan_id WHERE p.status = 'active' AND p.year || '-' || lpad(v.month::text, 2, '0') = ANY($1) GROUP BY 1, 2`, [months])).rows as PlanCenter[];
  const cycles = await loadCycles(c), lines: Line[] = [], empty = new Set<string>(), used = new Set<string>();
  for (const [month, rows] of [...Map.groupBy(values, (v) => v.month)].sort(([a], [b]) => a.localeCompare(b))) {
    const of = new Map(rows.map((r) => [r.id, r])), own = cyclesIn(cycles, month), done = await allocateMonth(c, month, own, new Map(rows.map((r) => [r.id, add(r.overhead, r.internal)])), (id, basis) => of.get(id)?.[basis] ?? "0");
    lines.push(...done.lines);
    done.empty.forEach((name) => empty.add(name));
    own.filter((x) => x.basis === "hours").forEach((x) => used.add(x.name));
  }
  return { values, lines, empty: [...empty], hours: [...used] };
}
/** Empfang positiv, Abgabe negativ; die Summe über alle Kostenstellen ist null */
export function netAllocations(lines: readonly Line[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of lines) { out.set(l.receiver, add(out.get(l.receiver) ?? "0.00", l.amount)); out.set(l.sender, subtract(out.get(l.sender) ?? "0.00", l.amount)); }
  return out;
}
