import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import type { StorageConfig } from "../config.ts";
import type { Client, Database, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { storeFile } from "./communication/attachments.ts";
import type { Stores } from "./communication/storage.ts";
import { addVersion, createRecord } from "./documents/files.ts";
import { openStored, toBuffer } from "./documents/store.ts";
import { lockOrder } from "./orders.ts";
import { assertVersion, idOf, idParams, uuid } from "./rest.ts";

// Fotos am Auftrag sind interne Dokumente. In den Leistungsnachweis kommt nur, was jemand als Vorher oder Nachher gekennzeichnet hat.

export type Phase = "before" | "after";
export interface ReportPhoto { phase: Phase; caption: string; file: Buffer }
/** Mehr passt weder auf den Nachweis noch in eine E-Mail */
export const PHOTO_LIMIT = 6, PHOTO_BYTES = 4 * 1024 * 1024;

const PHOTOS = `SELECT r.id AS "documentId", r.title, v.id AS "fileId", v.file_name AS "fileName", v.mime_type AS "mimeType", v.size_bytes::int AS size, v.scan_status AS "scanStatus", v.storage, v.storage_key,
    r.created_by_name AS "createdBy", r.created_at AS "createdAt", x.phase, coalesce(x.caption, '') AS caption, coalesce(x.version, 0) AS version
  FROM doc_link l JOIN doc_record r ON r.id = l.document_id JOIN doc_version v ON v.document_id = r.id AND v.version_no = r.current_version
  LEFT JOIN service_order_photo x ON x.document_id = r.id AND x.order_id = l.object_id
  WHERE l.object_type = 'service_order' AND l.object_id = $1 AND v.mime_type LIKE 'image/%'`;
const ORDER = "ORDER BY x.phase IS NULL, x.phase DESC, r.created_at, r.id";
interface PhotoRow { documentId: string; mimeType: string; size: number; scanStatus: string; storage: string; storage_key: string; phase: Phase | null; caption: string; version: number }

/** Gekennzeichnete Fotos mit Inhalt, in der Reihenfolge der Aufnahme */
export async function reportPhotos(c: Client, stores: Stores, orderId: string): Promise<ReportPhoto[]> {
  const rows = (await c.query(`${PHOTOS} AND x.phase IS NOT NULL AND v.scan_status <> 'infected' ${ORDER}`, [orderId])).rows as PhotoRow[], photos: ReportPhoto[] = [];
  for (const r of rows) photos.push({ phase: r.phase!, caption: r.caption, file: await toBuffer(await openStored(stores, r), PHOTO_BYTES) });
  return photos;
}

async function openOrder(c: Client, id: string) {
  const order = await lockOrder(c, id);
  if (["closed", "cancelled"].includes(order.status)) throw new AppError(409, "ORDER_CLOSED");
  return order as typeof order & { number: string };
}
/** Hält fest, ob und wo ein Foto im Nachweis steht. Verlangt ein Foto, das sich in das PDF einbetten lässt. */
export async function markPhoto(c: Client, p: Principal, orderId: string, documentId: string, x: { phase: Phase | null; caption?: string }, ifMatch: string | null) {
  await openOrder(c, orderId);
  const row = (await c.query(`${PHOTOS} AND r.id = $2`, [orderId, documentId])).rows[0] as PhotoRow | undefined;
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (ifMatch !== null) assertVersion(ifMatch, row.version);
  if (x.phase) {
    if (row.mimeType !== "image/jpeg") throw new AppError(422, "PHOTO_FORMAT");
    if (row.size > PHOTO_BYTES) throw new AppError(422, "PHOTO_TOO_LARGE");
    if (row.scanStatus === "infected") throw new AppError(409, "FILE_INFECTED");
    const others = (await c.query("SELECT count(*)::int AS n FROM service_order_photo WHERE order_id = $1 AND phase = $2 AND document_id <> $3", [orderId, x.phase, documentId])).rows[0].n as number;
    if (others >= PHOTO_LIMIT) throw new AppError(422, "PHOTO_LIMIT");
  }
  await c.query(
    `INSERT INTO service_order_photo (tenant_id, order_id, document_id, phase, caption) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (tenant_id, order_id, document_id) DO UPDATE SET phase = EXCLUDED.phase, caption = EXCLUDED.caption`, [p.tenantId, orderId, documentId, x.phase, x.caption?.trim() ?? row.caption]);
}
/** Legt das Foto als internes Dokument zum Auftrag ab. */
export async function addOrderPhoto(c: Client, p: Principal, storage: StorageConfig, file: Awaited<ReturnType<typeof storeFile>>, x: { orderId: string; partnerId: string; number: string; title?: string | undefined; phase?: Phase | null | undefined }) {
  const record = await createRecord(c, p, { title: x.title?.trim() || `Foto zu ${x.number}`, classKey: "general", partnerId: x.partnerId, keywords: ["Foto"] });
  await c.query("INSERT INTO doc_link (tenant_id, document_id, object_type, object_id) VALUES ($1,$2,'service_order',$3)", [p.tenantId, record.id, x.orderId]);
  await addVersion(c, p, storage, record.id, file);
  if (x.phase) await markPhoto(c, p, x.orderId, record.id, { phase: x.phase, caption: x.title ?? "" }, null);
  return record;
}

const phase = { type: "string", enum: ["before", "after"] } as const, caption = { type: "string", maxLength: 200 } as const, tags = ["orders"];
export async function orderPhotosPlugin(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  // Die Datei läuft unverändert durch bis in den Speicher
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => { done(null, payload); });
  const need = (p: Principal, permission: string) => { if (p.partnerId || !p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN"); return p; };

  app.get("/api/v1/service-orders/:id/photos", {
    config: { permission: "order.internal" }, schema: { tags, summary: "Fotos am Auftrag; phase before oder after steht im Leistungsnachweis, null bleibt intern. Verlangt auch document.read.", params: idParams },
  }, async (req) => {
    const p = need(requirePrincipal(req), "document.read");
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM service_order WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      return { limit: PHOTO_LIMIT, value: (await c.query(`${PHOTOS} ${ORDER}`, [idOf(req)])).rows.map(({ storage: _s, storage_key: _k, ...r }) => r) };
    });
  });
  app.post("/api/v1/service-orders/:id/photos", {
    bodyLimit: Number.MAX_SAFE_INTEGER, // die Grenze setzt storeFile mit verständlicher Meldung
    config: { permission: "document.write" },
    schema: {
      tags, summary: "Foto zum Auftrag ablegen (application/octet-stream, Größe über Content-Length)", params: idParams,
      querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 200 }, caption, phase } },
    },
  }, async (req, reply) => {
    const p = need(requirePrincipal(req), "order.write"), q = req.query as { fileName: string; caption?: string; phase?: Phase }, id = idOf(req), size = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    await db.asPrincipal(p, (c) => openOrder(c, id));
    const file = await storeFile(stores, storage, p.tenantId, q.fileName, req.body as Readable, size);
    try {
      if (!/^image\//.test(file.mimeType)) throw new AppError(415, "FILE_TYPE");
      const record = await db.asPrincipal(p, async (c) => {
        const order = await openOrder(c, id);
        return addOrderPhoto(c, p, storage, file, { orderId: id, partnerId: order.partner_id, number: order.number, title: q.caption, phase: q.phase });
      });
      return await reply.code(201).send(record);
    } catch (e) {
      await stores.at(file.storage).remove(file.key).catch(() => {}); // ohne Eintrag bleibt keine Datei zurück
      throw e;
    }
  });
  app.put("/api/v1/service-orders/:id/photos/:documentId", {
    config: { permission: "order.write" },
    schema: {
      tags, summary: "Foto als Vorher oder Nachher in den Leistungsnachweis nehmen; null lässt es intern. Verlangt If-Match mit der Version des Fotos.",
      params: { type: "object", required: ["id", "documentId"], properties: { id: uuid, documentId: uuid } },
      body: { type: "object", additionalProperties: false, required: ["phase"], properties: { phase: { type: ["string", "null"], enum: ["before", "after", null] }, caption } },
    },
  }, async (req, reply) => {
    const p = need(requirePrincipal(req), "document.read"), { id, documentId } = req.params as { id: string; documentId: string };
    await db.asPrincipal(p, (c) => markPhoto(c, p, id, documentId, req.body as { phase: Phase | null; caption?: string }, req.headers["if-match"] ?? ""));
    return reply.code(204).send();
  });
}
