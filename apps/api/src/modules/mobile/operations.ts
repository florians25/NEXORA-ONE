import type { FastifyInstance, FastifyRequest } from "fastify";
import { TICKET_STATUSES, WAIT_REASONS, type OrderChange, type StatusChange } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { changeOrderStatus, orderStatusBody } from "../orders.ts";
import { confirmationBody, confirmReport, createReport, type Confirmation } from "../reports.ts";
import { instant, uuid } from "../rest.ts";
import { changeTicketStatus } from "../service-desk.ts";

/** Kennungen und Änderungsstand; nie Inhalte, denn das Ergebnis bleibt für Wiederholungen gespeichert. */
export interface OperationResult { id?: string; etag?: string; number?: string; sha256?: string; reportVersion?: number }
interface Command { target: string | undefined; ifMatch: string | undefined; data: Record<string, unknown> }
interface Context { c: Client; p: Principal; odata: ODataService }
interface Action {
  permission: string;
  /** Vorgang bezieht sich auf ein vorhandenes Objekt */
  target?: true;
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

/**
 * Was die App ohne Verbindung vormerken kann. Zeiten und Material fehlen hier bewusst: /time/operations, /time-entries und
 * /service-orders/{id}/material tragen selbst eine Vorgangs-UUID.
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
  "order.update": viaOData("PATCH", "ServiceOrders", "order.write"),
  "order.status": {
    permission: "order.write", target: true, schema: orderStatusBody,
    async run({ c, p }, { target, ifMatch, data }) {
      await changeOrderStatus(c, p, target!, ifMatch, data as unknown as OrderChange);
      return versionOf(c, "service_order", target!);
    },
  },
  "item.create": viaOData("POST", "ServiceOrderItems", "order.write"),
  "item.update": viaOData("PATCH", "ServiceOrderItems", "order.write"),
  "position.create": viaOData("POST", "ServiceOrderPositions", "order.write"),
  "report.create": {
    permission: "order.write", target: true, schema: { type: "object", additionalProperties: false, properties: {} },
    async run({ c, p }, { target, ifMatch }) {
      const report = await createReport(c, p, target!, ifMatch);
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

export function operationRoutes(app: FastifyInstance, { db, odata }: { db: Database; odata: ODataService }) {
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
    if (!p.permissions.has(definition.permission)) throw new AppError(403, "FORBIDDEN");
    if (definition.target && !target) throw new AppError(400, "BAD_REQUEST", { hint: "target" });
    // „*“ hieße: überschreiben, was immer dort steht. Die App muss den gesehenen Stand nennen.
    if (ifMatch === "*") throw new AppError(428, "PRECONDITION_REQUIRED");
    if (definition.schema) assertData(req, definition.schema, data);
    return db.asPrincipal(p, (c) => onceMobile(c, p, { id, action, payload: { target, ifMatch, data }, capturedAt }, () => definition.run({ c, p, odata }, { target, ifMatch, data })));
  });
}
