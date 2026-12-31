import type { FastifyInstance } from "fastify";
import { secretIssues, type Issue } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { validationError } from "../../errors.ts";
import type { EntitySet, Model } from "../../odata/edm.ts";
import type { ODataService } from "../../odata/service.ts";
import type { JobHandler } from "../communication/jobs.ts";
import { storageOf } from "../communication/index.ts";
import { Stores } from "../communication/storage.ts";
import { defaults, flag, id, prop, stamps, text } from "../fields.ts";
import { at, day, guid, int, listSet, money, qty, str } from "../supply/core.ts";
import { onEstimateCheck } from "./overrun.ts";
import { repairAnalyticsRoutes } from "./analytics.ts";
import { repairVisitRoutes } from "./visits.ts";
import { repairEstimateRoutes } from "./estimates.ts";
import { repairExtraRoutes } from "./extras.ts";
import { repairHandoverRoutes, scanRepairFile } from "./handover.ts";
import { onPartsToOrder } from "./estimate-parts.ts";
import { maintenanceRoutes, onMaintenanceRun, onRepairDecision } from "./maintenance.ts";
import { deviceHistoryRoutes } from "./history.ts";
import { repairIntakeRoutes } from "./intake.ts";
import { repairOrderRoutes } from "./orders.ts";
import { repairPartRoutes } from "./parts.ts";
import { portalRepairRoutes } from "./portal.ts";
import { repairRmaRoutes } from "./rma.ts";
import { spareRoutes } from "./spares.ts";

const faultCodes: EntitySet = {
  name: "RepairFaultCodes", type: "RepairFaultCode", table: "repair_fault_code", versioned: true, permissions: { read: "repair.read", create: "repair.release", update: "repair.release" }, search: ["Code", "Name"], defaultOrder: "Code",
  properties: { ...id, Code: text("code", 20), Name: text("name", 200), Active: flag("active"), ...stamps }, navigations: {},
  prepare(_c, _p, next) {
    defaults(next, { Active: true });
    return ["Code", "Name"].filter((f) => !String(next[f] ?? "").trim()).map((field): Issue => ({ field, code: "REQUIRED" }));
  },
};
/** Listen der Werkstatt. Angelegt und geändert wird über die REST-Befehle, weil jeder Schritt fachlich geprüft wird. */
export const repairModel: Model = {
  Repairs: listSet("Repairs", "Repair", "repair_list", "repair.read", ["Number", "PartnerName", "DeviceName", "SerialNumber", "Model", "Symptom"], "CreatedAt desc", {
    Number: str("number", 20), Version: prop("version", "Edm.Int32"), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), CiID: guid("ci_id"), DeviceName: str("device_name"), Manufacturer: str("manufacturer", 100), Model: str("model", 100), SerialNumber: str("serial_number", 100), Symptom: str("symptom", 5000),
    Status: str("status", 20), Outcome: str("outcome", 20), Billing: str("billing", 20), Priority: int("priority"), AssigneeID: guid("assignee_id"), AssigneeName: str("assignee_name"), FaultCodeID: guid("fault_code_id"), FaultCode: str("fault_code", 20), ReceivedAt: at("received_at"),
    DesiredOn: day("desired_on"), PromisedOn: day("promised_on"), FinishedAt: at("finished_at"), CreatedAt: at("created_at"), Overdue: flag("overdue"), PartsMissing: flag("parts_missing"), StoragePlace: str("storage_place"), StatusSince: at("status_since"),
  }),
  SpareParts: listSet("SpareParts", "SparePart", "spare_part_list", "repair.read", ["Number", "Name", "Manufacturer", "ManufacturerNumber", "Models", "Category"], "Name", {
    ProductID: guid("product_id"), Number: str("number", 20), Name: str("name"), Manufacturer: str("manufacturer"), ManufacturerNumber: str("manufacturer_number"), Unit: str("unit", 20), SalesPrice: money("sales_price", 4), Category: str("category", 100), Models: str("models", 5000),
    Alternatives: int("alternatives"), Available: qty("available"), ReturnRequired: flag("return_required"), Active: flag("active"),
  }),
  MaintenanceOrders: listSet("MaintenanceOrders", "MaintenanceOrder", "maintenance_list", "order.internal", ["Number", "Title", "PartnerName", "CiName"], "DueOn,Title", {
    Number: str("number", 20), Version: prop("version", "Edm.Int32"), PlanID: guid("plan_id"), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), Title: str("title"), Status: str("status", 20), Priority: int("priority"), PlanDay: day("plan_day"), DueOn: day("due_on"), CiID: guid("ci_id"), CiName: str("ci_name"),
    Overdue: flag("overdue"), HasProtocol: flag("has_protocol"), Escalated: flag("escalated"), Type: str("type", 20),
  }),
  RepairFaultCodes: faultCodes,
};

export const repairHandlers: Record<string, JobHandler> = { "maintenance.run": { tx: onMaintenanceRun }, "repair.decision": { tx: onRepairDecision }, "repair.parts_to_order": { tx: onPartsToOrder }, "estimate.check": { tx: onEstimateCheck }, "repair_file.scan": { run: scanRepairFile } };

/** Werkstatt und Wartung */
export async function repairPlugin(app: FastifyInstance, { db, config, odata }: { db: Database; config: Config; odata: ODataService }) {
  const storage = storageOf(config), stores = new Stores(storage);
  // Kennwörter und PINs gelangen in keinen Text der Reparaturakte; die Meldung nennt nur das Feld, nie den Inhalt
  app.addHook("preHandler", async (req) => {
    if (!req.headers["content-type"]?.startsWith("application/json")) return;
    const issues = secretIssues(req.body);
    if (issues.length) throw validationError(issues);
  });
  await app.register(repairAnalyticsRoutes, { db });
  await app.register(repairOrderRoutes, { db, odata });
  await app.register(repairExtraRoutes, { db, odata, config });
  await app.register(repairIntakeRoutes, { db });
  await app.register(deviceHistoryRoutes, { db });
  await app.register(repairPartRoutes, { db });
  await app.register(repairEstimateRoutes, { db });
  await app.register(repairVisitRoutes, { db, odata });
  await app.register(repairRmaRoutes, { db });
  await app.register(repairHandoverRoutes, { db, stores, storage });
  await app.register(portalRepairRoutes, { db, stores });
  await app.register(spareRoutes, { db });
  await app.register(maintenanceRoutes, { db });
}
