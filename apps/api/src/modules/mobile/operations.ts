import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { secretIssues, TICKET_STATUSES, WAIT_REASONS, type OrderChange, type RepairChange, type StatusChange, type WorktimeStamp } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { changeOrderStatus, orderStatusBody } from "../orders.ts";
import { followUpOrder, FOLLOW_UP_BODY, NOTICE_BODY, tellFromTheRoad, type FollowUp, type RoadNotice } from "./field.ts";
import { lockRepair, touch } from "../repair/core.ts";
import { handOver, HANDOVER_BODY, type Handover } from "../repair/handover.ts";
import { addChecks, addLabor, recordCheck, REPAIR_BODIES, setRepairStatus, takeIn, updateRepair, type RepairInput, type TakeIn } from "../repair/orders.ts";
import { planPart, setUnused, UNUSED_PROPS } from "../repair/parts.ts";
import type { Stores } from "../communication/storage.ts";
import { confirmationBody, confirmReport, createReport, type Confirmation } from "../reports.ts";
import { instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";
import { quantitySchema } from "../supply/core.ts";
import { deliverAndHandOver, DELIVERY_HANDOVER_BODY, DELIVERY_POST_BODY, pickDelivery, PICK_BODY, postDelivery, type DeliveryHandover, type PickEntry, type PostInput } from "../supply/deliveries.ts";
import { STAMP_BODY, stampFromDevice } from "../worktime.ts";
import { countScan, countSet, COUNT_SCAN_BODY, COUNT_SET_BODY, type CountScan, type CountSet } from "../supply/stock.ts";

/** Kennungen und Änderungsstand; nie Inhalte, denn das Ergebnis bleibt für Wiederholungen gespeichert. */
export interface OperationResult { id?: string; etag?: string; number?: string; sha256?: string; reportVersion?: number }
interface Command { target: string | undefined; ifMatch: string | undefined; data: Record<string, unknown> }
interface Context { c: Client; p: Principal; odata: ODataService; stores: Stores; config: Config }
interface Action {
  permission: string;
  /** weiteres Recht neben `permission` */
  also?: string;
  /** Vorgang bezieht sich auf ein vorhandenes Objekt */
  target?: true | undefined;
  schema?: object;
  run: (x: Context, command: Command) => Promise<OperationResult>;
}

const etag = (version: number) => `W/"${version}"`;
const versionOf = async (c: Client, table: "service_order" | "task", id: string): Promise<OperationResult> =>
  ({ id, etag: etag((await c.query(`SELECT version FROM ${table} WHERE id = $1`, [id])).rows[0].version) });

/** Anlegen und Ändern über den OData-Dienst: dieselben Prüfungen, Rechte und Felder wie in der Weboberfläche. */
const viaOData = (method: "POST" | "PATCH", set: string, permission: string): Action => ({
  permission,
  ...(method === "PATCH" ? { target: true as const } : {}),
  async run({ c, p, odata }, { target, ifMatch, data }) {
    const res = await odata.execute({ method, url: method === "POST" ? set : `${set}(${target})`, headers: { "if-match": ifMatch }, body: data }, p, c);
    const row = JSON.parse(res.body!) as Record<string, unknown>;
    return { id: row.ID as string, ...(res.headers.etag ? { etag: res.headers.etag } : {}), ...(typeof row.Number === "string" ? { number: row.Number } : {}) };
  },
});

const ticketStatusBody = {
  type: "object", additionalProperties: false, required: ["status"],
  properties: {
    status: { type: "string", enum: TICKET_STATUSES }, waitReason: { type: "string", enum: WAIT_REASONS }, note: { type: "string", maxLength: 10_000 },
    resolution: { type: "string", maxLength: 10_000 }, cause: { type: "string", maxLength: 10_000 },
  },
} as const;

/** Befehl der Werkstatt mit derselben Funktion und Eingangsprüfung wie die REST-Route. */
const repair = (schema: object, run: Action["run"], more: Partial<Action> = {}): Action => ({ permission: "repair.write", target: true, schema, run, ...more });

/**
 * Was die App ohne Verbindung vormerken kann. Zeiten, Material und Umlagerungen fehlen hier bewusst: /time/operations, /time-entries,
 * /service-orders/{id}/material, /repair-parts/{id}/issue und /stock/postings tragen selbst eine Vorgangs-UUID.
 */
const ACTIONS: Record<string, Action> = {
  "partner.create": viaOData("POST", "BusinessPartners", "partner.write"),
  "ticket.create": viaOData("POST", "Tickets", "ticket.create"),
  "ticket.message": viaOData("POST", "TicketMessages", "ticket.create"),
  "ticket.status": {
    permission: "ticket.write", target: true, schema: ticketStatusBody,
    async run({ c, p }, { target, ifMatch, data }) {
      await changeTicketStatus(c, p, target!, ifMatch, data as unknown as StatusChange);
      return versionOf(c, "task", target!);
    },
  },
  "asset.create": viaOData("POST", "ConfigurationItems", "ci.write"),
  "order.create": viaOData("POST", "ServiceOrders", "order.write"),
  "order.asset": viaOData("POST", "ServiceOrderAssets", "order.write"),
  "order.update": viaOData("PATCH", "ServiceOrders", "order.write"),
  "order.status": {
    permission: "order.write", target: true, schema: orderStatusBody,
    async run({ c, p }, { target, ifMatch, data }) {
      await changeOrderStatus(c, p, target!, ifMatch, data as unknown as OrderChange);
      return versionOf(c, "service_order", target!);
    },
  },
  // Ohne Stand: Beides ändert den Auftrag nicht, um den es geht
  "order.notify": { permission: "order.write", target: true, schema: NOTICE_BODY, run: async ({ c, p, config }, { target, data }) => ({ id: await tellFromTheRoad(c, p, config, target!, data as unknown as RoadNotice) }) },
  "order.followup": {
    permission: "order.write", target: true, schema: FOLLOW_UP_BODY,
    async run({ c, p, odata }, { target, data }) {
      const made = await followUpOrder(odata, c, p, target!, data as unknown as FollowUp);
      return { ...await versionOf(c, "service_order", made.id), number: made.number };
    },
  },
  "item.create": viaOData("POST", "ServiceOrderItems", "order.write"),
  "item.update": viaOData("PATCH", "ServiceOrderItems", "order.write"),
  "position.create": viaOData("POST", "ServiceOrderPositions", "order.write"),
  "report.create": {
    permission: "order.write", target: true, schema: { type: "object", additionalProperties: false, properties: {} },
    async run({ c, p, stores }, { target, ifMatch }) {
      const report = await createReport(c, p, stores, target!, ifMatch);
      return { id: report.id, sha256: report.sha256, reportVersion: report.version };
    },
  },
  "report.confirm": {
    permission: "order.write", target: true, schema: confirmationBody,
    async run({ c, p }, { target, data }) {
      await confirmReport(c, p, target!, data as unknown as Confirmation);
      return { id: target! };
    },
  },
  "worktime.stamp": { permission: "worktime.own", schema: STAMP_BODY, run: async ({ c, p }, { data }) => ({ id: await stampFromDevice(c, p, data as unknown as { kind: WorktimeStamp; at: string }) }) },
  // ── Werkstatt und Lager ──
  "repair.create": repair(REPAIR_BODIES.create, async ({ c, p, odata }, { data }) => {
    const made = await takeIn(odata, c, p, data as TakeIn);
    return { id: made.id, number: made.number, etag: etag(made.version) };
  }, { target: undefined }),
  "repair.update": repair(REPAIR_BODIES.update, async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag((await updateRepair(c, p, target!, ifMatch, data as RepairInput)).version) })),
  "repair.status": repair(REPAIR_BODIES.status, async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag((await setRepairStatus(c, p, target!, ifMatch, data as unknown as RepairChange)).version) })),
  "repair.checks": repair(REPAIR_BODIES.checks, async ({ c, p }, { target, data }) => {
    await addChecks(c, p, target!, data);
    // Nur ein einzelner neuer Prüfschritt hat eine Kennung, auf die spätere Vorgänge verweisen können
    const { rows } = await c.query("SELECT id, version FROM repair_check WHERE order_id = $1 ORDER BY position DESC, created_at DESC LIMIT 1", [target]);
    return { id: rows[0].id, etag: etag(rows[0].version) };
  }),
  "repair.check": repair(REPAIR_BODIES.check, async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag((await recordCheck(c, p, target!, ifMatch, data)).version) })),
  "repair.labor": repair(REPAIR_BODIES.labor, async ({ c, p }, { target, data }) => ({ id: (await addLabor(c, p, target!, data)).id })),
  "repair.part": repair({ type: "object", additionalProperties: false, required: ["productId", "quantity"], properties: { productId: uuid, quantity: quantitySchema } }, async ({ c, p }, { target, data }) => {
    const order = await lockRepair(c, target!, null), part = await planPart(c, p, order, data as { productId: string; quantity: string });
    await touch(c, order.id);
    return { id: part.id };
  }, { also: "stock.write" }),
  // Ziel ist das Teil
  "repair.part_unused": repair({ type: "object", additionalProperties: false, required: ["reason"], properties: UNUSED_PROPS }, async ({ c, p }, { target, data }) => {
    await setUnused(c, p, target!, { ...(data as { reason: string }), operationId: randomUUID() });
    return { id: target! };
  }),
  "repair.handover": repair(HANDOVER_BODY, async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag(await handOver(c, p, await lockRepair(c, target!, ifMatch), data as unknown as Handover)) })),
  // Zählen ist bewusst ohne ifMatch: Scans mehrerer Personen addieren sich, von Hand gesetzte Mengen vergleichen den gesehenen Wert
  "count.scan": { permission: "stock.write", target: true, schema: COUNT_SCAN_BODY, run: async ({ c, p }, { target, data }) => ({ id: await countScan(c, p, target!, data as unknown as CountScan) }) },
  "count.set": { permission: "stock.write", target: true, schema: COUNT_SET_BODY, run: async ({ c, p }, { target, data }) => ({ id: await countSet(c, p, target!, data as unknown as CountSet) }) },
  "delivery.pick": { permission: "stock.write", target: true, schema: PICK_BODY, run: async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag((await pickDelivery(c, p, target!, ifMatch, (data as { items?: PickEntry[] }).items ?? [])).version) }) },
  "delivery.post": { permission: "stock.write", target: true, schema: DELIVERY_POST_BODY, run: async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag((await postDelivery(c, p, target!, ifMatch, data as PostInput)).version) }) },
  "delivery.handover": { permission: "stock.write", target: true, schema: DELIVERY_HANDOVER_BODY, run: async ({ c, p }, { target, ifMatch, data }) => ({ id: target!, etag: etag(await deliverAndHandOver(c, p, target!, ifMatch, data as unknown as DeliveryHandover)) }) },
};
export const MOBILE_ACTIONS = Object.keys(ACTIONS);

/**
 * Führt einen Vorgang genau einmal aus. Die Sperre reiht gleichzeitige Wiederholungen hintereinander; schlägt der Vorgang fehl,
 * bleibt kein Eintrag, und die App darf ihn nach einer Korrektur erneut senden.
 */
export async function onceMobile(c: Client, p: Principal, op: { id: string; action: string; payload: object; capturedAt?: string | undefined }, run: () => Promise<OperationResult>): Promise<OperationResult & { replayed: boolean }> {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('mobile' || $1::uuid || $2::uuid, 0))", [p.tenantId, op.id]);
  // jsonb vereinheitlicht Reihenfolge und Leerraum: verglichen wird der Inhalt, nicht die Schreibweise
  const hash = (await c.query("SELECT encode(sha256(convert_to($1::jsonb::text, 'UTF8')), 'hex') AS h", [JSON.stringify(op.payload)])).rows[0].h as string;
  const known = (await c.query("SELECT result, action = $2 AND payload_hash = $3 AS same FROM mobile_operation WHERE id = $1", [op.id, op.action, hash])).rows[0];
  if (known) {
    if (!known.same) throw new AppError(409, "OPERATION_REUSED");
    return { ...known.result as OperationResult, replayed: true };
  }
  const result = await run();
  // Gehört die Kennung einer anderen Person, ist sie hier unsichtbar; der Primärschlüssel lehnt sie dann ab
  const saved = await c.query(
    "INSERT INTO mobile_operation (id, tenant_id, user_id, action, payload_hash, result, captured_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
    [op.id, p.tenantId, p.userId, op.action, hash, JSON.stringify(result), op.capturedAt ? new Date(op.capturedAt) : null]);
  if (!saved.rowCount) throw new AppError(409, "OPERATION_REUSED");
  return { ...result, replayed: false };
}

function assertData(req: FastifyRequest, schema: object, data: object) {
  const check = req.getValidationFunction(schema) ?? req.compileValidationSchema(schema);
  if (check(data)) return;
  const first = check.errors?.[0];
  throw new AppError(400, "BAD_REQUEST", { hint: `data${first?.instancePath ?? ""} ${first?.message ?? ""}`.trim() });
}

export function operationRoutes(app: FastifyInstance, { db, odata, stores, config }: { db: Database; odata: ODataService; stores: Stores; config: Config }) {
  app.post("/api/v1/mobile/operations", {
    config: { permission: "order.internal", feature: "mobile_app" },
    schema: {
      tags: ["mobile"], summary: "Vorgemerkten Vorgang der App genau einmal ausführen",
      description: "id ist die vom Gerät erzeugte Vorgangs-UUID: gleicher Inhalt wirkt einmal, anderer Inhalt führt zu 409. Änderungen verlangen ifMatch mit dem gesehenen Stand; weicht er ab, folgt 412 und nichts wird überschrieben. data entspricht den Feldern der jeweiligen OData-Entität bzw. des Befehls.",
      body: {
        type: "object", additionalProperties: false, required: ["id", "action", "data"],
        properties: {
          id: uuid, action: { type: "string", enum: MOBILE_ACTIONS }, target: { ...uuid, description: "betroffenes Objekt bei Änderungen und Befehlen" },
          ifMatch: { type: "string", maxLength: 40 }, capturedAt: { ...instant, description: "Zeitpunkt der Eingabe auf dem Gerät" }, data: { type: "object", additionalProperties: true },
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { id, action, target, ifMatch, capturedAt, data } = req.body as { id: string; action: string; target?: string; ifMatch?: string; capturedAt?: string; data: Record<string, unknown> };
    const definition = ACTIONS[action]!;
    if (!p.permissions.has(definition.permission) || (definition.also && !p.permissions.has(definition.also))) throw new AppError(403, "FORBIDDEN");
    if (definition.target && !target) throw new AppError(400, "BAD_REQUEST", { hint: "target" });
    // „*“ hieße: überschreiben, was immer dort steht. Die App muss den gesehenen Stand nennen.
    if (ifMatch === "*") throw new AppError(428, "PRECONDITION_REQUIRED");
    if (definition.schema) assertData(req, definition.schema, data);
    // Wie an den Routen der Werkstatt: Kennwörter und PINs gelangen in keinen Text der Reparaturakte
    const secrets = action.startsWith("repair.") ? secretIssues(data) : [];
    if (secrets.length) throw validationError(secrets);
    return db.asPrincipal(p, (c) => onceMobile(c, p, { id, action, payload: { target, ifMatch, data }, capturedAt }, () => definition.run({ c, p, odata, stores, config }, { target, ifMatch, data })));
  });
}
