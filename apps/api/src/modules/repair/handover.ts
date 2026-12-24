import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import type { StorageConfig } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { storeFile } from "../communication/attachments.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "../communication/jobs.ts";
import { scan, type Stores } from "../communication/storage.ts";
import { idOf, idParams, instant } from "../rest.ts";
import { invalid, noteSchema } from "../supply/core.ts";
import { changeStatus, lockRepair, logEvent, type RepairRow } from "./core.ts";
import { reportPaper, savePaper } from "./papers.ts";

// Rückgabe mit Unterschrift und Fotos am Auftrag

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export interface Handover { way: "pickup" | "delivery" | "shipping" | "disposed"; name: string; handedOverAt: string; accessories?: string; trackingNumber?: string; note?: string; signature?: string }
/** Gibt das Gerät zurück und schreibt den Reparaturbericht fest. */
export async function handOver(c: Client, p: Principal, o: RepairRow, b: Handover): Promise<number> {
  const image = b.signature ? Buffer.from(b.signature.replace(/^data:image\/png;base64,/, ""), "base64") : null;
  if (!b.name.trim()) throw invalid("name", "REQUIRED");
  if (image && !image.subarray(0, 8).equals(PNG)) throw invalid("signature");
  if (new Date(b.handedOverAt).getTime() > Date.now() + 5 * 60_000) throw invalid("handedOverAt");
  if (["pickup", "delivery"].includes(b.way) && !image && !b.note?.trim()) throw invalid("signature", "REQUIRED"); // ohne Unterschrift nur mit Begründung
  // Entsorgung statt Rückgabe verlangt eine freigegebene und durchgeführte Entsorgung
  if (b.way === "disposed" && !(await c.query("SELECT 1 FROM repair_erasure WHERE order_id = $1 AND status = 'done' AND action IN ('dispose', 'erase_dispose') AND old_part_id IS NULL", [o.id])).rowCount) throw new AppError(409, "ERASURE_NOT_APPROVED");
  const version = await changeStatus(c, p, o, { status: "handed_over", note: b.note }, { handover: true });
  await c.query("INSERT INTO repair_handover (tenant_id, order_id, way, name, handed_over_at, accessories, tracking_number, note, signature) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [p.tenantId, o.id, b.way, b.name.trim(), b.handedOverAt, b.accessories?.trim() ?? o.accessories, b.trackingNumber?.trim() ?? "", b.note?.trim() ?? "", image]);
  if (b.way === "disposed" && o.ci_id) await withCiReason(c, { reason: `Entsorgt nach Reparatur ${o.number}` }, () => c.query("UPDATE configuration_item SET status = 'disposed' WHERE id = $1 AND status <> 'disposed'", [o.ci_id]));
  await logEvent(c, p, o.id, "handover", b.name.trim());
  try { await savePaper(c, p, "report", o.id, { orderId: o.id }, await reportPaper(c, p, o.id)); }
  catch (e) { if (image && !(e as { code?: string }).code) throw invalid("signature"); throw e; } // beschädigtes Bild
  return version;
}

export async function requireFilesOpen(c: Client, repairId: string): Promise<{ number: string }> {
  const o = (await c.query("SELECT status, number FROM repair_order WHERE id = $1", [repairId])).rows[0];
  if (!o) throw new AppError(404, "NOT_FOUND");
  if (["closed", "cancelled"].includes(o.status)) throw new AppError(409, "REPAIR_SETTLED");
  return o;
}
/** Trägt eine bereits abgelegte Datei ein; dieselbe Datei steht je Reparatur nur einmal. */
export async function insertRepairFile(c: Client, p: Principal, storage: StorageConfig, file: Awaited<ReturnType<typeof storeFile>>, at: { repairId: string; phase: string; visible: boolean }): Promise<{ id: string }> {
  const { rows } = await c.query(
    `INSERT INTO repair_file (tenant_id, order_id, phase, customer_visible, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tenant_id, order_id, sha256) DO NOTHING RETURNING id`,
    [p.tenantId, at.repairId, at.phase, at.visible, file.fileName, file.mimeType, file.size, file.sha256, file.storage, file.key, storage.clamd ? "pending" : "unscanned"]);
  if (!rows[0]) throw new AppError(409, "DUPLICATE");
  if (storage.clamd) await enqueue(c, p.tenantId, "repair_file.scan", `repair_file.scan:${rows[0].id}`, null, { id: rows[0].id });
  return { id: rows[0].id };
}

/** Virenprüfung einer Datei, sofern ein Scanner eingerichtet ist */
export async function scanRepairFile(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const file = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM repair_file WHERE id = $1 AND scan_status = 'pending'", [id]))).rows[0];
  if (!file || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(file.storage).get(file.storage_key));
  await db.asPrincipal(system, (c) => c.query("UPDATE repair_file SET scan_status = $2, scan_detail = $3 WHERE id = $1", [id, result.clean ? "clean" : "infected", result.detail]));
}

export const HANDOVER_BODY = {
  type: "object", additionalProperties: false, required: ["way", "name", "handedOverAt"], properties: { way: { type: "string", enum: ["pickup", "delivery", "shipping", "disposed"] }, name: { type: "string", maxLength: 200 }, handedOverAt: instant, accessories: { type: "string", maxLength: 2000 }, trackingNumber: { type: "string", maxLength: 100 }, note: noteSchema, signature: { type: "string", maxLength: 400_000 } },
};
export async function repairHandoverRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  const read = { permission: "repair.read" }, write = { permission: "repair.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["repair"], summary, ...more });
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

  app.post("/api/v1/repairs/:id/handover", {
    bodyLimit: 512 * 1024, config: write, schema: meta("Rückgabe mit Name und Unterschrift (PNG, Base64) festhalten; erzeugt den Reparaturbericht. Verlangt If-Match", { params: idParams, body: HANDOVER_BODY }),
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => ({ version: await handOver(c, p, await lockRepair(c, idOf(req), req.headers["if-match"]), req.body as Handover), status: "handed_over" }));
  });

  app.post("/api/v1/repairs/:id/files", {
    bodyLimit: Number.MAX_SAFE_INTEGER, config: { ...write, rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: meta("Foto oder Datei hinterlegen (application/octet-stream, Größe über Content-Length); wird bei eingerichtetem Scanner auf Schadsoftware geprüft", { params: idParams, querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 500 }, phase: { type: "string", enum: ["intake", "work", "handover"] }, customerVisible: { type: "string", enum: ["true", "false"] } } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), size = Number(req.headers["content-length"]), q = req.query as { fileName: string; phase?: string; customerVisible?: string };
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    await db.asPrincipal(p, (c) => requireFilesOpen(c, idOf(req)));
    const file = await storeFile(stores, storage, p.tenantId, q.fileName, req.body as Readable, size);
    try {
      return await reply.code(201).send(await db.asPrincipal(p, (c) => insertRepairFile(c, p, storage, file, { repairId: idOf(req), phase: q.phase ?? "work", visible: q.customerVisible === "true" })));
    } catch (e) {
      await stores.at(file.storage).remove(file.key).catch(() => {});
      throw e;
    }
  });
  app.patch("/api/v1/repair-files/:id", { config: write, schema: meta("Sichtbarkeit für den Kunden ändern", { params: idParams, body: { type: "object", additionalProperties: false, required: ["customerVisible"], properties: { customerVisible: { type: "boolean" } } } }) }, async (req, reply) => {
    const done = await db.asPrincipal(requirePrincipal(req), (c) => c.query("UPDATE repair_file SET customer_visible = $2 WHERE id = $1", [idOf(req), (req.body as { customerVisible: boolean }).customerVisible]));
    if (!done.rowCount) throw new AppError(404, "NOT_FOUND");
    return reply.code(204).send();
  });
  app.get("/api/v1/repair-files/:id/content", { config: read, schema: meta("Datei herunterladen", { params: idParams }) }, async (req, reply) => {
    const file = (await db.asPrincipal(requirePrincipal(req), (c) => c.query(FILE, [idOf(req)]))).rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendFile(stores, file, reply);
  });
}
export const FILE = "SELECT file_name, mime_type, size_bytes, storage, storage_key, scan_status FROM repair_file WHERE id = $1";
export async function sendFile(stores: Stores, file: { file_name: string; mime_type: string; size_bytes: string; storage: string; storage_key: string; scan_status: string }, reply: import("fastify").FastifyReply) {
  if (file.scan_status === "infected") throw new AppError(403, "FILE_INFECTED");
  if (file.scan_status === "pending") throw new AppError(409, "FILE_PENDING");
  let content: Readable;
  try { content = await stores.at(file.storage as "local").get(file.storage_key); }
  catch { throw new AppError(503, "STORAGE_UNAVAILABLE"); }
  const ascii = file.file_name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(file.file_name).replace(/['()*]/g, (ch: string) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return reply.header("content-type", file.mime_type).header("content-length", file.size_bytes).header("content-disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`)
    .header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox").header("cache-control", "private, no-store").send(content);
}
