import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import { FINAL_STATUSES, type TicketStatus } from "@nexora/domain";
import type { StorageConfig } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { insertAttachment, storeFile } from "../communication/attachments.ts";
import type { Stores } from "../communication/storage.ts";
import { addOrderPhoto, type Phase } from "../order-photos.ts";
import { insertRepairFile, requireFilesOpen } from "../repair/handover.ts";
import { instant, uuid } from "../rest.ts";
import { onceMobile } from "./operations.ts";

const PHOTO = /^image\/(jpeg|png|heic|heif|webp)$/;
interface Query { operationId: string; object: "service_order" | "ticket" | "repair"; id: string; fileName: string; title?: string; visibility?: "public" | "internal"; capturedAt?: string; phase?: "intake" | "work" | "handover" | "before" | "after" }

/** Rechte und Zustand des Vorgangs; vor der Übertragung und noch einmal beim Eintragen. */
const PERMISSIONS = { service_order: "document.write", ticket: "ticket.create", repair: "repair.write" } as const;
async function target(c: Client, q: Query): Promise<{ partnerId: string; number: string }> {
  if (q.object === "repair") return { partnerId: "", ...(await requireFilesOpen(c, q.id)) };
  const row = (await c.query(q.object === "ticket" ? "SELECT partner_id, number, status FROM task WHERE id = $1" : "SELECT partner_id, number, status FROM service_order WHERE id = $1", [q.id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (q.object === "ticket" && FINAL_STATUSES.includes(row.status as TicketStatus)) throw new AppError(409, "TICKET_CLOSED");
  if (q.object === "service_order" && ["closed", "cancelled"].includes(row.status)) throw new AppError(409, "ORDER_CLOSED");
  return { partnerId: row.partner_id, number: row.number };
}

export function photoRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  app.post("/api/v1/mobile/photos", {
    bodyLimit: Number.MAX_SAFE_INTEGER, // die Grenze setzt storeFile mit verständlicher Meldung
    config: { permission: "order.internal", feature: "mobile_app", rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: {
      tags: ["mobile"], summary: "Foto zu Auftrag, Ticket oder Reparatur genau einmal ablegen (application/octet-stream, Größe über Content-Length)",
      description: "Am Auftrag entsteht ein internes Dokument mit Verknüpfung (Recht document.write), am Ticket ein Anhang (Recht ticket.create), an der Reparatur eine Datei der Akte (Recht repair.write). operationId macht die Übertragung wiederholbar.",
      querystring: {
        type: "object", additionalProperties: false, required: ["operationId", "object", "id", "fileName"],
        properties: {
          operationId: uuid, object: { type: "string", enum: ["service_order", "ticket", "repair"] }, id: uuid, fileName: { type: "string", minLength: 1, maxLength: 200 }, title: { type: "string", maxLength: 200 },
          visibility: { type: "string", enum: ["public", "internal"], description: "Ticket und Reparatur; Vorgabe internal" }, phase: { type: "string", enum: ["intake", "work", "handover", "before", "after"], description: "Reparatur: intake, work, handover; Vorgabe work. Auftrag: before oder after nimmt das Foto in den Leistungsnachweis (Recht order.write)." }, capturedAt: instant,
        },
      },
    },
  }, async (req, reply) => {
    const p: Principal = requirePrincipal(req), q = req.query as Query;
    if (!p.permissions.has(PERMISSIONS[q.object])) throw new AppError(403, "FORBIDDEN");
    if (q.phase && (q.object === "ticket" || ["before", "after"].includes(q.phase) !== (q.object === "service_order"))) throw new AppError(400, "BAD_REQUEST", { hint: "phase" });
    if (q.object === "service_order" && q.phase && !p.permissions.has("order.write")) throw new AppError(403, "FORBIDDEN");
    const size = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    // Eine Wiederholung darf auch dann ihr Ergebnis abholen, wenn der Vorgang inzwischen abgeschlossen ist
    await db.asPrincipal(p, async (c) => { if (!(await c.query("SELECT 1 FROM mobile_operation WHERE id = $1", [q.operationId])).rowCount) await target(c, q); });
    const file = await storeFile(stores, storage, p.tenantId, q.fileName, req.body as Readable, size);
    const discard = () => stores.at(file.storage).remove(file.key).catch(() => {});
    try {
      if (!PHOTO.test(file.mimeType)) throw new AppError(415, "FILE_TYPE");
      const result = await db.asPrincipal(p, (c) => onceMobile(c, p, { id: q.operationId, action: `photo.${q.object}`, payload: { id: q.id, sha256: file.sha256, visibility: q.visibility }, capturedAt: q.capturedAt }, async () => {
        const at = await target(c, q);
        if (q.object === "ticket") return { id: await insertAttachment(c, p, storage, file, { partnerId: at.partnerId, taskId: q.id, messageId: null, visibility: q.visibility ?? "internal" }) };
        if (q.object === "repair") return insertRepairFile(c, p, storage, file, { repairId: q.id, phase: (q.phase as "work" | undefined) ?? "work", visible: q.visibility === "public" });
        const record = await addOrderPhoto(c, p, storage, file, { orderId: q.id, partnerId: at.partnerId, number: at.number, title: q.title, phase: q.phase as Phase | undefined });
        return { id: record.id, number: record.number };
      }));
      if (result.replayed) await discard();
      return await reply.code(result.replayed ? 200 : 201).send(result);
    } catch (e) {
      await discard(); // ohne Eintrag bleibt keine Datei zurück
      throw e;
    }
  });
}
