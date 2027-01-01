import { assessChange, CHANGE_TYPES, FINAL_STATUSES, isIsoDate, nextOccurrence, STATUS_SEVERITIES, TICKET_OUTCOMES, TICKET_TYPES, WAIT_REASONS, type Issue, type TicketType } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { EntitySet, Model, Property, Row } from "../../odata/edm.ts";
import { defaults, flag, id, nextNumber, prop, stamps, text } from "../fields.ts";
import { assessmentInput } from "./impact.ts";

const computed = { computed: true };
const immutable = { immutable: true };
const nullable = { nullable: true };
const ref = (column: string, more: Partial<Property> = {}) => prop(column, "Edm.Guid", more);
const number = (column: string, more: Partial<Property> = {}) => prop(column, "Edm.Int32", more);
const date = (column: string) => prop(column, "Edm.Date", nullable);
const instant = (column: string, more: Partial<Property> = {}) => prop(column, "Edm.DateTimeOffset", { nullable: true, ...more });
const to = (target: string, local: string) => ({ target, collection: false, local, remote: "ID" });

const required = (next: Row, ...fields: string[]): Issue[] => fields.filter((f) => next[f] === undefined || next[f] === null || !String(next[f]).trim()).map((field) => ({ field, code: "REQUIRED" }));
const between = (next: Row, field: string, min: number, max: number): Issue[] =>
  (next[field] === null || next[field] === undefined || (Number.isInteger(next[field]) && (next[field] as number) >= min && (next[field] as number) <= max) ? [] : [{ field, code: "INVALID_VALUE" }]);

const unknownPlaceholders = (body: unknown): Issue[] =>
  ([...String(body ?? "").matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].some((m) => !REPLY_PLACEHOLDERS.includes(m[1]!)) ? [{ field: "Body", code: "PLACEHOLDER_UNKNOWN" }] : []);

/** Einstellung mit Namen: für das Team lesbar, für Verwalter änderbar. */
const setting = (name: string, type: string, table: string, properties: EntitySet["properties"], more: Partial<EntitySet> = {}): EntitySet => ({
  name, type, table, versioned: true, permissions: { read: "ticket.internal", create: "tenant.write", update: "tenant.write" }, search: ["Name"], defaultOrder: "Name",
  properties: { ...id, ...properties, ...stamps }, navigations: {},
  prepare(_c, _p, next) { defaults(next, { Active: true }); return required(next, "Name"); },
  ...more,
});
const editable = { read: "ticket.internal", create: "tenant.write", update: "tenant.write", delete: "tenant.write" };
const readonly = (name: string, type: string, table: string, read: string, versioned: boolean, defaultOrder: string, properties: EntitySet["properties"], navigations: EntitySet["navigations"] = {}, search: string[] = []): EntitySet =>
  ({ name, type, table, versioned, permissions: { read }, search, defaultOrder, properties: { ...id, ...properties }, navigations });

async function openTask(c: Client, taskId: unknown) {
  const { rows } = await c.query("SELECT partner_id, status FROM task WHERE id = $1 FOR UPDATE", [taskId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  if (FINAL_STATUSES.includes(rows[0].status)) throw new AppError(409, "TICKET_CLOSED");
  return rows[0].partner_id;
}

/** OData-Entitäten des ITSM-Ausbaus. Statuswechsel, Entscheidungen und Verknüpfungen laufen über REST-Befehle. */
export const itsm: Model = {
  TicketQueues: setting("TicketQueues", "TicketQueue", "ticket_queue", {
    Name: text("name", 100), Description: text("description", 1000), TakeoverMinutes: number("takeover_minutes", nullable), CompletionMinutes: number("completion_minutes", nullable), Active: flag("active"),
    // Abweichende Ziele je Priorität; leer gilt der Wert für alle
    TakeoverP1: number("takeover_p1", nullable), TakeoverP2: number("takeover_p2", nullable), TakeoverP3: number("takeover_p3", nullable), TakeoverP4: number("takeover_p4", nullable), CompletionP1: number("completion_p1", nullable), CompletionP2: number("completion_p2", nullable), CompletionP3: number("completion_p3", nullable), CompletionP4: number("completion_p4", nullable),
    HoursPolicyID: ref("hours_policy_id", nullable),
  }, {
    navigations: { Members: { target: "TicketQueueMembers", collection: true, local: "ID", remote: "QueueID" } },
    prepare(_c, _p, next) { defaults(next, { Active: true }); return [...required(next, "Name"), ...["Takeover", "Completion"].flatMap((t) => [`${t}Minutes`, `${t}P1`, `${t}P2`, `${t}P3`, `${t}P4`].flatMap((name) => between(next, name, 1, 100_000)))]; },
  }),
  TicketQueueMembers: {
    name: "TicketQueueMembers", type: "TicketQueueMember", table: "ticket_queue_member", versioned: true, permissions: { read: "ticket.internal" }, search: [], defaultOrder: "ID",
    properties: { ...id, QueueID: ref("queue_id", computed), UserID: ref("user_id", computed) }, navigations: { Agent: to("Agents", "UserID") },
  },
  TicketTags: setting("TicketTags", "TicketTag", "ticket_tag", { Name: text("name", 40), Active: flag("active") }, {
    prepare(_c, _p, next) {
      defaults(next, { Active: true });
      return String(next.Name ?? "").includes("|") ? [{ field: "Name", code: "INVALID_VALUE" }] : required(next, "Name");
    },
  }),
  // Der feste Status dahinter bleibt nach dem Anlegen unverändert, damit laufende Tickets nicht unbemerkt den Status wechseln
  TicketStates: setting("TicketStates", "TicketState", "ticket_state", {
    Name: text("name", 40), Status: text("status", 20, immutable), WaitReason: text("wait_reason", 20, { ...immutable, ...nullable }), Position: number("position"), Active: flag("active"),
  }, {
    defaultOrder: "Position,Name",
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Position: 10, WaitReason: null });
      const base = next.Status === "in_progress" ? next.WaitReason === null : next.Status === "waiting" && ["customer", "supplier", "appointment"].includes(String(next.WaitReason));
      return [...required(next, "Name"), ...between(next, "Position", 1, 9999), ...(base ? [] : [{ field: "Status", code: "INVALID_VALUE" as const }])];
    },
  }),
  TicketSteps: {
    name: "TicketSteps", type: "TicketStep", table: "task_step", versioned: true, permissions: { read: "ticket.internal", create: "ticket.write", update: "ticket.write", delete: "ticket.write" },
    search: ["Title"], defaultOrder: "Position",
    properties: {
      ...id, TicketID: ref("task_id", immutable), PartnerID: ref("partner_id", computed), Position: number("position"), Title: text("title", 300), AssigneeID: ref("assignee_id", nullable), DueOn: date("due_on"),
      DoneAt: instant("done_at"), DoneByName: text("done_by_name", 200, computed), ...stamps,
    },
    navigations: { Ticket: to("Tickets", "TicketID"), Assignee: to("Agents", "AssigneeID") },
    async prepare(c, p, next, before) {
      const issues = required(next, "TicketID", "Title");
      if (issues.length) return issues;
      next.PartnerID = await openTask(c, next.TicketID);
      if (next.Position === undefined || next.Position === null) next.Position = (await c.query("SELECT coalesce(max(position), 0)::int + 1 AS n FROM task_step WHERE task_id = $1", [next.TicketID])).rows[0].n;
      if (!before) next.DoneByName = "";
      if (!!next.DoneAt !== !!before?.DoneAt) next.DoneByName = next.DoneAt ? (await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0]?.display_name ?? "" : "";
      return [];
    },
  },
  StepTemplates: setting("StepTemplates", "StepTemplate", "step_template", { Name: text("name", 100), Items: text("items", 5000), Active: flag("active") }, {
    permissions: editable, prepare(_c, _p, next) { defaults(next, { Active: true }); return required(next, "Name", "Items"); },
  }),
  TicketTemplates: setting("TicketTemplates", "TicketTemplate", "ticket_template", {
    Name: text("name", 100), Type: text("type", 10), Title: text("title", 200), Questions: text("questions", 5000), Solution: text("solution", 10_000), Impact: prop("impact", "Edm.Int32"), Urgency: prop("urgency", "Edm.Int32"),
    CategoryID: ref("category_id", nullable), QueueID: ref("queue_id", nullable), StepTemplateID: ref("step_template_id", nullable), Active: flag("active"),
  }, {
    permissions: editable, navigations: { Category: to("TicketCategories", "CategoryID"), Queue: to("TicketQueues", "QueueID"), StepTemplate: to("StepTemplates", "StepTemplateID") },
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Type: "incident", Impact: 3, Urgency: 3 });
      return [...required(next, "Name", "Title"), ...(TICKET_TYPES.includes(next.Type as TicketType) ? [] : [{ field: "Type", code: "INVALID_VALUE" }]),
        ...["Impact", "Urgency"].filter((f) => ![1, 2, 3].includes(next[f] as number)).map((field) => ({ field, code: "INVALID_VALUE" }))];
    },
  }),
  TicketSchedules: setting("TicketSchedules", "TicketSchedule", "ticket_schedule", {
    PartnerID: ref("partner_id"), Title: text("title", 200), Description: text("description", 10_000), CategoryID: ref("category_id", nullable), QueueID: ref("queue_id", nullable), AssigneeID: ref("assignee_id", nullable), StepTemplateID: ref("step_template_id", nullable), EstimatedMinutes: number("estimated_minutes", nullable),
    Unit: text("unit", 10), Count: number("count"), FirstOn: prop("first_on", "Edm.Date"), EndsOn: date("ends_on"), NextOn: prop("next_on", "Edm.Date", computed), LastOn: prop("last_on", "Edm.Date", { ...nullable, ...computed }), LastError: text("last_error", 100, computed), Active: flag("active"),
  }, {
    permissions: editable, search: ["Title"], defaultOrder: "NextOn,Title",
    navigations: { Partner: to("BusinessPartners", "PartnerID"), Category: to("TicketCategories", "CategoryID"), Queue: to("TicketQueues", "QueueID"), Assignee: to("Agents", "AssigneeID"), StepTemplate: to("StepTemplates", "StepTemplateID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Active: true, Description: "", Unit: "month", Count: 1, EndsOn: null });
      const issues = [...required(next, "Title", "PartnerID", "FirstOn"), ...between(next, "Count", 1, 60), ...between(next, "EstimatedMinutes", 1, 60_000), ...(["week", "month", "year"].includes(next.Unit as string) ? [] : [{ field: "Unit", code: "INVALID_VALUE" }])];
      if (next.FirstOn && !isIsoDate(next.FirstOn)) issues.push({ field: "FirstOn", code: "INVALID_VALUE" });
      if (next.EndsOn && (!isIsoDate(next.EndsOn) || next.EndsOn < String(next.FirstOn))) issues.push({ field: "EndsOn", code: "INVALID_VALUE" });
      if (issues.length) return issues;
      // Neu gerechnet wird nur, wenn sich der Rhythmus ändert oder die Wiederholung wieder eingeschaltet wird
      if (!before || !before.Active || ["Unit", "Count", "FirstOn"].some((f) => next[f] !== before[f])) {
        const day = (await c.query("SELECT (now() AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = current_tenant()))::date::text AS d")).rows[0].d as string;
        const last = before?.LastOn as string | null | undefined, from = last && last >= day ? (await c.query("SELECT ($1::date + 1)::text AS d", [last])).rows[0].d as string : day;
        next.NextOn = nextOccurrence({ firstDue: next.FirstOn as string, unit: next.Unit as "week", count: next.Count as number }, from);
      }
      return [];
    },
  }),
  ReplyTemplates: setting("ReplyTemplates", "ReplyTemplate", "reply_template", { Name: text("name", 100), Body: text("body", 10_000), CategoryID: ref("category_id", nullable), NextStatus: text("next_status", 20, nullable), Active: flag("active") }, {
    permissions: editable, navigations: { Category: to("TicketCategories", "CategoryID") },
    prepare(_c, _p, next) {
      defaults(next, { Active: true });
      if (next.NextStatus && !["waiting", "resolved"].includes(next.NextStatus as string)) return [{ field: "NextStatus", code: "INVALID_VALUE" }];
      return [...required(next, "Name", "Body"), ...unknownPlaceholders(next.Body)];
    },
  }),
  TicketMacros: setting("TicketMacros", "TicketMacro", "ticket_macro", {
    Name: text("name", 100), CategoryID: ref("category_id", nullable), Body: text("body", 10_000), Visibility: text("visibility", 10), NextStatus: text("next_status", 20, nullable), WaitReason: text("wait_reason", 20, nullable), Outcome: text("outcome", 20, nullable),
    AssignMe: flag("assign_me"), SetAssigneeID: ref("set_assignee_id", nullable), SetQueueID: ref("set_queue_id", nullable), SetPriority: number("set_priority", nullable), SetTagID: ref("set_tag_id", nullable), StepTemplateID: ref("step_template_id", nullable), Active: flag("active"),
  }, {
    permissions: editable, navigations: { Category: to("TicketCategories", "CategoryID"), Queue: to("TicketQueues", "SetQueueID"), Assignee: to("Agents", "SetAssigneeID"), Tag: to("TicketTags", "SetTagID"), StepTemplate: to("StepTemplates", "StepTemplateID") },
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Body: "", Visibility: "public", AssignMe: false });
      const status = (next.NextStatus as string | null | undefined) ?? null, wrong = (field: string, code = "INVALID_VALUE"): Issue => ({ field, code });
      if (status !== "waiting") next.WaitReason = null; else next.WaitReason ??= "customer";
      if (status !== "resolved") next.Outcome = null;
      if (next.AssignMe) next.SetAssigneeID = null;
      return [...required(next, "Name", ...(status === "resolved" ? ["Body"] : [])), ...between(next, "SetPriority", 1, 4), ...unknownPlaceholders(next.Body),
        ...(["public", "internal"].includes(next.Visibility as string) && !(status === "resolved" && next.Visibility === "internal") ? [] : [wrong("Visibility")]),
        ...(status === null || ["in_progress", "waiting", "resolved"].includes(status) ? [] : [wrong("NextStatus")]),
        ...(!next.WaitReason || (WAIT_REASONS as readonly string[]).includes(next.WaitReason as string) ? [] : [wrong("WaitReason")]),
        ...(!next.Outcome || (TICKET_OUTCOMES as readonly string[]).includes(next.Outcome as string) ? [] : [wrong("Outcome")]),
        ...(String(next.Body).trim() || status || next.AssignMe || next.SetAssigneeID || next.SetQueueID || next.SetPriority || next.SetTagID || next.StepTemplateID ? [] : [wrong("Body", "MACRO_EMPTY")])];
    },
  }),
  AssignmentRules: setting("AssignmentRules", "AssignmentRule", "assignment_rule", {
    Position: number("position"), Name: text("name", 100), Active: flag("active"), Stop: flag("stop"), CategoryID: ref("category_id", nullable), PartnerID: ref("partner_id", nullable), Sender: text("sender", 500), Keywords: text("keywords", 1000),
    SetQueueID: ref("set_queue_id", nullable), SetAssigneeID: ref("set_assignee_id", nullable), SetPriority: number("set_priority", nullable), SetTagID: ref("set_tag_id", nullable),
  }, {
    permissions: editable, defaultOrder: "Position",
    navigations: { Category: to("TicketCategories", "CategoryID"), Partner: to("BusinessPartners", "PartnerID"), Queue: to("TicketQueues", "SetQueueID"), Assignee: to("Agents", "SetAssigneeID"), Tag: to("TicketTags", "SetTagID") },
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Stop: false, Position: 10, Sender: "", Keywords: "" });
      return [...required(next, "Name"), ...between(next, "Position", 1, 9999), ...between(next, "SetPriority", 1, 4),
        ...(next.CategoryID || next.PartnerID || next.Sender || next.Keywords ? [] : [{ field: "Keywords", code: "RULE_CONDITION" }]),
        ...(next.SetQueueID || next.SetAssigneeID || next.SetPriority || next.SetTagID ? [] : [{ field: "SetQueueID", code: "RULE_ACTION" }])];
    },
  }),
  AssignmentLogs: readonly("AssignmentLogs", "AssignmentLog", "assignment_log", "ticket.internal", false, "CreatedAt desc",
    { TicketID: ref("task_id", computed), RuleName: text("rule_name", 100, computed), CreatedAt: stamps.CreatedAt }, { Ticket: to("Tickets", "TicketID") }),

  Problems: {
    name: "Problems", type: "Problem", table: "problem", versioned: true, permissions: { read: "problem.read", create: "problem.write", update: "problem.write" },
    search: ["Number", "Title", "Description", "Cause", "Workaround"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id, Number: text("number", 20, computed), Title: text("title", 200), Description: text("description", 10_000), Status: text("status", 20, computed), Priority: number("priority"),
      CategoryID: ref("category_id", nullable), AssigneeID: ref("assignee_id", nullable), Cause: text("cause", 10_000), Workaround: text("workaround", 10_000), Solution: text("solution", 10_000), TicketCount: number("ticket_count", computed),
      ResolvedAt: instant("resolved_at", computed), ClosedAt: instant("closed_at", computed), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: { Category: to("TicketCategories", "CategoryID"), Assignee: to("Agents", "AssigneeID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Priority: 3, Description: "", Cause: "", Workaround: "", Solution: "" });
      const issues = [...required(next, "Title"), ...between(next, "Priority", 1, 4),
        // Was der erreichte Stand verlangt, darf nicht wieder leer werden
        ...(before?.Status === "known_error" ? required(next, "Cause", "Workaround") : before?.Status === "resolved" ? required(next, "Cause", "Solution") : [])];
      if (!issues.length && !before) next.Number = await nextNumber(c, "problem");
      return issues;
    },
  },
  ChangeTemplates: {
    name: "ChangeTemplates", type: "ChangeTemplate", table: "change_template", versioned: true,
    // Eine Vorlage ist die vorweggenommene Genehmigung
    permissions: { read: "change.read", create: "change.approve", update: "change.approve" }, search: ["Name"], defaultOrder: "Name",
    properties: {
      ...id, Name: text("name", 200), Description: text("description", 10_000), ImplementPlan: text("implement_plan", 20_000), TestPlan: text("test_plan", 20_000), BackoutPlan: text("backout_plan", 20_000),
      PlannedMinutes: number("planned_minutes"), Active: flag("active"), ApprovedByName: text("approved_by_name", 200, computed), ...stamps,
    },
    navigations: {},
    prepare(_c, _p, next) { defaults(next, { Active: true, Description: "", PlannedMinutes: 60 }); return [...required(next, "Name", "ImplementPlan", "TestPlan", "BackoutPlan"), ...between(next, "PlannedMinutes", 5, 43_200)]; },
  },
  Changes: {
    name: "Changes", type: "Change", table: "change_request", versioned: true, permissions: { read: "change.read", create: "change.write", update: "change.write" },
    search: ["Number", "Title", "Description"], defaultOrder: "CreatedAt desc",
    properties: {
      ...id, Number: text("number", 20, computed), Type: text("type", 10, immutable), TemplateID: ref("template_id", { ...nullable, ...immutable }), Title: text("title", 200), Description: text("description", 10_000), Status: text("status", 20, computed),
      AssigneeID: ref("assignee_id", nullable), Impact: number("impact"), Tested: flag("tested"), Reversible: flag("reversible"), Routine: flag("routine"), Risk: number("risk", computed),
      ImplementPlan: text("implement_plan", 20_000), TestPlan: text("test_plan", 20_000), BackoutPlan: text("backout_plan", 20_000), PlannedStart: instant("planned_start"), PlannedEnd: instant("planned_end"),
      ActualStart: instant("actual_start", computed), ActualEnd: instant("actual_end", computed), Approval: text("approval", 15, computed), ApprovalByName: text("approval_by_name", 200, computed), ApprovalAt: instant("approval_at", computed),
      ApprovalNote: text("approval_note", 5000, computed), Outcome: text("outcome", 15, { ...nullable, ...computed }), ReviewNote: text("review_note", 10_000, computed), ClosedAt: instant("closed_at", computed), CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: { Assignee: to("Agents", "AssigneeID"), Template: to("ChangeTemplates", "TemplateID") },
    async prepare(c, _p, next, before) {
      if (!CHANGE_TYPES.includes(next.Type as never)) return [{ field: "Type", code: "INVALID_VALUE" }];
      if ((next.Type === "standard") !== !!next.TemplateID) return [{ field: "TemplateID", code: next.TemplateID ? "INVALID_VALUE" : "REQUIRED" }];
      if (next.TemplateID && !before) {
        const t = (await c.query("SELECT * FROM change_template WHERE id = $1 AND active", [next.TemplateID])).rows[0];
        if (!t) return [{ field: "TemplateID", code: "INVALID_VALUE" }];
        Object.assign(next, { ImplementPlan: t.implement_plan, TestPlan: t.test_plan, BackoutPlan: t.backout_plan });
        defaults(next, { Title: t.name, Description: t.description, Tested: true, Reversible: true, Routine: true });
        if (next.PlannedStart && !next.PlannedEnd) next.PlannedEnd = new Date(Date.parse(String(next.PlannedStart)) + t.planned_minutes * 60_000).toISOString();
      }
      defaults(next, { Title: "", Description: "", Impact: 3, Tested: false, Reversible: false, Routine: false, ImplementPlan: "", TestPlan: "", BackoutPlan: "" });
      const issues = [...required(next, "Title"), ...between(next, "Impact", 1, 3)];
      if (next.PlannedStart && next.PlannedEnd && new Date(String(next.PlannedEnd)) <= new Date(String(next.PlannedStart))) issues.push({ field: "PlannedEnd", code: "INVALID_VALUE" });
      if (!issues.length && !before) next.Number = await nextNumber(c, "change");
      return issues;
    },
    async after(c, _p, changeId, next, before) {
      if (before && before.Status !== "draft") return;
      const input = await assessmentInput(c, changeId, { impact: next.Impact as number, tested: next.Tested as boolean, reversible: next.Reversible as boolean, routine: next.Routine as boolean });
      const result = assessChange(input);
      await c.query("UPDATE change_request SET risk = $2, assessment = $3 WHERE id = $1 AND (risk <> $2 OR assessment <> $3)", [changeId, result.risk, JSON.stringify({ ...result, criticality: input.criticality, affected: input.affected, partners: input.partners })]);
    },
  },
  MaintenanceWindows: {
    name: "MaintenanceWindows", type: "MaintenanceWindow", table: "maintenance_window", versioned: true, permissions: { read: "change.read", create: "change.write", update: "change.write", delete: "change.write" }, search: ["Name"], defaultOrder: "Name",
    properties: {
      ...id, Kind: text("kind", 10, immutable), Name: text("name", 100), PartnerID: ref("partner_id", nullable), Weekday: number("weekday", nullable), StartsTime: text("starts_time", 5, nullable), EndsTime: text("ends_time", 5, nullable),
      StartsOn: date("starts_on"), EndsOn: date("ends_on"), Active: flag("active"), ...stamps,
    },
    navigations: { Partner: to("BusinessPartners", "PartnerID") },
    prepare(_c, _p, next) {
      defaults(next, { Kind: "window", Active: true });
      const window = next.Kind === "window";
      if (!window && next.Kind !== "freeze") return [{ field: "Kind", code: "INVALID_VALUE" }];
      Object.assign(next, window ? { StartsOn: null, EndsOn: null } : { Weekday: null, StartsTime: null, EndsTime: null });
      const issues = required(next, "Name", ...(window ? ["Weekday", "StartsTime", "EndsTime"] : ["StartsOn", "EndsOn"]));
      if (issues.length) return issues;
      if (!window) return isIsoDate(next.StartsOn as string) && (next.EndsOn as string) >= (next.StartsOn as string) ? [] : [{ field: "EndsOn", code: "INVALID_VALUE" }];
      const time = /^([01]\d|2[0-3]):[0-5]\d$/;
      return [...between(next, "Weekday", 1, 7), ...["StartsTime", "EndsTime"].filter((f) => !time.test(String(next[f]))).map((field) => ({ field, code: "INVALID_VALUE" })),
        ...(next.StartsTime === next.EndsTime ? [{ field: "EndsTime", code: "INVALID_VALUE" }] : [])];
    },
  },
  MajorIncidents: {
    name: "MajorIncidents", type: "MajorIncident", table: "major_incident", versioned: true, permissions: { read: "ticket.internal", update: "ticket.write" }, search: ["Number", "Title", "Description"], defaultOrder: "StartedAt desc",
    properties: {
      ...id, Number: text("number", 20, computed), Title: text("title", 200), Description: text("description", 10_000), Status: text("status", 20, computed), ManagerID: ref("manager_id"), StartedAt: prop("started_at", "Edm.DateTimeOffset"),
      ResolvedAt: instant("resolved_at", computed), ClosedAt: instant("closed_at", computed), Resolution: text("resolution", 10_000, computed), Summary: text("summary", 20_000), Lessons: text("lessons", 20_000), TicketCount: number("ticket_count", computed),
      CreatedByName: text("created_by_name", 200, computed), ...stamps,
    },
    navigations: { Manager: to("Agents", "ManagerID") },
    prepare(_c, _p, next, before) {
      if (before?.Status === "closed") throw new AppError(409, "ITSM_CLOSED");
     
      const start = Date.parse(String(next.StartedAt));
      return [...required(next, "Title", "ManagerID", "StartedAt"), ...(start > Date.now() + 60_000 || (before?.ResolvedAt && start > Date.parse(String(before.ResolvedAt))) ? [{ field: "StartedAt", code: "INVALID_TIME" }] : [])];
    },
  },

  StatusComponents: setting("StatusComponents", "StatusComponent", "status_component", {
    Name: text("name", 100), Description: text("description", 1000), Position: number("position"), GroupID: ref("group_id", nullable), PartnerID: ref("partner_id", nullable), Public: flag("public"), Live: flag("live"), Active: flag("active"),
  }, {
    navigations: { Group: to("StatusGroups", "GroupID"), Partner: to("BusinessPartners", "PartnerID") }, defaultOrder: "Position",
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Description: "", Position: 10, Public: false, Live: true });
      return [...required(next, "Name"), ...between(next, "Position", 1, 9999), ...(next.Public && next.PartnerID ? [{ field: "Public", code: "STATUS_PUBLIC_CUSTOMER" }] : [])];
    },
  }),
  // Verschwindet eine Gruppe, bleiben ihre Dienste ohne Gruppe stehen
  StatusGroups: setting("StatusGroups", "StatusGroup", "status_group", { Name: text("name", 100), Position: number("position") }, {
    permissions: editable, defaultOrder: "Position", prepare(_c, _p, next) { defaults(next, { Position: 10 }); return [...required(next, "Name"), ...between(next, "Position", 1, 9999)]; },
  }),
  StatusTemplates: setting("StatusTemplates", "StatusTemplate", "status_template", { Name: text("name", 100), Kind: text("kind", 20), Title: text("title", 200), Severity: text("severity", 20), Body: text("body", 5000), Active: flag("active") }, {
    permissions: editable,
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Severity: "degraded" });
      return [...required(next, "Name", "Title", "Body"), ...(["incident", "maintenance"].includes(next.Kind as string) ? [] : [{ field: "Kind", code: "INVALID_VALUE" as const }]), ...((STATUS_SEVERITIES as readonly string[]).includes(next.Severity as string) ? [] : [{ field: "Severity", code: "INVALID_VALUE" as const }])];
    },
  }),
  TicketRatings: readonly("TicketRatings", "TicketRating", "ticket_rating", "ticket.internal", false, "CreatedAt desc", {
    TicketID: ref("task_id", computed), PartnerID: ref("partner_id", computed), Score: number("score", computed), Comment: text("comment", 2000, computed), RatedByName: text("rated_by_name", 200, computed), ResolvedAt: prop("resolved_at", "Edm.DateTimeOffset", computed), CreatedAt: stamps.CreatedAt,
  }, { Ticket: to("Tickets", "TicketID"), Partner: to("BusinessPartners", "PartnerID") }, ["Comment"]),

  Licenses: {
    name: "Licenses", type: "License", table: "license", versioned: true, permissions: { read: "ci.internal", create: "ci.write", update: "ci.write" }, search: ["Number", "Name", "Vendor"], defaultOrder: "Name",
    properties: {
      ...id, Number: text("number", 20, computed), PartnerID: ref("partner_id", immutable), Name: text("name", 200), Vendor: text("vendor", 100), Metric: text("metric", 10, immutable), Quantity: number("quantity"), Assigned: number("assigned", computed),
      Available: number("available", computed), ExpiresOn: date("expires_on"), AutoRenew: flag("auto_renew"), Active: flag("active"), SecretReference: text("secret_reference", 300), Notes: text("notes", 5000), ...stamps,
    },
    navigations: { Partner: to("BusinessPartners", "PartnerID"), Assignments: { target: "LicenseAssignments", collection: true, local: "ID", remote: "LicenseID" } },
    async prepare(c, _p, next, before) {
      defaults(next, { Vendor: "", Metric: "user", AutoRenew: false, Active: true, SecretReference: "", Notes: "" });
      const issues = [...required(next, "PartnerID", "Name", "Quantity"), ...between(next, "Quantity", 0, 1_000_000), ...(["user", "device"].includes(next.Metric as string) ? [] : [{ field: "Metric", code: "INVALID_VALUE" }])];
      if (!issues.length && !before) next.Number = await nextNumber(c, "license");
      return issues;
    },
  },
  LicenseAssignments: {
    name: "LicenseAssignments", type: "LicenseAssignment", table: "license_assignment", versioned: true, permissions: { read: "ci.internal", create: "ci.write", delete: "ci.write" }, search: [], defaultOrder: "CreatedAt",
    properties: { ...id, LicenseID: ref("license_id", immutable), PartnerID: ref("partner_id", computed), Metric: text("metric", 10, computed), ContactID: ref("contact_id", { ...nullable, ...immutable }), CiID: ref("ci_id", { ...nullable, ...immutable }), CreatedAt: stamps.CreatedAt },
    navigations: { License: to("Licenses", "LicenseID"), Contact: to("Contacts", "ContactID"), Ci: to("ConfigurationItems", "CiID") },
    async prepare(c, _p, next) {
      const issues = required(next, "LicenseID");
      if (issues.length) return issues;
      const license = (await c.query("SELECT partner_id, metric FROM license WHERE id = $1 FOR UPDATE", [next.LicenseID])).rows[0];
      if (!license) throw new AppError(404, "NOT_FOUND");
      Object.assign(next, { PartnerID: license.partner_id, Metric: license.metric });
      const [wanted, other] = license.metric === "user" ? ["ContactID", "CiID"] : ["CiID", "ContactID"];
      return [...required(next, wanted!), ...(next[other!] ? [{ field: other!, code: "INVALID_VALUE" }] : [])];
    },
  },
  CiTemplates: setting("CiTemplates", "CiTemplate", "ci_template", {
    Name: text("name", 100), Type: text("type", 20), Manufacturer: text("manufacturer", 100), Model: text("model", 100), Criticality: number("criticality"), WarrantyMonths: number("warranty_months", nullable), Notes: text("notes", 5000), Active: flag("active"),
  }, {
    permissions: { read: "ci.internal", create: "tenant.write", update: "tenant.write", delete: "tenant.write" },
    prepare(_c, _p, next) {
      defaults(next, { Active: true, Type: "other", Manufacturer: "", Model: "", Criticality: 2, Notes: "" });
      return [...required(next, "Name", "Type"), ...between(next, "Criticality", 1, 3), ...between(next, "WarrantyMonths", 1, 240)];
    },
  }),

  EventSources: {
    name: "EventSources", type: "EventSource", table: "event_source", versioned: true, permissions: { read: "ticket.internal", update: "tenant.write" }, search: ["Name"], defaultOrder: "Name",
    properties: {
      ...id, Name: text("name", 100), Format: text("format", 20, computed), PartnerID: ref("partner_id", nullable), QueueID: ref("queue_id", nullable), TicketSeverity: number("ticket_severity"), AutoResolve: flag("auto_resolve"), Active: flag("active"), ...stamps,
    },
    navigations: { Partner: to("BusinessPartners", "PartnerID"), Queue: to("TicketQueues", "QueueID") },
    prepare: (_c, _p, next) => [...required(next, "Name"), ...between(next, "TicketSeverity", 1, 4)],
  },
  TelephonySources: readonly("TelephonySources", "TelephonySource", "telephony_source", "tenant.write", true, "Name", {
    Name: text("name", 100, computed), MissedCallback: prop("missed_callback", "Edm.Boolean", computed), DialUrl: text("dial_url", 1000, computed), DialMethod: text("dial_method", 4, computed), DialBody: text("dial_body", 2000, computed),
    LastEventAt: instant("last_event_at", computed), Active: prop("active", "Edm.Boolean", computed),
  }),
  TelephonyExtensions: {
    name: "TelephonyExtensions", type: "TelephonyExtension", table: "telephony_extension", versioned: true, permissions: { read: "tenant.write", create: "tenant.write", update: "tenant.write", delete: "tenant.write" }, search: ["Extension"], defaultOrder: "Extension",
    properties: { ...id, SourceID: ref("source_id", immutable), Extension: text("extension", 50), UserID: ref("user_id"), ...stamps },
    navigations: { Source: to("TelephonySources", "SourceID"), Agent: to("Agents", "UserID") },
    async prepare(c, _p, next) {
      const issues = required(next, "SourceID", "Extension", "UserID");
      if (next.Extension && !/^[A-Za-z0-9._-]{1,50}$/.test(String(next.Extension))) issues.push({ field: "Extension", code: "INVALID_VALUE" });
      if (!issues.length && !(await c.query("SELECT 1 FROM agent WHERE id = $1 AND active", [next.UserID])).rowCount) issues.push({ field: "UserID", code: "REFERENCE_INVALID" });
      return issues;
    },
  },
  // Geheimnis und Vorschau gibt nur modules/itsm/device-sync.ts weiter, das Geheimnis nie
  DeviceSources: readonly("DeviceSources", "DeviceSource", "device_source", "tenant.write", true, "Name", {
    PartnerID: ref("partner_id", computed), Name: text("name", 100, computed), Kind: text("kind", 10, computed), Url: text("url", 1000, computed), AuthHeader: text("auth_header", 60, computed), ListPath: text("list_path", 200, computed),
    MapID: text("map_id", 200, computed), MapName: text("map_name", 200, computed), MapSerial: text("map_serial", 200, computed), MapManufacturer: text("map_manufacturer", 200, computed), MapModel: text("map_model", 200, computed), MapSeen: text("map_seen", 200, computed),
    DirectoryID: text("directory_id", 100, computed), ClientID: text("client_id", 100, computed), DeviceType: text("device_type", 20, computed), FetchedAt: instant("fetched_at", computed), Refresh: text("refresh", 10, computed), Pending: number("pending", computed), LastError: text("last_error", 60, computed), Active: prop("active", "Edm.Boolean", computed),
  }, { Partner: to("BusinessPartners", "PartnerID") }),
  EventAlerts: readonly("EventAlerts", "EventAlert", "event_alert", "ticket.internal", true, "LastAt desc", {
    SourceID: ref("source_id", computed), Key: text("dedup_key", 200, computed), Status: text("status", 10, computed), Severity: number("severity", computed), Title: text("title", 200, computed), Description: text("description", 5000, computed),
    Device: text("device", 200, computed), PartnerID: ref("partner_id", { ...nullable, ...computed }), CiID: ref("ci_id", { ...nullable, ...computed }), TicketID: ref("task_id", { ...nullable, ...computed }), Occurrences: number("occurrences", computed),
    FirstAt: prop("first_at", "Edm.DateTimeOffset", computed), LastAt: prop("last_at", "Edm.DateTimeOffset", computed), ResolvedAt: instant("resolved_at", computed),
  }, { Source: to("EventSources", "SourceID"), Partner: to("BusinessPartners", "PartnerID"), Ci: to("ConfigurationItems", "CiID"), Ticket: to("Tickets", "TicketID") }, ["Title", "Device", "Key"]),
  EventDeliveries: readonly("EventDeliveries", "EventDelivery", "event_delivery", "tenant.write", false, "CreatedAt desc", {
    SourceID: ref("source_id", computed), Result: text("result", 15, computed), Reason: text("reason", 500, computed), AlertID: ref("alert_id", { ...nullable, ...computed }), SizeBytes: number("size_bytes", computed), CreatedAt: stamps.CreatedAt,
  }, { Source: to("EventSources", "SourceID"), Alert: to("EventAlerts", "AlertID") }),
};

/** Platzhalter der Antwortvorlagen; ausgefüllt beim Einfügen. */
export const REPLY_PLACEHOLDERS = ["contact.name", "customer.name", "ticket.number", "ticket.title", "agent.name", "company.name"];
