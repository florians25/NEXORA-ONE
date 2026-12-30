import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { addDays, allowedOrderTransitions, allowedTransitions, localDay, startOfDay } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { requirePrincipal } from "../auth.ts";
import { ownReceipts } from "../finance/receipts.ts";
import { repairsForDevice } from "../repair/mobile.ts";
import { loadTenant } from "../scheduling.ts";
import { openWork } from "../ticket-work-link.ts";
import { current } from "../worktime.ts";
import { timerState } from "../time.ts";

/** Zeitraum und Obergrenzen halten den Bestand auf dem Gerät klein: nur, was die Person für ihre Arbeit braucht. */
const DAYS_BACK = 1, DAYS_AHEAD = 14, MAX_ORDERS = 60, MAX_TICKETS = 60, MESSAGES = 15, MAX_STOCK = 500, MAX_PARTNERS = 1000;

async function snapshot(c: Client, p: Principal) {
  const has = (permission: string) => p.permissions.has(permission);
  const list = async (sql: string, ...values: unknown[]) => (await c.query(sql, values)).rows;
  const group = (rows: Record<string, unknown>[], key: string) => Map.groupBy(rows, (r) => r[key] as string);
  const strip = (rows: Record<string, unknown>[] | undefined, key: string) => (rows ?? []).map(({ [key]: _, ...rest }) => rest);

  const tz = (await loadTenant(c, p)).time_zone, today = localDay(Date.now(), tz);
  const [from, to] = [new Date(startOfDay(addDays(today, -DAYS_BACK), tz)), new Date(startOfDay(addDays(today, DAYS_AHEAD), tz))];
  const timer = (await timerState(c, p)).active;

  const appointments = await list(
    `SELECT a.id, a.version, a.order_id AS "orderId", a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.status, a.note, a.customer_state AS "customerState",
            ARRAY(SELECT t.user_name FROM appointment_technician t WHERE t.appointment_id = a.id ORDER BY lower(t.user_name)) AS technicians
     FROM appointment a WHERE a.status <> 'cancelled' AND a.starts_at < $3 AND a.ends_at > $2
       AND EXISTS (SELECT 1 FROM appointment_technician t WHERE t.appointment_id = a.id AND t.user_id = $1) ORDER BY a.starts_at, a.id`, p.userId, from, to);
  // Eigene Termine zuerst, dann laufender Timer und eigene offene Aufträge; die Obergrenze trifft so nie den heutigen Tag
  const orders = await list(
    `SELECT o.id, o.version, o.number, o.title, o.type, o.status, o.priority, o.description, o.internal_note AS "internalNote", o.due_on::text AS "dueOn", o.planned_minutes AS "plannedMinutes",
            o.work_summary AS "workSummary", o.partner_id AS "partnerId", o.task_id AS "ticketId", k.number AS "ticketNumber", o.origin_id AS "originId", v.number AS "originNumber",
            CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'name', s.name, 'street', s.street, 'postalCode', s.postal_code, 'city', s.city, 'phone', s.phone, 'accessNote', s.access_note) END AS site,
            CASE WHEN x.id IS NOT NULL THEN jsonb_build_object('name', trim(x.first_name || ' ' || x.last_name), 'phone', coalesce(nullif(x.mobile, ''), x.phone), 'email', x.email) END AS contact
     FROM service_order o LEFT JOIN task k ON k.id = o.task_id LEFT JOIN site s ON s.id = o.site_id LEFT JOIN contact x ON x.id = o.contact_id LEFT JOIN service_order v ON v.id = o.origin_id
     WHERE o.id = ANY($2::uuid[]) OR (o.lead_id = $1 AND o.status IN ('new', 'scheduled', 'in_progress', 'on_hold', 'completed') AND (o.status <> 'completed' OR o.completed_at > now() - interval '7 days'))
     ORDER BY o.id = ANY($2::uuid[]) DESC, o.priority, o.due_on NULLS LAST, o.created_at, o.id LIMIT $3`,
    p.userId, [...new Set([...(timer?.orderId ? [timer.orderId] : []), ...appointments.map((a) => a.orderId)])], MAX_ORDERS + 1);
  const moreOrders = orders.length > MAX_ORDERS;
  if (moreOrders) orders.length = MAX_ORDERS;
  const ids = orders.map((o) => o.id as string);

  const per = async (sql: string) => group(await list(sql, ids), "orderId");
  const items = await per(`SELECT order_id AS "orderId", id, version, position, kind, title, required, state, result, done_by_name AS "doneByName" FROM service_order_item WHERE order_id = ANY($1) ORDER BY position, created_at, id`);
  const positions = await per(`SELECT order_id AS "orderId", id, version, kind, description, quantity::text AS quantity, unit, billable, incurred_on::text AS "incurredOn" FROM service_order_position WHERE order_id = ANY($1) ORDER BY incurred_on, created_at, id`);
  const assets = await per(`SELECT x.order_id AS "orderId", i.id, i.number, i.name, i.type, i.serial_number AS "serialNumber" FROM service_order_ci x JOIN configuration_item i ON i.id = x.ci_id WHERE x.order_id = ANY($1) ORDER BY lower(i.name), i.id`);
  const reports = await per(
    `SELECT r.order_id AS "orderId", r.id, r.number, r.report_version AS "reportVersion", r.sha256, r.created_at AS "createdAt", f.name AS "confirmedBy", f.created_at AS "confirmedAt"
     FROM service_report r LEFT JOIN service_report_confirmation f ON f.report_id = r.id WHERE r.order_id = ANY($1) ORDER BY r.report_version DESC`);
  // Der Postausgang weiß, ob die E-Mail inzwischen hinaus ist
  const notices = await per(
    `SELECT n.order_id AS "orderId", n.id, n.kind, n.minutes, n.arrival_at AS "arrivalAt", coalesce(m.status, n.outcome) AS outcome, n.created_by_name AS "by", n.created_at AS "at"
     FROM service_order_notice n LEFT JOIN mail_outbound m ON m.event_key = 'visit-news:' || n.id WHERE n.order_id = ANY($1) ORDER BY n.created_at DESC, n.id`);
  const times = await per(
    `SELECT e.order_id AS "orderId", e.id, e.day::text AS day, u.display_name AS "userName", y.name AS activity, e.status, e.work_seconds AS "workSeconds", e.travel_seconds AS "travelSeconds", e.description
     FROM time_entry e JOIN app_user u ON u.id = e.user_id JOIN activity_type y ON y.id = e.activity_type_id WHERE e.order_id = ANY($1) AND ${has("time.read") ? "true" : "e.user_id = current_actor()"} ORDER BY e.day DESC, e.created_at DESC, e.id`);
  const material = has("stock.read") ? await per(
    `SELECT m.document_id AS "orderId", m.id, m.kind, m.product_id AS "productId", m.product_number AS "productNumber", m.product_name AS "productName", m.quantity::text AS quantity, m.unit, coalesce(m.from_code, m.to_code) AS location,
            coalesce(m.from_location_id, m.to_location_id) AS "locationId", m.serial_number AS serial, (SELECT coalesce(sum(r.quantity), 0)::text FROM stock_movement r WHERE r.origin_id = m.id) AS returned
     FROM stock_movement_list m WHERE m.document_type = 'service_order' AND m.document_id = ANY($1) AND m.kind NOT IN ('reserve', 'release') ORDER BY m.seq DESC`) : new Map();
  const reservations = has("stock.read") ? await per(
    `SELECT r.service_order_id AS "orderId", r.id, r.product_id AS "productId", p.number AS "productNumber", p.name AS "productName", p.tracking, r.open_quantity::text AS quantity, p.unit, r.location_id AS "locationId", l.code AS location, s.number AS serial
     FROM stock_reservation r JOIN product p ON p.id = r.product_id JOIN stock_location l ON l.id = r.location_id LEFT JOIN stock_serial s ON s.id = r.serial_id
     WHERE r.service_order_id = ANY($1) AND r.open_quantity > 0 ORDER BY r.created_at, r.id`) : new Map();

  const tickets = has("ticket.internal") ? await list(
    `SELECT t.id, t.version, t.number, t.type, t.title, t.description, t.status, t.wait_reason AS "waitReason", t.priority, t.due_at AS "dueAt", t.unanswered, t.partner_id AS "partnerId",
            t.assignee_id = $1 IS TRUE AS mine, t.created_at AS "createdAt"
     FROM task t WHERE t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled') AND (t.assignee_id = $1 OR t.assignee_id IS NULL)
     ORDER BY t.assignee_id = $1 IS TRUE DESC, t.priority, t.due_at NULLS LAST, t.created_at, t.id LIMIT $2`, p.userId, MAX_TICKETS + 1) : [];
  const moreTickets = tickets.length > MAX_TICKETS;
  if (moreTickets) tickets.length = MAX_TICKETS;
  const messages = group(await list(
    `SELECT m."ticketId", m.id, m.visibility, m.body, m."fromCustomer", m."authorName", m."createdAt" FROM
       (SELECT task_id AS "ticketId", id, seq, visibility, left(body, 4000) AS body, from_customer AS "fromCustomer", author_name AS "authorName", created_at AS "createdAt", row_number() OVER (PARTITION BY task_id ORDER BY seq DESC) AS n
        FROM task_message WHERE task_id = ANY($1)) m WHERE m.n <= $2 ORDER BY m.seq`, tickets.map((t) => t.id), MESSAGES), "ticketId");

  // Beim Lösen nennt die App, was noch offen ist
  const work = await openWork(c, p, tickets.map((t) => t.id as string));

  const { repairs, more: moreRepairs } = has("repair.read") ? await repairsForDevice(c, p) : { repairs: [], more: false };

  // Kontaktdaten nur zu laufenden Vorgängen; sonst genügen Name und Nummer, um ohne Verbindung etwas für einen Kunden anzulegen
  const partners = await list(
    `SELECT id, number, name, CASE WHEN id = ANY($1) THEN phone ELSE '' END AS phone, CASE WHEN id = ANY($1) THEN email ELSE '' END AS email, status = 'blocked' AS blocked FROM business_partner
     WHERE id = ANY($1) OR $2 AND is_customer AND status = 'active' ORDER BY id = ANY($1) DESC, lower(name), id LIMIT $3`,
    [...new Set([...orders, ...tickets, ...repairs].map((r) => r.partnerId as string))], has("partner.read"), MAX_PARTNERS);

  const locations = has("stock.read") ? await list(`SELECT id, code, name, kind, user_id = $1 IS TRUE AS own FROM stock_location WHERE active AND kind IN ('warehouse', 'bin', 'vehicle', 'workshop') ORDER BY user_id = $1 IS TRUE DESC, code`, p.userId) : [];
  const stock = has("stock.read") ? await list(
    `SELECT b.product_id AS "productId", p.number, p.name, p.unit, p.tracking, b.location_id AS "locationId", sum(b.quantity)::text AS quantity
     FROM stock_balance b JOIN product p ON p.id = b.product_id JOIN stock_location l ON l.id = b.location_id
     WHERE l.user_id = $1 AND l.active AND b.state = 'available' AND b.quantity > 0 GROUP BY b.product_id, p.number, p.name, p.unit, p.tracking, b.location_id ORDER BY lower(p.name), b.product_id LIMIT $2`, p.userId, MAX_STOCK) : [];


  return {
    today, timeZone: tz, user: { id: p.userId, name: (await list("SELECT display_name AS name FROM app_user WHERE id = $1", p.userId))[0]!.name },
    permissions: [...p.permissions].sort(), truncated: { orders: moreOrders, tickets: moreTickets, repairs: moreRepairs }, timer,
    activityTypes: await list("SELECT id, name, billable FROM activity_type WHERE active ORDER BY lower(name), id"),
    appointments,
    orders: orders.map((o) => ({
      ...o, transitions: allowedOrderTransitions(o.status, { external: false, permissions: p.permissions }),
      items: strip(items.get(o.id), "orderId"), positions: strip(positions.get(o.id), "orderId"), assets: strip(assets.get(o.id), "orderId"), reports: strip(reports.get(o.id), "orderId"), notices: strip(notices.get(o.id), "orderId").slice(0, 10),
      times: strip(times.get(o.id), "orderId"), material: strip(material.get(o.id), "orderId"), reservations: strip(reservations.get(o.id), "orderId"),
    })),
    tickets: tickets.map((t) => ({ ...t, transitions: allowedTransitions(t.type, t.status, { external: false, permissions: p.permissions }), messages: strip(messages.get(t.id), "ticketId"), openWork: (work.get(t.id as string) ?? []).map(({ kind, number }) => ({ kind, number })) })),
    partners, locations, stock, repairs, receipts: has("receipt.submit") ? await ownReceipts(c, p) : [],
    // Ohne Minutenzähler: sonst wäre der Stand jede Minute neu und nie mit 304 beantwortet
    ...(has("worktime.own") ? { worktime: (({ state, ...x }) => ({ state, since: "since" in x ? x.since : null, breakSince: "breakSince" in x ? x.breakSince : null }))(await current(c, p)) } : {}),
  };
}

/** Liefert einen Stand mit Prüfsumme als ETag; unverändert genügt 304. */
export function sendState(req: FastifyRequest, reply: FastifyReply, state: object) {
  const body = JSON.stringify(state), tag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  reply.header("etag", tag).header("x-server-time", new Date().toISOString()).header("cache-control", "private, no-store");
  if (req.headers["if-none-match"] === tag) return reply.code(304).send();
  return reply.header("content-type", "application/json; charset=utf-8").send(body);
}

export function snapshotRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/mobile/snapshot", {
    config: { permission: "order.internal", feature: "mobile_app" },
    schema: {
      tags: ["mobile"], summary: "Kompakter Arbeitsstand der Person zum Lesen ohne Verbindung",
      description: "Eigene Einsätze von gestern bis in 14 Tagen, eigene Aufträge, eigene und freie Tickets, Bestand am eigenen Lagerort, offene Reparaturen. Mit If-None-Match antwortet der Server 304, wenn sich nichts geändert hat. x-server-time nennt die Uhrzeit des Servers.",
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return sendState(req, reply, await db.asPrincipal(p, (c) => snapshot(c, p)));
  });
}
