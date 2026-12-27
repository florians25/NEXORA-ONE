import { PROJECT_HEALTH, RISK_STATUSES, type Issue } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { EntitySet, Model, Row } from "../../odata/edm.ts";
import { customValues, defaults, flag, id, prop, stamps, text } from "../fields.ts";
import { CLOSED, reschedule } from "./store.ts";

const computed = { computed: true }, immutable = { immutable: true }, nullable = { nullable: true }, internal = { permission: "project.internal" };
const guid = (column: string, more: object = {}) => prop(column, "Edm.Guid", more);
const int = (column: string, more: object = {}) => prop(column, "Edm.Int32", more);
const date = (column: string, more: object = {}) => prop(column, "Edm.Date", more);
const at = (column: string) => prop(column, "Edm.DateTimeOffset", { ...computed, ...nullable });
const money = (column: string, more: object = {}, scale = 2) => prop(column, "Edm.Decimal", { scale, ...more });
const one = (target: string, local: string) => ({ target, collection: false, local, remote: "ID" });
const many = (target: string, remote: string) => ({ target, collection: true, local: "ID", remote });
const required = (next: Row, ...fields: string[]): Issue[] => fields.filter((f) => !next[f]).map((field) => ({ field, code: "REQUIRED" }));
const oneOf = (next: Row, field: string, values: readonly string[]): Issue[] => (values.includes(next[field] as string) ? [] : [{ field, code: "INVALID_VALUE" }]);
const read = { read: "project.read" }, manage = { read: "project.read", create: "project.write", update: "project.write", delete: "project.write" };
const table = (name: string, type: string, sql: string, permissions: EntitySet["permissions"], properties: EntitySet["properties"], more: Partial<EntitySet> = {}): EntitySet => ({
  name, type, table: sql, versioned: true, permissions, search: [], defaultOrder: "CreatedAt", properties: { ...id, ...properties }, navigations: {}, ...more,
});
/** Team, Risiken, offene Punkte und Änderungen gibt es nur an bestehenden Projekten. */
async function projectExists(c: Client, next: Row) {
  if (!(await c.query("SELECT 1 FROM project WHERE id = $1", [next.ProjectID])).rowCount) throw new AppError(404, "NOT_FOUND");
}
const level = (next: Row, field: string): Issue[] => (Number.isInteger(next[field]) && (next[field] as number) >= 1 && (next[field] as number) <= 5 ? [] : [{ field, code: "INVALID_VALUE" }]);

/** OData-Entitäten für Projekte. Anlegen, Statuswechsel, Strukturplan, Budget, Raten und Abnahmen laufen über REST-Befehle. */
export const projects: Model = {
  Projects: table("Projects", "Project", "project", { read: "project.read", update: "project.write" }, {
    Number: text("number", 20, computed), Title: text("title", 200), Description: text("description", 10_000), InternalNote: text("internal_note", 5000), Template: prop("template", "Edm.Boolean", computed),
    PartnerID: guid("partner_id", { ...nullable, ...computed }), SiteID: guid("site_id", nullable), ContactID: guid("contact_id", nullable), LeadID: guid("lead_id", nullable), Status: text("status", 20, computed), StatusNote: text("status_note", 2000, computed),
    CustomValues: customValues("project", "project.read"), BillingType: text("billing_type", 20), StartDate: date("start_date"), DueDate: date("due_date", nullable), PlannedEnd: date("planned_end", { ...nullable, ...computed }), Health: text("health", 10), HealthReason: text("health_reason", 2000), HealthAt: at("health_at"),
    Progress: int("progress", computed), SourceDocumentID: guid("source_document_id", { ...nullable, ...computed }), CostCenterID: guid("cost_center_id", nullable), WarnPercent: int("warn_percent", internal), AcceptanceRequired: flag("acceptance_required"),
    PortalVisible: flag("portal_visible"), PortalNote: text("portal_note", 5000), CompletedAt: at("completed_at"), CreatedByName: text("created_by_name", 200, computed), ...stamps,
  }, {
    search: ["Number", "Title", "Description"], defaultOrder: "Number desc",
    navigations: {
      Partner: one("BusinessPartners", "PartnerID"), Site: one("Sites", "SiteID"), Contact: one("Contacts", "ContactID"), Lead: one("Agents", "LeadID"), CostCenter: one("CostCenters", "CostCenterID"),
      Items: many("ProjectItems", "ProjectID"), Members: many("ProjectMembers", "ProjectID"), Risks: many("ProjectRisks", "ProjectID"), Issues: many("ProjectIssues", "ProjectID"), Changes: many("ProjectChanges", "ProjectID"),
    },
    async prepare(c, _p, next, before) {
      if (!before) return []; // Anlegen nur über REST
      if (CLOSED.includes(before.Status as string)) throw new AppError(409, "PROJECT_CLOSED");
      const issues = [...required(next, "Title", "StartDate"), ...oneOf(next, "Health", PROJECT_HEALTH)];
      if (next.Health !== "green" && !next.HealthReason) issues.push({ field: "HealthReason", code: "REQUIRED" });
      if (next.DueDate && next.StartDate && (next.DueDate as string) < (next.StartDate as string)) issues.push({ field: "DueDate", code: "INVALID_VALUE" });
      if (next.PortalVisible && !next.PartnerID) issues.push({ field: "PortalVisible", code: "INVALID_VALUE" });
      if ((next.WarnPercent as number) < 1 || (next.WarnPercent as number) > 100) issues.push({ field: "WarnPercent", code: "INVALID_VALUE" });
      if (next.BillingType !== before.BillingType) {
        const kinds = before.Template ? ["fixed", "time_material", "internal"] : next.PartnerID ? ["fixed", "time_material"] : ["internal"];
        issues.push(...oneOf(next, "BillingType", kinds));
        // Gebuchte Zeit, verknüpfte Vorgänge und Raten wurden bereits nach der bisherigen Art behandelt
        const used = await c.query("SELECT 1 FROM time_entry WHERE project_id = $1 UNION ALL SELECT 1 FROM project_link WHERE project_id = $1 UNION ALL SELECT 1 FROM project_billing WHERE project_id = $1 LIMIT 1", [before.ID]);
        if (before.Status !== "draft" || used.rowCount) throw new AppError(409, "STATE_INVALID");
        await c.query("UPDATE project SET time_item_id = NULL WHERE id = $1 AND time_item_id IS NOT NULL", [before.ID]);
      }
      if (next.Health !== before.Health || next.HealthReason !== before.HealthReason) next.HealthAt = new Date();
      return issues;
    },
    async after(c, p, projectId, next, before) { if (next.StartDate !== before?.StartDate) await reschedule(c, p, projectId); },
  }),
  ProjectItems: table("ProjectItems", "ProjectItem", "project_item", read, {
    ProjectID: guid("project_id"), ParentID: guid("parent_id", nullable), Kind: text("kind", 20), Position: int("position"), Name: text("name", 200), Description: text("description", 10_000), Status: text("status", 20), StatusNote: text("status_note", 2000),
    Progress: int("progress"), Priority: int("priority"), AssigneeID: guid("assignee_id", nullable), EffortMinutes: int("effort_minutes"), DurationDays: int("duration_days"), NotBefore: date("not_before", nullable), StartDate: date("start_date", nullable),
    EndDate: date("end_date", nullable), SlackDays: int("slack_days", nullable), Critical: flag("critical"), AcceptanceRequired: flag("acceptance_required"), PortalVisible: flag("portal_visible"), DoneAt: at("done_at"), ...stamps,
  }, { search: ["Name"], defaultOrder: "Position,CreatedAt", navigations: { Project: one("Projects", "ProjectID"), Assignee: one("Agents", "AssigneeID"), Parent: one("ProjectItems", "ParentID") } }),
  ProjectMembers: table("ProjectMembers", "ProjectMember", "project_member", manage, { ProjectID: guid("project_id", immutable), UserID: guid("user_id", immutable), Role: text("role", 100), ...stamps }, {
    navigations: { Project: one("Projects", "ProjectID"), User: one("Agents", "UserID") },
    async prepare(c, _p, next, before) { const issues = required(next, "ProjectID", "UserID"); if (!issues.length && !before) await projectExists(c, next); return issues; },
  }),
  ProjectRisks: table("ProjectRisks", "ProjectRisk", "project_risk", manage, {
    ProjectID: guid("project_id", immutable), Kind: text("kind", 10), Title: text("title", 200), Description: text("description", 5000), Probability: int("probability"), Impact: int("impact"), Score: int("score", computed), Measure: text("measure", 5000),
    OwnerID: guid("owner_id", nullable), DueOn: date("due_on", nullable), Status: text("status", 20), ...stamps,
  }, {
    search: ["Title"], defaultOrder: "Score desc", navigations: { Project: one("Projects", "ProjectID"), Owner: one("Agents", "OwnerID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Kind: "risk", Status: "open", Measure: "", Description: "" });
      const issues = [...required(next, "ProjectID", "Title"), ...oneOf(next, "Kind", ["risk", "chance"]), ...oneOf(next, "Status", RISK_STATUSES), ...level(next, "Probability"), ...level(next, "Impact")];
      if (!issues.length && !before) await projectExists(c, next);
      return issues;
    },
  }),
  ProjectIssues: table("ProjectIssues", "ProjectIssue", "project_issue", manage, {
    ProjectID: guid("project_id", immutable), Title: text("title", 200), Description: text("description", 5000), OwnerID: guid("owner_id", nullable), DueOn: date("due_on", nullable), Status: text("status", 10), Result: text("result", 5000),
    CreatedByName: text("created_by_name", 200, computed), ...stamps,
  }, {
    search: ["Title"], defaultOrder: "Status desc,DueOn,CreatedAt", navigations: { Project: one("Projects", "ProjectID"), Owner: one("Agents", "OwnerID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Status: "open", Result: "", Description: "" });
      const issues = [...required(next, "ProjectID", "Title"), ...oneOf(next, "Status", ["open", "done"]), ...(next.Status === "done" ? required(next, "Result") : [])];
      if (!issues.length && !before) await projectExists(c, next);
      return issues;
    },
  }),
  ProjectChanges: table("ProjectChanges", "ProjectChange", "project_change", manage, {
    ProjectID: guid("project_id", immutable), Number: int("number", computed), Title: text("title", 200), Reason: text("reason", 5000), CostEffect: money("cost_effect", internal), RevenueEffect: money("revenue_effect", internal), DaysEffect: int("days_effect"),
    Status: text("status", 10, computed), DecisionNote: text("decision_note", 2000, computed), DecidedByName: text("decided_by_name", 200, computed), DecidedAt: at("decided_at"), CreatedByName: text("created_by_name", 200, computed), ...stamps,
  }, {
    search: ["Title"], defaultOrder: "Number", navigations: { Project: one("Projects", "ProjectID") },
    async prepare(c, _p, next, before) {
      defaults(next, { DaysEffect: 0 });
      const issues = required(next, "ProjectID", "Title", "Reason");
      if (!issues.length && !before) {
        if (!(await c.query("SELECT 1 FROM project WHERE id = $1 AND NOT template FOR UPDATE", [next.ProjectID])).rowCount) throw new AppError(404, "NOT_FOUND");
        next.Number = (await c.query("SELECT coalesce(max(number), 0)::int + 1 AS n FROM project_change WHERE project_id = $1", [next.ProjectID])).rows[0].n;
      }
      return issues;
    },
  }),
  // Ziel interner Zeit; bisher gab es dafür keine Pflege
  CostCenters: table("CostCenters", "CostCenter", "cost_center", { read: "order.internal", create: "tenant.write", update: "tenant.write" }, { Code: text("code", 20), Name: text("name", 100), Active: flag("active"), ...stamps }, {
    search: ["Code", "Name"], defaultOrder: "Code", prepare: (_c, _p, next) => { defaults(next, { Active: true }); return required(next, "Code", "Name"); },
  }),
  InternalRates: table("InternalRates", "InternalRate", "internal_rate", { read: "controlling.rates", create: "tenant.write", update: "tenant.write", delete: "tenant.write" }, {
    UserID: guid("user_id", { ...nullable, ...immutable }), QualificationID: guid("qualification_id", { ...nullable, ...immutable }), Rate: money("rate", {}, 4), ValidFrom: date("valid_from"), ...stamps,
  }, {
    defaultOrder: "ValidFrom desc", navigations: { User: one("Agents", "UserID"), Qualification: one("Qualifications", "QualificationID") },
    prepare: (_c, _p, next) => [...required(next, "ValidFrom"), ...(next.UserID && next.QualificationID ? [{ field: "QualificationID", code: "INVALID_VALUE" }] : []), ...(next.Rate === undefined || next.Rate === null || String(next.Rate).startsWith("-") ? [{ field: "Rate", code: "INVALID_VALUE" }] : [])],
  }),
};
