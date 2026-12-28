import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { storeFile } from "../communication/attachments.ts";
import { approveSupply, discardSupply, type InboundContext } from "../communication/inbound.ts";
import { storageOf } from "../communication/index.ts";
import { Stores } from "../communication/storage.ts";
import type { SupplyColumn } from "../communication/supplier-reply.ts";
import { addVersion, createRecord } from "../documents/files.ts";
import { openStored, sendFile } from "../documents/store.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { actorName } from "./core.ts";

/** Antworten zu Belegen, neueste zuerst, und Nachrichten, die erst nach einer Entscheidung am Beleg stehen. `ref` ist bei Anfragen die Einladung des Lieferanten. */
export async function loadReplies(c: Client, column: SupplyColumn, ids: string[]) {
  const files = (await c.query(
    `SELECT f.id, f.reply_id, f.file_name AS "fileName", f.mime_type AS "mimeType", f.size_bytes::int AS size, f.scan_status AS "scanStatus", f.document_id AS "documentId", d.number AS "documentNumber"
     FROM supply_reply_file f JOIN supply_reply r ON r.id = f.reply_id LEFT JOIN doc_record d ON d.id = f.document_id WHERE r.${column} = ANY($1::uuid[]) ORDER BY f.created_at, f.id`, [ids])).rows as { reply_id: string }[];
  const replies = (await c.query(
    `SELECT r.id, r.version, r.${column} AS ref, r.from_address AS "from", r.from_name AS "fromName", r.subject, r.body, r.automatic, r.received_at AS "receivedAt", r.read_at AS "readAt", r.read_by_name AS "readBy"
     FROM supply_reply r WHERE r.${column} = ANY($1::uuid[]) ORDER BY r.received_at DESC, r.id`, [ids])).rows;
  return {
    replies: replies.map((r) => ({ ...r, files: files.filter((f) => f.reply_id === r.id).map(({ reply_id: _, ...f }) => f) })),
    pendingReplies: (await c.query(
      `SELECT m.id, m.version, m.suggested_${column} AS ref, m.from_address AS "from", m.from_name AS "fromName", m.subject, m.body, m.reason, m.attachment_count AS "attachmentCount", m.received_at AS "receivedAt"
       FROM mail_inbound m WHERE m.status = 'review' AND m.suggested_${column} = ANY($1::uuid[]) ORDER BY m.received_at DESC, m.id`, [ids])).rows,
  };
}
/** Wer antwortet oder das Angebot erfasst, hat die Nachrichten dazu gelesen. */
export async function markRead(c: Client, p: Principal, column: SupplyColumn, id: string) {
  await c.query(`UPDATE supply_reply SET read_at = now(), read_by_name = $2 WHERE ${column} = $1 AND read_at IS NULL`, [id, await actorName(c, p)]);
}

export async function repliesPlugin(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const storage = storageOf(config), stores = new Stores(storage), context: InboundContext = { db, config, stores, storage, model };
  const read = { permission: "purchase.read" }, write = { permission: "purchase.write" }, path = "/api/v1/purchase/replies";
  const meta = (summary: string, more: object = {}) => ({ tags: ["purchasing"], summary, params: idParams, ...more });
  const versionOf = (header: string | undefined) => {
    const match = /^W\/"(\d+)"$/.exec(header ?? "");
    if (!match) throw new AppError(428, "PRECONDITION_REQUIRED");
    return Number(match[1]);
  };

  app.post(`${path}/:id/read`, { config: write, schema: meta("Antwort eines Lieferanten als gelesen markieren; verlangt If-Match") }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version, read_at FROM supply_reply WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], row.version);
      if (!row.read_at) await c.query("UPDATE supply_reply SET read_at = now(), read_by_name = $2 WHERE id = $1", [idOf(req), await actorName(c, p)]);
    });
    return reply.code(204).send();
  });
  app.get(`${path}/files/:id/content`, {
    config: read, schema: meta("Anhang einer Antwort; ungeprüfte und befallene Dateien bleiben gesperrt. inline=true nur für PDF und Bilder", { querystring: { type: "object", additionalProperties: false, properties: { inline: { type: "string", enum: ["true"] } } } }),
  }, async (req, reply) => {
    const file = (await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT file_name, mime_type, size_bytes, storage, storage_key, scan_status FROM supply_reply_file WHERE id = $1", [idOf(req)]))).rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    if (["infected", "pending"].includes(file.scan_status)) return sendFile(reply, file, Buffer.alloc(0), 0, false);
    return sendFile(reply, file, await openStored(stores, file), Number(file.size_bytes), (req.query as { inline?: string }).inline === "true");
  });
  app.post(`${path}/files/:id/quote`, { config: write, schema: meta("Anhang als Angebot des Lieferanten in der Dokumentenablage der Anfrage ablegen; ein zweiter Aufruf liefert dasselbe Dokument. Verlangt zusätzlich document.write") }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req);
    if (!p.permissions.has("document.write")) throw new AppError(403, "FORBIDDEN");
    const load = async (c: Client) => {
      const f = (await c.query(
        `SELECT f.*, d.number AS document_number, r.supplier_id, b.name AS supplier, q.id AS inquiry_id, q.number AS inquiry_number, (r.received_at AT TIME ZONE 'Europe/Berlin')::date::text AS day
         FROM supply_reply_file f JOIN supply_reply r ON r.id = f.reply_id JOIN business_partner b ON b.id = r.supplier_id LEFT JOIN supplier_inquiry_supplier i ON i.id = r.invitation_id LEFT JOIN supplier_inquiry q ON q.id = i.inquiry_id
         LEFT JOIN doc_record d ON d.id = f.document_id WHERE f.id = $1 FOR UPDATE OF f`, [id])).rows[0];
      if (!f) throw new AppError(404, "NOT_FOUND");
      if (!f.inquiry_id) throw new AppError(409, "STATE_INVALID");
      if (f.scan_status === "infected") throw new AppError(403, "FILE_INFECTED");
      if (f.scan_status === "pending") throw new AppError(409, "FILE_PENDING");
      return f;
    };
    const known = await db.asPrincipal(p, load);
    if (known.document_id) return { id: known.document_id, number: known.document_number };
    // Eigene Kopie: Dokument und Antwort haben getrennte Fristen
    const copy = await storeFile(stores, storage, p.tenantId, known.file_name, await openStored(stores, known), Number(known.size_bytes));
    try {
      const result = await db.asPrincipal(p, async (c) => {
        const f = await load(c);
        if (f.document_id) return { id: f.document_id as string, number: f.document_number as string, created: false };
        const doc = await createRecord(c, p, { title: `Angebot ${f.supplier} zu ${f.inquiry_number}`.slice(0, 200), classKey: "business_letter", partnerId: f.supplier_id, documentDate: f.day });
        await addVersion(c, p, storage, doc.id, copy);
        await c.query("INSERT INTO doc_link (tenant_id, document_id, object_type, object_id) VALUES ($1,$2,'supplier_inquiry',$3)", [p.tenantId, doc.id, f.inquiry_id]);
        await c.query("UPDATE supply_reply_file SET document_id = $2 WHERE id = $1", [id, doc.id]);
        return { ...doc, created: true };
      });
      if (!result.created) await stores.at(copy.storage).remove(copy.key).catch(() => {});
      return await reply.code(result.created ? 201 : 200).send({ id: result.id, number: result.number });
    } catch (e) { await stores.at(copy.storage).remove(copy.key).catch(() => {}); throw e; }
  });
  // ── Nachrichten in der Prüfung, die zu einem Einkaufsbeleg gehören könnten ──
  app.post(`${path}/pending/:id/accept`, {
    config: write, schema: meta("Zu prüfende Nachricht am vorgeschlagenen Beleg ablegen; createContact trägt den Absender als Ansprechpartner des Lieferanten ein und verlangt partner.write. Verlangt If-Match", { body: { type: "object", additionalProperties: false, properties: { createContact: { type: "boolean" } } } }),
  }, async (req) => {
    const p = requirePrincipal(req), createContact = Boolean((req.body as { createContact?: boolean } | null)?.createContact);
    if (createContact && !p.permissions.has("partner.write")) throw new AppError(403, "FORBIDDEN");
    return { id: await approveSupply(context, p, idOf(req), versionOf(req.headers["if-match"]), createContact) };
  });
  app.post(`${path}/pending/:id/discard`, { config: write, schema: meta("Zu prüfende Nachricht verwerfen; verlangt If-Match") }, async (req, reply) => {
    await discardSupply(context, requirePrincipal(req), idOf(req), versionOf(req.headers["if-match"]));
    return reply.code(204).send();
  });
}
