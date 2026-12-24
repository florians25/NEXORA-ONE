import type { FastifyInstance } from "fastify";
import { toCsv, xmlEscape } from "@nexora/domain";
import { audit, type Client, type Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { buildInfo } from "../../version.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, systemPrincipal, type Job, type JobContext } from "../communication/jobs.ts";
import type { Stores } from "../communication/storage.ts";
import { auditTables } from "../finance/ledger.ts";
import { day, idOf, idParams } from "../rest.ts";
import { loadTenant } from "../scheduling.ts";
import { lease } from "./lease.ts";
import { personExport } from "./person.ts";
import { FILE_COLUMNS, loadBlobRow, openStored, sendFile, toBuffer, ZipFile, type FileRow } from "./store.ts";

const BOM = "\uFEFF", DAYS = 7, MAX_FILE = 100 * 1024 * 1024;
export const csv = (rows: string[][]) => Buffer.from(BOM + toCsv(rows), "utf8");
const cell = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Beschreibung der Tabellen für das maschinelle Einlesen; eigener Aufbau, kein amtliches Format. */
interface TableInfo { file: string; description: string; columns: string[] }
const ABOUT: Record<string, string> = {
  "rechnungen.csv": "Festgeschriebene Ausgangsrechnungen mit Siegel", "rechnungspositionen.csv": "Positionen der Ausgangsrechnungen mit Steuerentscheidung", "zahlungen.csv": "Zahlungen und Zuordnungen", "journal.csv": "Buchungen mit Konten, Soll und Haben",
  "summen-salden.csv": "Summen und Salden der Konten", "eingangsrechnungen.csv": "Eingangsrechnungen", "stammdatenaenderungen.csv": "Änderungen an Stammdaten mit altem und neuem Wert als JSON", "dateien.csv": "Verzeichnis der beigefügten Dateien mit hinterlegter Prüfsumme",
  "siegel.csv": "Ketten der Prüfsummen für Belege, Dokumente und Änderungsprotokoll", "nummernkreise.csv": "Nummernkreise mit nächstem Wert",
};
const MASTER = ["tenant", "finance_settings", "business_partner", "contact", "site", "product", "product_group", "payment_term", "partner_finance", "partner_bank_account", "bank_account", "ledger_account", "sepa_mandate", "number_range", "role", "membership", "membership_role", "doc_retention_rule", "doc_hold"];

async function auditPackage(zip: ZipFile, job: Job, { db, stores }: JobContext, from: string, to: string, permissions: string[], alive: () => Promise<void>) {
  const system = systemPrincipal(job.tenant_id), infos: TableInfo[] = [];
  const addTable = async (name: string, content: Buffer) => {
    await zip.add(name, content);
    infos.push({ file: name, description: ABOUT[name] ?? "", columns: content.toString("utf8").slice(1).split(/\r?\n/, 1)[0]!.split(";").map((x) => x.replace(/^"|"$/g, "")) });
  };
  const table = async (name: string, header: string[], sql: string, args: unknown[] = []) => {
    const rows = await db.asPrincipal(system, async (c) => (await c.query({ text: sql, values: args, rowMode: "array" })).rows as unknown[][]);
    await addTable(name, csv([header, ...rows.map((r) => r.map(cell))]));
    return rows.length;
  };
  for (const t of await db.asPrincipal(system, (c) => auditTables(c, from, to))) await addTable(t.name, t.content);
  await table("eingangsrechnungen.csv", ["Nummer", "Lieferant", "Belegnummer", "Belegdatum", "Eingang", "Netto", "Steuer", "Brutto", "Stand", "Freigegeben durch", "Freigegeben am"],
    `SELECT i.number, b.name, i.supplier_number, i.invoice_date::text, i.received_on::text, replace(i.net_total::text, '.', ','), replace(i.tax_total::text, '.', ','), replace(i.gross_total::text, '.', ','), i.status, i.approved_by_name, i.approved_at
     FROM supplier_invoice i JOIN business_partner b ON b.id = i.supplier_id WHERE i.invoice_date BETWEEN $1 AND $2 ORDER BY i.number`, [from, to]);
  await alive();
  const changes = await table("stammdatenaenderungen.csv", ["Folge", "Zeitpunkt", "Person", "Vorgang", "Tabelle", "Kennung", "Änderungen"],
    `SELECT seq, at, actor_name, action, entity, entity_id, changes FROM audit_event WHERE entity = ANY($3) AND at >= ($1::date::timestamp AT TIME ZONE 'Europe/Berlin') AND at < (($2::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin') ORDER BY seq`, [from, to, MASTER]);
  await table("nummernkreise.csv", ["Bereich", "Präfix", "Nächster Wert", "Höchster Wert"], "SELECT object, prefix, next_value, max_value FROM number_range ORDER BY object");
  await table("siegel.csv", ["Kette", "Nr.", "Bezug", "Von Folge", "Bis Folge", "Einträge", "Prüfsumme Inhalt", "Vorgänger", "Siegel", "Zeitpunkt"],
    `SELECT 'Belege', s.chain_no, s.number, NULL, NULL, 1, s.content_sha256, s.previous_hash, s.hash, NULL::timestamptz FROM invoice_seal s
     UNION ALL SELECT CASE chain WHEN 'audit' THEN 'Änderungsprotokoll' ELSE 'Dokumente' END, chain_no, label, from_seq, to_seq, entries, content_sha256, previous_hash, hash, sealed_at FROM doc_seal ORDER BY 1, 2`);
  // Dateien einzeln laden; ein fehlender Speicher bricht ab, statt still Lücken zu lassen
  const files = (await db.asPrincipal(system, (c) => c.query<FileRow & { number: string; class_name: string; day: string; partner: string | null; source: string }>(
    `SELECT f.source, ${FILE_COLUMNS.split(", ").map((x) => `f.${x}`).join(", ")}, f.number, k.name AS class_name, f.document_date::text AS day, b.name AS partner FROM doc_file f JOIN doc_class k ON k.tenant_id = f.tenant_id AND k.key = f.class_key LEFT JOIN business_partner b ON b.id = f.partner_id
     WHERE f.document_date BETWEEN $1 AND $2 AND f.permission = ANY($3) AND k.key NOT IN ('ticket_file', 'privacy') ORDER BY k.name, f.document_date, f.number, f.file_name, f.file_id`, [from, to, permissions]))).rows;
  const list: string[][] = [["Pfad", "Klasse", "Nummer", "Belegdatum", "Partner", "SHA-256 hinterlegt", "SHA-256 im Export", "Übereinstimmung"]];
  let deviations = 0;
  for (const f of files) {
    await alive();
    if (["infected", "pending"].includes(f.scan_status)) { list.push(["", f.class_name, f.number, f.day, f.partner ?? "", f.sha256, "", "nicht enthalten: Virenprüfung"]); deviations++; continue; }
    const content = await db.asPrincipal(system, (c) => loadBlobRow(c, f)) ?? await toBuffer(await openStored(stores, f), MAX_FILE);
    const saved = await zip.add(`dateien/${f.class_name}/${f.file_name}`, content);
    if (saved.sha256 !== f.sha256) deviations++;
    list.push([saved.name, f.class_name, f.number, f.day, f.partner ?? "", f.sha256, saved.sha256, saved.sha256 === f.sha256 ? "ja" : "NEIN"]);
  }
  await addTable("dateien.csv", csv(list));
  const tenant = await db.asPrincipal(system, (c) => loadTenant(c, system)) as unknown as { name: string };
  await zip.add("beschreibung.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<export system="Nexora One" version="${xmlEscape(buildInfo.version)}" unternehmen="${xmlEscape(tenant.name)}" von="${from}" bis="${to}" erstellt="${new Date().toISOString()}">\n  <format zeichensatz="UTF-8" trennzeichen=";" dezimalzeichen="," datum="JJJJ-MM-TT" zeitpunkt="ISO 8601, UTC"/>\n${
    infos.map((t) => `  <tabelle datei="${xmlEscape(t.file)}">\n    <beschreibung>${xmlEscape(t.description)}</beschreibung>\n${t.columns.map((x, i) => `    <spalte nr="${i + 1}">${xmlEscape(x)}</spalte>`).join("\n")}\n  </tabelle>`).join("\n")}\n</export>\n`, "utf8"));
  await zip.add("LIESMICH.txt", Buffer.from(`Prüfexport aus Nexora One für ${tenant.name}\nZeitraum ${from} bis ${to}\n\nCSV: UTF-8, Semikolon, Dezimalkomma. beschreibung.xml nennt Tabellen und Spalten, dateien.csv das Verzeichnis der Dateien.\npruefsummen.csv enthält SHA-256 zu jeder anderen Datei dieses Archivs.\n${
    deviations ? `\nACHTUNG: ${deviations} Dateien weichen von der hinterlegten Prüfsumme ab oder fehlen, siehe dateien.csv.\n` : ""}\nEigener Aufbau. Kein amtliches Austauschformat und keine Zertifizierung nach GDPdU oder GoBD.\nTicketanhänge und Datenschutzunterlagen sind nicht enthalten.\n`, "utf8"));
  return { files: files.length, changes, tables: infos.length, deviations };
}

export const addChecksums = (zip: ZipFile) => zip.add("pruefsummen.csv", csv([["Datei", "SHA-256"], ...zip.entries.map((e) => [e.name, e.sha256])]));

export async function runExport(job: Job, context: JobContext) {
  const { db, stores } = context, system = systemPrincipal(job.tenant_id), id = job.payload.id as string, alive = lease(db, job);
  const x = (await db.asPrincipal(system, (c) => c.query("SELECT kind, status, date_from::text AS from, date_to::text AS to, request_id FROM doc_export WHERE id = $1", [id]))).rows[0];
  if (!x || x.status !== "queued") return;
  const zip = await ZipFile.create();
  let stored: Awaited<ReturnType<ZipFile["store"]>> | undefined;
  try {
    const summary = x.kind === "audit" ? await auditPackage(zip, job, context, x.from, x.to, job.payload.permissions as string[], alive) : await personExport(zip, job, context, x.request_id, alive);
    await addChecksums(zip);
    stored = await zip.store(stores, job.tenant_id);
    const name = x.kind === "audit" ? `Pruefexport_${x.from}_${x.to}.zip` : `Auskunft_${(summary as { number: string }).number}.zip`;
    const { storage, key, size, sha256 } = stored;
    await db.asPrincipal(system, (c) => c.query(
      `UPDATE doc_export SET status = 'ready', file_name = $2, size_bytes = $3, sha256 = $4, storage = $5, storage_key = $6, summary = $7, finished_at = now(), expires_at = now() + interval '${DAYS} days' WHERE id = $1 AND status = 'queued'`,
      [id, name, size, sha256, storage, key, JSON.stringify(summary)]));
  } catch (e) {
    if (stored) await stores.at(stored.storage).remove(stored.key).catch(() => {});
    if (job.attempts >= job.max_attempts || e instanceof AppError && e.status < 500)
      await db.asPrincipal(system, (c) => c.query("UPDATE doc_export SET status = 'failed', detail = $2, finished_at = now() WHERE id = $1 AND status = 'queued'", [id, e instanceof AppError ? e.code : "INTERNAL"]));
    throw e;
  } finally { await zip.dispose(); }
}
/** Abgelaufene Exporte: Datei entfernen, Nachweis behalten. */
export async function expireExports(c: Client, job: Job) {
  for (const x of (await c.query("SELECT id, storage, storage_key FROM doc_export WHERE status = 'ready' AND expires_at < now() FOR UPDATE")).rows) {
    await enqueue(c, job.tenant_id, "file.remove", `file.remove:${x.storage_key}`, null, { storage: x.storage, key: x.storage_key });
    await c.query("UPDATE doc_export SET status = 'expired', storage = NULL, storage_key = NULL WHERE id = $1", [x.id]);
  }
}

export const EXPORT = `SELECT e.id, e.kind, e.status, e.date_from::text AS "dateFrom", e.date_to::text AS "dateTo", e.request_id AS "requestId", e.file_name AS "fileName", e.size_bytes::float8 AS size, e.sha256, e.detail, e.summary, e.downloads, e.expires_at AS "expiresAt", e.created_by_name AS "createdByName", e.created_at AS "createdAt", e.finished_at AS "finishedAt" FROM doc_export e`;
export function exportRoutes(app: FastifyInstance, { db, stores }: { db: Database; stores: Stores }) {
  const config = { permission: "document.audit" }, tags = ["documents"];
  app.get("/api/v1/documents/exports", { config, schema: { tags, summary: "Prüfexporte, neueste zuerst" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => ({ value: (await c.query(`${EXPORT} WHERE e.kind = 'audit' ORDER BY e.created_at DESC LIMIT 100`)).rows })));
  app.post("/api/v1/documents/exports", {
    config: { ...config, rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: { tags, summary: "Prüfexport für einen Zeitraum anfordern; verlangt zusätzlich finance.read und invoice.internal. Abruf sieben Tage möglich", body: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: day, to: day } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { from, to } = req.body as { from: string; to: string };
    if (!p.permissions.has("finance.read") || !p.permissions.has("invoice.internal")) throw new AppError(403, "FORBIDDEN");
    if (to < from || Number(to.slice(0, 4)) - Number(from.slice(0, 4)) > 10) throw validationError([{ field: "to", code: "INVALID_VALUE" }]);
    return reply.code(202).send(await db.asPrincipal(p, async (c) => {
      const row = (await c.query("INSERT INTO doc_export (tenant_id, kind, date_from, date_to, created_by) VALUES ($1,'audit',$2,$3,$4) RETURNING id", [p.tenantId, from, to, p.userId])).rows[0];
      await enqueue(c, p.tenantId, "doc.export", `doc.export:${row.id}`, row.id, { id: row.id, permissions: [...p.permissions] }, 3);
      return row;
    }));
  });
  // Prüfexport und Auskunft haben verschiedene Rechte; geprüft wird die Art des Exports
  app.get("/api/v1/documents/exports/:id/content", { config: { permission: "document.read" }, schema: { tags, summary: "Fertigen Export abrufen; jeder Abruf wird protokolliert", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      const x = (await c.query("SELECT kind, status, expires_at < now() AS over, file_name, size_bytes, sha256, storage, storage_key FROM doc_export WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!x || !p.permissions.has(x.kind === "audit" ? "document.audit" : "privacy.manage")) throw new AppError(404, "NOT_FOUND");
      if (x.status !== "ready" || x.over) throw new AppError(409, "DOC_EXPORT_GONE");
      await c.query("UPDATE doc_export SET downloads = downloads + 1 WHERE id = $1", [idOf(req)]);
      await audit(c, p.tenantId, p.userId, "download", "doc_export", idOf(req), { sha256: { new: x.sha256 } });
      return x;
    });
    return sendFile(reply, { file_name: file.file_name, mime_type: "application/zip", scan_status: "clean" }, await openStored(stores, file), Number(file.size_bytes), false);
  });
}
