import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import type { StorageConfig } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { storeFile } from "../communication/attachments.ts";
import type { Stores } from "../communication/storage.ts";
import { createReceipt, RECEIPT_TYPES, type Submission } from "../finance/receipts.ts";
import { instant, uuid } from "../rest.ts";
import { onceMobile } from "./operations.ts";

interface Query extends Submission { operationId: string; fileName: string; capturedAt?: string }

/** Belege aus der App. Wer einreicht, sieht danach nur die eigenen; gebucht wird im Schnellbuchen. */
export function mobileReceiptRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  app.post("/api/v1/mobile/receipts", {
    bodyLimit: Number.MAX_SAFE_INTEGER, // die Grenze setzt storeFile mit verständlicher Meldung
    config: { permission: "receipt.submit", feature: "mobile_app", rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: {
      tags: ["mobile"], summary: "Beleg genau einmal einreichen (application/octet-stream: PDF, JPEG, PNG, WebP; Größe über Content-Length)",
      description: "Der Server liest Betrag, Datum und Aussteller danach selbst; gebucht wird erst im Schnellbuchen. operationId macht die Übertragung wiederholbar.",
      querystring: {
        type: "object", additionalProperties: false, required: ["operationId", "fileName"],
        properties: { operationId: uuid, fileName: { type: "string", minLength: 1, maxLength: 200 }, paidWith: { type: "string", enum: ["cash", "company", "private"], description: "Firmenkasse, Firmenkarte oder selbst ausgelegt" }, note: { type: "string", maxLength: 500 }, orderId: uuid, capturedAt: instant },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), q = req.query as Query, size = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    const requireOrder = async (c: Client) => { if (q.orderId && !(await c.query("SELECT 1 FROM service_order WHERE id = $1", [q.orderId])).rowCount) throw new AppError(404, "NOT_FOUND"); };
    await db.asPrincipal(p, requireOrder);
    const file = await storeFile(stores, storage, p.tenantId, q.fileName, req.body as Readable, size), discard = () => stores.at(file.storage).remove(file.key).catch(() => {});
    try {
      if (!RECEIPT_TYPES.includes(file.mimeType)) throw new AppError(415, "RECEIPT_TYPE");
      let kept = false;
      const result = await db.asPrincipal(p, (c) => onceMobile(c, p, { id: q.operationId, action: "receipt.submit", payload: { sha256: file.sha256, paidWith: q.paidWith, note: q.note, orderId: q.orderId }, capturedAt: q.capturedAt }, async () => {
        const { duplicate, ...receipt } = await createReceipt(c, p, storage, file, q);
        kept = !duplicate;
        return receipt;
      }));
      if (!kept) await discard();
      return await reply.code(result.replayed ? 200 : 201).send(result);
    } catch (e) { await discard(); throw e; }
  });
}
