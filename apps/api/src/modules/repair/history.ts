import type { FastifyInstance } from "fastify";
import { FINAL_STATUSES, serialKey } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { idOf, idParams } from "../rest.ts";

const SERIAL = (column: string) => `upper(regexp_replace(${column}, '\\s', '', 'g'))`;
const LIMIT = 200;
/** Kürzere Nummern sind meist Platzhalter wie „0“ oder „k. A.“ */
const MIN_SERIAL = 4;

/** Alle Vorgänge eines Geräts ($1) in einer Form; jede Art nur mit dem eigenen Leserecht */
const KINDS: { permission: string; sql: string }[] = [
  { permission: "ticket.internal", sql: `SELECT 'ticket' AS kind, t.id, t.number, t.title, t.status, coalesce(t.resolution, '') AS note, t.created_at AS at, coalesce(t.closed_at, t.resolved_at) AS "endedAt" FROM task_ci l JOIN task t ON t.id = l.task_id WHERE l.ci_id = $1` },
  { permission: "repair.read", sql: `SELECT 'repair', o.id, o.number, o.symptom, o.status, coalesce(nullif(o.work_summary, ''), o.diagnosis), o.created_at, coalesce(o.closed_at, o.finished_at) FROM repair_order o WHERE o.ci_id = $1 OR EXISTS (SELECT 1 FROM repair_exchange e WHERE e.order_id = o.id AND e.new_ci_id = $1)` },
  { permission: "order.internal", sql: `SELECT 'order', o.id, o.number, o.title, o.status, '', o.created_at, NULL::timestamptz FROM service_order_ci l JOIN service_order o ON o.id = l.order_id WHERE l.ci_id = $1` },
  { permission: "stock.read", sql: `SELECT 'delivery', d.id, d.number, s.number, d.status, '', coalesce(h.handed_over_at, d.created_at), NULL::timestamptz FROM serial_asset a JOIN stock_serial s ON s.id = a.serial_id JOIN delivery_item_serial x ON x.serial_id = s.id JOIN delivery_item di ON di.id = x.item_id JOIN delivery d ON d.id = di.delivery_id LEFT JOIN delivery_handover h ON h.delivery_id = d.id WHERE a.ci_id = $1 AND d.status = 'posted'` },
  { permission: "ci.internal", sql: `SELECT CASE t.kind WHEN 'issue' THEN 'issue' ELSE 'return' END, t.id, t.number, t.contact_name, '', '', t.handed_over_at, NULL::timestamptz FROM ci_protocol_item l JOIN ci_protocol t ON t.id = l.protocol_id WHERE l.ci_id = $1` },
  // Statuswechsel durch eine Reparatur stehen schon bei der Reparatur
  { permission: "ci.internal", sql: `SELECT 'status', l.id, '', l.reason, l.to_status, '', l.created_at, NULL::timestamptz FROM ci_lifecycle l WHERE l.ci_id = $1 AND l.reason NOT LIKE 'Reparatur %'` },
];
const may = (p: Principal, permission: string) => p.permissions.has(permission as never);
const allowed = (p: Principal) => KINDS.filter((k) => may(p, k.permission)).map((k) => k.sql).join(" UNION ALL ");

async function elsewhere(c: Client, p: Principal, ci: { id: string; serial: string }) {
  const key = serialKey(ci.serial);
  if (key.length < MIN_SERIAL) return [];
  const repairs = may(p, "repair.read");
  return (await c.query(
    `SELECT i.id AS "ciId", NULL::uuid AS "repairId", i.number, i.name, coalesce(b.name, 'Eigenes Gerät') AS "partnerName", i.managed, ${repairs ? "(SELECT count(*)::int FROM repair_order o WHERE o.ci_id = i.id)" : "0"} AS repairs, i.created_at AS at
     FROM configuration_item i LEFT JOIN business_partner b ON b.id = i.partner_id WHERE i.id <> $1 AND i.serial_number <> '' AND ${SERIAL("i.serial_number")} = $2
     ${repairs ? `UNION ALL SELECT NULL, o.id, o.number, o.device_name, b.name, false, 1, o.created_at FROM repair_order o JOIN business_partner b ON b.id = o.partner_id WHERE o.ci_id IS NULL AND o.serial_number <> '' AND ${SERIAL("o.serial_number")} = $2` : ""}
     ORDER BY at DESC LIMIT 20`, [ci.id, key])).rows;
}

/** Vorgänge je Gerät, für die Geräteseite, das Ticket und die App. Nur intern: Kunden sehen ihre Vorgänge in den eigenen Listen. */
export async function deviceHistoryRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

  app.get("/api/v1/configuration-items/:id/history", {
    config: { permission: "ci.read" }, schema: { tags: ["cmdb"], summary: "Alle Vorgänge eines Geräts, neueste zuerst: Tickets, Reparaturen, Aufträge, Lieferung, Übergaben und Statuswechsel; dazu Treffer mit gleicher Seriennummer", params: idParams },
  }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => {
      const ci = (await c.query("SELECT id, number, name, managed, serial_number AS serial FROM configuration_item WHERE id = $1", [idOf(req)])).rows[0];
      if (!ci) throw new AppError(404, "NOT_FOUND");
      const kinds = allowed(p), entries = kinds ? (await c.query(`SELECT * FROM (${kinds}) x ORDER BY at DESC, id LIMIT ${LIMIT + 1}`, [ci.id])).rows : [];
      return { ...ci, entries: entries.slice(0, LIMIT), truncated: entries.length > LIMIT, elsewhere: await elsewhere(c, p, ci) };
    });
  });

  app.get("/api/v1/tickets/:id/devices", {
    config: { permission: "ticket.internal" }, schema: { tags: ["tickets"], summary: "Geräte des Tickets mit ihren früheren Vorgängen und die Reparaturen zum Ticket", params: idParams },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const ticket = (await c.query("SELECT status FROM task WHERE id = $1", [id])).rows[0];
      if (!ticket) throw new AppError(404, "NOT_FOUND");
      const repairs = may(p, "repair.read") ? (await c.query(
        `SELECT o.id, o.number, o.status, o.outcome, o.device_name AS "deviceName", o.ci_id AS "ciId", o.work_summary AS "workSummary", o.promised_on::text AS "promisedOn" FROM repair_order o WHERE o.task_id = $1 ORDER BY o.created_at DESC LIMIT 50`, [id])).rows : [];
      const devices = may(p, "ci.read") ? (await c.query(`SELECT l.id AS "linkId", l.version, i.id, i.number, i.name, i.type, i.managed, i.serial_number AS serial FROM task_ci l JOIN configuration_item i ON i.id = l.ci_id WHERE l.task_id = $1 ORDER BY l.created_at LIMIT 50`, [id])).rows : [];
      const own = new Set([id, ...repairs.map((r) => r.id as string)]), kinds = allowed({ ...p, permissions: new Set([...p.permissions].filter((x) => ["ticket.internal", "repair.read", "order.internal"].includes(x))) });
      for (const d of devices) {
        const earlier = (await c.query(`SELECT * FROM (${kinds}) x ORDER BY at DESC, id LIMIT ${LIMIT}`, [d.id])).rows.filter((x) => !own.has(x.id as string));
        Object.assign(d, { previous: earlier.length, last: earlier[0] ?? null });
      }
      // Ist die Arbeit in der Werkstatt getan, kann das Ticket gelöst werden; der Vorschlag kommt aus dem Bericht
      const open = repairs.some((r) => !["handed_over", "closed", "cancelled"].includes(r.status))
        || !!(await c.query("SELECT 1 FROM service_order WHERE task_id = $1 AND status NOT IN ('completed', 'closed', 'cancelled') LIMIT 1", [id])).rowCount, done = repairs.filter((r) => ["handed_over", "closed"].includes(r.status));
      return { devices, repairs, resolvable: !open && done.length > 0 && !["resolved", ...FINAL_STATUSES].includes(ticket.status), suggestion: done.map((r) => r.workSummary as string).filter(Boolean).join("\n") };
    });
  });
}
