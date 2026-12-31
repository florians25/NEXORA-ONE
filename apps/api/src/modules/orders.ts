import type { FastifyInstance } from "fastify";
import {
  ABSENCE_KINDS, ABSENCE_PARTS, add, CAP_MODES, EXPIRY_MODES, allowedOrderTransitions, isValidWeeklyHours, ITEM_STATES, ORDER_STATUSES, SETTLED_ORDER_STATUSES, validateMaintenancePlan, validateOrder, validateOrderChange, validatePlan, validatePosition,
  type Issue, type OrderChange, type OrderStatus,
} from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";
import type { EntitySet, Model, Row } from "../odata/edm.ts";
import { requirePrincipal } from "./auth.ts";
import { reverseOrderPositions, settleOrderPositions } from "./contracts/settle.ts";
import { todayOf } from "./contracts/store.ts";
import { billAgreed } from "./sales/agreed.ts";
import { customValues, defaults, flag, id, nextNumber, prop, stamps, text } from "./fields.ts";
import { generateMaintenance } from "./repair/maintenance.ts";
import { assertVersion, idOf, idParams, uuid } from "./rest.ts";
import { followWork } from "./ticket-work-link.ts";

const computed = { computed: true };
const immutable = { immutable: true };
const nullable = { nullable: true };
const internal = { permission: "order.internal" };
/** Regeln, die Stundenkonten kürzen, sieht und ändert nur, wer Arbeitszeiten führt */
const lead = { permission: "worktime.manage" };
const guid = (column: string, more: object = {}) => prop(column, "Edm.Guid", more);
const int = (column: string, more: object = {}) => prop(column, "Edm.Int32", more);
const at = (column: string, more: object = {}) => prop(column, "Edm.DateTimeOffset", { ...computed, ...more });
const date = (column: string, more: object = {}) => prop(column, "Edm.Date", more);
const one = (target: string, local: string) => ({ target, collection: false, local, remote: "ID" });
const many = (target: string, remote: string) => ({ target, collection: true, local: "ID", remote });
const required = (next: Row, ...fields: string[]): Issue[] => fields.filter((f) => !next[f]).map((field) => ({ field, code: "REQUIRED" }));

async function inheritPartner(c: Client, next: Row) {
  const { rows } = await c.query("SELECT partner_id FROM service_order WHERE id = $1", [next.OrderID]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  next.PartnerID = rows[0].partner_id;
}
const userName = async (c: Client, p: Principal) => (await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0].display_name as string;

const manage = { read: "order.internal", create: "schedule.write", update: "schedule.write" };
const work = { read: "order.internal", create: "order.write", update: "order.write", delete: "order.write" };
/** Kleine Stammdatenliste mit eindeutigem Namen. */
const catalog = (name: string, type: string, table: string, permissions: EntitySet["permissions"], more: EntitySet["properties"] = {}, initial: Row = {}): EntitySet => ({
  name, type, table, versioned: true, permissions, search: ["Name"], defaultOrder: "Name",
  properties: { ...id, Name: text("name", 100), ...more, Active: flag("active"), ...stamps },
  navigations: {},
  prepare(_c, _p, next) {
    defaults(next, { Active: true, ...initial });
    return required(next, "Name", ...("Items" in more ? ["Items"] : []));
  },
});

/** OData-Entitäten für Aufträge und Einsatzplanung. Statuswechsel, Termine und Nachweise laufen über REST-Befehle. */
export const orders: Model = {
  ServiceOrders: {
    name: "ServiceOrders", type: "ServiceOrder", table: "service_order", versioned: true,
    permissions: { read: "order.read", create: "order.write", update: "order.write" },
    search: ["Number", "Title", "Description"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id,
      Number: text("number", 20, computed),
      Type: text("type", 20),
      PartnerID: guid("partner_id", immutable),
      SiteID: guid("site_id", nullable),
      ContactID: guid("contact_id", nullable),
      TicketID: guid("task_id", { ...nullable, ...immutable }),
      PlanID: guid("plan_id", { ...nullable, ...computed, ...internal }),
      PlanDay: date("plan_day", { ...nullable, ...computed, ...internal }),
      Title: text("title", 200),
      Description: text("description", 10_000),
      InternalNote: text("internal_note", 5000, internal),
      Priority: int("priority", internal),
      Status: text("status", 20, computed),
      StatusNote: text("status_note", 2000, { ...computed, ...internal }),
      LeadID: guid("lead_id", { ...nullable, ...internal }),
      PlannedMinutes: int("planned_minutes", internal),
      DueOn: date("due_on", nullable),
      WorkSummary: text("work_summary", 10_000, computed),
      CompletedAt: at("completed_at", nullable),
      ClosedAt: at("closed_at", { ...nullable, ...internal }),
      CreatedByName: text("created_by_name", 200, { ...computed, ...internal }),
      CustomerOrderNo: text("customer_order_no", 100), CustomerUser: text("customer_user", 100), CustomerCostCenter: text("customer_cost_center", 100),
      OriginID: guid("origin_id", { ...nullable, ...computed, ...internal }), RepairID: guid("repair_id", { ...nullable, ...computed, ...internal }),
      CustomValues: customValues("order", "order.internal"),
      ...stamps,
    },
    navigations: {
      Partner: one("BusinessPartners", "PartnerID"), Site: one("Sites", "SiteID"), Contact: one("Contacts", "ContactID"),
      Ticket: one("Tickets", "TicketID"), Lead: one("Agents", "LeadID"), Plan: one("MaintenancePlans", "PlanID"),
      Items: many("ServiceOrderItems", "OrderID"), Assets: many("ServiceOrderAssets", "OrderID"), Qualifications: many("ServiceOrderQualifications", "OrderID"),
      Positions: many("ServiceOrderPositions", "OrderID"), Appointments: many("Appointments", "OrderID"), Reports: many("ServiceReports", "OrderID"),
      Notes: many("ServiceOrderNotes", "OrderID"), Origin: one("ServiceOrders", "OriginID"),
    },
    async prepare(c, _p, next, before) {
      if (before && SETTLED_ORDER_STATUSES.includes(before.Status as OrderStatus)) throw new AppError(409, "ORDER_CLOSED");
      defaults(next, { Type: "onsite", Priority: 3, PlannedMinutes: 60 });
      const issues = validateOrder(next);
      if (!issues.length && !before) next.Number = await nextNumber(c, "service_order");
      return issues;
    },
    async after(c, p, orderId, next, before) {
      // Geräte des Tickets gelten auch für den Auftrag
      if (!before && next.TicketID)
        await c.query("INSERT INTO service_order_ci (tenant_id, partner_id, order_id, ci_id) SELECT tenant_id, partner_id, $1, ci_id FROM task_ci WHERE task_id = $2 AND tenant_id = $3",
          [orderId, next.TicketID, p.tenantId]);
    },
  },
  ServiceOrderItems: {
    name: "ServiceOrderItems", type: "ServiceOrderItem", table: "service_order_item", versioned: true, permissions: work, search: ["Title"], defaultOrder: "Position,CreatedAt",
    properties: {
      ...id,
      OrderID: guid("order_id", immutable), PartnerID: guid("partner_id", computed),
      Position: int("position"), Kind: text("kind", 10), Title: text("title", 300), Required: flag("required"),
      State: text("state", 20), Result: text("result", 2000), DoneByName: text("done_by_name", 200, computed), DoneAt: at("done_at", nullable), ...stamps,
    },
    navigations: { Order: one("ServiceOrders", "OrderID") },
    async prepare(c, p, next, before) {
      defaults(next, { Kind: "task", Required: false, State: "open", Result: "" });
      if (!ITEM_STATES.includes(next.State as never)) return [{ field: "State", code: "INVALID_VALUE" }];
      if (!["task", "check"].includes(next.Kind as string)) return [{ field: "Kind", code: "INVALID_VALUE" }];
      const issues = required(next, "OrderID", "Title");
      // Ein übersprungener Pflichtpunkt braucht eine Begründung
      if (next.State === "not_applicable" && next.Required && !next.Result) issues.push({ field: "Result", code: "REQUIRED" });
      if (issues.length) return issues;
      if (!before) {
        await inheritPartner(c, next);
        next.Position ??= (await c.query("SELECT coalesce(max(position), 0) + 1 AS n FROM service_order_item WHERE order_id = $1", [next.OrderID])).rows[0].n;
      }
      if (next.State !== (before?.State ?? "open")) {
        const done = next.State !== "open";
        next.DoneAt = done ? new Date() : null;
        next.DoneByName = done ? await userName(c, p) : "";
      }
      return [];
    },
  },
  ServiceOrderNotes: {
    name: "ServiceOrderNotes", type: "ServiceOrderNote", table: "service_order_note", versioned: true, permissions: work, search: ["Body"], defaultOrder: "Pinned desc,CreatedAt desc",
    properties: { ...id, OrderID: guid("order_id", immutable), PartnerID: guid("partner_id", computed), Body: text("body", 5000), Pinned: flag("pinned"), CreatedByName: text("created_by_name", 200, computed), ...stamps },
    navigations: { Order: one("ServiceOrders", "OrderID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Pinned: false });
      const issues = required(next, "OrderID", "Body");
      if (!issues.length && !before) await inheritPartner(c, next);
      return issues;
    },
  },
  ServiceOrderAssets: {
    name: "ServiceOrderAssets", type: "ServiceOrderAsset", table: "service_order_ci", versioned: true, permissions: { read: "order.internal", create: "order.write", delete: "order.write" },
    search: [], defaultOrder: "CreatedAt",
    properties: { ...id, OrderID: guid("order_id", immutable), PartnerID: guid("partner_id", computed), CiID: guid("ci_id", immutable), CreatedAt: stamps.CreatedAt },
    navigations: { Order: one("ServiceOrders", "OrderID"), Ci: one("ConfigurationItems", "CiID") },
    async prepare(c, _p, next) {
      const issues = required(next, "OrderID", "CiID");
      if (!issues.length) await inheritPartner(c, next);
      return issues;
    },
  },
  ServiceOrderQualifications: {
    name: "ServiceOrderQualifications", type: "ServiceOrderQualification", table: "service_order_qualification", versioned: true,
    permissions: { read: "order.internal", create: "order.write", delete: "order.write" }, search: [], defaultOrder: "CreatedAt",
    properties: { ...id, OrderID: guid("order_id", immutable), PartnerID: guid("partner_id", computed), QualificationID: guid("qualification_id", immutable), CreatedAt: stamps.CreatedAt },
    navigations: { Qualification: one("Qualifications", "QualificationID") },
    async prepare(c, _p, next) {
      const issues = required(next, "OrderID", "QualificationID");
      if (!issues.length) await inheritPartner(c, next);
      return issues;
    },
  },
  ServiceOrderPositions: {
    name: "ServiceOrderPositions", type: "ServiceOrderPosition", table: "service_order_position", versioned: true, permissions: work, search: ["Description"], defaultOrder: "IncurredOn,CreatedAt",
    properties: {
      ...id,
      OrderID: guid("order_id", immutable), PartnerID: guid("partner_id", computed), Kind: text("kind", 20), Description: text("description", 500),
      Quantity: prop("quantity", "Edm.Decimal", { scale: 3 }), Unit: text("unit", 20), Cost: prop("cost", "Edm.Decimal", { scale: 2, ...nullable }),
      Billable: flag("billable"), IncurredOn: date("incurred_on"), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: { Order: one("ServiceOrders", "OrderID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Billable: true });
      const issues = validatePosition(next);
      if (!issues.length && !before) await inheritPartner(c, next);
      return issues;
    },
  },
  Appointments: {
    name: "Appointments", type: "Appointment", table: "appointment", versioned: true, permissions: { read: "order.read" }, search: ["Note"], defaultOrder: "StartsAt",
    properties: {
      ...id,
      OrderID: guid("order_id", computed), PartnerID: guid("partner_id", computed), StartsAt: at("starts_at"), EndsAt: at("ends_at"), Status: text("status", 20, computed),
      Note: text("note", 2000, computed), CancelReason: text("cancel_reason", 2000, computed), OverrideReason: text("override_reason", 2000, { ...computed, ...internal }),
      CustomerState: text("customer_state", 20, computed), CustomerName: text("customer_name", 200, computed), CustomerNote: text("customer_note", 2000, computed),
      CustomerAt: at("customer_at", nullable), ProposedStartsAt: at("proposed_starts_at", nullable), ProposedEndsAt: at("proposed_ends_at", nullable), ...stamps,
    },
    navigations: { Order: one("ServiceOrders", "OrderID"), Technicians: many("AppointmentTechnicians", "AppointmentID") },
  },
  AppointmentTechnicians: {
    name: "AppointmentTechnicians", type: "AppointmentTechnician", table: "appointment_technician", versioned: true, permissions: { read: "order.read" }, search: ["Name"], defaultOrder: "Name",
    properties: { ...id, AppointmentID: guid("appointment_id", computed), UserID: guid("user_id", { ...computed, ...internal }), Name: text("user_name", 200, computed) },
    navigations: { Appointment: one("Appointments", "AppointmentID") },
  },
  ServiceReports: {
    name: "ServiceReports", type: "ServiceReport", table: "service_report", versioned: false, permissions: { read: "order.read" }, search: ["Number"], defaultOrder: "ReportVersion desc",
    properties: {
      ...id, OrderID: guid("order_id", computed), Number: text("number", 40, computed), ReportVersion: int("report_version", computed), Size: int("size", computed),
      Sha256: text("sha256", 64, computed), CreatedByName: text("created_by_name", 200, computed), CreatedAt: stamps.CreatedAt,
    },
    navigations: { Order: one("ServiceOrders", "OrderID"), Confirmation: { target: "ServiceReportConfirmations", collection: false, local: "ID", remote: "ReportID" } },
  },
  ServiceReportConfirmations: {
    name: "ServiceReportConfirmations", type: "ServiceReportConfirmation", table: "service_report_confirmation", versioned: false, permissions: { read: "order.read" }, search: ["Name"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id, ReportID: guid("report_id", computed), Name: text("name", 200, computed), Channel: text("channel", 10, computed), Note: text("note", 2000, computed), Sha256: text("sha256", 64, computed),
      RecordedByName: text("recorded_by_name", 200, computed), CreatedAt: stamps.CreatedAt,
    },
    navigations: {},
  },
  MaintenancePlans: {
    name: "MaintenancePlans", type: "MaintenancePlan", table: "maintenance_plan", versioned: true, permissions: manage, search: ["Title"], defaultOrder: "NextDue,Title",
    properties: {
      ...id,
      PartnerID: guid("partner_id", immutable), SiteID: guid("site_id", nullable), Title: text("title", 200), Description: text("description", 10_000),
      ChecklistTemplateID: guid("checklist_template_id", nullable), PlannedMinutes: int("planned_minutes"), IntervalUnit: text("interval_unit", 10), IntervalCount: int("interval_count"),
      FirstDue: date("first_due"), Occurrences: int("occurrences", computed), NextDue: date("next_due", computed), LeadDays: int("lead_days"), Active: flag("active"), ...stamps,
      CiID: guid("ci_id", nullable), ContractID: guid("contract_id", nullable), Trigger: text("trigger_kind", 10), MeterUnit: text("meter_unit", 20), MeterInterval: prop("meter_interval", "Edm.Decimal", { scale: 3, nullable: true }), NextMeter: prop("next_meter", "Edm.Decimal", { scale: 3, nullable: true, computed: true }),
      LimitValue: prop("limit_value", "Edm.Decimal", { scale: 3, nullable: true }), LimitBelow: flag("limit_below"),
      Priority: int("priority"), OrderType: text("order_type", 20), DowntimeMinutes: int("downtime_minutes", nullable), Automatic: flag("automatic"), EscalationDays: int("escalation_days"),
      // Verlangte Qualifikationen als Text für die Liste; gepflegt über /maintenance-plans/:id/qualifications
      QualificationNames: { column: "id", expression: "(SELECT string_agg(q.name, ', ' ORDER BY lower(q.name)) FROM maintenance_plan_qualification x JOIN qualification q ON q.id = x.qualification_id WHERE x.plan_id = t.id)", type: "Edm.String", nullable: true, computed: true },
    },
    navigations: { Partner: one("BusinessPartners", "PartnerID"), Site: one("Sites", "SiteID"), ChecklistTemplate: one("ChecklistTemplates", "ChecklistTemplateID"), Orders: many("ServiceOrders", "PlanID"), Device: one("ConfigurationItems", "CiID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Active: true, OrderType: "maintenance", Trigger: "calendar", MeterUnit: "", LimitBelow: true, Priority: 3, Automatic: false, EscalationDays: 3, LeadDays: 14, PlannedMinutes: 60, IntervalUnit: "month", IntervalCount: 1 });
      const issues = [...validatePlan(next), ...validateMaintenancePlan(next)];
      if (issues.length) return issues;
      next.MeterUnit = String(next.MeterUnit).trim();
      if (next.Trigger === "meter" && (!before || ["Trigger", "CiID", "MeterUnit", "MeterInterval"].some((f) => String(next[f]) !== String(before[f])))) {
        const last = (await c.query("SELECT value::text FROM asset_meter_reading WHERE ci_id = $1 AND unit = $2 AND NOT gauge ORDER BY read_at DESC LIMIT 1", [next.CiID, next.MeterUnit])).rows[0]?.value ?? "0";
        next.NextMeter = add(last, String(next.MeterInterval));
      }
      // Ein geänderter Rhythmus beginnt neu mit dem angegebenen Tag
      if (!before || ["FirstDue", "IntervalUnit", "IntervalCount"].some((f) => next[f] !== before[f])) {
        next.Occurrences = 0;
        next.NextDue = next.FirstDue;
      }
      return [];
    },
  },
  Qualifications: catalog("Qualifications", "Qualification", "qualification", manage),
  ActivityTypes: {
    ...catalog("ActivityTypes", "ActivityType", "activity_type", { read: "order.internal", create: "tenant.write", update: "tenant.write" }),
    properties: { ...id, Name: text("name", 100), Billable: flag("billable"), ProductID: guid("product_id", nullable), Active: flag("active"), ...stamps },
    navigations: { Product: one("Products", "ProductID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Active: true, Billable: true });
      const issues = required(next, "Name");
      // Zeit ist Arbeit: nur ein aktiver Artikel für Leistungen; ein schon hinterlegter bleibt auch nach dem Stilllegen
      if (next.ProductID && next.ProductID !== before?.ProductID && !(await c.query("SELECT 1 FROM product WHERE id = $1 AND kind IN ('service', 'flat') AND active", [next.ProductID])).rowCount) issues.push({ field: "ProductID", code: "INVALID_VALUE" });
      return issues;
    },
  },
  ChecklistTemplates: catalog("ChecklistTemplates", "ChecklistTemplate", "checklist_template", manage, { Items: text("items", 20_000) }),
  UserQualifications: {
    name: "UserQualifications", type: "UserQualification", table: "user_qualification", versioned: true, permissions: { ...manage, delete: "schedule.write" }, search: [], defaultOrder: "CreatedAt",
    properties: { ...id, UserID: guid("user_id", immutable), QualificationID: guid("qualification_id", immutable), ValidUntil: date("valid_until", nullable), CreatedAt: stamps.CreatedAt },
    navigations: { User: one("Agents", "UserID"), Qualification: one("Qualifications", "QualificationID") },
    prepare: (_c, _p, next) => required(next, "UserID", "QualificationID"),
  },
  WorkSchedules: {
    name: "WorkSchedules", type: "WorkSchedule", table: "work_schedule", versioned: true, permissions: { ...manage, delete: "schedule.write" }, search: [], defaultOrder: "CreatedAt",
    properties: { ...id, UserID: guid("user_id", { ...nullable, ...immutable }), Hours: prop("hours", "Edm.String"),
      // Obergrenze und Verfall von Überstunden kürzen Stundenkonten: nur für die Leitung
      CapMode: text("cap_mode", 10, lead), CapMinutes: int("cap_minutes", { ...nullable, ...lead }), CapFrom: date("cap_from", { ...nullable, ...lead, computed: true }),
      ExpiryMode: text("expiry_mode", 10, lead), ExpiryMonths: int("expiry_months", { ...nullable, ...lead }), ExpiryFrom: date("expiry_from", { ...nullable, ...lead, computed: true }), ...stamps },
    navigations: { User: one("Agents", "UserID") },
    prepare(_c, _p, next, before) {
      if (!before && !next.UserID) return [{ field: "UserID", code: "REQUIRED" }];
      const issues: Issue[] = [], standard = before && !before.UserID;
      defaults(next, { CapMode: standard ? "off" : "default", ExpiryMode: standard ? "off" : "default" });
      const range = (field: string, min: number, max: number) => { if (next[field] === null || next[field] === undefined) issues.push({ field, code: "REQUIRED" }); else if (Number(next[field]) < min || Number(next[field]) > max) issues.push({ field, code: "INVALID_VALUE" }); };
      if (!CAP_MODES.includes(next.CapMode as never) || (standard && next.CapMode === "default")) issues.push({ field: "CapMode", code: "INVALID_VALUE" });
      if (!EXPIRY_MODES.includes(next.ExpiryMode as never) || (standard && next.ExpiryMode === "default")) issues.push({ field: "ExpiryMode", code: "INVALID_VALUE" });
      if (["report", "cut"].includes(String(next.CapMode))) range("CapMinutes", 0, 60_000); else next.CapMinutes = null;
      if (next.ExpiryMode === "on") range("ExpiryMonths", 1, 36); else next.ExpiryMonths = null;
      let hours: unknown;
      try { hours = JSON.parse(String(next.Hours)); } catch { /* unten gemeldet */ }
      return isValidWeeklyHours(hours) ? issues : [{ field: "Hours", code: "INVALID_HOURS" }, ...issues];
    },
  },
  Absences: {
    name: "Absences", type: "Absence", table: "absence", versioned: true, permissions: { ...manage, delete: "schedule.write" }, search: [], defaultOrder: "FirstDay desc",
    properties: { ...id, UserID: guid("user_id", immutable), Kind: text("kind", 20, { permission: "schedule.write" }), FirstDay: date("first_day"), LastDay: date("last_day"), Part: text("part", 5), FromTime: text("from_time", 5, nullable), ToTime: text("to_time", 5, nullable), ...stamps },
    navigations: { User: one("Agents", "UserID") },
    prepare(_c, _p, next) {
      defaults(next, { Kind: "unavailable", LastDay: next.FirstDay, Part: "full" });
      const issues = required(next, "UserID", "FirstDay");
      if (!ABSENCE_KINDS.includes(next.Kind as never)) issues.push({ field: "Kind", code: "INVALID_VALUE" });
      if (!ABSENCE_PARTS.includes(next.Part as never)) issues.push({ field: "Part", code: "INVALID_VALUE" });
      // Uhrzeiten gelten nur bei einzelnen Stunden; „Ganzer Tag“ räumt sie wieder ab
      if (next.Part !== "hours") next.FromTime = next.ToTime = null;
      else for (const field of ["FromTime", "ToTime"] as const) if (!next[field]) issues.push({ field, code: "REQUIRED" }); else if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(next[field]))) issues.push({ field, code: "INVALID_VALUE" });
      if (!issues.length && next.Part === "hours" && String(next.ToTime) <= String(next.FromTime)) issues.push({ field: "ToTime", code: "ABSENCE_TIME_ORDER" });
      if (!issues.length && next.Part !== "full" && next.LastDay !== next.FirstDay) issues.push({ field: "LastDay", code: "ABSENCE_HALF_DAY" });
      if (!issues.length && String(next.LastDay) < String(next.FirstDay)) issues.push({ field: "LastDay", code: "INVALID_VALUE" });
      return issues;
    },
  },
  TimeSettings: {
    name: "TimeSettings", type: "TimeSetting", table: "time_settings", versioned: true, permissions: { read: "order.internal", update: "tenant.write" }, search: [], defaultOrder: "ID",
    properties: {
      ...id, RoundingMinutes: int("rounding_minutes"), RoundingMode: text("rounding_mode", 10), MinimumMinutes: int("minimum_minutes"), ForgottenAfterMinutes: int("forgotten_after_minutes"), AutoRelease: flag("auto_release"), AutoReleaseMinutes: int("auto_release_minutes"), AutoDraft: flag("auto_draft"), ...stamps,
    },
    navigations: {},
  },
};

/** Legt die Punkte einer Vorlage hinten an; "!" am Zeilenanfang kennzeichnet Pflichtpunkte. */
export async function applyTemplate(c: Client, p: Principal, order: { id: string; partner_id: string }, templateId: string) {
  const template = (await c.query("SELECT items FROM checklist_template WHERE id = $1", [templateId])).rows[0];
  if (!template) throw new AppError(409, "REFERENCE_INVALID");
  const lines = (template.items as string).split("\n").map((l) => l.trim()).filter((l) => l.replace(/^!/, "").trim());
  const offset = (await c.query("SELECT coalesce(max(position), 0)::int AS n FROM service_order_item WHERE order_id = $1", [order.id])).rows[0].n;
  for (const [i, line] of lines.entries())
    await c.query("INSERT INTO service_order_item (tenant_id, partner_id, order_id, position, kind, title, required) VALUES ($1,$2,$3,$4,'check',$5,$6)",
      [p.tenantId, order.partner_id, order.id, offset + i + 1, line.replace(/^!/, "").trim().slice(0, 300), line.startsWith("!")]);
}

/** Sperrt den Auftrag für einen Befehl. */
export async function lockOrder(c: Client, orderId: string): Promise<Row & { id: string; partner_id: string; status: OrderStatus; version: number }> {
  const order = (await c.query("SELECT * FROM service_order WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!order) throw new AppError(404, "NOT_FOUND");
  return order;
}

export const orderStatusBody = {
  type: "object", required: ["status"], additionalProperties: false,
  properties: {
    status: { type: "string", enum: ORDER_STATUSES }, note: { type: "string", maxLength: 2000, description: "interne Begründung" },
    workSummary: { type: "string", maxLength: 10_000, description: "ausgeführte Arbeiten, erscheint im Leistungsnachweis" },
  },
} as const;
/** Statuswechsel mit allen Folgen: Termine, Zuständigkeit, Abrechnung. Auch der mobile Weg läuft hierüber. */
export async function changeOrderStatus(c: Client, p: Principal, orderId: string, ifMatch: string | undefined, change: OrderChange) {
  const order = await lockOrder(c, orderId);
  assertVersion(ifMatch, order.version);
  if (!allowedOrderTransitions(order.status, { external: p.partnerId !== null, permissions: p.permissions }).includes(change.status)) throw new AppError(409, "TRANSITION_INVALID");
  const open = (await c.query("SELECT count(*)::int AS n FROM service_order_item WHERE order_id = $1 AND required AND state = 'open'", [order.id])).rows[0].n;
  assertValid(validateOrderChange(order.status, change, open));
  if (["completed", "cancelled"].includes(change.status)) {
    if ((await c.query("SELECT 1 FROM time_entry WHERE order_id = $1 AND status IN ('running', 'paused')", [order.id])).rowCount) throw new AppError(409, "ORDER_TIMER_ACTIVE");
    // Begonnene Termine gelten als wahrgenommen, künftige entfallen
    await c.query(
      `UPDATE appointment SET status = CASE WHEN $2 AND starts_at <= now() THEN 'done' ELSE 'cancelled' END,
              cancel_reason = CASE WHEN $2 AND starts_at <= now() THEN '' WHEN $2 THEN 'Auftrag ist fertiggestellt' ELSE 'Auftrag wurde storniert' END
       WHERE order_id = $1 AND status = 'planned'`, [order.id, change.status === "completed"]);
  }
  await c.query(
    `UPDATE service_order SET status = $2, status_note = $3, work_summary = CASE WHEN $2 = 'completed' THEN $4 ELSE work_summary END,
            lead_id = CASE WHEN $2 = 'in_progress' THEN coalesce(lead_id, $5) ELSE lead_id END,
            completed_at = CASE WHEN $2 = 'completed' THEN now() WHEN $2 = 'closed' THEN completed_at END,
            closed_at = CASE WHEN $2 IN ('closed', 'cancelled') THEN now() END
     WHERE id = $1`, [order.id, change.status, change.note?.trim() ?? "", change.workSummary?.trim() ?? "", p.userId]);
  if (change.status === "completed") { await settleOrderPositions(c, p, order.id); await billAgreed(c, p, order.id, await todayOf(c, p)); }
  else if (order.status === "completed" && change.status === "in_progress") await reverseOrderPositions(c, p, order.id, change.note?.trim() ?? "");
  await followWork(c, p, order.task_id as string | null, { kind: "service_order", id: order.id }, order.status, change.note);
}

export async function ordersPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "order.read" };

  app.get("/api/v1/service-orders/:id/transitions", {
    config: read, schema: { tags: ["orders"], summary: "Für den Aufrufer erlaubte Statuswechsel", params: idParams },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { rows } = await db.asPrincipal(p, (c) => c.query("SELECT status, version FROM service_order WHERE id = $1", [idOf(req)]));
    if (!rows[0]) throw new AppError(404, "NOT_FOUND");
    return { etag: `W/"${rows[0].version}"`, value: allowedOrderTransitions(rows[0].status, { external: p.partnerId !== null, permissions: p.permissions }) };
  });

  app.post("/api/v1/service-orders/:id/status", {
    config: { permission: "order.write" },
    schema: {
      tags: ["orders"], summary: "Status wechseln; verlangt If-Match. Geplant wird ein Auftrag durch einen Termin.", params: idParams,
      body: orderStatusBody,
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => changeOrderStatus(c, p, idOf(req), req.headers["if-match"], req.body as OrderChange));
    return reply.code(204).send();
  });

  app.post("/api/v1/service-orders/:id/checklist", {
    config: { permission: "order.write" },
    schema: { tags: ["orders"], summary: "Checklistenvorlage übernehmen", params: idParams, body: { type: "object", required: ["templateId"], additionalProperties: false, properties: { templateId: uuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => applyTemplate(c, p, await lockOrder(c, idOf(req)), (req.body as { templateId: string }).templateId));
    return reply.code(204).send();
  });

  app.get("/api/v1/service-orders/summary", { config: read, schema: { tags: ["orders"], summary: "Kennzahlen zu Aufträgen" } }, async (req) => {
    const p = requirePrincipal(req);
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      `SELECT count(*) FILTER (WHERE status NOT IN ('completed', 'closed', 'cancelled'))::int AS open, count(*) FILTER (WHERE status = 'new')::int AS unscheduled,
              count(*) FILTER (WHERE status = 'in_progress')::int AS "inProgress", count(*) FILTER (WHERE status = 'completed')::int AS completed,
              count(*) FILTER (WHERE status NOT IN ('completed', 'closed', 'cancelled') AND due_on < (now() AT TIME ZONE 'Europe/Berlin')::date)::int AS overdue,
              (SELECT count(*)::int FROM appointment WHERE status = 'planned' AND customer_state = 'proposed') AS proposals,
              (SELECT count(*)::int FROM appointment WHERE status = 'planned' AND customer_state = 'open' AND starts_at > now()) AS unconfirmed
       FROM service_order`));
    return rows[0];
  });

  app.post("/api/v1/maintenance-plans/run", {
    config: { permission: "schedule.write" },
    schema: { tags: ["orders"], summary: "Aufträge für fällige Wartungen erzeugen; mehrfacher Aufruf erzeugt keine Dubletten" },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      return { created: await generateMaintenance(c, p) };
    });
  });
}
