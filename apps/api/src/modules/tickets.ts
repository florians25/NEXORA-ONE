import { FINAL_STATUSES, isQuantity, validateTicket, type TicketStatus } from "@nexora/domain";
import { elevated } from "../db.ts";
import { AppError } from "../errors.ts";
import type { Model } from "../odata/edm.ts";
import { defaults, flag, id, nextNumber, prop, stamps, text } from "./fields.ts";
import { applyAssignmentRules, ticketPriority } from "./itsm/routing.ts";
import { startClocks, syncClocks } from "./sla.ts";

const internal = { permission: "ticket.internal" };
const computed = { computed: true };

/** OData-Entitäten des Service Desks. Statuswechsel laufen über POST /api/v1/tickets/{id}/status. */
export const serviceDesk: Model = {
  Tickets: {
    name: "Tickets",
    type: "Ticket",
    table: "task",
    versioned: true,
    permissions: { read: "ticket.read", create: "ticket.create", update: "ticket.write" },
    search: ["Number", "PreviousNumber", "Title", "Description"],
    defaultOrder: "CreatedAt desc",
    properties: {
      ...id,
      Number: text("number", 20, computed),
      PreviousNumber: text("previous_number", 50, computed),
      Type: text("type", 10, { immutable: true }),
      PartnerID: prop("partner_id", "Edm.Guid", { immutable: true }),
      SiteID: prop("site_id", "Edm.Guid", { nullable: true }),
      ContactID: prop("contact_id", "Edm.Guid", { nullable: true, ...internal }),
      CategoryID: prop("category_id", "Edm.Guid", { nullable: true, ...internal }),
      Title: text("title", 200),
      Description: text("description", 10_000),
      Status: text("status", 20, computed),
      WaitReason: text("wait_reason", 20, { nullable: true, ...computed }),
      StateID: prop("state_id", "Edm.Guid", { nullable: true, ...computed, ...internal }),
      StateName: text("state_name", 40, { ...computed, ...internal }),
      Impact: prop("impact", "Edm.Int32"),
      Urgency: prop("urgency", "Edm.Int32"),
      Priority: prop("priority", "Edm.Int32", computed),
      AssigneeID: prop("assignee_id", "Edm.Guid", { nullable: true, ...internal }),
      Resolution: text("resolution", 10_000, computed),
      ResolvedAt: prop("resolved_at", "Edm.DateTimeOffset", { nullable: true, ...computed }),
      ClosedAt: prop("closed_at", "Edm.DateTimeOffset", { nullable: true, ...computed }),
      Unanswered: prop("unanswered", "Edm.Boolean", { ...computed, ...internal }),
      DueAt: prop("due_at", "Edm.DateTimeOffset", { nullable: true, ...computed, ...internal }),
      QueueID: prop("queue_id", "Edm.Guid", { nullable: true, ...internal }),
      ParentID: prop("parent_id", "Edm.Guid", { nullable: true, ...computed, ...internal }),
      DuplicateOfID: prop("duplicate_of", "Edm.Guid", { nullable: true, ...computed, ...internal }),
      Tags: text("tags", 2000, { ...computed, ...internal }),
      CustomValues: text("custom_values", 100_000, { ...computed, ...internal }),
      EstimatedMinutes: prop("estimated_minutes", "Edm.Int32", { nullable: true, ...internal }),
      WaitingSince: prop("waiting_since", "Edm.DateTimeOffset", { nullable: true, ...computed, ...internal }),
      NudgedAt: prop("nudged_at", "Edm.DateTimeOffset", { nullable: true, ...computed, ...internal }),
      ReopenCount: prop("reopen_count", "Edm.Int32", { ...computed, ...internal }),
      HandoffCount: prop("handoff_count", "Edm.Int32", { ...computed, ...internal }),
      ResponseMet: prop("response_met", "Edm.Boolean", { nullable: true, ...computed, ...internal }),
      ResolutionMet: prop("resolution_met", "Edm.Boolean", { nullable: true, ...computed, ...internal }),
      Outcome: text("outcome", 20, { nullable: true, ...computed, ...internal }),
      EscalatedAt: prop("escalated_at", "Edm.DateTimeOffset", { nullable: true, ...computed, ...internal }),
      Source: text("source", 10, { ...computed, ...internal }),
      CreatedByName: text("created_by_name", 200, computed),
      ...stamps,
    },
    navigations: {
      Partner: { target: "BusinessPartners", collection: false, local: "PartnerID", remote: "ID" },
      Site: { target: "Sites", collection: false, local: "SiteID", remote: "ID" },
      Contact: { target: "Contacts", collection: false, local: "ContactID", remote: "ID" },
      Category: { target: "TicketCategories", collection: false, local: "CategoryID", remote: "ID" },
      Assignee: { target: "Agents", collection: false, local: "AssigneeID", remote: "ID" },
      Queue: { target: "TicketQueues", collection: false, local: "QueueID", remote: "ID" },
      Items: { target: "TicketItems", collection: true, local: "ID", remote: "TicketID" },
      Materials: { target: "TicketMaterials", collection: true, local: "ID", remote: "TicketID" },
      ServiceOrders: { target: "ServiceOrders", collection: true, local: "ID", remote: "TicketID" },
      Messages: { target: "TicketMessages", collection: true, local: "ID", remote: "TicketID" },
      SlaClocks: { target: "SlaClocks", collection: true, local: "ID", remote: "TicketID" },
      Incident: { target: "Incidents", collection: false, local: "ID", remote: "ID" },
      Request: { target: "ServiceRequests", collection: false, local: "ID", remote: "ID" },
    },
    async prepare(c, p, next, before) {
      if (before && FINAL_STATUSES.includes(before.Status as TicketStatus)) throw new AppError(409, "TICKET_CLOSED");
      defaults(next, { Impact: 3, Urgency: 3, Description: "" });
      if (p.partnerId) defaults(next, { PartnerID: p.partnerId });
      const issues = validateTicket(next), planned = next.EstimatedMinutes as number | null | undefined;
      if (planned !== null && planned !== undefined && !(Number.isInteger(planned) && planned >= 1 && planned <= 60_000)) issues.push({ field: "EstimatedMinutes", code: "INVALID_VALUE" });
      if (issues.length) return issues;
      // Eine durch Regel gesetzte Priorität bleibt, bis jemand die Einstufung ändert
      if (!before || next.Impact !== before.Impact || next.Urgency !== before.Urgency) next.Priority = await elevated(c, p, () => ticketPriority(c, next.Impact as number, next.Urgency as number));
      if (!before) next.Number = await elevated(c, p, () => nextNumber(c, next.Type as string));
      return [];
    },
    async after(c, p, taskId, next, before) {
      if (before) {
        if (next.Priority !== before.Priority || next.SiteID !== before.SiteID) await syncClocks(c, taskId);
        return;
      }
      await elevated(c, p, async () => {
        if (next.Type !== "material") await c.query(`INSERT INTO ${next.Type === "incident" ? "incident" : "service_request"} (id, tenant_id, partner_id) VALUES ($1,$2,$3)`,
          [taskId, p.tenantId, next.PartnerID]);
        await applyAssignmentRules(c, p.tenantId, taskId);
        await startClocks(c, taskId);
      });
    },
  },
  /** Positionen einer Materialanforderung; ohne Artikel, solange nur bekannt ist, was fehlt */
  TicketMaterials: {
    name: "TicketMaterials",
    type: "TicketMaterial",
    table: "task_material",
    versioned: true,
    permissions: { read: "ticket.read", create: "ticket.create", update: "ticket.write", delete: "ticket.write" },
    search: ["Name"],
    defaultOrder: "Position",
    properties: {
      Position: prop("position", "Edm.Int32", { computed: true }),
      ...id,
      TicketID: prop("task_id", "Edm.Guid", { immutable: true }),
      PartnerID: prop("partner_id", "Edm.Guid", computed),
      ProductID: prop("product_id", "Edm.Guid", { nullable: true, ...internal }),
      Name: text("name", 200),
      Quantity: prop("quantity", "Edm.Decimal", { scale: 3 }),
      Unit: text("unit", 20),
      CiID: prop("ci_id", "Edm.Guid", { nullable: true }),
      OrderID: prop("order_id", "Edm.Guid", { nullable: true, ...computed, ...internal }),
      CreatedAt: stamps.CreatedAt,
    },
    navigations: {
      Ticket: { target: "Tickets", collection: false, local: "TicketID", remote: "ID" },
      Ci: { target: "ConfigurationItems", collection: false, local: "CiID", remote: "ID" },
      Product: { target: "Products", collection: false, local: "ProductID", remote: "ID" },
      Order: { target: "SalesDocuments", collection: false, local: "OrderID", remote: "ID" },
    },
    async prepare(c, p, next, before) {
      if (p.partnerId) throw new AppError(403, "FORBIDDEN");
      if (before?.OrderID) throw new AppError(409, "STATE_INVALID");
      const ticket = (await c.query("SELECT partner_id, status FROM task WHERE id = $1", [next.TicketID])).rows[0];
      if (!ticket) return [{ field: "TicketID", code: "REFERENCE_INVALID" }];
      if (FINAL_STATUSES.includes(ticket.status)) throw new AppError(409, "TICKET_CLOSED");
      next.PartnerID = ticket.partner_id;
      defaults(next, { Quantity: "1" });
      const product = next.ProductID ? (await c.query("SELECT name, unit FROM product WHERE id = $1", [next.ProductID])).rows[0] : null;
      if (next.ProductID && !product) return [{ field: "ProductID", code: "REFERENCE_INVALID" }];
      if (product) defaults(next, { Name: product.name, Unit: product.unit });
      return [...(String(next.Name ?? "").trim() ? [] : [{ field: "Name", code: "REQUIRED" as const }]), ...(isQuantity(String(next.Quantity)) ? [] : [{ field: "Quantity", code: "INVALID_VALUE" as const }])];
    },
  },
  TicketMessages: {
    name: "TicketMessages",
    type: "TicketMessage",
    table: "task_message",
    versioned: false,
    permissions: { read: "ticket.read", create: "ticket.create" },
    search: ["Body"],
    defaultOrder: "Sequence desc",
    properties: {
      ...id,
      Sequence: prop("seq", "Edm.Int64", computed),
      TicketID: prop("task_id", "Edm.Guid", { immutable: true }),
      PartnerID: prop("partner_id", "Edm.Guid", computed),
      Visibility: text("visibility", 10, { immutable: true }),
      Body: text("body", 10_000, { immutable: true }),
      FromCustomer: prop("from_customer", "Edm.Boolean", computed),
      AuthorName: text("author_name", 200, computed),
      CreatedAt: prop("created_at", "Edm.DateTimeOffset", computed),
    },
    navigations: { Ticket: { target: "Tickets", collection: false, local: "TicketID", remote: "ID" } },
    async prepare(c, p, next) {
      defaults(next, { Visibility: "public" });
      if (!next.Body) return [{ field: "Body", code: "REQUIRED" }];
      if (p.partnerId && next.Visibility !== "public") throw new AppError(403, "FORBIDDEN");
      // Sichtbarkeit mit den Rechten des Aufrufers prüfen, erst dann mit internem Zugriff sperren
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [next.TicketID])).rowCount) throw new AppError(404, "NOT_FOUND");
      const task = await elevated(c, p, async () => (await c.query("SELECT partner_id, status FROM task WHERE id = $1 FOR UPDATE", [next.TicketID])).rows[0]);
      if (FINAL_STATUSES.includes(task.status)) throw new AppError(409, "TICKET_CLOSED");
      next.PartnerID = task.partner_id;
      return [];
    },
    async after(c, p, _id, next) {
      if (next.Visibility !== "public") return;
      const taskId = next.TicketID as string;
      await elevated(c, p, async () => {
        // Antwortet der Kunde, endet das Warten auf ihn und die Uhr läuft weiter
        await c.query(
          `UPDATE task SET unanswered = $2, status = CASE WHEN $2 AND wait_reason = 'customer' THEN 'in_progress' ELSE status END,
                  wait_reason = CASE WHEN $2 AND wait_reason = 'customer' THEN NULL ELSE wait_reason END
           WHERE id = $1 AND (unanswered <> $2 OR ($2 AND wait_reason = 'customer'))`, [taskId, p.partnerId !== null]);
        await syncClocks(c, taskId, p.partnerId === null);
      });
    },
  },
  Incidents: {
    name: "Incidents", type: "Incident", table: "incident", versioned: true, permissions: { read: "ticket.internal" }, search: ["Cause"], defaultOrder: "ID",
    properties: { ...id, Cause: text("cause", 10_000, computed) },
    navigations: {},
  },
  ServiceRequests: {
    name: "ServiceRequests", type: "ServiceRequest", table: "service_request", versioned: true, permissions: { read: "ticket.read" }, search: [], defaultOrder: "ID",
    properties: {
      ...id,
      Approval: text("approval", 10, computed),
      ApprovalByName: text("approval_by_name", 200, computed),
      ApprovalAt: prop("approval_at", "Edm.DateTimeOffset", { nullable: true, ...computed }),
    },
    navigations: {},
  },
  SlaClocks: {
    name: "SlaClocks", type: "SlaClock", table: "sla_clock", versioned: true, permissions: { read: "ticket.internal" }, search: [], defaultOrder: "Target desc",
    properties: {
      ...id,
      TicketID: prop("task_id", "Edm.Guid", computed),
      Target: text("target", 20, computed),
      TargetMinutes: prop("target_minutes", "Edm.Int32", computed),
      StartedAt: prop("started_at", "Edm.DateTimeOffset", computed),
      PausedAt: prop("paused_at", "Edm.DateTimeOffset", { nullable: true, ...computed }),
      StoppedAt: prop("stopped_at", "Edm.DateTimeOffset", { nullable: true, ...computed }),
      DueAt: prop("due_at", "Edm.DateTimeOffset", computed),
    },
    navigations: {},
  },
  TicketCategories: {
    name: "TicketCategories", type: "TicketCategory", table: "ticket_category", versioned: true,
    permissions: { read: "ticket.internal", create: "tenant.write", update: "tenant.write" }, search: ["Name"], defaultOrder: "Name",
    properties: { ...id, Name: text("name", 100), Active: flag("active"), DefaultQueueID: prop("default_queue_id", "Edm.Guid", { nullable: true }), ...stamps },
    navigations: { DefaultQueue: { target: "TicketQueues", collection: false, local: "DefaultQueueID", remote: "ID" } },
    prepare(_c, _p, next) {
      defaults(next, { Active: true });
      return next.Name ? [] : [{ field: "Name", code: "REQUIRED" }];
    },
  },
  Agents: {
    name: "Agents", type: "Agent", table: "agent", versioned: false, permissions: { read: "ticket.internal" }, search: ["DisplayName"], defaultOrder: "DisplayName",
    properties: { ...id, DisplayName: text("display_name", 200, computed), Active: prop("active", "Edm.Boolean", computed) },
    navigations: {},
  },
};
