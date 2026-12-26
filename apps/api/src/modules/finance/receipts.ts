import { Readable } from "node:stream";
import { add, compare, readReceipt, receiptFits, type ReceiptTax } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { StorageConfig } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { storeFile, type StoredFile } from "../communication/attachments.ts";
import { enqueue, systemPrincipal, type Job, type JobContext, type JobHandler } from "../communication/jobs.ts";
import { scan, type Stores } from "../communication/storage.ts";
import { readText } from "../documents/ocr.ts";
import { FILE_COLUMNS, openStored, sendFile, toBuffer, type FileRow } from "../documents/store.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { oneOf, string, today } from "./base.ts";
import { ledgerStart, manualLines, post } from "./ledger.ts";
import { lockTransaction } from "./payments.ts";
import { bookTransaction, splitLines, splitSchema, UNSPLIT, type Split } from "./quickbooking.ts";

// Belegeingang: Foto oder PDF ablegen, Werte vorschlagen, buchen oder an eine Buchung hängen. Gebucht wird nur, was ein Mensch bestätigt.

const TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"], STATES = ["open", "booked", "discarded"] as const;
interface Row { id: string; version: number; number: string; state: (typeof STATES)[number]; direction: "in" | "out"; amount: string | null; receiptDate: string | null; seller: string; documentNo: string; taxes: ReceiptTax[] }
interface BookInput { direction: "in" | "out"; lines: Split[]; receiptDate: string; seller?: string; document?: string; text?: string; postedOn?: string; paidId?: string; bankTransactionId?: string }
interface Usual { accountId: string; costCenterId: string | null }

const LIST = `SELECT r.id, r.version, r.number, r.state, r.file_name AS "fileName", r.mime_type AS "mimeType", r.size_bytes::float8 AS size, r.scan_status AS "scanStatus", r.read_state AS "readState", r.direction, r.amount, r.receipt_date::text AS "receiptDate",
  r.seller, r.document_no AS "documentNo", r.taxes, r.discard_reason AS "discardReason", r.created_by_name AS "createdBy", r.created_at AS "createdAt",
  r.paid_with AS "paidWith", r.note, r.service_order_id AS "orderId", (SELECT o.number FROM service_order o WHERE o.id = r.service_order_id) AS "orderNumber",
  (SELECT coalesce(json_agg(json_build_object('id', e.id, 'no', e.entry_no, 'day', e.posted_on, 'text', e.text, 'kind', x.kind, 'reversed', EXISTS (SELECT 1 FROM journal_entry z WHERE z.reverses_id = e.id)) ORDER BY e.entry_no DESC), '[]') FROM receipt_entry x JOIN journal_entry e ON e.id = x.entry_id WHERE x.receipt_id = r.id) AS entries,
  (SELECT s.number FROM receipt_list s WHERE s.id <> r.id AND s.state <> 'discarded' AND s.amount = r.amount AND s.receipt_date = r.receipt_date AND lower(s.seller) = lower(r.seller) ORDER BY s.created_at LIMIT 1) AS twin
  FROM receipt_list r`;

/** Eigene Belege für die App: nur, was die Person selbst eingereicht hat */
export const ownReceipts = async (c: Client, p: Principal) => (await c.query(
  `SELECT r.id, r.number, r.state, r.read_state AS "readState", r.seller, r.amount, r.receipt_date::text AS "receiptDate", r.paid_with AS "paidWith", r.note, r.service_order_id AS "orderId", r.discard_reason AS "discardReason", r.created_at AS "createdAt",
          (SELECT f.paid_on::text FROM expense_refund_item x JOIN expense_refund f ON f.id = x.refund_id WHERE x.receipt_id = r.id AND x.active) AS "refundedOn"
   FROM receipt_list r WHERE r.submitted_by = $1 AND (r.state = 'open' OR r.created_at > now() - interval '90 days') ORDER BY r.created_at DESC, r.id LIMIT 50`, [p.userId])).rows;

export const RECEIPT_TYPES = TYPES;
export interface Submission { paidWith?: string; note?: string; orderId?: string }
/** Legt einen Beleg an und merkt das Lesen vor. Dieselbe Datei gibt es nur einmal; dann kommt der vorhandene Beleg zurück. */
export async function createReceipt(c: Client, p: Principal, storage: StorageConfig, file: StoredFile, x: Submission = {}): Promise<{ id: string; number: string; duplicate: boolean }> {
  const find = async () => (await c.query("SELECT id, number FROM receipt WHERE sha256 = $1", [file.sha256])).rows[0] as { id: string; number: string } | undefined;
  const known = await find();
  if (known) return { ...known, duplicate: true };
  const row = (await c.query(
    `INSERT INTO receipt (tenant_id, number, file_name, mime_type, size_bytes, sha256, storage, storage_key, scan_status, paid_with, note, service_order_id, submitted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (tenant_id, sha256) DO NOTHING RETURNING id, number`,
    [p.tenantId, await nextNumber(c, "receipt"), file.fileName, file.mimeType, file.size, file.sha256, file.storage, file.key, storage.clamd ? "pending" : "unscanned", x.paidWith ?? "", x.note?.trim() ?? "", x.orderId ?? null, p.userId])).rows[0] as { id: string; number: string } | undefined;
  if (!row) return { ...(await find())!, duplicate: true };
  await (storage.clamd ? enqueue(c, p.tenantId, "receipt.scan", `receipt.scan:${row.id}`, null, { id: row.id }) : enqueue(c, p.tenantId, "receipt.read", `receipt.read:${row.id}`, null, { id: row.id }, 3));
  return { ...row, duplicate: false };
}

/** Offene, gelesene Belege für den Abgleich mit Kontoumsätzen */
export const openReceipts = async (c: Client) => (await c.query(`SELECT id, number, seller, direction, amount, receipt_date::text AS "receiptDate" FROM receipt_list WHERE state = 'open' AND amount IS NOT NULL AND scan_status IN ('clean', 'unscanned') ORDER BY created_at DESC LIMIT 1000`)).rows as Pick<Row, "id" | "number" | "seller" | "direction" | "amount" | "receiptDate">[];

async function lockOpen(c: Client, id: string, ifMatch: string | undefined | null): Promise<Row> {
  // Die Sperre liegt auf der Tabelle; der Zustand folgt danach aus der Sicht
  if (!(await c.query("SELECT 1 FROM receipt WHERE id = $1 FOR UPDATE", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
  const r = (await c.query(`${LIST} WHERE r.id = $1`, [id])).rows[0] as Row & { scanStatus: string };
  if (ifMatch !== null) assertVersion(ifMatch, r.version);
  if (r.state !== "open") throw new AppError(409, "RECEIPT_DONE");
  if (r.scanStatus === "infected") throw new AppError(403, "FILE_INFECTED");
  return r;
}
export async function linkReceipt(c: Client, p: Principal, id: string, entryId: string, kind: "booked" | "attached", ifMatch: string | undefined | null = null) {
  await lockOpen(c, id, ifMatch);
  const e = (await c.query("SELECT source_type, EXISTS (SELECT 1 FROM journal_entry z WHERE z.reverses_id = e.id) AS reversed FROM journal_entry e WHERE id = $1", [entryId])).rows[0];
  if (!e) throw new AppError(404, "NOT_FOUND");
  if (e.reversed || e.source_type === "reversal") throw new AppError(409, "RECEIPT_ENTRY");
  await c.query("INSERT INTO receipt_entry (tenant_id, receipt_id, entry_id, kind) VALUES ($1,$2,$3,$4)", [p.tenantId, id, entryId, kind]);
}

async function book(c: Client, p: Principal, r: Row, b: BookInput): Promise<string> {
  const out = b.direction === "out", total = add(...b.lines.map((l) => l.amount));
  if (compare(total, "0") <= 0) throw validationError([{ field: "lines/0/amount", code: "INVALID_VALUE" }]);
  const text = (b.text?.trim() || [b.seller?.trim(), b.document?.trim()].filter(Boolean).join(" ") || `Beleg ${r.number}`).slice(0, 200), document = b.document?.trim() || r.number;
  let entry: string | null;
  if (b.bankTransactionId) {
    const t = await lockTransaction(c, b.bankTransactionId, null);
    if (compare(out ? `-${total}` : total, t.amount) !== 0) throw validationError([{ field: "bankTransactionId", code: "SPLIT_TOTAL" }]);
    entry = await bookTransaction(c, p, t, { text, document, documentDate: b.receiptDate, lines: b.lines });
  } else {
    if (!b.paidId) throw validationError([{ field: "paidId", code: "REQUIRED" }]);
    const side = (own: boolean, v: string) => (own === out ? { debit: v, credit: "0.00" } : { debit: "0.00", credit: v }), day = b.postedOn ?? b.receiptDate;
    const lines = await manualLines(c, { postedOn: day, text, lines: [...splitLines(b.lines, (v) => side(true, v)), { accountId: b.paidId, ...side(false, total) }] }).catch((e: unknown) => {
      // Die letzte Zeile ist das Zahlungskonto und in der Maske ein eigenes Feld
      if (e instanceof AppError && e.code === "VALIDATION") throw validationError(e.issues.map((i) => ({ ...i, field: i.field.startsWith(`lines/${b.lines.length}/`) ? "paidId" : i.field })));
      throw e;
    });
    entry = await post(c, p, { day, documentDate: b.receiptDate, source: "manual", document, text, lines });
  }
  if (!entry) throw new AppError(409, "LEDGER_OFF");
  await c.query("UPDATE receipt SET direction = $2, amount = $3, receipt_date = $4, seller = $5, document_no = $6 WHERE id = $1", [r.id, b.direction, total, b.receiptDate, b.seller?.trim() ?? "", b.document?.trim() ?? ""]);
  await linkReceipt(c, p, r.id, entry, "booked");
  return entry;
}

/** Womit Belege desselben Ausstellers zuletzt gebucht wurden */
async function usual(c: Client): Promise<Map<string, Usual>> {
  const rows = (await c.query(
    `SELECT DISTINCT ON (lower(r.seller), r.direction) lower(r.seller) AS seller, r.direction, l.account_id AS "accountId", l.cost_center_id AS "costCenterId"
     FROM receipt_entry x JOIN receipt r ON r.id = x.receipt_id AND r.seller <> '' JOIN journal_entry e ON e.id = x.entry_id AND e.source_type IN ('manual', 'bank') JOIN journal_line l ON l.entry_id = e.id AND l.position = 1 JOIN ledger_account a ON a.id = l.account_id AND a.active
     WHERE x.kind = 'booked' AND ${UNSPLIT} AND NOT EXISTS (SELECT 1 FROM journal_entry z WHERE z.reverses_id = e.id) ORDER BY lower(r.seller), r.direction, e.entry_no DESC`)).rows as (Usual & { seller: string; direction: string })[];
  return new Map(rows.map(({ seller, direction, ...x }) => [`${direction}|${seller}`, x]));
}

/** Virenprüfung, sofern eingerichtet; erst danach wird die Datei gelesen. */
async function scanReceipt(job: Job, { db, config, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const f = (await db.asPrincipal(system, (c) => c.query("SELECT storage, storage_key FROM receipt WHERE id = $1 AND scan_status = 'pending'", [id]))).rows[0];
  if (!f || !config.storage?.clamd) return;
  const result = await scan(config.storage.clamd, await stores.at(f.storage).get(f.storage_key));
  await db.asPrincipal(system, async (c) => {
    await c.query("UPDATE receipt SET scan_status = $2, scan_detail = $3, read_state = CASE WHEN $4 THEN read_state ELSE 'failed' END WHERE id = $1", [id, result.clean ? "clean" : "infected", result.detail, result.clean]);
    if (result.clean) await enqueue(c, job.tenant_id, "receipt.read", `receipt.read:${id}`, null, { id }, 3);
  });
}
async function readFile(job: Job, { db, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), id = job.payload.id as string;
  const { f, own } = await db.asPrincipal(system, async (c) => ({
    f: (await c.query("SELECT file_name, mime_type, storage, storage_key FROM receipt WHERE id = $1 AND read_state = 'pending' AND scan_status IN ('clean', 'unscanned')", [id])).rows[0] as FileRow | undefined,
    own: (await c.query("SELECT name FROM tenant WHERE id = $1", [job.tenant_id])).rows.map((r) => r.name as string),
  }));
  if (!f) return;
  let content: Buffer;
  try { content = await toBuffer(await openStored(stores, f), 30 * 1024 * 1024); } catch (e) {
    // Beim letzten Versuch aufgeben, damit der Beleg nicht dauerhaft "wird gelesen" zeigt
    if (job.attempts >= job.max_attempts) await db.asPrincipal(system, (c) => c.query("UPDATE receipt SET read_state = 'failed' WHERE id = $1 AND read_state = 'pending'", [id]));
    throw e;
  }
  const text = await readText(content, f.mime_type, f.file_name), v = text.state === "done" ? readReceipt(text.text, { today: today(), own }) : null;
  await db.asPrincipal(system, async (c) => {
    // Wer schon von Hand gebucht hat, behält seine Angaben
    const open = (await c.query("SELECT 1 FROM receipt WHERE id = $1 AND read_state = 'pending' FOR UPDATE", [id])).rowCount && (await c.query("SELECT 1 FROM receipt_list WHERE id = $1 AND state = 'open'", [id])).rowCount;
    if (v && open) await c.query("UPDATE receipt SET read_state = 'done', amount = $2, receipt_date = $3, seller = $4, document_no = $5, taxes = $6 WHERE id = $1", [id, v.amount, v.date, v.seller, v.documentNo.slice(0, 100), JSON.stringify(v.taxes)]);
    else await c.query("UPDATE receipt SET read_state = $2 WHERE id = $1 AND read_state = 'pending'", [id, text.state === "unsupported" ? "failed" : text.state]);
    // Erkannter Text macht auch Fotos in der Ablage auffindbar
    await c.query("INSERT INTO doc_index (tenant_id, source, source_id, state, truncated, content) VALUES ($1,'receipt',$2,$3,$4,$5) ON CONFLICT (tenant_id, source, source_id) DO UPDATE SET state = EXCLUDED.state, truncated = EXCLUDED.truncated, content = EXCLUDED.content", [job.tenant_id, id, text.state, text.truncated, text.text]);
  });
}
export const receiptHandlers: Record<string, JobHandler> = { "receipt.scan": { run: scanReceipt }, "receipt.read": { run: readFile } };

export function receiptRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"], R = "/api/v1/finance/receipts";
  const one = async (c: Client, id: string) => { const r = (await c.query(`${LIST} WHERE r.id = $1`, [id])).rows[0]; if (!r) throw new AppError(404, "NOT_FOUND"); return r; };

  app.get(R, { config: read, schema: { tags, summary: "Belege eines Zustands, neueste zuerst; offene mit Vorschlag und passenden Kontoumsätzen", querystring: { type: "object", additionalProperties: false, properties: { state: oneOf(STATES) } } } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const state = (req.query as { state?: string }).state ?? "open", rows = (await c.query(`${LIST} WHERE r.state = $1 ORDER BY r.created_at DESC, r.id LIMIT 200`, [state])).rows as Row[];
    const counts = Object.fromEntries((await c.query("SELECT state, count(*)::int AS n FROM receipt_list GROUP BY state")).rows.map((r) => [r.state, r.n]));
    if (state !== "open") return { counts, maxBytes: storage.maxBytes, value: rows };
    const amounts = rows.flatMap((r) => (r.amount ? [r.direction === "out" ? `-${r.amount}` : r.amount] : []));
    // Offene Umsätze zum Buchen, schon gebuchte ohne Beleg zum Anhängen
    const entries = (await c.query(
      `SELECT t.id, t.booked_on::text AS "bookedOn", t.amount, t.counterparty, t.purpose, e.id AS "entryId", e.entry_no AS "entryNo" FROM bank_transaction t
       LEFT JOIN journal_entry e ON e.source_type = 'bank' AND e.source_id = t.id AND NOT EXISTS (SELECT 1 FROM journal_entry z WHERE z.reverses_id = e.id)
       WHERE t.amount = ANY($1::numeric[]) AND (t.status = 'open' OR (e.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM receipt_entry x WHERE x.entry_id = e.id))) ORDER BY t.booked_on DESC LIMIT 2000`, [amounts])).rows as { amount: string; bookedOn: string }[];
    const known = await ledgerStart(c) ? await usual(c) : new Map<string, Usual>();
    return { counts, maxBytes: storage.maxBytes, value: rows.map((r) => ({ ...r, usual: known.get(`${r.direction}|${r.seller.toLowerCase()}`) ?? null, matches: entries.filter((e) => receiptFits(r, e)).slice(0, 10) })) };
  }));
  app.get(`${R}/:id`, { config: read, schema: { tags, summary: "Beleg mit gelesenen Werten und Buchungen", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => one(c, idOf(req))));

  app.post(R, {
    bodyLimit: storage.maxBytes, config: { ...write, rateLimit: { max: 120, timeWindow: "1 minute" } },
    schema: { tags, summary: "Beleg ablegen (application/octet-stream: PDF, JPEG, PNG, WebP); die Werte liest der Server danach selbst. Dieselbe Datei liegt nur einmal vor. Mit entryId hängt der Beleg gleich an der Buchung", querystring: { type: "object", additionalProperties: false, required: ["fileName"], properties: { fileName: { type: "string", minLength: 1, maxLength: 200 }, entryId: uuid } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { fileName, entryId } = req.query as { fileName: string; entryId?: string }, body = req.body;
    if (!Buffer.isBuffer(body)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    const file = await storeFile(stores, storage, p.tenantId, fileName, Readable.from([body], { objectMode: false }), body.length), discard = () => stores.at(file.storage).remove(file.key).catch(() => {});
    try {
      if (!TYPES.includes(file.mimeType)) throw new AppError(415, "RECEIPT_TYPE");
      const result = await db.asPrincipal(p, async (c) => {
        const { id, duplicate } = await createReceipt(c, p, storage, file);
        if (entryId) await linkReceipt(c, p, id, entryId, "attached");
        return { ...await one(c, id) as Row, duplicate };
      });
      if (result.duplicate) await discard();
      return await reply.code(result.duplicate ? 200 : 201).send(result);
    } catch (e) { await discard(); throw e; }
  });
  app.get(`${R}/:id/content`, { config: read, schema: { tags, summary: "Belegdatei; mit inline=true zur Anzeige im Browser", params: idParams, querystring: { type: "object", additionalProperties: false, properties: { inline: oneOf(["true", "false"]) } } } }, async (req, reply) => {
    const f = (await db.asPrincipal(requirePrincipal(req), (c) => c.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM doc_file WHERE source = 'receipt' AND file_id = $1`, [idOf(req)]))).rows[0];
    if (!f) throw new AppError(404, "NOT_FOUND");
    if (f.scan_status === "infected" || f.scan_status === "pending") return sendFile(reply, f, Buffer.alloc(0), 0, false);
    return sendFile(reply, f, await openStored(stores, f), Number(f.size_bytes), (req.query as { inline?: string }).inline === "true");
  });

  app.post(`${R}/:id/book`, {
    config: write, schema: { tags, summary: "Beleg buchen, auf ein oder mehrere Konten: gegen einen offenen Kontoumsatz oder ein Zahlungskonto wie Kasse. Beträge brutto. Verlangt If-Match", params: idParams, body: {
      type: "object", additionalProperties: false, required: ["direction", "lines", "receiptDate"], properties: { direction: oneOf(["in", "out"]), lines: splitSchema, receiptDate: dayType, seller: string(200), document: string(100), text: string(200), postedOn: dayType, paidId: uuid, bankTransactionId: uuid },
    } },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send({ id: await db.asPrincipal(p, async (c) => book(c, p, await lockOpen(c, idOf(req), req.headers["if-match"]), req.body as BookInput)) });
  });
  app.post(`${R}/:id/attach`, { config: write, schema: { tags, summary: "Beleg an eine vorhandene Buchung hängen. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["entryId"], properties: { entryId: uuid } } } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, (c) => linkReceipt(c, p, idOf(req), (req.body as { entryId: string }).entryId, "attached", req.headers["if-match"]));
    return reply.code(204).send();
  });
  app.delete(`${R}/:id/entries/:entryId`, { config: write, schema: { tags, summary: "Falsch angehängten Beleg lösen; aus dem Beleg entstandene Buchungen behalten ihn. Verlangt If-Match", params: { type: "object", required: ["id", "entryId"], properties: { id: uuid, entryId: uuid } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const r = (await c.query("SELECT version FROM receipt WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0], entryId = (req.params as { entryId: string }).entryId;
      if (!r) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], r.version);
      const x = (await c.query("SELECT kind FROM receipt_entry WHERE receipt_id = $1 AND entry_id = $2", [idOf(req), entryId])).rows[0];
      if (!x) throw new AppError(404, "NOT_FOUND");
      if (x.kind !== "attached") throw new AppError(409, "RECEIPT_DONE");
      await c.query("DELETE FROM receipt_entry WHERE receipt_id = $1 AND entry_id = $2", [idOf(req), entryId]);
    });
    return reply.code(204).send();
  });
  app.post(`${R}/:id/discard`, { config: write, schema: { tags, summary: "Beleg mit Begründung verwerfen; die Datei bleibt in der Ablage. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 3, maxLength: 1000 } } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => { const r = await lockOpen(c, idOf(req), req.headers["if-match"]); if ((await c.query("SELECT 1 FROM expense_refund_item WHERE receipt_id = $1 AND active", [r.id])).rowCount) throw new AppError(409, "EXPENSE_REFUNDED"); await c.query("UPDATE receipt SET discarded_at = now(), discard_reason = $2 WHERE id = $1", [r.id, (req.body as { reason: string }).reason.trim()]); });
    return reply.code(204).send();
  });
  app.post(`${R}/:id/restore`, { config: write, schema: { tags, summary: "Verworfenen Beleg wieder öffnen. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const r = (await c.query("SELECT version, discarded_at FROM receipt WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!r) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], r.version);
      if (!r.discarded_at) throw new AppError(409, "STATE_INVALID");
      await c.query("UPDATE receipt SET discarded_at = NULL, discard_reason = '' WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
}
