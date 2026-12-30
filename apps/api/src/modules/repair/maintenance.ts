import type { FastifyInstance } from "fastify";
import { add, addDays, beyondLimit, compare, dueOccurrence, isMeasurement, isQuantity, MAINTENANCE_RESULTS, subtract, withinLimits, type CalendarRule } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import type { Job, JobContext } from "../communication/jobs.ts";
import { notifyDecision } from "../communication/notices.ts";
import { nextNumber } from "../fields.ts";
import { applyTemplate } from "../orders.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, invalid, loadProduct, openReservations, releaseReservation, reserveStock, today } from "../supply/core.ts";
import { germanDay, germanNumber, paperTenant, type PaperContent } from "../supply/pdf.ts";
import { createRepair } from "./orders.ts";
import { readPaper, recipient, savePaper, sendPdf } from "./papers.ts";

// Wartung: fällige Aufträge genau einmal erzeugen, verschieben und auslassen nur mit Begründung, Überfälliges eskalieren, Ergebnis festschreiben.

interface PlanRow {
  id: string; version: number; partner_id: string; site_id: string | null; ci_id: string | null; title: string; description: string; planned_minutes: number; checklist_template_id: string | null; due: string; first: string; interval_unit: CalendarRule["unit"]; interval_count: number;
  occurrences: number; lead_days: number; priority: number; order_type: string; trigger_kind: "calendar" | "meter" | "limit"; meter_unit: string; meter_interval: string | null; next_meter: string | null; limit_value: string | null; limit_below: boolean; active: boolean;
}
const PLAN = "SELECT p.*, p.next_due::text AS due, p.first_due::text AS first, p.meter_interval::text AS meter_interval, p.next_meter::text AS next_meter, p.limit_value::text AS limit_value FROM maintenance_plan p";
const ruleOf = (p: PlanRow): CalendarRule => ({ firstDue: p.first, unit: p.interval_unit, count: p.interval_count });
const logPlan = (c: Client, p: Principal, e: { planId: string; orderId?: string | null; kind: "generated" | "postponed" | "skipped" | "escalated"; dueOn: string; newDueOn?: string; meter?: string | null; reason?: string }) =>
  c.query("INSERT INTO maintenance_event (tenant_id, plan_id, service_order_id, kind, due_on, new_due_on, meter_value, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING", [p.tenantId, e.planId, e.orderId ?? null, e.kind, e.dueOn, e.newDueOn ?? null, e.meter ?? null, e.reason?.trim() ?? ""]);

/** Bedarf der Wartung: vorhandene Teile reservieren, fehlende beim Einkauf anfordern. */
async function coverPlanParts(c: Client, p: Principal, plan: PlanRow, orderId: string, dueOn: string) {
  for (const x of (await c.query("SELECT product_id, quantity::text FROM maintenance_plan_part WHERE plan_id = $1 ORDER BY product_id", [plan.id])).rows) {
    const product = await loadProduct(c, x.product_id);
    if (!product.stocked) continue;
    const reserved = await reserveStock(c, p, product, x.quantity, { serviceOrderId: orderId }, plan.partner_id, { type: "service_order", id: orderId });
    const missing = subtract(x.quantity, reserved);
    if (compare(missing, "0") > 0)
      await c.query("INSERT INTO purchase_request (tenant_id, product_id, name, quantity, unit, needed_on, supplier_id, source, service_order_id, note) SELECT $1,$2,$3,$4,$5,$6,(SELECT supplier_id FROM product_supplier WHERE product_id = $2 AND NOT blocked ORDER BY preferred DESC, created_at LIMIT 1),'service_order',$7,$8",
        [p.tenantId, product.id, product.name, missing, product.unit, dueOn, orderId, `Wiederkehrender Auftrag: ${plan.title}`]);
  }
}
async function createOrder(c: Client, p: Principal, plan: PlanRow, due: string, meter: string | null): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO service_order (tenant_id, number, type, partner_id, site_id, title, description, planned_minutes, due_on, plan_id, plan_day, priority) VALUES ($1,$2,$11,$3,$4,$5,$6,$7,$8,$9,$8,$10) RETURNING id`,
    [p.tenantId, await nextNumber(c, "service_order"), plan.partner_id, plan.site_id, plan.title, plan.description, plan.planned_minutes, due, plan.id, plan.priority, plan.order_type]);
  const id = rows[0].id as string;
  if (plan.ci_id) await c.query("INSERT INTO service_order_ci (tenant_id, partner_id, order_id, ci_id) VALUES ($1,$2,$3,$4)", [p.tenantId, plan.partner_id, id, plan.ci_id]);
  if (plan.checklist_template_id) await applyTemplate(c, p, { id, partner_id: plan.partner_id }, plan.checklist_template_id);
  await c.query("INSERT INTO service_order_qualification (tenant_id, partner_id, order_id, qualification_id) SELECT tenant_id, $2, $3, qualification_id FROM maintenance_plan_qualification WHERE plan_id = $1", [plan.id, plan.partner_id, id]);
  await coverPlanParts(c, p, plan, id, due);
  await logPlan(c, p, { planId: plan.id, orderId: id, kind: "generated", dueOn: due, meter });
  return id;
}
/** Nächste Fälligkeit nach dem Anfang des Plans gerechnet, damit Monatsenden nicht wandern und Verschiebungen nicht nachwirken. */
const advance = async (c: Client, plan: PlanRow): Promise<string> => (await c.query(
  "UPDATE maintenance_plan SET occurrences = occurrences + 1, next_due = $2 WHERE id = $1 RETURNING next_due::text AS due", [plan.id, dueOccurrence(ruleOf(plan), ++plan.occurrences)])).rows[0].due;

/** Darf ein Grenzwert erneut auslösen? Nach erledigter Wartung mit dem nächsten Messwert, nach einer ausgelassenen erst, wenn der Wert zwischendurch wieder in Ordnung war. */
const rearmed = async (c: Client, plan: PlanRow, readAt: Date): Promise<boolean> => (await c.query(
  `SELECT CASE WHEN o.status <> 'cancelled' THEN $3::timestamptz > coalesce(o.completed_at, o.closed_at, o.updated_at)
     ELSE EXISTS (SELECT 1 FROM asset_meter_reading r WHERE r.ci_id = $2 AND r.unit = $4 AND r.read_at > o.created_at AND CASE WHEN $6 THEN r.value >= $5::numeric ELSE r.value <= $5::numeric END) END AS ok
   FROM service_order o WHERE o.plan_id = $1 ORDER BY o.created_at DESC LIMIT 1`, [plan.id, plan.ci_id, readAt, plan.meter_unit, plan.limit_value, plan.limit_below])).rows[0]?.ok ?? true;

/** Erzeugt fällige Wartungsaufträge. Zeilensperre und eindeutige Fälligkeit je Plan verhindern Dubletten auch bei gleichzeitigen Läufen. */
export async function generateMaintenance(c: Client, p: Principal, automaticOnly = false): Promise<string[]> {
  const day = (await c.query("SELECT (now() AT TIME ZONE time_zone)::date::text AS day FROM tenant WHERE id = $1", [p.tenantId])).rows[0].day as string, created: string[] = [];
  const plans = (await c.query(`${PLAN} WHERE p.active AND (p.automatic OR NOT $2) AND (p.trigger_kind <> 'calendar' OR p.next_due - p.lead_days <= $1::date) ORDER BY p.next_due, p.id FOR UPDATE`, [day, automaticOnly])).rows as PlanRow[];
  for (const plan of plans) {
    if (plan.trigger_kind !== "calendar") {
      const limit = plan.trigger_kind === "limit", last = (await c.query("SELECT value::text, read_at FROM asset_meter_reading WHERE ci_id = $1 AND unit = $2 AND ($3 OR NOT gauge) ORDER BY read_at DESC LIMIT 1", [plan.ci_id, plan.meter_unit, limit])).rows[0] as { value: string; read_at: Date } | undefined;
      if (!last || (limit ? !beyondLimit(last.value, plan.limit_value!, plan.limit_below) : plan.next_meter === null || compare(last.value, plan.next_meter) < 0)) continue;
      // Erst wenn die vorige Zählerwartung erledigt ist, entsteht die nächste
      if ((await c.query("SELECT 1 FROM service_order WHERE plan_id = $1 AND (status NOT IN ('completed', 'closed', 'cancelled') OR plan_day = $2)", [plan.id, day])).rowCount) continue;
      if (limit && !(await rearmed(c, plan, last.read_at))) continue;
      created.push(await createOrder(c, p, plan, day, last.value));
      await c.query("UPDATE maintenance_plan SET occurrences = occurrences + 1, next_meter = $2 WHERE id = $1", [plan.id, limit ? null : add(last.value, plan.meter_interval!)]);
      continue;
    }
    // Lange nicht erzeugte Pläne holen höchstens zwölf Fälligkeiten je Lauf nach
    for (let i = 0, due = plan.due; i < 12 && addDays(due, -plan.lead_days) <= day; i++) {
      created.push(await createOrder(c, p, plan, due, null));
      due = await advance(c, plan);
    }
  }
  return created;
}

/** Überfällige Wartungen einmalig melden: an die verantwortliche Person, sonst an die Einsatzplanung. */
export async function escalateMaintenance(c: Client, p: Principal) {
  const { rows } = await c.query(
    `SELECT l.id, l.plan_id, l.number, l.title, l.partner_name, l.due_on::text AS due, o.lead_id FROM maintenance_list l JOIN service_order o ON o.id = l.id WHERE l.overdue AND NOT l.escalated AND l.due_on + l.escalation_days < (now() AT TIME ZONE 'Europe/Berlin')::date ORDER BY l.due_on LIMIT 200`);
  for (const x of rows) {
    await logPlan(c, p, { planId: x.plan_id, orderId: x.id, kind: "escalated", dueOn: x.due });
    await notifyStaff(c, p.tenantId, x.lead_id, "schedule.write", "maintenance_overdue", `maintenance-overdue:${x.id}`, { number: x.number, title: x.title, partner: x.partner_name, route: `orders/${x.id}` });
  }
}
/** Hinweis an eine Person oder, wenn niemand zuständig ist, an alle mit dem Recht. */
export async function notifyStaff(c: Client, tenantId: string, userId: string | null, permission: string, event: "maintenance_overdue" | "supplier_notice" | "expense_refund" | "estimate_overrun" | "parts_to_order" | "worktime_overtime" | "time_sheet_due", key: string, data: { number: string; title: string; route: string; [more: string]: unknown }) {
  await c.query(
    `INSERT INTO notification (tenant_id, user_id, event, event_key, data)
     SELECT DISTINCT m.tenant_id, m.user_id, $4, $5, $6::jsonb FROM membership m WHERE m.tenant_id = $1 AND m.active AND m.partner_id IS NULL
       AND ($2::uuid IS NOT NULL AND m.user_id = $2 OR $2::uuid IS NULL AND EXISTS (SELECT 1 FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id AND $3 = ANY(r.permissions)))
       AND NOT EXISTS (SELECT 1 FROM notification_preference n WHERE n.user_id = m.user_id AND n.event = $4 AND NOT n.in_app)
     ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING`, [tenantId, userId, permission, event, key, JSON.stringify(data)]);
}
const jobPrincipal = (tenantId: string): Principal => ({ tenantId, userId: "", membershipId: "", partnerId: null, permissions: new Set() });
/** Stündliche Daueraufgabe je Mandant */
export async function onMaintenanceRun(c: Client, job: Job) {
  const p = jobPrincipal(job.tenant_id);
  await generateMaintenance(c, p, true);
  await escalateMaintenance(c, p);
}
export async function onRepairDecision(c: Client, job: Job, { config }: JobContext) {
  const o = (await c.query("SELECT o.id, o.partner_id, o.number, o.device_name, o.assignee_id, b.name AS partner FROM repair_order o JOIN business_partner b ON b.id = o.partner_id WHERE o.id = $1", [job.ref_id])).rows[0];
  if (o) await notifyDecision(c, config, {
    tenantId: job.tenant_id, partnerId: o.partner_id, event: "repair_decision", key: job.kind + ":" + job.id, subject: job.payload.subject as "estimate" | "erasure", accepted: job.payload.accepted === true, ownerId: o.assignee_id, permission: "repair.release",
    number: o.number, title: o.device_name, partner: o.partner, route: `workshop/repairs/${o.id}`,
  });
}

interface Measurement { title: string; unit?: string; value: string; min?: string | null; max?: string | null }
const durationText = (minutes: number) => (minutes < 60 ? `${minutes} Min.` : `${Math.floor(minutes / 60)} Std.${minutes % 60 ? ` ${minutes % 60} Min.` : ""}`);
const RESULT: Record<string, string> = { ok: "Ohne Beanstandung", defects: "Mit Mängeln", failed: "Nicht bestanden" };
async function protocolPaper(c: Client, p: Principal, protocolId: string): Promise<PaperContent> {
  const x = (await c.query(
    `SELECT m.*, coalesce(b.customer_number, b.number) AS customer_number, o.number, o.title, o.site_id, o.contact_id, o.plan_day::text AS plan_day, i.name AS device, i.serial_number, r.number AS repair, (m.created_at AT TIME ZONE 'Europe/Berlin')::date::text AS day
     FROM maintenance_protocol m JOIN service_order o ON o.id = m.service_order_id JOIN business_partner b ON b.id = m.partner_id LEFT JOIN configuration_item i ON i.id = m.ci_id LEFT JOIN repair_order r ON r.id = m.repair_order_id WHERE m.id = $1`, [protocolId])).rows[0];
  const state = (s: string) => ({ done: "erledigt", not_applicable: "entfällt", open: "offen" })[s] ?? s;
  return {
    kind: "maintenance_report", title: "Wartungsprotokoll", number: x.number, draft: false, createdAt: x.created_at, createdBy: await actorName(c, p), tenant: await paperTenant(c, p), recipient: await recipient(c, x.partner_id, x.contact_id, x.site_id),
    facts: [["Auftrag", x.number], ["Durchgeführt", germanDay(x.day)], ["Fällig war", germanDay(x.plan_day)], ["Kunden-Nummer", x.customer_number], ["Gerät", x.device ?? ""], ["Seriennummer", x.serial_number ?? ""], ["Ergebnis", RESULT[x.result]!], ...(x.downtime_minutes === null ? [] : [["Ausfallzeit", durationText(x.downtime_minutes)] as [string, string]])], intro: `${x.title}\n\n${x.summary}`,
    columns: [{ title: "Prüfung", width: 0.5 }, { title: "Ergebnis", width: 0.5 }],
    rows: [...(x.checks as { title: string; state: string; result: string }[]).map((k) => [k.title, [state(k.state), k.result].filter(Boolean).join(", ")]),
      ...(x.measurements as (Measurement & { ok: boolean | null })[]).map((m) => [m.title, `${germanNumber(m.value)} ${m.unit ?? ""}${m.ok === null ? "" : m.ok ? ", in Ordnung" : ", außerhalb der Grenzen"}`])],
    totals: [], closing: x.repair ? [`Aus den Mängeln ist der Reparaturauftrag ${x.repair} entstanden.`] : [],
  };
}

export async function maintenanceRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "order.internal" }, plan = { permission: "schedule.write" }, write = { permission: "repair.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["maintenance"], summary, ...more });
  const object = (props: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties: props });
  const reason = { type: "string", minLength: 1, maxLength: 1000 } as const, dayField = { type: "string", format: "date" } as const, number = { type: "string", maxLength: 20 } as const;
  const lockPlan = async (c: Client, id: string, ifMatch: string | undefined): Promise<PlanRow> => {
    const { rows } = await c.query(`${PLAN} WHERE p.id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, rows[0].version);
    if (!rows[0].active) throw new AppError(409, "STATE_INVALID");
    return rows[0];
  };
  const lockOrder = async (c: Client, id: string, ifMatch: string | undefined) => {
    const o = (await c.query("SELECT id, version, plan_id, partner_id, status, title, due_on::text AS due FROM service_order WHERE id = $1 AND plan_id IS NOT NULL FOR UPDATE", [id])).rows[0];
    if (!o) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, o.version);
    return o as { id: string; version: number; plan_id: string; partner_id: string; status: string; title: string; due: string };
  };

  app.get("/api/v1/maintenance/calendar", { config: read, schema: meta("Wartungskalender: erzeugte Aufträge und die daraus folgenden, noch geplanten Fälligkeiten", { querystring: object({ from: dayField, to: dayField }, ["from", "to"]) }) }, async (req) => {
    const { from, to } = req.query as { from: string; to: string };
    if (to < from || addDays(from, 366) < to) throw invalid("to");
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      const orders = (await c.query(
        `SELECT 'order' AS kind, id, plan_id AS "planId", number, title, partner_name AS "partnerName", ci_name AS "ciName", due_on::text AS day, status, priority, overdue, has_protocol AS "hasProtocol" FROM maintenance_list WHERE due_on BETWEEN $1 AND $2 AND status <> 'cancelled'`, [from, to])).rows;
      const plans = (await c.query(`SELECT p.*, p.next_due::text AS due, p.first_due::text AS first, b.name AS partner_name, i.name AS ci_name FROM maintenance_plan p JOIN business_partner b ON b.id = p.partner_id LEFT JOIN configuration_item i ON i.id = p.ci_id WHERE p.active AND p.trigger_kind = 'calendar' AND p.next_due <= $1`, [to])).rows as (PlanRow & { partner_name: string; ci_name: string | null })[];
      const planned = plans.flatMap((p) => {
        const out = [];
        for (let n = p.occurrences, i = 0, due = p.due; due <= to && i < 400; i++, n++, due = dueOccurrence(ruleOf(p), n))
          if (due >= from) out.push({ kind: "planned", id: `${p.id}:${n}`, planId: p.id, number: "", title: p.title, partnerName: p.partner_name, ciName: p.ci_name, day: due, status: "planned", priority: p.priority, overdue: false, hasProtocol: false });
        return out;
      });
      return { value: [...orders, ...planned].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.title.localeCompare(b.title))) };
    });
  });
  app.get("/api/v1/maintenance/downtime", { config: read, schema: meta("Ausfallzeiten je Wartungsplan aus den festgeschriebenen Protokollen eines Zeitraums, mit der erwarteten Zeit zum Vergleich", { querystring: object({ from: dayField, to: dayField }, ["from", "to"]) }) }, async (req) => {
    const { from, to } = req.query as { from: string; to: string };
    if (to < from || addDays(from, 3700) < to) throw invalid("to");
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      // Erwartet wird nur für Wartungen gerechnet, zu denen auch eine Ausfallzeit festgehalten ist; sonst wäre der Vergleich schief
      const { rows } = await c.query(
        `SELECT p.id AS "planId", p.title, b.name AS "partnerName", i.id AS "ciId", i.name AS "ciName", count(*)::int AS "protocols", count(m.downtime_minutes)::int AS "recorded",
                coalesce(sum(m.downtime_minutes), 0)::int AS "minutes", (count(m.downtime_minutes) * p.downtime_minutes)::int AS "expected", max(m.downtime_minutes) AS "longest", max((m.created_at AT TIME ZONE 'Europe/Berlin')::date)::text AS "lastOn"
         FROM maintenance_protocol m JOIN maintenance_plan p ON p.id = m.plan_id JOIN business_partner b ON b.id = p.partner_id LEFT JOIN configuration_item i ON i.id = p.ci_id
         WHERE (m.created_at AT TIME ZONE 'Europe/Berlin')::date BETWEEN $1 AND $2 GROUP BY p.id, b.name, i.id ORDER BY "minutes" DESC, p.title, p.id`, [from, to]);
      return { from, to, minutes: rows.reduce((sum, r) => sum + r.minutes, 0), value: rows };
    });
  });
  app.post("/api/v1/maintenance-plans/:id/postpone", { config: plan, schema: meta("Nächste Fälligkeit verschieben, nur mit Begründung; der Rhythmus danach bleibt. Verlangt If-Match", { params: idParams, body: object({ dueOn: dayField, reason }, ["dueOn", "reason"]) }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { dueOn: string; reason: string };
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return db.asPrincipal(p, async (c) => {
      const x = await lockPlan(c, idOf(req), req.headers["if-match"]);
      if (x.trigger_kind !== "calendar") throw new AppError(409, "STATE_INVALID");
      if (b.dueOn < (await today(c)) || b.dueOn === x.due || b.dueOn >= dueOccurrence(ruleOf(x), x.occurrences + 1)) throw invalid("dueOn", "PLAN_DAY_INVALID");
      await logPlan(c, p, { planId: x.id, kind: "postponed", dueOn: x.due, newDueOn: b.dueOn, reason: b.reason });
      return (await c.query("UPDATE maintenance_plan SET next_due = $2 WHERE id = $1 RETURNING version, next_due::text AS \"nextDue\"", [x.id, b.dueOn])).rows[0];
    });
  });
  app.post("/api/v1/maintenance-plans/:id/skip", { config: plan, schema: meta("Nächste Fälligkeit auslassen, nur mit Begründung; verlangt If-Match", { params: idParams, body: object({ reason }, ["reason"]) }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { reason: string };
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return db.asPrincipal(p, async (c) => {
      const x = await lockPlan(c, idOf(req), req.headers["if-match"]);
      // Wann ein Grenzwert erreicht wird, ist nicht planbar; auslassen lässt sich dort nur der erzeugte Auftrag
      if (x.trigger_kind === "limit") throw new AppError(409, "STATE_INVALID");
      await logPlan(c, p, { planId: x.id, kind: "skipped", dueOn: x.due, meter: x.next_meter, reason: b.reason });
      if (x.trigger_kind === "meter") await c.query("UPDATE maintenance_plan SET next_meter = next_meter + meter_interval WHERE id = $1", [x.id]);
      else await advance(c, x);
      return (await c.query("SELECT version, next_due::text AS \"nextDue\", next_meter::text AS \"nextMeter\" FROM maintenance_plan WHERE id = $1", [x.id])).rows[0];
    });
  });
  app.get("/api/v1/maintenance-plans/:id/details", { config: read, schema: meta("Bedarf, verlangte Qualifikationen, Verlauf und Aufträge eines Wartungsplans", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    if (!(await c.query("SELECT 1 FROM maintenance_plan WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
    const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
    return {
      qualifications: await q("SELECT q.id, q.name FROM maintenance_plan_qualification x JOIN qualification q ON q.id = x.qualification_id WHERE x.plan_id = $1 ORDER BY lower(q.name)"),
      parts: await q(`SELECT x.id, x.version, x.product_id AS "productId", p.number AS "productNumber", p.name, x.quantity::text, p.unit FROM maintenance_plan_part x JOIN product p ON p.id = x.product_id WHERE x.plan_id = $1 ORDER BY p.name`),
      events: await q(`SELECT e.id, e.kind, e.due_on::text AS "dueOn", e.new_due_on::text AS "newDueOn", e.meter_value::text AS "meterValue", e.reason, e.created_by_name AS "createdBy", e.created_at AS "createdAt", o.id AS "orderId", o.number AS "orderNumber" FROM maintenance_event e LEFT JOIN service_order o ON o.id = e.service_order_id WHERE e.plan_id = $1 ORDER BY e.created_at DESC, e.id LIMIT 100`),
    };
  }));
  app.put("/api/v1/maintenance-plans/:id/parts", { config: plan, schema: meta("Teilebedarf eines Wartungsplans festlegen; ersetzt die bisherige Liste", { params: idParams, body: object({ items: { type: "array", maxItems: 50, items: object({ productId: uuid, quantity: number }, ["productId", "quantity"]) } }, ["items"]) }) }, async (req, reply) => {
    const p = requirePrincipal(req), items = (req.body as { items: { productId: string; quantity: string }[] }).items;
    items.forEach((x, i) => { if (!isQuantity(x.quantity)) throw invalid(`items/${i}/quantity`); });
    await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM maintenance_plan WHERE id = $1 FOR UPDATE", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      await c.query("DELETE FROM maintenance_plan_part WHERE plan_id = $1", [idOf(req)]);
      for (const x of items) {
        if (!(await loadProduct(c, x.productId)).stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
        await c.query("INSERT INTO maintenance_plan_part (tenant_id, plan_id, product_id, quantity) VALUES ($1,$2,$3,$4)", [p.tenantId, idOf(req), x.productId, x.quantity]);
      }
    });
    return reply.code(204).send();
  });

  app.put("/api/v1/maintenance-plans/:id/qualifications", { config: plan, schema: meta("Verlangte Qualifikationen eines Wartungsplans festlegen; ersetzt die bisherige Liste und gilt für künftige Aufträge", { params: idParams, body: object({ qualificationIds: { type: "array", maxItems: 50, uniqueItems: true, items: uuid } }, ["qualificationIds"]) }) }, async (req, reply) => {
    const p = requirePrincipal(req), ids = (req.body as { qualificationIds: string[] }).qualificationIds, id = idOf(req);
    await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM maintenance_plan WHERE id = $1 FOR UPDATE", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      if ((await c.query("SELECT 1 FROM qualification WHERE id = ANY($1)", [ids])).rowCount !== ids.length) throw invalid("qualificationIds");
      await c.query("DELETE FROM maintenance_plan_qualification WHERE plan_id = $1 AND NOT qualification_id = ANY($2)", [id, ids]);
      await c.query("INSERT INTO maintenance_plan_qualification (tenant_id, plan_id, qualification_id) SELECT $1, $2, unnest($3::uuid[]) ON CONFLICT DO NOTHING", [p.tenantId, id, ids]);
    });
    return reply.code(204).send();
  });

  // ── Erzeugte Wartungsaufträge ──
  app.post("/api/v1/maintenance-orders/:id/postpone", { config: plan, schema: meta("Erzeugte Wartung verschieben, nur mit Begründung; verlangt If-Match", { params: idParams, body: object({ dueOn: dayField, reason }, ["dueOn", "reason"]) }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { dueOn: string; reason: string };
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return db.asPrincipal(p, async (c) => {
      const o = await lockOrder(c, idOf(req), req.headers["if-match"]);
      if (["completed", "closed", "cancelled"].includes(o.status)) throw new AppError(409, "ORDER_CLOSED");
      if (b.dueOn < (await today(c)) || b.dueOn === o.due) throw invalid("dueOn", "PLAN_DAY_INVALID");
      await logPlan(c, p, { planId: o.plan_id, orderId: o.id, kind: "postponed", dueOn: o.due, newDueOn: b.dueOn, reason: b.reason });
      return (await c.query("UPDATE service_order SET due_on = $2 WHERE id = $1 RETURNING version", [o.id, b.dueOn])).rows[0];
    });
  });
  app.post("/api/v1/maintenance-orders/:id/skip", { config: plan, schema: meta("Erzeugte, noch nicht begonnene Wartung auslassen, nur mit Begründung; Reservierungen und Bedarf entfallen. Verlangt If-Match", { params: idParams, body: object({ reason }, ["reason"]) }) }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { reason: string };
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return db.asPrincipal(p, async (c) => {
      const o = await lockOrder(c, idOf(req), req.headers["if-match"]);
      if (!["new", "scheduled", "on_hold"].includes(o.status)) throw new AppError(409, "STATE_INVALID");
      if ((await c.query("SELECT 1 FROM appointment WHERE order_id = $1 AND status = 'planned' AND ends_at > now()", [o.id])).rowCount) throw new AppError(409, "STATE_INVALID", { hint: "appointment" });
      for (const r of await openReservations(c, { serviceOrderId: o.id })) await releaseReservation(c, p, r);
      await c.query("UPDATE purchase_request SET status = 'cancelled' WHERE service_order_id = $1 AND status = 'open'", [o.id]);
      await logPlan(c, p, { planId: o.plan_id, orderId: o.id, kind: "skipped", dueOn: o.due, reason: b.reason });
      return (await c.query("UPDATE service_order SET status = 'cancelled', status_note = $2, closed_at = now() WHERE id = $1 RETURNING version", [o.id, b.reason.trim()])).rows[0];
    });
  });
  app.get("/api/v1/maintenance-orders/:id/protocol", { config: read, schema: meta("Festgeschriebenes Wartungsprotokoll eines Auftrags oder die Angaben für ein neues", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const o = (await c.query("SELECT o.id, o.status, o.number, o.title, p.ci_id, i.name AS ci, p.meter_unit, p.downtime_minutes FROM service_order o LEFT JOIN maintenance_plan p ON p.id = o.plan_id LEFT JOIN configuration_item i ON i.id = p.ci_id WHERE o.id = $1 AND o.type = 'maintenance'", [idOf(req)])).rows[0];
    if (!o) throw new AppError(404, "NOT_FOUND");
    return {
      orderId: o.id, number: o.number, title: o.title, status: o.status, ciId: o.ci_id, ciName: o.ci, meterUnit: o.meter_unit ?? "", downtimeMinutes: o.downtime_minutes,
      openItems: (await c.query("SELECT count(*)::int AS n FROM service_order_item WHERE order_id = $1 AND required AND state = 'open'", [o.id])).rows[0].n,
      protocol: (await c.query(`SELECT m.id, m.result, m.summary, m.checks, m.measurements, m.downtime_minutes AS "downtimeMinutes", m.created_by_name AS "createdBy", m.created_at AS "createdAt", r.id AS "repairId", r.number AS "repairNumber" FROM maintenance_protocol m LEFT JOIN repair_order r ON r.id = m.repair_order_id WHERE m.service_order_id = $1`, [o.id])).rows[0] ?? null,
    };
  }));
  app.post("/api/v1/maintenance-orders/:id/protocol", {
    config: write, schema: meta("Wartungsprotokoll festschreiben, mit Messwerten, Zählerstand und auf Wunsch einem Reparaturauftrag für die Mängel", { params: idParams, body: object({
      result: { type: "string", enum: MAINTENANCE_RESULTS }, summary: { type: "string", minLength: 1, maxLength: 5000 }, meter: number, downtimeMinutes: { type: "integer", minimum: 0, maximum: 100_000 }, followUp: { type: "boolean" }, symptom: { type: "string", maxLength: 2000 },
      measurements: { type: "array", maxItems: 50, items: object({ title: { type: "string", minLength: 1, maxLength: 200 }, unit: { type: "string", maxLength: 20 }, value: number, min: { ...number, type: ["string", "null"] }, max: { ...number, type: ["string", "null"] } }, ["title", "value"]) } }, ["result", "summary"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { result: string; summary: string; meter?: string; downtimeMinutes?: number; followUp?: boolean; symptom?: string; measurements?: Measurement[] };
    if (!b.summary.trim()) throw invalid("summary", "REQUIRED");
    const measurements = (b.measurements ?? []).map((m, i) => {
      for (const k of ["value", "min", "max"] as const) if (m[k] && !isMeasurement(m[k])) throw invalid(`measurements/${i}/${k}`);
      return { title: m.title.trim(), unit: m.unit?.trim() ?? "", value: m.value, min: m.min || null, max: m.max || null, ok: withinLimits(m.value, m.min || null, m.max || null) };
    });
    // Ein Wert außerhalb der Grenzen lässt sich nicht als „ohne Beanstandung“ festschreiben
    if (b.result === "ok" && measurements.some((m) => m.ok === false)) throw invalid("result", "MEASUREMENT_OUT_OF_RANGE");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const o = (await c.query(
        `SELECT o.*, x.ci_id AS plan_ci, x.meter_unit, x.trigger_kind, i.name AS ci_name FROM service_order o LEFT JOIN maintenance_plan x ON x.id = o.plan_id LEFT JOIN configuration_item i ON i.id = x.ci_id WHERE o.id = $1 AND o.type = 'maintenance' FOR UPDATE OF o`, [idOf(req)])).rows[0];
      if (!o) throw new AppError(404, "NOT_FOUND");
      if (!["in_progress", "completed"].includes(o.status)) throw new AppError(409, "STATE_INVALID");
      if ((await c.query("SELECT 1 FROM maintenance_protocol WHERE service_order_id = $1", [o.id])).rowCount) throw new AppError(409, "DOCUMENT_FINAL");
      const checks = (await c.query("SELECT title, state, result, required FROM service_order_item WHERE order_id = $1 ORDER BY position, created_at", [o.id])).rows;
      if (checks.some((k) => k.required && k.state === "open")) throw new AppError(409, "REPAIR_CHECKS_OPEN");
      if (b.meter) {
        if (!o.plan_ci || !o.meter_unit) throw invalid("meter");
        await recordMeter(c, p, { partnerId: o.partner_id, ciId: o.plan_ci, unit: o.meter_unit, value: b.meter, gauge: o.trigger_kind === "limit", note: `Wartung ${o.number}` });
      }
      let repair: { id: string; number: string } | null = null;
      if (b.followUp && b.result !== "ok") repair = await createRepair(c, p, { partnerId: o.partner_id, serviceOrderId: o.id, ciId: o.plan_ci, deviceName: o.ci_name ?? o.title, symptom: (b.symptom?.trim() || b.summary).slice(0, 5000) });
      const { rows } = await c.query("INSERT INTO maintenance_protocol (tenant_id, partner_id, service_order_id, plan_id, ci_id, result, summary, checks, measurements, repair_order_id, downtime_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id",
        [p.tenantId, o.partner_id, o.id, o.plan_id, o.plan_ci, b.result, b.summary.trim(), JSON.stringify(checks), JSON.stringify(measurements), repair?.id ?? null, b.downtimeMinutes ?? null]);
      await savePaper(c, p, "maintenance", rows[0].id, { protocolId: rows[0].id }, await protocolPaper(c, p, rows[0].id));
      return { id: rows[0].id, repairId: repair?.id ?? null, repairNumber: repair?.number ?? null };
    }));
  });
  app.get("/api/v1/maintenance-orders/:id/protocol.pdf", { config: read, schema: meta("Wartungsprotokoll als PDF", { params: idParams }) }, async (req, reply) => {
    const file = await db.asPrincipal(requirePrincipal(req), async (c) => {
      const m = (await c.query("SELECT id FROM maintenance_protocol WHERE service_order_id = $1", [idOf(req)])).rows[0];
      return m ? readPaper(c, "maintenance", m.id) : undefined;
    });
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, `Wartung-${file.number}`, file.file);
  });

  // ── Zählerstände ──
  app.post("/api/v1/configuration-items/:id/meter-readings", { config: write, schema: meta("Zählerstand oder Messwert (gauge) erfassen; ein Zähler läuft nur vorwärts, außer bei einem Zählertausch mit Begründung", { params: idParams, body: object({ unit: { type: "string", minLength: 1, maxLength: 20 }, value: number, gauge: { type: "boolean" }, reset: { type: "boolean" }, note: { type: "string", maxLength: 1000 } }, ["unit", "value"]) }) }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { unit: string; value: string; gauge?: boolean; reset?: boolean; note?: string };
    if (b.reset && !b.note?.trim()) throw invalid("note", "REASON_REQUIRED");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const ci = (await c.query("SELECT partner_id FROM configuration_item WHERE id = $1", [idOf(req)])).rows[0];
      if (!ci) throw new AppError(404, "NOT_FOUND");
      return { id: await recordMeter(c, p, { partnerId: ci.partner_id, ciId: idOf(req), ...b }) };
    }));
  });
  app.get("/api/v1/configuration-items/:id/service-history", { config: { permission: "repair.read" }, schema: meta("Reparatur- und Wartungsverlauf eines Geräts mit Zählerständen und passenden Ersatzteilen", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
      if (!(await c.query("SELECT 1 FROM configuration_item WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      return {
        repairs: await q(`SELECT o.id, o.number, o.status, o.outcome, o.symptom, o.diagnosis, o.created_at AS "createdAt", o.finished_at AS "finishedAt", f.name AS "faultName" FROM repair_order o LEFT JOIN repair_fault_code f ON f.id = o.fault_code_id
          WHERE o.ci_id = $1 OR EXISTS (SELECT 1 FROM repair_exchange e WHERE e.order_id = o.id AND e.new_ci_id = $1) ORDER BY o.created_at DESC LIMIT 100`),
        maintenance: await q(`SELECT l.id, l.number, l.title, l.status, l.due_on::text AS "dueOn", l.overdue, l.has_protocol AS "hasProtocol", m.result FROM maintenance_list l LEFT JOIN maintenance_protocol m ON m.service_order_id = l.id WHERE l.ci_id = $1 ORDER BY l.due_on DESC LIMIT 100`),
        plans: await q(`SELECT id, title, trigger_kind AS trigger, next_due::text AS "nextDue", next_meter::text AS "nextMeter", meter_unit AS "meterUnit" FROM maintenance_plan WHERE ci_id = $1 AND active ORDER BY title`),
        readings: await q(`SELECT id, unit, value::text, read_at AS "readAt", gauge, reset, note, created_by_name AS "createdBy" FROM asset_meter_reading WHERE ci_id = $1 ORDER BY read_at DESC LIMIT 50`),
        exchange: (await q(`SELECT e.order_id AS "orderId", o.number AS "orderNumber", e.old_ci_id AS "oldCiId", e.new_ci_id AS "newCiId", e.old_serial AS "oldSerial", e.new_serial AS "newSerial", e.new_ci_id = $1 AS "isNew" FROM repair_exchange e JOIN repair_order o ON o.id = e.order_id WHERE e.old_ci_id = $1 OR e.new_ci_id = $1 ORDER BY e.created_at DESC`)),
        spareParts: await q(`SELECT s.id, s.product_id AS "productId", s.number, s.name, s.available::text, m.quantity::text FROM configuration_item i JOIN spare_part_model m ON lower(trim(m.manufacturer)) = lower(trim(i.manufacturer)) AND lower(trim(m.model)) = lower(trim(i.model)) JOIN spare_part_list s ON s.id = m.spare_part_id AND s.active WHERE i.id = $1 ORDER BY s.name`),
      };
    });
  });
}
/** Ohne Angabe gilt, was dieser Wert am Gerät bisher war. Liefert null, wenn derselbe Zeitpunkt schon erfasst ist. */
export async function recordMeter(c: Client, p: Principal, b: { partnerId: string; ciId: string; unit: string; value: string; gauge?: boolean; reset?: boolean; readAt?: Date; note?: string }): Promise<string | null> {
  if (!isMeasurement(b.value) || compare(b.value, "0") < 0) throw invalid("value");
  const { rows } = await c.query(
    `INSERT INTO asset_meter_reading (tenant_id, partner_id, ci_id, unit, value, read_at, reset, note, gauge)
     VALUES ($1,$2,$3,$4,$5,coalesce($6, clock_timestamp()),$7,$8,coalesce($9, (SELECT gauge FROM asset_meter_reading WHERE ci_id = $3 AND unit = $4 ORDER BY read_at DESC LIMIT 1), false))
     ON CONFLICT (tenant_id, ci_id, unit, read_at) DO NOTHING RETURNING id`, [p.tenantId, b.partnerId, b.ciId, b.unit.trim(), b.value, b.readAt ?? null, b.reset ?? false, b.note?.trim() ?? "", b.gauge ?? null]);
  return rows[0]?.id ?? null;
}
