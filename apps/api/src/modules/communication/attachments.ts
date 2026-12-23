import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import { detectFileType, FINAL_STATUSES, safeFileName, SNIFF_BYTES, type TicketStatus } from "@nexora/domain";
import type { StorageConfig } from "../../config.ts";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "./jobs.ts";
import { measure, scan, TooLarge, type Stores } from "./storage.ts";

const MAX_PER_TICKET = 200;

export interface StoredFile { fileName: string; mimeType: string; size: number; sha256: string; storage: string; key: string }

/** Prüft den Anfang des Inhalts, ohne ihn zu verbrauchen. */
async function peek(stream: Readable): Promise<Buffer> {
  const parts: Buffer[] = [];
  let length = 0;
  while (length < SNIFF_BYTES) {
    const chunk = stream.read() as Buffer | null;
    if (chunk) { parts.push(chunk); length += chunk.length; continue; }
    if (stream.readableEnded || stream.destroyed) break;
    await new Promise<void>((done, fail) => {
      const off = () => { stream.off("readable", ok).off("end", ok).off("close", ok).off("error", bad); };
      const ok = () => { off(); done(); }, bad = (e: Error) => { off(); fail(e); };
      stream.on("readable", ok).on("end", ok).on("close", ok).on("error", bad);
    });
  }
  const head = Buffer.concat(parts);
  if (head.length && !stream.readableEnded && !stream.destroyed) stream.unshift(head);
  return head;
}

/** Schreibt eine Datei in den Speicher und liefert ihre Kenndaten; Typ, Größe und Prüfsumme bestimmt der Server. */
export async function storeFile(stores: Stores, config: StorageConfig, tenantId: string, rawName: string, content: Readable, size: number): Promise<StoredFile> {
  const fileName = safeFileName(rawName);
  if (size > config.maxBytes) throw new AppError(413, "FILE_TOO_LARGE");
  if (size < 1) throw new AppError(422, "FILE_EMPTY");
  const head = await peek(content);
  const mimeType = detectFileType(fileName, head);
  if (!mimeType) throw new AppError(415, "FILE_TYPE");
  const storage = stores.current, key = stores.newKey(tenantId);
  const meter = measure(config.maxBytes);
  content.on("error", (e) => meter.stream.destroy(e)); // abgebrochene Übertragung
  content.on("close", () => { if (!content.readableEnded) meter.stream.destroy(new AppError(400, "BAD_REQUEST")); });
  // Kurze Dateien sind nach dem Vorlesen bereits zu Ende
  if (content.readableEnded) meter.stream.end(head); else content.pipe(meter.stream);
  try {
    await stores.at(storage).put(key, meter.stream, size);
  } catch (e) {
    if (e instanceof TooLarge) throw new AppError(413, "FILE_TOO_LARGE");
    if (e instanceof AppError) throw e;
    throw Object.assign(new AppError(503, "STORAGE_UNAVAILABLE"), { cause: e });
  }
  const result = meter.result();
  if (result.size !== size) { await stores.at(storage).remove(key); throw new AppError(400, "BAD_REQUEST", { hint: "Content-Length" }); }
  return { fileName, mimeType, ...result, storage, key };
}

/** Trägt eine gespeicherte Datei ein. Ein eingerichteter Virenscanner gibt sie erst nach der Prüfung frei. */
export async function insertAttachment(c: Client, p: Principal, config: StorageConfig, file: StoredFile, target: { partnerId: string; taskId: string; messageId: string | null; visibility: string }) {
  const { rows } = await c.query(
    `INSERT INTO attachment (tenant_id, partner_id, task_id, message_id, visibility, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [p.tenantId, target.partnerId, target.taskId, target.messageId, target.visibility, file.fileName, file.mimeType, file.size, file.sha256, file.storage, file.key, config.clamd ? "pending" : "unscanned"]);
  const id = rows[0].id as string;
  if (config.clamd) await elevated(c, p, () => enqueue(c, p.tenantId, "attachment.scan", `scan:${id}`, target.taskId, { id }));
  return id;
}

export async function scanAttachment(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id);
  const id = job.payload.id as string;
  const file = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM attachment WHERE id = $1 AND scan_status = 'pending' AND deleted_at IS NULL", [id]))).rows[0];
  if (!file || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(file.storage).get(file.storage_key));
  await db.asPrincipal(system, (c) => c.query("UPDATE attachment SET scan_status = $2, scan_detail = $3, scanned_at = now() WHERE id = $1", [id, result.clean ? "clean" : "infected", result.detail]));
}

const LIST = `SELECT id, message_id AS "messageId", visibility, file_name AS "fileName", mime_type AS "mimeType", size_bytes::int AS size, sha256, scan_status AS "scanStatus", scanned_at AS "scannedAt",
  from_customer AS "fromCustomer", uploaded_by_name AS "uploadedByName", created_at AS "createdAt" FROM attachment`;
const uuid = { type: "string", format: "uuid" } as const;
const params = { type: "object", required: ["id"], properties: { id: uuid } } as const;

export function attachmentRoutes(app: FastifyInstance, { db, stores, config }: { db: Database; stores: Stores; config: StorageConfig }) {
  // Dateien laufen als Strom durch; nur diese Routen nehmen den Inhaltstyp an
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

  app.get("/api/v1/tickets/:id/attachments", {
    config: { permission: "ticket.read" }, schema: { tags: ["attachments"], summary: "Anhänge eines Tickets; Kunden sehen nur öffentliche", params },
  }, async (req) => {
    const { id } = req.params as { id: string };
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      if (!(await c.query("SELECT 1 FROM task WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      return { maxBytes: config.maxBytes, scanning: Boolean(config.clamd), value: (await c.query(`${LIST} WHERE task_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC, id`, [id])).rows };
    });
  });

  app.post("/api/v1/tickets/:id/attachments", {
    bodyLimit: Number.MAX_SAFE_INTEGER, // die Grenze setzt storeFile mit verständlicher Meldung
    config: { permission: "ticket.create", rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: {
      tags: ["attachments"], summary: "Datei hochladen (application/octet-stream, Größe über Content-Length)", params,
      querystring: {
        type: "object", required: ["fileName"], additionalProperties: false,
        properties: { fileName: { type: "string", minLength: 1, maxLength: 500 }, visibility: { type: "string", enum: ["public", "internal"] }, messageId: uuid },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { id: taskId } = req.params as { id: string };
    const { fileName, visibility = "public", messageId = null } = req.query as { fileName: string; visibility?: string; messageId?: string };
    const size = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    if (p.partnerId && visibility !== "public") throw new AppError(403, "FORBIDDEN");
    const check = async (c: Client) => {
      const task = (await c.query("SELECT partner_id, status FROM task WHERE id = $1", [taskId])).rows[0];
      if (!task) throw new AppError(404, "NOT_FOUND");
      if (FINAL_STATUSES.includes(task.status as TicketStatus)) throw new AppError(409, "TICKET_CLOSED");
      if (messageId && !(await c.query("SELECT 1 FROM task_message WHERE id = $1 AND task_id = $2 AND visibility = $3 AND author_id = current_actor()", [messageId, taskId, visibility])).rowCount)
        throw new AppError(409, "REFERENCE_INVALID");
      return task as { partner_id: string };
    };
    // Rechte vor dem ersten Byte prüfen; während der Übertragung ist keine Datenbankverbindung belegt
    await db.asPrincipal(p, check);
    const file = await storeFile(stores, config, p.tenantId, fileName, req.body as Readable, size);
    try {
      const saved = await db.asPrincipal(p, async (c) => {
        const task = await check(c);
        await elevated(c, p, async () => {
          await c.query("SELECT 1 FROM task WHERE id = $1 FOR UPDATE", [taskId]); // begrenzt auch bei gleichzeitigen Uploads
          if ((await c.query("SELECT count(*)::int AS n FROM attachment WHERE task_id = $1 AND deleted_at IS NULL", [taskId])).rows[0].n >= MAX_PER_TICKET) throw new AppError(409, "FILE_LIMIT");
        });
        const id = await insertAttachment(c, p, config, file, { partnerId: task.partner_id, taskId, messageId, visibility });
        return (await c.query(`${LIST} WHERE id = $1`, [id])).rows[0];
      });
      return await reply.code(201).send(saved);
    } catch (e) {
      await stores.at(file.storage).remove(file.key).catch(() => {}); // ohne Eintrag bleibt keine Datei zurück
      throw e;
    }
  });

  app.get("/api/v1/attachments/:id/content", {
    config: { permission: "ticket.read" }, schema: { tags: ["attachments"], summary: "Datei herunterladen; Sichtbarkeit wird bei jedem Abruf geprüft", params },
  }, async (req, reply) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      "SELECT file_name, mime_type, size_bytes, storage, storage_key, scan_status FROM attachment WHERE id = $1 AND deleted_at IS NULL", [(req.params as { id: string }).id]));
    const file = rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    if (file.scan_status === "infected") throw new AppError(403, "FILE_INFECTED");
    if (file.scan_status === "pending") throw new AppError(409, "FILE_PENDING");
    let content: Readable;
    try { content = await stores.at(file.storage).get(file.storage_key); }
    catch (e) { req.log.error({ err: e }, "Datei nicht lesbar"); throw new AppError(503, "STORAGE_UNAVAILABLE"); }
    const ascii = file.file_name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]|["\\%]/g, "_");
    const encoded = encodeURIComponent(file.file_name).replace(/['()*]/g, (ch: string) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    return reply
      .header("content-type", file.mime_type).header("content-length", file.size_bytes)
      .header("content-disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`)
      .header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'; sandbox").header("cache-control", "private, no-store")
      .send(content);
  });

  app.delete("/api/v1/attachments/:id", {
    config: { permission: "ticket.write" }, schema: { tags: ["attachments"], summary: "Datei entfernen; der Nachweis bleibt im Protokoll", params },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query(
        `UPDATE attachment a SET deleted_at = now(), deleted_by_name = (SELECT display_name FROM app_user WHERE id = current_actor())
         WHERE id = $1 AND deleted_at IS NULL RETURNING storage, storage_key, task_id`, [(req.params as { id: string }).id]);
      if (!rows[0]) throw new AppError(404, "NOT_FOUND");
      // Entfernen als Aufgabe: gelingt auch, wenn der Speicher gerade nicht erreichbar ist
      await enqueue(c, p.tenantId, "file.remove", `file.remove:${rows[0].storage_key}`, rows[0].task_id, { storage: rows[0].storage, key: rows[0].storage_key });
    });
    return reply.code(204).send();
  });
}

export async function removeFile(job: Job, { stores }: JobContext) {
  const { storage, key } = job.payload as { storage: string; key: string };
  await stores.at(storage).remove(key);
}
