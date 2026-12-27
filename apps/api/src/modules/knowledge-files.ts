import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import { safeFileName, type FileLookup } from "@nexora/domain";
import type { StorageConfig } from "../config.ts";
import type { Client, Database } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { storeFile } from "./communication/attachments.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "./communication/jobs.ts";
import { scan, type Stores } from "./communication/storage.ts";
import { sendFile } from "./repair/handover.ts";
import { assertVersion, idOf, idParams, uuid } from "./rest.ts";

const MAX_FILES = 50;
const tags = ["knowledge"];
export interface ArticleFile { id: string; fileName: string; mimeType: string; size: number; scanStatus: string; url: string }

const LIST = `SELECT id, file_name AS "fileName", mime_type AS "mimeType", size_bytes::int AS size, scan_status AS "scanStatus", '/api/v1/knowledge/files/' || id || '/content' AS url FROM kb_file`;
/** Dateien der Arbeitsfassung */
export const draftFiles = async (c: Client, articleId: string): Promise<ArticleFile[]> => (await c.query(`${LIST} WHERE article_id = $1 AND removed_at IS NULL ORDER BY lower(file_name)`, [articleId])).rows;
/** Dateien der veröffentlichten Fassung */
export const publishedFiles = async (c: Client, articleId: string): Promise<ArticleFile[]> => (await c.query(
  `${LIST} WHERE article_id = $1 AND id = ANY ((SELECT file_ids FROM kb_publication WHERE id = $1)::uuid[]) ORDER BY lower(file_name)`, [articleId])).rows;
export const lookup = (files: ArticleFile[]): FileLookup => { const byName = new Map(files.map((f) => [f.fileName.toLowerCase(), f.url])); return (name) => byName.get(name.toLowerCase()); };

/** Was weder die Arbeitsfassung noch die veröffentlichte Fassung braucht, verschwindet aus dem Speicher. */
export async function dropUnused(c: Client, tenantId: string, articleId: string) {
  const { rows } = await c.query(
    "SELECT f.storage, f.storage_key FROM kb_file f WHERE f.article_id = $1 AND f.removed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM kb_publication p WHERE p.id = $1 AND f.id = ANY (p.file_ids))", [articleId]);
  for (const f of rows) await enqueue(c, tenantId, "file.remove", `file.remove:${f.storage_key}`, null, { storage: f.storage, key: f.storage_key });
}

/** Virenprüfung einer Datei, sofern ein Scanner eingerichtet ist */
export async function scanArticleFile(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const file = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM kb_file WHERE id = $1 AND scan_status = 'pending' AND removed_at IS NULL", [id]))).rows[0];
  if (!file || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(file.storage).get(file.storage_key));
  await db.asPrincipal(system, (c) => c.query("UPDATE kb_file SET scan_status = $2, scan_detail = $3 WHERE id = $1", [id, result.clean ? "clean" : "infected", result.detail]));
}

export function knowledgeFileRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  const write = { permission: "knowledge.write" };
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));

  /** Sperrt den Artikel und stellt ihn auf Entwurf: Geänderte Dateien gelten für Leser erst nach der Freigabe. */
  const reopen = async (c: Client, id: string, ifMatch: string | undefined) => {
    const a = (await c.query("SELECT status, version FROM kb_article WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!a) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, a.version);
    if (a.status === "archived") throw new AppError(409, "STATE_INVALID");
    return async () => (await c.query("UPDATE kb_article SET status = 'draft' WHERE id = $1 RETURNING version", [id])).rows[0].version as number;
  };

  app.post("/api/v1/knowledge/editorial/:id/files", {
    bodyLimit: Number.MAX_SAFE_INTEGER, config: { ...write, rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: { tags, summary: "Bild oder Datei zum Artikel hochladen (application/octet-stream, Größe über Content-Length); verlangt If-Match", params: idParams,
      querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 500 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), id = idOf(req), size = Number(req.headers["content-length"]), match = req.headers["if-match"];
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    await db.asPrincipal(p, (c) => reopen(c, id, match));
    // Klammern hätten im Text eine Bedeutung
    const file = await storeFile(stores, storage, p.tenantId, safeFileName((req.query as { fileName: string }).fileName).replace(/[()[\]`]/g, "_"), req.body as Readable, size);
    try {
      return await reply.code(201).send(await db.asPrincipal(p, async (c) => {
        const done = await reopen(c, id, match);
        if ((await c.query("SELECT count(*)::int AS n FROM kb_file WHERE article_id = $1 AND removed_at IS NULL", [id])).rows[0].n >= MAX_FILES) throw new AppError(409, "FILE_LIMIT");
        if ((await c.query("SELECT 1 FROM kb_file WHERE article_id = $1 AND removed_at IS NULL AND lower(file_name) = lower($2)", [id, file.fileName])).rowCount) throw new AppError(409, "DUPLICATE");
        const fileId = (await c.query(
          "INSERT INTO kb_file (tenant_id, article_id, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",
          [p.tenantId, id, file.fileName, file.mimeType, file.size, file.sha256, file.storage, file.key, storage.clamd ? "pending" : "unscanned"])).rows[0].id as string;
        if (storage.clamd) await enqueue(c, p.tenantId, "kb_file.scan", `kb_file.scan:${fileId}`, null, { id: fileId });
        return { version: await done(), file: (await c.query(`${LIST} WHERE id = $1`, [fileId])).rows[0] };
      }));
    } catch (e) {
      await stores.at(file.storage).remove(file.key).catch(() => {});
      throw e;
    }
  });

  app.delete("/api/v1/knowledge/editorial/:id/files/:fileId", {
    config: write, schema: { tags, summary: "Datei aus der Arbeitsfassung nehmen; die veröffentlichte Fassung behält sie bis zur nächsten Freigabe. Verlangt If-Match",
      params: { type: "object", required: ["id", "fileId"], properties: { id: uuid, fileId: uuid } } },
  }, async (req) => {
    const p = requirePrincipal(req), { id, fileId } = req.params as { id: string; fileId: string };
    return db.asPrincipal(p, async (c) => {
      const done = await reopen(c, id, req.headers["if-match"]);
      if (!(await c.query("UPDATE kb_file SET removed_at = now() WHERE id = $1 AND article_id = $2 AND removed_at IS NULL", [fileId, id])).rowCount) throw new AppError(404, "NOT_FOUND");
      await dropUnused(c, p.tenantId, id);
      return { version: await done() };
    });
  });

  app.get("/api/v1/knowledge/files/:id/content", { config: { permission: "knowledge.read" }, schema: { tags, summary: "Bild oder Datei eines Artikels; Entwürfe nur für die Redaktion", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = (await db.asPrincipal(p, (c) => c.query(
      `SELECT f.file_name, f.mime_type, f.size_bytes, f.storage, f.storage_key, f.scan_status FROM kb_file f
       WHERE f.id = $1 AND (($2 AND f.removed_at IS NULL) OR EXISTS (SELECT 1 FROM kb_publication p WHERE p.id = f.article_id AND f.id = ANY (p.file_ids)))`, [idOf(req), p.permissions.has("knowledge.write")]))).rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendFile(stores, file, reply);
  });
}
