import type { FastifyInstance } from "fastify";
import { audit, type Client, type Database } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "../communication/jobs.ts";
import { hash } from "../finance/base.ts";
import { verifySeals } from "../finance/invoices.ts";
import { idOf, idParams } from "../rest.ts";
import { lease } from "./lease.ts";
import { notifyDocs } from "./notify.ts";
import { FILE_COLUMNS, hashStream, loadBlobRow, openStored, type FileRow } from "./store.ts";

const GENESIS = "0".repeat(64), MAX_FINDINGS = 200;
export interface Finding { area: "audit" | "document" | "file" | "invoice"; label: string; code: string }

/** Siegelt aufgelaufene Protokolleinträge. Vorgemerktes wird erst gesiegelt, wenn ältere Transaktionen beendet sind. */
export async function sealAudit(c: Client, tenantId: string) {
  for (let i = 0; i < 40; i++) if (!(await c.query("SELECT seal_audit($1) AS more", [tenantId])).rows[0].more) return;
}

type Report = (area: Finding["area"], label: string, code: string) => void;
async function verifyChain(c: Client, chain: "document" | "audit", report: Report, alive: () => Promise<void>) {
  let previous = GENESIS, count = 0, upto = 0;
  for (;;) {
    await alive();
    const seals = (await c.query("SELECT s.*, doc_seal_hash(s) AS expected FROM doc_seal s WHERE chain = $1 AND chain_no > $2 ORDER BY chain_no LIMIT 500", [chain, count])).rows;
    if (!seals.length) break;
    for (const s of seals) {
      count++;
      if (s.chain_no !== count) { report(chain, s.label, "CHAIN_GAP"); count = s.chain_no; }
      if (s.previous_hash !== previous) report(chain, s.label, "CHAIN_BROKEN");
      if (s.hash !== s.expected) report(chain, s.label, "SEAL_CHANGED");
      previous = s.hash;
      if (chain === "audit") {
        if (Number(s.from_seq) !== upto) report(chain, s.label, "CHAIN_GAP");
        upto = Number(s.to_seq);
        const d = (await c.query("SELECT entries, digest FROM doc_audit_digest(current_tenant(), $1, $2)", [s.from_seq, s.to_seq])).rows[0];
        if (d.entries !== s.entries) report(chain, s.label, "ENTRIES_MISSING");
        else if (d.digest !== s.content_sha256) report(chain, s.label, "CONTENT_CHANGED");
      }
    }
  }
  if (chain === "audit" && Number((await c.query("SELECT audit_seq FROM doc_chain_state")).rows[0].audit_seq) !== upto) report(chain, String(upto), "SEAL_MISSING");
  return { count, head: count ? previous : "" };
}

/** Prüft Ketten, Belegsiegel und jede gespeicherte Datei; Abweichungen lösen einen Hinweis aus. */
export async function verifyIntegrity(job: Job, { db, stores }: JobContext) {
  const system = systemPrincipal(job.tenant_id), alive = lease(db, job);
  const id = (job.payload.id as string | undefined) ?? (await db.asPrincipal(system, (c) => c.query("INSERT INTO doc_integrity_run (tenant_id, trigger) VALUES ($1, 'schedule') RETURNING id", [job.tenant_id]))).rows[0].id as string;
  const findings: Finding[] = [];
  let total = 0;
  const report: Report = (area, label, code) => { if (total++ < MAX_FINDINGS) findings.push({ area, label, code }); };
  await db.asPrincipal(system, (c) => sealAudit(c, job.tenant_id));
  const auditChain = await db.asPrincipal(system, (c) => verifyChain(c, "audit", report, alive));
  const documentChain = await db.asPrincipal(system, async (c) => {
    const result = await verifyChain(c, "document", report, alive);
    // Fassung ohne Siegel oder mit anderer Prüfsumme; Siegel ohne Fassung und ohne Löschnachweis
    for (const r of (await c.query(
      `SELECT r.number || '/' || v.version_no AS label, CASE WHEN s.id IS NULL THEN 'SEAL_MISSING' ELSE 'CONTENT_CHANGED' END AS code FROM doc_version v JOIN doc_record r ON r.id = v.document_id LEFT JOIN doc_seal s ON s.ref_id = v.id AND s.kind = 'version' WHERE s.id IS NULL OR s.content_sha256 <> v.sha256
       UNION ALL SELECT s.label, 'VERSION_MISSING' FROM doc_seal s WHERE s.kind = 'version' AND NOT EXISTS (SELECT 1 FROM doc_version v WHERE v.id = s.ref_id) AND NOT EXISTS (SELECT 1 FROM doc_seal d WHERE d.kind = 'deletion' AND d.ref_id = s.ref_id)
       LIMIT 1000`)).rows) report("document", r.label, r.code);
    return result;
  });
  const invoices = await db.asPrincipal(system, verifySeals);
  for (const f of invoices.findings) report("invoice", f.number, f.code);
  // Jede Datei neu lesen: aktuelle Dateien aller Quellen und frühere Fassungen
  let files = 0, after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = (await db.asPrincipal(system, (c) => c.query<FileRow & { label: string }>(
      `SELECT * FROM (SELECT ${FILE_COLUMNS}, concat_ws(' ', number, file_name) AS label FROM doc_file WHERE source <> 'document'
         UNION ALL SELECT v.id, v.file_name, v.mime_type, v.size_bytes, v.sha256, v.scan_status, v.storage, v.storage_key, NULL, r.number || '/' || v.version_no FROM doc_version v JOIN doc_record r ON r.id = v.document_id) x
       WHERE file_id > $1 ORDER BY file_id LIMIT 50`, [after]))).rows;
    if (!rows.length) break;
    for (const f of rows) {
      await alive();
      files++;
      try {
        const blob = f.blob ? await db.asPrincipal(system, (c) => loadBlobRow(c, f)) : null;
        if (f.blob && !blob) report("file", f.label, "FILE_MISSING");
        else if ((blob ? hash(blob) : await hashStream(await openStored(stores, f))) !== f.sha256) report("file", f.label, "FILE_CHANGED");
      } catch (e) {
        // Inzwischen ordentlich gelöscht oder tatsächlich weg
        const still = f.blob ? true : (await db.asPrincipal(system, (c) => c.query("SELECT 1 FROM doc_version WHERE id = $1 UNION ALL SELECT 1 FROM attachment WHERE id = $1 AND deleted_at IS NULL UNION ALL SELECT 1 FROM supplier_invoice_file WHERE id = $1 UNION ALL SELECT 1 FROM supply_reply_file WHERE id = $1 UNION ALL SELECT 1 FROM receipt WHERE id = $1", [f.file_id]))).rowCount;
        if (still) report("file", f.label, e instanceof AppError || (e as { code?: string }).code === "ENOENT" ? "FILE_MISSING" : "FILE_UNREADABLE");
      }
    }
    after = rows.at(-1)!.file_id;
  }
  await db.asPrincipal(system, async (c) => {
    await c.query("UPDATE doc_integrity_run SET status = $2, checked = $3, findings = $4, finding_count = $5, heads = $6, finished_at = now() WHERE id = $1", [
      id, total ? "deviation" : "ok", JSON.stringify({ audit: auditChain.count, document: documentChain.count, invoice: invoices.count, file: files }), JSON.stringify(findings), total,
      JSON.stringify({ audit: auditChain.head, document: documentChain.head, invoice: invoices.lastHash })]);
    if (!total) return;
    await audit(c, job.tenant_id, null, "alarm", "doc_integrity_run", id, { findings: { new: total } });
    await notifyDocs(c, job.tenant_id, "document.audit", "doc_alarm", `doc-alarm:${id}`, { number: String(total), title: findings[0]!.label, route: "doc-evidence", reason: "integrity" });
  });
}

const RUN = `SELECT id, trigger, status, checked, findings, finding_count AS "findingCount", heads, created_by_name AS "createdByName", created_at AS "createdAt", finished_at AS "finishedAt" FROM doc_integrity_run`;
export function integrityRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const config = { permission: "document.audit" }, tags = ["documents"];
  app.get("/api/v1/documents/integrity", { config, schema: { tags, summary: "Stand der Prüfsummenketten und letzte Prüfläufe" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({
      runs: (await c.query(`${RUN} ORDER BY created_at DESC LIMIT 50`)).rows,
      chains: (await c.query(`SELECT chain, max(chain_no) AS count, max(sealed_at) AS "sealedAt", (array_agg(hash ORDER BY chain_no DESC))[1] AS head FROM doc_seal GROUP BY chain ORDER BY chain`)).rows,
      unsealed: (await c.query("SELECT count(*)::int AS n FROM audit_event e WHERE e.tenant_id = current_tenant() AND e.seq > (SELECT audit_seq FROM doc_chain_state)")).rows[0].n,
    })));
  app.get("/api/v1/documents/integrity/:id", { config, schema: { tags, summary: "Prüfbericht mit Abweichungen, höchstens 200 im Einzelnen", params: idParams } }, async (req) => {
    const row = (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${RUN} WHERE id = $1`, [idOf(req)]))).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    return row;
  });
  app.post("/api/v1/documents/integrity", { config: { ...config, rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags, summary: "Prüflauf starten; das Ergebnis erscheint in der Liste" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(202).send(await db.asPrincipal(p, async (c) => {
      const open = (await c.query("SELECT id FROM doc_integrity_run WHERE status = 'queued' AND created_at > now() - interval '1 hour'")).rows[0];
      if (open) return open;
      const row = (await c.query("INSERT INTO doc_integrity_run (tenant_id, trigger) VALUES ($1, 'manual') RETURNING id", [p.tenantId])).rows[0];
      await enqueue(c, p.tenantId, "doc.verify", `doc.verify:${row.id}`, row.id, { id: row.id }, 3);
      return row;
    }));
  });
}
