import { systemPrincipal, type Job, type JobContext, type JobHandler } from "../communication/jobs.ts";
import { expireExports, runExport } from "./export.ts";
import { MAX_TEXT } from "./extract-worker.ts";
import { Extractor, readable } from "./extract.ts";
import { scanVersion } from "./files.ts";
import { sealAudit, verifyIntegrity } from "./integrity.ts";
import { lease } from "./lease.ts";
import { remindPrivacy } from "./privacy.ts";
import { readText } from "./ocr.ts";
import { runDeletion } from "./retention.ts";
import { FILE_COLUMNS, loadBlobRow, openStored, toBuffer, type FileRow } from "./store.ts";

const BATCH = 200, PAGES = 10, MAX_INPUT = 30 * 1024 * 1024, TIME_BUDGET = 15_000;

/** Scans aus allen Bereichen, Fotos nur aus der Dokumentenablage: Gerätebilder enthalten selten Text, den jemand sucht. */
const needsRecognition = (f: { source: string; mime_type: string }, state: string) => (f.mime_type === "application/pdf" ? state === "empty" : f.source === "document" && /^image\/(jpeg|png|webp)$/.test(f.mime_type));

/** Liest Text neuer Dateien. Nach der Zeitvorgabe endet der Lauf, damit andere Aufgaben nicht warten; der Zeitplan setzt den Rest fort. Ein nicht erreichbarer Speicher lässt die Aufgabe scheitern und später wiederholen; eine unlesbare Datei nicht. */
async function indexFiles(job: Job, { db, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), alive = lease(db, job);
  // Eine nicht erreichbare Datei hält die übrigen nicht auf; die Aufgabe gilt dennoch als gescheitert
  const skipped: string[] = [], extractor = new Extractor(), start = Date.now();
  let problem: unknown;
  try {
    for (;;) {
      const rows = (await db.asPrincipal(system, (c) => c.query<FileRow & { source: string }>(
        `SELECT source, ${FILE_COLUMNS} FROM doc_file f WHERE f.scan_status IN ('clean', 'unscanned') AND NOT EXISTS (SELECT 1 FROM doc_index i WHERE i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id) AND f.file_id <> ALL($1) LIMIT ${BATCH}`, [skipped]))).rows;
      for (const f of rows) {
        if (Date.now() - start > TIME_BUDGET) return;
        await alive();
        let result = { state: "unsupported", text: "", truncated: false };
        if (readable(f.mime_type)) {
          if (Number(f.size_bytes) > MAX_INPUT) result = { state: "failed", text: "", truncated: false };
          else {
            let content: Buffer;
            try { content = await db.asPrincipal(system, (c) => loadBlobRow(c, f)) ?? await toBuffer(await openStored(stores, f), MAX_INPUT); } catch (e) { problem = e; skipped.push(f.file_id); continue; }
            result = await extractor.read(content, f.mime_type, f.file_name);
          }
        }
        await db.asPrincipal(system, (c) => c.query("INSERT INTO doc_index (tenant_id, source, source_id, state, truncated, content, recognition) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
          [job.tenant_id, f.source, f.file_id, result.state, result.truncated, result.text, needsRecognition(f, result.state) ? "open" : "none"]));
      }
      if (rows.length < BATCH) break;
    }
  } finally { await extractor.close(); }
  if (problem) throw problem;
}

/** Schrift in gescannten PDF und Fotos der Dokumentenablage. Eigene Aufgabe, damit Text aus gewöhnlichen Dateien sofort auffindbar ist. */
async function recognizeFiles(job: Job, { db, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), alive = lease(db, job), start = Date.now(), skipped: string[] = [];
  let problem: unknown;
  while (Date.now() - start < TIME_BUDGET) {
    await alive();
    const f = (await db.asPrincipal(system, (c) => c.query<FileRow & { source: string }>(
      `SELECT source, ${FILE_COLUMNS} FROM doc_file f WHERE f.scan_status IN ('clean', 'unscanned') AND EXISTS (SELECT 1 FROM doc_index i WHERE i.tenant_id = f.tenant_id AND i.source = f.source AND i.source_id = f.file_id AND i.recognition = 'open') AND f.file_id <> ALL($1) LIMIT 1`, [skipped]))).rows[0];
    if (!f) break;
    let content: Buffer | null;
    try { content = Number(f.size_bytes) > MAX_INPUT ? null : await db.asPrincipal(system, (c) => loadBlobRow(c, f)) ?? await toBuffer(await openStored(stores, f), MAX_INPUT); } catch (e) { problem = e; skipped.push(f.file_id); continue; }
    const r = content && await readText(content, f.mime_type, f.file_name, PAGES);
    // Ohne Ergebnis bleibt der Eintrag, wie er war, und wird nicht erneut versucht
    await db.asPrincipal(system, (c) => c.query(
      `UPDATE doc_index SET recognition = 'done', state = CASE WHEN $3 = '' THEN state ELSE 'done' END, content = $3, truncated = $4 WHERE source = $1 AND source_id = $2`, [f.source, f.file_id, (r?.text ?? "").slice(0, MAX_TEXT), r?.truncated ?? false]));
  }
  if (problem) throw problem;
}

/** Ein endgültig gescheiterter Prüflauf darf nicht als "läuft" stehen bleiben. */
async function verify(job: Job, context: JobContext) {
  try { await verifyIntegrity(job, context); } catch (e) {
    if (job.attempts >= job.max_attempts && job.payload.id) await context.db.asPrincipal(systemPrincipal(job.tenant_id), (c) => c.query("UPDATE doc_integrity_run SET status = 'failed', finished_at = now() WHERE id = $1 AND status = 'queued'", [job.payload.id]));
    throw e;
  }
}

export const documentJobs: Record<string, JobHandler> = {
  "doc.scan": { run: scanVersion }, "doc.index": { run: indexFiles }, "doc.recognize": { run: recognizeFiles }, "doc.seal": { tx: (c, job) => sealAudit(c, job.tenant_id) }, "doc.verify": { run: verify }, "doc.delete": { run: runDeletion },
  "doc.export": { run: runExport }, "doc.expire": { tx: expireExports }, "doc.due": { tx: remindPrivacy },
};
