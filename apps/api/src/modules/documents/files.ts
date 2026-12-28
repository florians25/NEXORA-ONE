import type { FastifyInstance } from "fastify";
import type { Readable } from "node:stream";
import type { StorageConfig } from "../../config.ts";
import { elevated, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { storeFile, type StoredFile } from "../communication/attachments.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "../communication/jobs.ts";
import { scan, type Stores } from "../communication/storage.ts";
import { nextNumber } from "../fields.ts";
import { oneOf, string, today } from "../finance/base.ts";
import { assertVersion, day, idOf, idParams, uuid } from "../rest.ts";
import { FILE_COLUMNS, loadBlobRow, openStored, sendFile, type FileRow } from "./store.ts";

export const LINK_TYPES = ["asset", "contract", "service_order", "sales_document", "ticket", "invoice", "project", "repair", "supplier_inquiry"] as const;
export const SOURCES = ["document", "attachment", "service_report", "sales_file", "supply_pdf", "invoice", "dunning", "einvoice_inbound", "supplier_invoice_file", "supply_reply_file", "bank_statement", "payment_run", "receipt"] as const;
const PAGE = 50;

const LIST = `f.source, f.id, f.file_id AS "fileId", f.partner_id AS "partnerId", b.name AS "partnerName", f.number, f.title, f.class_key AS "classKey", f.class_name AS "className", f.document_date::text AS "documentDate",
  f.customer_visible AS "customerVisible", f.file_name AS "fileName", f.mime_type AS "mimeType", f.size_bytes::float8 AS size, f.sha256, f.scan_status AS "scanStatus", f.ref_type AS "refType", f.ref_id AS "refId", f.ref_number AS "refNumber",
  f.years, f.retention_end::text AS "retentionEnd", f.on_hold AS "onHold", f.protected, f.created_by_name AS "createdByName", f.created_at AS "createdAt"`;

/** Sicht mit Rechten: jede Quelle verlangt das Recht ihres Fachmoduls. */
const allowed = (p: Principal) => [...p.permissions];

export interface Filter { q?: string; class?: string; partnerId?: string; objectId?: string; source?: string; visibility?: string; state?: string; from?: string; to?: string; sort?: string; skip?: string }
const SORT: Record<string, string> = { date: `f.document_date DESC, f.created_at DESC`, title: `lower(f.title || f.number), f.created_at DESC`, retention: `f.retention_end NULLS LAST, f.created_at DESC` };

async function search(c: Client, p: Principal, x: Filter) {
  const args: unknown[] = [allowed(p)], where = ["f.permission = ANY($1)"];
  const add = (sql: string, value: unknown) => { args.push(value); where.push(sql.replaceAll("?", `$${args.length}`)); };
  if (x.class) add("f.class_key = ?", x.class);
  if (x.partnerId) add("f.partner_id = ?", x.partnerId);
  // Verknüpfte Dokumente und Dateien der Vorgänge, die mit dem Objekt zusammenhängen
  if (x.objectId) add("?::uuid = ANY(f.objects)", x.objectId);
  if (x.source) add("f.source = ?", x.source);
  if (x.visibility) add("f.customer_visible = ?", x.visibility === "customer");
  if (x.from) add("f.document_date >= ?", x.from);
  if (x.to) add("f.document_date <= ?", x.to);
  if (x.state === "hold") where.push("f.on_hold");
  if (x.state === "expired") where.push("f.retention_end < (now() AT TIME ZONE 'Europe/Berlin')::date AND NOT f.on_hold");
  if (x.state === "blocked") where.push("f.scan_status IN ('infected', 'pending')");
  let query = 0;
  const q = x.q?.trim();
  if (q) {
    add(`(i.tsv @@ websearch_to_tsquery('german', ?)
      OR to_tsvector('german', concat_ws(' ', f.title, f.description, array_to_string(f.keywords, ' '), f.class_name, b.name, regexp_replace(f.file_name, '[-_.]', ' ', 'g'))) @@ websearch_to_tsquery('german', ?)
      OR position(lower(?) IN lower(concat_ws(' ', f.number, f.title, f.file_name, f.ref_number, b.name))) > 0)`, q);
    query = args.length;
  }
  // Alle Treffer werden einmal gelesen, für die Zahl und für die Seite. Den Kundennamen holt eine Unterabfrage, weil der Planer die Menge hinter der gemeinsamen Sicht weit unterschätzt.
  const skip = Number(x.skip ?? 0), match = `websearch_to_tsquery('german', $${query})`;
  const extra = q ? `, i.tsv, i.content, ts_rank(coalesce(i.tsv, ''::tsvector), ${match}) + CASE WHEN position(lower($${query}) IN lower(concat_ws(' ', f.number, f.title, f.file_name))) > 0 THEN 1 ELSE 0 END AS rank` : "";
  const joins = q ? `CROSS JOIN LATERAL (SELECT (SELECT p.name FROM business_partner p WHERE p.id = f.partner_id) AS name) b
       LEFT JOIN doc_index i ON i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id` : "";
  // Der Ausschnitt entsteht nur für die gezeigten Zeilen und enthält reinen Text
  const snippet = q ? `CASE WHEN f.tsv @@ ${match} THEN ts_headline('german', left(f.content, 100000), ${match}, 'StartSel="", StopSel="", MaxWords=24, MinWords=10') ELSE '' END` : "''";
  const rows = (await c.query(
    `WITH hit AS MATERIALIZED (SELECT f.*${extra} FROM doc_file_list f ${joins} WHERE ${where.join(" AND ")}),
       page AS (SELECT f.*, row_number() OVER (ORDER BY ${q && !x.sort ? "f.rank DESC, " : ""}${SORT[x.sort ?? "date"]}, f.file_id) AS place FROM hit f ORDER BY place LIMIT ${PAGE} OFFSET ${skip})
     SELECT n.n, ${LIST}, ${snippet} AS snippet FROM (SELECT count(*)::int AS n FROM hit) n LEFT JOIN page f ON true LEFT JOIN business_partner b ON b.id = f.partner_id ORDER BY f.place`, args)).rows;
  return { count: rows[0].n as number, skip, value: rows.filter((r) => r.fileId).map(({ n: _, ...r }) => r) };
}

async function lockRecord(c: Client, p: Principal, id: string) {
  const row = (await c.query("SELECT r.*, k.key AS class_key FROM doc_record r JOIN doc_class k ON k.id = r.class_id WHERE r.id = $1 FOR UPDATE OF r", [id])).rows[0];
  if (!row || (row.class_key === "privacy" && !p.permissions.has("privacy.manage"))) throw new AppError(404, "NOT_FOUND");
  return row;
}
async function classId(c: Client, p: Principal, key: string): Promise<string> {
  const row = (await c.query("SELECT id FROM doc_class WHERE key = $1 AND active", [key])).rows[0];
  if (!row) throw validationError([{ field: "classKey", code: "INVALID_VALUE" }]);
  if (key === "privacy" && !p.permissions.has("privacy.manage")) throw new AppError(403, "FORBIDDEN");
  return row.id;
}
export interface NewDocument { title: string; classKey: string; partnerId?: string | null; documentDate?: string; retentionFrom?: string | null; description?: string; keywords?: string[]; visibility?: string }
export async function createRecord(c: Client, p: Principal, x: NewDocument): Promise<{ id: string; number: string }> {
  if (x.visibility === "customer" && !x.partnerId) throw validationError([{ field: "partnerId", code: "REQUIRED" }]);
  const { rows } = await c.query(
    `INSERT INTO doc_record (tenant_id, number, class_id, partner_id, title, description, keywords, document_date, retention_from, visibility, released_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $10 = 'customer' THEN now() END) RETURNING id, number`,
    [p.tenantId, await nextNumber(c, "document"), await classId(c, p, x.classKey), x.partnerId ?? null, x.title.trim(), x.description ?? "", keywordsOf(x.keywords), x.documentDate ?? today(), x.retentionFrom ?? null, x.visibility ?? "internal"]);
  return rows[0];
}
const keywordsOf = (list: string[] = []) => [...new Set(list.map((k) => k.trim()).filter(Boolean))];

/** Hängt eine Fassung an; frühere bleiben unverändert. Das Siegel setzt die Datenbank. */
export async function addVersion(c: Client, p: Principal, config: StorageConfig, documentId: string, file: StoredFile, note = "", generated = false): Promise<number> {
  const next = ((await c.query("SELECT current_version FROM doc_record WHERE id = $1 FOR UPDATE", [documentId])).rows[0].current_version as number) + 1;
  // Selbst erzeugte Dateien brauchen keine Virenprüfung
  const scanning = generated ? "clean" : config.clamd ? "pending" : "unscanned";
  const { rows } = await c.query(
    `INSERT INTO doc_version (tenant_id, document_id, version_no, note, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [p.tenantId, documentId, next, note, file.fileName, file.mimeType, file.size, file.sha256, file.storage, file.key, scanning]);
  await c.query("UPDATE doc_record SET current_version = $2 WHERE id = $1", [documentId, next]);
  if (scanning === "pending") await enqueue(c, p.tenantId, "doc.scan", `doc.scan:${rows[0].id}`, documentId, { id: rows[0].id });
  return next;
}

export async function scanVersion(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const file = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM doc_version WHERE id = $1 AND scan_status = 'pending'", [id]))).rows[0];
  if (!file || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(file.storage).get(file.storage_key));
  await db.asPrincipal(system, (c) => c.query("UPDATE doc_version SET scan_status = $2, scan_detail = $3, scanned_at = now() WHERE id = $1 AND scan_status = 'pending'", [id, result.clean ? "clean" : "infected", result.detail]));
}

const metadata = {
  title: { type: "string", minLength: 1, maxLength: 200 }, classKey: string(40), partnerId: { ...uuid, type: ["string", "null"] }, documentDate: day, retentionFrom: { ...day, type: ["string", "null"] },
  description: string(5000), keywords: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 50 } }, visibility: oneOf(["internal", "customer"]),
} as const;
const link = { type: "object", additionalProperties: false, required: ["type", "id"], properties: { type: oneOf(LINK_TYPES), id: uuid } } as const;

export function fileRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  const read = { permission: "document.read" }, write = { permission: "document.write" }, tags = ["documents"];
  const internal = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };

  app.get("/api/v1/documents", {
    config: read, schema: {
      tags, summary: "Gemeinsame Sicht auf abgelegte Dokumente und vorhandene Belegdateien mit Volltextsuche; 50 je Seite. Belege erscheinen nur mit dem Recht ihres Fachmoduls",
      querystring: { type: "object", additionalProperties: false, properties: {
        q: string(200), class: string(40), partnerId: uuid, objectId: uuid, source: oneOf(SOURCES), visibility: oneOf(["internal", "customer"]), state: oneOf(["hold", "expired", "blocked"]), from: day, to: day,
        sort: oneOf(Object.keys(SORT)), skip: { type: "string", pattern: "^\\d{1,6}$" } } },
    },
  }, async (req) => { const p = internal(requirePrincipal(req)); return db.asPrincipal(p, (c) => search(c, p, req.query as Filter)); });

  app.get("/api/v1/documents/overview", { config: read, schema: { tags, summary: "Kennzahlen, Klassen und Grenzen der Ablage" } }, async (req) => {
    const p = internal(requirePrincipal(req));
    return db.asPrincipal(p, async (c) => ({
      maxBytes: storage.maxBytes, scanning: Boolean(storage.clamd),
      ...(await c.query(
        `SELECT count(*)::int AS files, count(*) FILTER (WHERE f.customer_visible)::int AS shared, count(*) FILTER (WHERE f.on_hold)::int AS held, count(*) FILTER (WHERE f.scan_status IN ('infected', 'pending'))::int AS blocked,
           count(*) FILTER (WHERE f.retention_end < (now() AT TIME ZONE 'Europe/Berlin')::date AND NOT f.on_hold)::int AS expired,
           count(*) FILTER (WHERE i.state IS NULL)::int AS "notIndexed", count(*) FILTER (WHERE i.state IN ('empty', 'failed'))::int AS "withoutText"
         FROM doc_file_list f LEFT JOIN doc_index i ON i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id WHERE f.permission = ANY($1)`, [allowed(p)])).rows[0],
      classes: (await c.query(`SELECT id, key, name, description, period_start AS "periodStart", active, years FROM doc_class_rule WHERE key <> 'privacy' OR $1 ORDER BY name`, [p.permissions.has("privacy.manage")])).rows,
    }));
  });

  app.get("/api/v1/documents/files/:source/:id/content", {
    config: read, schema: {
      tags, summary: "Datei der gemeinsamen Sicht abrufen; die Rechte des Fachmoduls gelten bei jedem Abruf. inline=true nur für PDF und Bilder",
      params: { type: "object", required: ["source", "id"], properties: { source: oneOf(SOURCES), id: uuid } }, querystring: { type: "object", additionalProperties: false, properties: { inline: oneOf(["true"]) } },
    },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { source, id } = req.params as { source: string; id: string };
    // Wie beim Abruf am Zahllauf selbst: Bankdaten nur nach frischer Bestätigung
    if (source === "payment_run" && !req.auth?.fresh) throw new AppError(403, "STEP_UP_REQUIRED");
    const [file, blob] = await db.asPrincipal(p, async (c) => {
      const row = (await c.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM doc_file WHERE source = $1 AND file_id = $2 AND permission = ANY($3) LIMIT 1`, [source, id, allowed(p)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      return [row, await loadBlobRow(c, row)] as const;
    });
    return sendFile(reply, file, blob ?? await openStored(stores, file), blob?.length ?? Number(file.size_bytes), (req.query as { inline?: string }).inline === "true");
  });

  app.post("/api/v1/documents", {
    config: write, schema: { tags, summary: "Dokument anlegen; die Datei folgt als erste Fassung", body: { type: "object", additionalProperties: false, required: ["title", "classKey"], properties: { ...metadata, link } } },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as NewDocument & { link?: { type: string; id: string } };
    const row = await db.asPrincipal(p, async (c) => {
      const r = await createRecord(c, p, b);
      if (b.link) await c.query("INSERT INTO doc_link (tenant_id, document_id, object_type, object_id) VALUES ($1,$2,$3,$4)", [p.tenantId, r.id, b.link.type, b.link.id]);
      return r;
    });
    return reply.code(201).send(row);
  });

  app.get("/api/v1/documents/:id", { config: read, schema: { tags, summary: "Dokument mit Fassungen, Verknüpfungen, früheren Angaben, Frist und Sperren", params: idParams } }, async (req) => {
    const p = internal(requirePrincipal(req)), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const row = (await c.query(
        `SELECT r.id, r.version, r.number, r.title, r.description, r.keywords, k.key AS "classKey", k.name AS "className", r.partner_id AS "partnerId", b.name AS "partnerName", r.document_date::text AS "documentDate", r.retention_from::text AS "retentionFrom", r.visibility,
           r.released_at AS "releasedAt", r.current_version AS "currentVersion", r.created_by_name AS "createdByName", r.created_at AS "createdAt", r.updated_at AS "updatedAt",
           k.period_start AS "periodStart", k.years, k.basis, k.source_url AS "sourceUrl", k.verification,
           CASE WHEN k.years IS NULL OR (k.period_start = 'event' AND r.retention_from IS NULL) THEN NULL ELSE doc_period_end(greatest(r.retention_from, r.document_date), k.years)::text END AS "retentionEnd",
           doc_on_hold(r.tenant_id, r.class_id, r.partner_id, r.id) AS "onHold",
           (SELECT CASE i.recognition WHEN 'open' THEN 'open' WHEN 'done' THEN CASE i.state WHEN 'done' THEN 'recognized' ELSE 'empty' END ELSE i.state END FROM doc_index i JOIN doc_version v ON v.id = i.source_id WHERE i.source = 'document' AND v.document_id = r.id AND v.version_no = r.current_version) AS "textState"
         FROM doc_record r JOIN doc_class_rule k ON k.id = r.class_id LEFT JOIN business_partner b ON b.id = r.partner_id WHERE r.id = $1`, [id])).rows[0];
      if (!row || (row.classKey === "privacy" && !p.permissions.has("privacy.manage"))) throw new AppError(404, "NOT_FOUND");
      const versions = (await c.query(
        `SELECT v.id, v.version_no AS "versionNo", v.note, v.file_name AS "fileName", v.mime_type AS "mimeType", v.size_bytes::float8 AS size, v.sha256, v.scan_status AS "scanStatus", v.scan_detail AS "scanDetail", v.created_by_name AS "createdByName", v.created_at AS "createdAt",
           s.chain_no AS "sealNo", s.hash AS "sealHash" FROM doc_version v LEFT JOIN doc_seal s ON s.ref_id = v.id AND s.kind = 'version' WHERE v.document_id = $1 ORDER BY v.version_no DESC`, [id])).rows;
      const links = [];
      for (const l of (await c.query(`SELECT id, object_type AS type, object_id AS "objectId", created_by_name AS "createdByName", created_at AS "createdAt" FROM doc_link WHERE document_id = $1 ORDER BY created_at`, [id])).rows)
        links.push({ ...l, ...await describeObject(c, p, l.type, l.objectId) });
      return {
        ...row, versions, links,
        history: (await c.query(`SELECT id, changes, actor_name AS "actorName", created_at AS "createdAt" FROM doc_history WHERE document_id = $1 ORDER BY created_at DESC LIMIT 100`, [id])).rows,
        holds: (await c.query(
          `SELECT h.id, h.kind, h.scope, h.reason, h.until::text AS until, h.created_by_name AS "createdByName", h.created_at AS "createdAt" FROM doc_hold h JOIN doc_record r ON r.id = $1
           WHERE h.released_at IS NULL AND (h.until IS NULL OR h.until >= (now() AT TIME ZONE 'Europe/Berlin')::date) AND (h.scope = 'all' OR h.class_id = r.class_id OR h.partner_id = r.partner_id OR h.document_id = r.id) ORDER BY h.created_at`, [id])).rows,
      };
    });
  });

  app.patch("/api/v1/documents/:id", {
    config: write, schema: { tags, summary: "Angaben ändern; frühere Angaben bleiben am Dokument sichtbar. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: metadata } },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as Partial<NewDocument>, id = idOf(req);
    await db.asPrincipal(p, async (c) => {
      const row = await lockRecord(c, p, id);
      assertVersion(req.headers["if-match"], row.version);
      if ((b.visibility ?? row.visibility) === "customer" && !(b.partnerId === undefined ? row.partner_id : b.partnerId)) throw validationError([{ field: "partnerId", code: "REQUIRED" }]);
      const set: Record<string, unknown> = {
        title: b.title?.trim(), description: b.description, keywords: b.keywords && keywordsOf(b.keywords), document_date: b.documentDate, retention_from: b.retentionFrom, partner_id: b.partnerId, visibility: b.visibility,
        class_id: b.classKey === undefined || b.classKey === row.class_key ? undefined : await classId(c, p, b.classKey),
      };
      const entries = Object.entries(set).filter(([, v]) => v !== undefined);
      if (entries.length) await c.query(`UPDATE doc_record SET ${entries.map(([k], i) => `${k} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...entries.map(([, v]) => v)]);
    });
    return reply.code(204).send();
  });

  app.delete("/api/v1/documents/:id", { config: write, schema: { tags, summary: "Eintrag ohne Datei entfernen (abgebrochener Upload); alles andere löscht nur ein freigegebener Löschlauf", params: idParams } }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), id = idOf(req);
    await db.asPrincipal(p, async (c) => {
      if ((await lockRecord(c, p, id)).current_version > 0) throw new AppError(409, "DOC_RETENTION");
      await c.query("DELETE FROM doc_link WHERE document_id = $1", [id]);
      await c.query("DELETE FROM doc_history WHERE document_id = $1", [id]);
      await c.query("DELETE FROM doc_record WHERE id = $1", [id]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/documents/:id/versions", {
    bodyLimit: Number.MAX_SAFE_INTEGER, // die Grenze setzt storeFile
    config: { ...write, rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: { tags, summary: "Neue Fassung hochladen (application/octet-stream, Größe über Content-Length); frühere Fassungen bleiben unverändert", params: idParams, querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 500 }, note: string(500) } } },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), id = idOf(req), { fileName, note } = req.query as { fileName: string; note?: string };
    const size = Number(req.headers["content-length"]);
    if (req.headers["content-type"] !== "application/octet-stream" || !Number.isSafeInteger(size)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    await db.asPrincipal(p, (c) => lockRecord(c, p, id));
    const file = await storeFile(stores, storage, p.tenantId, fileName, req.body as Readable, size);
    try {
      const versionNo = await db.asPrincipal(p, async (c) => { await lockRecord(c, p, id); return addVersion(c, p, storage, id, file, note); });
      return await reply.code(201).send({ versionNo, sha256: file.sha256, scanStatus: storage.clamd ? "pending" : "unscanned" });
    } catch (e) {
      await stores.at(file.storage).remove(file.key).catch(() => {}); // ohne Eintrag bleibt keine Datei zurück
      throw e;
    }
  });
  app.get("/api/v1/documents/:id/versions/:no/content", {
    config: read, schema: { tags, summary: "Bestimmte Fassung abrufen", params: { type: "object", required: ["id", "no"], properties: { id: uuid, no: { type: "string", pattern: "^\\d{1,6}$" } } }, querystring: { type: "object", additionalProperties: false, properties: { inline: oneOf(["true"]) } } },
  }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { id, no } = req.params as { id: string; no: string };
    const file = (await db.asPrincipal(p, (c) => c.query<FileRow>(
      "SELECT v.file_name, v.mime_type, v.size_bytes, v.scan_status, v.storage, v.storage_key FROM doc_version v JOIN doc_record r ON r.id = v.document_id JOIN doc_class k ON k.id = r.class_id WHERE r.id = $1 AND v.version_no = $2 AND (k.key <> 'privacy' OR $3)",
      [id, no, p.permissions.has("privacy.manage")]))).rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendFile(reply, file, await openStored(stores, file), Number(file.size_bytes), (req.query as { inline?: string }).inline === "true");
  });

  app.post("/api/v1/documents/:id/links", { config: write, schema: { tags, summary: "Mit einem Vorgang desselben Kunden verknüpfen", params: idParams, body: link } }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), b = req.body as { type: string; id: string };
    await db.asPrincipal(p, async (c) => { await lockRecord(c, p, idOf(req)); await c.query("INSERT INTO doc_link (tenant_id, document_id, object_type, object_id) VALUES ($1,$2,$3,$4)", [p.tenantId, idOf(req), b.type, b.id]); });
    return reply.code(201).send({});
  });
  app.delete("/api/v1/documents/:id/links/:linkId", { config: write, schema: { tags, summary: "Verknüpfung lösen", params: { type: "object", required: ["id", "linkId"], properties: { id: uuid, linkId: uuid } } } }, async (req, reply) => {
    const p = internal(requirePrincipal(req)), { id, linkId } = req.params as { id: string; linkId: string };
    await db.asPrincipal(p, async (c) => { await lockRecord(c, p, id); if (!(await c.query("DELETE FROM doc_link WHERE id = $1 AND document_id = $2", [linkId, id])).rowCount) throw new AppError(404, "NOT_FOUND"); });
    return reply.code(204).send();
  });
  app.get("/api/v1/documents/objects", {
    config: read, schema: { tags, summary: "Vorgänge eines Geschäftspartners zum Verknüpfen suchen", querystring: { type: "object", additionalProperties: false, required: ["type", "partnerId"], properties: { type: oneOf(LINK_TYPES), partnerId: uuid, q: string(100) } } },
  }, async (req) => {
    const p = internal(requirePrincipal(req)), { type, partnerId, q = "" } = req.query as { type: string; partnerId: string; q?: string }, o = OBJECTS[type];
    if (!o || !p.permissions.has(o.permission)) return { value: [] };
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(`SELECT id, number, ${o.title} AS title FROM ${o.table} x WHERE ${o.owner ?? "partner_id = $1"} AND ($2 = '' OR position(lower($2) IN lower(number || ' ' || ${o.title})) > 0) ORDER BY created_at DESC LIMIT 50`, [partnerId, q.trim()])).rows }));
  });

  // ── Kundenportal: feste Spalten, nur freigegebene eigene Dateien ──
  const portal = <T>(p: Principal, fn: (c: Client, partner: string) => Promise<T>) => {
    if (!p.partnerId) throw new AppError(403, "FORBIDDEN");
    const partner = p.partnerId;
    return db.asPrincipal(p, (c) => elevated(c, p, () => fn(c, partner)));
  };
  const OWN = "f.partner_id = $1 AND f.customer_visible AND f.portal_permission = ANY($2) AND f.scan_status IN ('clean', 'unscanned')";
  app.get("/api/v1/portal/documents", {
    config: read, schema: { tags: ["portal"], summary: "Freigegebene Dateien des angemeldeten Kunden, neueste zuerst; höchstens 500", querystring: { type: "object", additionalProperties: false, properties: { q: string(200) } } },
  }, async (req) => {
    const p = requirePrincipal(req), q = (req.query as { q?: string }).q?.trim() ?? "";
    return portal(p, async (c, partner) => ({ value: (await c.query(
      `SELECT f.source, f.file_id AS id, f.number, CASE f.source WHEN 'attachment' THEN f.file_name ELSE f.title END AS title, k.name AS "className", f.class_key AS "classKey", f.document_date::text AS "documentDate", f.file_name AS "fileName", f.mime_type AS "mimeType", f.size_bytes::float8 AS size
       FROM doc_file f JOIN doc_class k ON k.tenant_id = f.tenant_id AND k.key = f.class_key LEFT JOIN doc_index i ON i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id
       WHERE ${OWN} AND ($3 = '' OR i.tsv @@ websearch_to_tsquery('german', $3) OR position(lower($3) IN lower(concat_ws(' ', f.number, f.title, f.file_name, k.name))) > 0)
       ORDER BY f.document_date DESC, f.created_at DESC LIMIT 500`, [partner, allowed(p), q])).rows }));
  });
  app.get("/api/v1/portal/documents/:source/:id/content", {
    config: read, schema: { tags: ["portal"], summary: "Freigegebene Datei des angemeldeten Kunden", params: { type: "object", required: ["source", "id"], properties: { source: oneOf(SOURCES), id: uuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { source, id } = req.params as { source: string; id: string };
    const [file, blob] = await portal(p, async (c, partner) => {
      const row = (await c.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM doc_file f WHERE ${OWN} AND f.source = $3 AND f.file_id = $4 LIMIT 1`, [partner, allowed(p), source, id])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      return [row, await loadBlobRow(c, row)] as const;
    });
    return sendFile(reply, file, blob ?? await openStored(stores, file), blob?.length ?? Number(file.size_bytes), false);
  });
}

// Feste Tabellen- und Spaltennamen; nichts davon stammt aus der Anfrage
const OBJECTS: Record<string, { table: string; title: string; permission: string; /** Bezug zum Geschäftspartner $1, wenn er nicht am Vorgang selbst steht */ owner?: string }> = {
  asset: { table: "configuration_item", title: "name", permission: "ci.read" }, contract: { table: "contract", title: "title", permission: "contract.read" }, service_order: { table: "service_order", title: "title", permission: "order.read" },
  sales_document: { table: "sales_document", title: "title", permission: "sales.read" }, project: { table: "project", title: "title", permission: "project.read" }, ticket: { table: "task", title: "title", permission: "ticket.read" }, invoice: { table: "invoice", title: "title", permission: "invoice.internal" },
  repair: { table: "repair_order", title: "device_name", permission: "repair.read" }, supplier_inquiry: { table: "supplier_inquiry", title: "note", permission: "purchase.read", owner: "EXISTS (SELECT 1 FROM supplier_inquiry_supplier s WHERE s.inquiry_id = x.id AND s.supplier_id = $1)" },
};
async function describeObject(c: Client, p: Principal, type: string, id: string): Promise<{ number: string; title: string; kind?: string }> {
  const o = OBJECTS[type];
  if (!o || !p.permissions.has(o.permission)) return { number: "", title: "" };
  return (await c.query(`SELECT coalesce(number, '') AS number, ${o.title} AS title ${type === "sales_document" ? ", kind" : ""} FROM ${o.table} WHERE id = $1`, [id])).rows[0] ?? { number: "", title: "" };
}
