import type { Client, Principal } from "../../db.ts";
import { facts, loadRepair, settled } from "./core.ts";
import { transitionsOf } from "./orders.ts";

/** So viele offene Reparaturen trägt die App bei sich; weitere öffnet sie mit Verbindung. */
export const MAX_REPAIRS = 80;

/**
 * Offene Reparaturen für den Arbeitsstand der App, eigene zuerst. Gleiche Feldnamen wie GET /repairs/{id}, aber ohne Preise, Kosten
 * und Voranschläge: Auf einem Gerät liegt nur, was in der Werkstatt gebraucht wird.
 */
export async function repairsForDevice(c: Client, p: Principal): Promise<{ repairs: Record<string, unknown>[]; more: boolean }> {
  const rows = (await c.query(
    `SELECT o.id, o.version, o.number, o.status, o.outcome, o.partner_id AS "partnerId", b.name AS "partnerName", s.name AS "siteName", nullif(trim(concat_ws(' ', k.first_name, k.last_name)), '') AS "contactName", u.display_name AS "assigneeName", o.assignee_id AS "assigneeId",
            t.number AS "taskNumber", o.ci_id AS "ciId", o.device_name AS "deviceName", o.manufacturer, o.model, o.serial_number AS "serialNumber", o.serial_missing_reason AS "serialMissingReason", o.symptom, o.accessories, o.condition, o.backup_duty AS "backupDuty", o.access_duty AS "accessDuty",
            o.vault_reference AS "vaultReference", o.priority, o.storage_place AS "storagePlace", o.promised_on::text AS "promisedOn", o.budget_limit::text AS "budgetLimit", o.diagnosis, o.work_summary AS "workSummary", o.internal_note AS "internalNote", o.billing
     FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN site s ON s.id = o.site_id LEFT JOIN contact k ON k.id = o.contact_id LEFT JOIN app_user u ON u.id = o.assignee_id LEFT JOIN task t ON t.id = o.task_id
     WHERE o.status NOT IN ('handed_over', 'closed', 'cancelled') ORDER BY o.assignee_id = $1 IS TRUE DESC, o.priority, o.promised_on NULLS LAST, o.created_at, o.id LIMIT $2`, [p.userId, MAX_REPAIRS + 1])).rows;
  const more = rows.length > MAX_REPAIRS;
  if (more) rows.length = MAX_REPAIRS;
  if (!rows.length) return { repairs: [], more };

  const ids = rows.map((r) => r.id as string);
  const per = async (sql: string) => {
    const groups = Map.groupBy((await c.query(sql, [ids])).rows as Record<string, unknown>[], (r) => r.repair as string);
    return (id: string) => (groups.get(id) ?? []).map(({ repair: _, ...rest }) => rest);
  };
  const checks = await per(`SELECT order_id AS repair, id, version, phase, title, required, unit, min_value::text AS "minValue", max_value::text AS "maxValue", measured::text, result, note, done_by_name AS "doneBy" FROM repair_check WHERE order_id = ANY($1) ORDER BY phase, position, created_at, id`);
  const labor = await per(`SELECT l.order_id AS repair, l.id, u.display_name AS "userName", l.kind, l.description, l.work_on::text AS "workOn", l.minutes FROM repair_labor l JOIN app_user u ON u.id = l.user_id WHERE l.order_id = ANY($1) ORDER BY l.work_on, l.created_at, l.id`);
  const parts = await per(`SELECT order_id AS repair, id, product_id AS "productId", product_number AS "productNumber", tracking, name, unit, quantity::text, reserved::text, issued::text, greatest(quantity - issued - reserved, 0)::text AS missing, unused::text, unused_reason AS "unusedReason" FROM repair_part_state WHERE order_id = ANY($1) ORDER BY name, id`);
  // Zurückgelegte Teile liegen an einem bestimmten Platz; ohne Verbindung schlägt die App genau diesen vor
  const reserved = await per(
    `SELECT r.repair_order_id AS repair, r.product_id AS "productId", r.location_id AS "locationId", l.code || ' · ' || l.name AS location, s.number AS serial, b.number AS batch, r.open_quantity::text AS quantity, true AS reserved
     FROM stock_reservation r JOIN stock_location l ON l.id = r.location_id LEFT JOIN stock_serial s ON s.id = r.serial_id LEFT JOIN stock_batch b ON b.id = r.batch_id WHERE r.repair_order_id = ANY($1) AND r.open_quantity > 0 ORDER BY r.created_at, r.id`);
  const files = await per(`SELECT order_id AS repair, id, phase, customer_visible AS "customerVisible", file_name AS "fileName", mime_type AS "mimeType", scan_status AS "scanStatus", created_by_name AS "createdBy", created_at AS "createdAt" FROM repair_file WHERE order_id = ANY($1) ORDER BY created_at DESC, id`);
  const events = await per(
    `SELECT repair, id, kind, "to", note, "createdBy", "createdAt" FROM (SELECT order_id AS repair, id, kind, to_status AS "to", left(note, 500) AS note, created_by_name AS "createdBy", created_at AS "createdAt", row_number() OVER (PARTITION BY order_id ORDER BY created_at DESC, id) AS n
       FROM repair_event WHERE order_id = ANY($1)) e WHERE n <= 10 ORDER BY "createdAt" DESC, id`);

  const repairs = [];
  for (const r of rows) {
    const order = await loadRepair(c, r.id), f = await facts(c, order);
    repairs.push({
      ...r, ...transitionsOf(order, f, p), approval: { limit: f.approval.limit, source: f.approval.source, total: f.approval.total, authorised: f.approval.authorised, overBudget: f.approval.overBudget },
      checks: checks(r.id), labor: labor(r.id), parts: parts(r.id), sources: settled(order) ? [] : reserved(r.id), files: files(r.id), events: events(r.id), handover: null,
    });
  }
  return { repairs, more };
}
