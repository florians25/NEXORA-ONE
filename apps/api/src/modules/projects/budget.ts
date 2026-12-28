import { add, budgetFigures, compare, subtract, sumOf, type BudgetFigures } from "@nexora/domain";
import type { Client } from "../../db.ts";
import type { ProjectRow } from "./store.ts";

// Plan-Ist-Vergleich je Phase. Alle Zahlen hier sind intern und verlangen project.internal.

const ZERO = "0.00";
/** Vorgänge des Projekts samt der Phase, zu der jeder Eintrag zählt. $1 = Projekt */
const BASE = `phases AS (
    SELECT i.id, CASE WHEN i.kind = 'phase' THEN i.id WHEN a.kind = 'phase' THEN a.id WHEN b.kind = 'phase' THEN b.id END AS phase
    FROM project_item i LEFT JOIN project_item a ON a.id = i.parent_id LEFT JOIN project_item b ON b.id = a.parent_id WHERE i.project_id = $1),
  linked AS (
    SELECT o.id AS order_id, l.project_item_id AS item FROM project_link l JOIN service_order o ON o.id = l.order_id WHERE l.project_id = $1
    UNION ALL SELECT o.id, l.project_item_id FROM project_link l JOIN service_order o ON o.task_id = l.task_id
      WHERE l.project_id = $1 AND NOT EXISTS (SELECT 1 FROM project_link x WHERE x.order_id = o.id)),
  entries AS (
    SELECT e.*, coalesce(e.project_item_id, k.item, t.project_item_id) AS item FROM time_entry e LEFT JOIN linked k ON k.order_id = e.order_id
      LEFT JOIN project_link t ON t.project_id = $1 AND t.task_id = e.task_id
    WHERE e.status <> 'rejected' AND e.id IN (SELECT x.id FROM time_entry x WHERE x.project_id = $1 UNION ALL SELECT x.id FROM time_entry x JOIN linked y ON y.order_id = x.order_id
      UNION ALL SELECT x.id FROM time_entry x JOIN project_link y ON y.task_id = x.task_id WHERE y.project_id = $1))`;
const phaseOf = (column: string) => `(SELECT f.phase FROM phases f WHERE f.id = ${column})`;

export interface BudgetRow extends BudgetFigures {
  phaseId: string | null; name: string; plannedMinutes: number; actualMinutes: number; remainingMinutes: number;
  planned: { labour: string; material: string; external: string }; spent: { labour: string; material: string; external: string }; ordered: { material: string; external: string }; revenue: string; etag: string | null;
}
export interface BudgetLine { kind: "material" | "external"; name: string; day: string; amount: string | null; source: string; reference: string; type: string; id: string | null; phase: string | null }

export async function projectBudget(c: Client, project: ProjectRow) {
  const query = async <T>(sql: string): Promise<T[]> => (await c.query(`WITH ${BASE} ${sql}`, [project.id])).rows;
  // Sätze einmal je Abfrage auflösen, nicht je Zeiteintrag
  const labour = await query<{ phase: string | null; minutes: number; cost: string; unrated: number }>(
    `, rates AS MATERIALIZED (SELECT user_id, valid_from, valid_to, rate FROM internal_rate_span) SELECT ${phaseOf("e.item")} AS phase, round(sum(e.work_seconds + e.travel_seconds) / 60.0)::int AS minutes,
            coalesce(sum(round((e.work_seconds + e.travel_seconds) * r.rate / 3600, 2)), 0)::numeric(14,2) AS cost, count(*) FILTER (WHERE r.rate IS NULL AND e.work_seconds + e.travel_seconds > 0)::int AS unrated
     FROM entries e LEFT JOIN rates r ON r.user_id = e.user_id AND e.day >= r.valid_from AND (r.valid_to IS NULL OR e.day < r.valid_to) GROUP BY 1`);
  const spent = await query<BudgetLine>(
    `SELECT 'material' AS kind, a.name, (m.created_at AT TIME ZONE 'Europe/Berlin')::date::text AS day, (m.unit_cost * (m.quantity - coalesce(b.quantity, 0)))::numeric(14,2) AS amount, 'stock' AS source, o.number AS reference, 'service_order' AS type, o.id, ${phaseOf("k.item")} AS phase
     FROM stock_movement m JOIN linked k ON k.order_id = m.document_id JOIN service_order o ON o.id = k.order_id JOIN product a ON a.id = m.product_id
       LEFT JOIN LATERAL (SELECT sum(quantity) AS quantity FROM stock_movement x WHERE x.origin_id = m.id AND x.kind = 'issue_return') b ON true
     WHERE m.document_type = 'service_order' AND m.kind IN ('issue_service', 'issue_warranty', 'issue_consumable') AND m.quantity > coalesce(b.quantity, 0)
       AND NOT EXISTS (SELECT 1 FROM stock_movement x WHERE x.reverses_id = m.id)
     UNION ALL SELECT 'material', a.name, (m.created_at AT TIME ZONE 'Europe/Berlin')::date::text, (CASE WHEN m.kind = 'delivery_return' THEN -1 ELSE 1 END * m.unit_cost * m.quantity)::numeric(14,2), 'delivery', d.number, 'delivery', d.id, NULL::uuid
     FROM delivery d JOIN stock_movement m ON m.document_type = 'delivery' AND m.document_id = d.id JOIN product a ON a.id = m.product_id JOIN delivery_item v ON v.id = m.document_item_id JOIN sales_item w ON w.id = v.sales_item_id
     WHERE w.document_id = (SELECT source_document_id FROM project WHERE id = $1) AND m.kind IN ('delivery', 'delivery_return') AND NOT EXISTS (SELECT 1 FROM stock_movement x WHERE x.reverses_id = m.id)
     UNION ALL SELECT CASE WHEN x.kind = 'material' THEN 'material' ELSE 'external' END, x.description, x.incurred_on::text, x.cost::numeric(14,2), 'position', o.number, 'service_order', o.id, ${phaseOf("k.item")}
     FROM service_order_position x JOIN linked k ON k.order_id = x.order_id JOIN service_order o ON o.id = x.order_id WHERE x.cost IS NOT NULL
     UNION ALL SELECT CASE WHEN i.category = 'goods' THEN 'material' ELSE 'external' END, i.name, l.service_from::text, l.amount, 'invoice', s.number, 'supplier_invoice', s.id, ${phaseOf("coalesce(l.project_item_id, k.item)")}
     FROM cost_allocation_line l JOIN cost_allocation a ON a.id = l.allocation_id AND a.status = 'approved' JOIN supplier_invoice_item i ON i.id = a.invoice_item_id JOIN supplier_invoice s ON s.id = i.invoice_id
       LEFT JOIN linked k ON k.order_id = l.order_id WHERE l.id IN (SELECT id FROM cost_allocation_line WHERE project_id = $1 UNION ALL SELECT x.id FROM cost_allocation_line x JOIN linked y ON y.order_id = x.order_id WHERE x.project_id IS NULL)
     UNION ALL SELECT x.kind, x.name, x.day::text, x.amount, 'manual', '', 'project_cost', x.id, ${phaseOf("x.item_id")} FROM project_cost x WHERE x.project_id = $1
     ORDER BY 3 DESC, 2`);
  const ordered = await query<BudgetLine & { linkId: string; etag: string }>(
    `SELECT x.id AS "linkId", 'W/"' || x.version || '"' AS etag, x.kind, i.name, h.order_date::text AS day, 'purchase_order' AS source, h.number AS reference, 'purchase_order' AS type, h.id, ${phaseOf("x.item_id")} AS phase,
            CASE WHEN h.status IN ('draft', 'approval', 'cancelled') THEN 0 ELSE greatest(0, round(i.net_amount * (i.quantity - i.closed_quantity) / i.quantity, 2) - coalesce((SELECT sum(l.amount) FROM cost_allocation_line l
              JOIN cost_allocation a ON a.id = l.allocation_id AND a.status = 'approved' JOIN supplier_invoice_item s ON s.id = a.invoice_item_id WHERE s.order_item_id = i.id AND l.project_id = $1), 0)) END::numeric(14,2) AS amount
     FROM project_commitment x JOIN purchase_order_item i ON i.id = x.order_item_id JOIN purchase_order h ON h.id = i.order_id WHERE x.project_id = $1 ORDER BY h.order_date DESC, i.position`);
  const plans = await query<{ item_id: string | null; minutes: number; labour: string; material: string; external: string; revenue: string; version: number }>("SELECT item_id, minutes, labour, material, external, revenue, version FROM project_budget WHERE project_id = $1");
  const rest = await query<{ phase: string | null; minutes: number }>(
    `SELECT ${phaseOf("i.id")} AS phase, coalesce(sum(ceil(i.effort_minutes * (100 - i.progress) / 100.0)), 0)::int AS minutes FROM project_item i WHERE i.project_id = $1 AND i.kind = 'task' AND i.status NOT IN ('done', 'cancelled') GROUP BY 1`);
  const phases = (await c.query("SELECT id, name FROM project_item WHERE project_id = $1 AND kind = 'phase' ORDER BY position, created_at", [project.id])).rows as { id: string; name: string }[];
  // Satz für den Restaufwand: der heute allgemein gültige
  const rate = (await c.query("SELECT rate FROM internal_rate WHERE user_id IS NULL AND qualification_id IS NULL AND valid_from <= (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY valid_from DESC LIMIT 1")).rows[0]?.rate as string | undefined;
  const amountOf = (list: BudgetLine[], kind: string, phase: string | null) => sumOf(list.filter((x) => x.kind === kind && x.phase === phase).map((x) => x.amount ?? "0"));

  const row = (phaseId: string | null, name: string): BudgetRow => {
    const b = plans.find((x) => x.item_id === phaseId), l = labour.find((x) => x.phase === phaseId), remaining = project.status === "completed" || project.status === "cancelled" ? 0 : rest.find((x) => x.phase === phaseId)?.minutes ?? 0;
    const planned = { labour: b?.labour ?? ZERO, material: b?.material ?? ZERO, external: b?.external ?? ZERO }, revenue = b?.revenue ?? ZERO;
    const actual = { labour: l?.cost ?? ZERO, material: amountOf(spent, "material", phaseId), external: amountOf(spent, "external", phaseId) };
    const open = { material: amountOf(ordered, "material", phaseId), external: amountOf(ordered, "external", phaseId) };
    return {
      phaseId, name, plannedMinutes: b?.minutes ?? 0, actualMinutes: l?.minutes ?? 0, remainingMinutes: remaining, planned, spent: actual, ordered: open, revenue, etag: b ? `W/"${b.version}"` : null,
      ...budgetFigures({ plan: { ...planned, revenue }, actual, committed: open, remainingMinutes: remaining, rate: rate ?? "0" }, project.warn_percent),
    };
  };
  const rows = [...phases.map((f) => row(f.id, f.name)), row(null, "")].filter((r) => r.phaseId || r.etag || compare(r.actual, "0") || compare(r.committed, "0") || r.actualMinutes || r.remainingMinutes);
  const change = (await c.query("SELECT coalesce(sum(cost_effect), 0)::numeric(14,2) AS cost, coalesce(sum(revenue_effect), 0)::numeric(14,2) AS revenue FROM project_change WHERE project_id = $1 AND status = 'approved'", [project.id])).rows[0] as { cost: string; revenue: string };
  const sum = (pick: (r: BudgetRow) => string) => sumOf(rows.map(pick));
  // Genehmigte Änderungen erhöhen den Gesamtplan, nicht eine einzelne Phase
  const total = budgetFigures({
    plan: { labour: sum((r) => r.planned.labour), material: sum((r) => r.planned.material), external: add(sum((r) => r.planned.external), change.cost), revenue: ZERO },
    actual: { labour: sum((r) => r.spent.labour), material: sum((r) => r.spent.material), external: sum((r) => r.spent.external) },
    committed: { material: sum((r) => r.ordered.material), external: sum((r) => r.ordered.external) }, remainingMinutes: rows.reduce((n, r) => n + r.remainingMinutes, 0), rate: rate ?? "0",
  }, project.warn_percent);
  const revenue = (await query<{ billed: string; invoiced: string; blocked: string }>(
    `SELECT coalesce(sum(b.net_amount), 0)::numeric(14,2) AS billed, coalesce(sum(b.net_amount) FILTER (WHERE b.status = 'invoiced'), 0)::numeric(14,2) AS invoiced, coalesce(sum(b.net_amount) FILTER (WHERE b.status = 'blocked'), 0)::numeric(14,2) AS blocked
     FROM billable_item b WHERE b.status <> 'cancelled' AND coalesce(b.split_from, b.id) IN (
       SELECT id FROM billable_item WHERE reference_type = 'project' AND reference_id = $1
       UNION ALL SELECT x.id FROM billable_item x JOIN linked y ON x.reference_type = 'service_order' AND x.reference_id = y.order_id
       UNION ALL SELECT x.id FROM billable_item x JOIN project_link y ON x.reference_type = 'ticket' AND x.reference_id = y.task_id WHERE y.project_id = $1
       UNION ALL SELECT t.billable_id FROM sales_transfer t WHERE t.withdrawn_at IS NULL AND (t.id IN (SELECT transfer_id FROM project_billing WHERE project_id = $1) OR t.id IN (SELECT transfer_id FROM service_settlement WHERE project_id = $1 AND status = 'active')))`))[0]!;
  const plannedRevenue = add(sum((r) => r.revenue), change.revenue);
  return {
    rows, total: { ...total, revenue: plannedRevenue, billed: revenue.billed, invoiced: revenue.invoiced, blocked: revenue.blocked, margin: subtract(plannedRevenue, total.forecast), changeCost: change.cost, changeRevenue: change.revenue,
      plannedMinutes: rows.reduce((n, r) => n + r.plannedMinutes, 0), actualMinutes: rows.reduce((n, r) => n + r.actualMinutes, 0), remainingMinutes: rows.reduce((n, r) => n + r.remainingMinutes, 0) },
    lines: spent, commitments: ordered, rate: rate ?? null, missing: { rate: !rate || labour.some((l) => l.unrated > 0), cost: spent.filter((x) => x.amount === null).length },
  };
}
