import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { CI_STATUSES, CI_TYPES, CsvError, decodeCsv, isIsoDate, parseCsv, toCsv, unescapeFormula, type CsvDocument } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, errorBody, message, pickLang, type Lang } from "../../errors.ts";
import type { Model, Row } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { EXPIRING } from "./jobs.ts";

const MAX_ROWS = 2000, MAX_BYTES = 2 * 1024 * 1024;
/** Spalten in Exportreihenfolge: deutsche Überschrift, API-Feld, weitere akzeptierte Überschriften. */
const COLUMNS: [header: string, field: string, ...aliases: string[]][] = [
  ["Kunde", "Partner", "Customer", "Kundennummer", "Customer number"], ["Name", "Name", "Gerätename", "Device name"], ["Typ", "Type", "Type", "Art"], ["Status", "Status"], ["Hersteller", "Manufacturer", "Manufacturer"], ["Modell", "Model", "Model"],
  ["Seriennummer", "SerialNumber", "Serial number", "S/N"], ["Inventarnummer", "InventoryNumber", "Inventory number"], ["Kritikalität", "Criticality", "Criticality"], ["Standort", "Site", "Site"], ["Garantie bis", "WarrantyUntil", "Warranty until"], ["Läuft ab am", "ExpiresOn", "Expires on"],
];
const FIELDS = new Map(COLUMNS.flatMap(([header, field, ...aliases]) => [header, ...aliases].map((h) => [h.toLowerCase(), field] as const)));
const TYPES: Record<string, string> = {
  arbeitsplatz: "workstation", pc: "workstation", notebook: "workstation", laptop: "workstation", server: "server", "virtuelle maschine": "vm", "virtual machine": "vm", vm: "vm", netzwerk: "network", "netzwerkgerät": "network", "network device": "network", router: "network", switch: "network", firewall: "network",
  drucker: "printer", printer: "printer", "mobilgerät": "mobile", "mobile device": "mobile", smartphone: "mobile", tablet: "mobile", "cloud-dienst": "cloud_service", "cloud service": "cloud_service", domain: "domain", zertifikat: "certificate", certificate: "certificate", software: "software", dienst: "service", service: "service", sonstiges: "other", other: "other",
};
const STATUSES: Record<string, string> = { geplant: "planned", planned: "planned", aktiv: "active", "in betrieb": "active", active: "active", "in reparatur": "in_repair", "in repair": "in_repair", ausgemustert: "retired", "außer betrieb": "retired", retired: "retired", lager: "stock", reserve: "stock", "lager/reserve": "stock", stock: "stock", verloren: "lost", gestohlen: "lost", lost: "lost", stolen: "lost", entsorgt: "disposed", disposed: "disposed" };
const LEVELS: Record<string, number> = { "1": 1, hoch: 1, high: 1, "2": 2, mittel: 2, medium: 2, "3": 3, niedrig: 3, low: 3 };

/** Datum als JJJJ-MM-TT oder TT.MM.JJJJ */
function toDate(value: string): string | null {
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const iso = german ? `${german[3]}-${german[2]!.padStart(2, "0")}-${german[1]!.padStart(2, "0")}` : value;
  return isIsoDate(iso) ? iso : null;
}
interface Match { id: string | null; number: string | null; name: string; line: number | null }
interface ItemRow { line: number; status: "ok" | "error" | "duplicate"; name: string; messages: { field: string; column: string; message: string }[]; match?: Match }
interface Report { dryRun: boolean; encoding: string; unknownColumns: string[]; total: number; created: number; duplicates: number; errors: number; rows: ItemRow[] }
class Rollback extends Error {
  report: Report;
  constructor(report: Report) { super("rollback"); this.report = report; }
}
/** Dubletten: Seriennummer, Inventarnummer oder Name, jeweils beim selben Kunden. */
const keys = (partner: string, serial: string, inventory: string, name: string) => [["s", serial], ["i", inventory], ["n", name]].flatMap(([kind, value]) => { const v = value!.toLowerCase().replace(/\s+/g, ""); return v ? [`${partner}:${kind}:${v}`] : []; });

function parse(bytes: Buffer) {
  const { text, encoding } = decodeCsv(bytes);
  let doc: CsvDocument;
  try { doc = parseCsv(text, { maxRows: MAX_ROWS, maxColumns: 100, maxCellLength: 5000 }); }
  catch (e) { if (!(e instanceof CsvError)) throw e; throw new AppError(422, e.code, { hint: `line ${e.line}` }); }
  const fields = doc.header.map((h) => FIELDS.get(h.toLowerCase())), known = fields.filter(Boolean);
  if (!known.includes("Partner") || !known.includes("Name")) throw new AppError(422, "IMPORT_ITEM_COLUMNS");
  if (new Set(known).size !== known.length) throw new AppError(422, "IMPORT_COLUMN_TWICE");
  if (!doc.rows.length) throw new AppError(422, "CSV_EMPTY");
  return { doc, encoding, fields, unknownColumns: doc.header.filter((h, i) => h && !fields[i]) };
}

export function assetRoutes(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);

  app.get("/api/v1/itsm/expiring", {
    config: { permission: "ci.internal" }, schema: { tags: ["cmdb"], summary: "Ablaufende Zertifikate, Domains, Geräteverträge und Lizenzen", querystring: { type: "object", additionalProperties: false, properties: { days: { type: "string", pattern: "^\\d{1,3}$" } } } },
  }, async (req) => ({ value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${EXPIRING} SELECT * FROM expiring WHERE "daysLeft" <= $1 ORDER BY "daysLeft", lower(name) LIMIT 1000`, [Number((req.query as { days?: string }).days ?? 90)]))).rows }));

  async function run(c: Client, p: Principal, lang: Lang, bytes: Buffer, fileName: string, dryRun: boolean, includeDuplicates: boolean): Promise<Report> {
    const { doc, encoding, fields, unknownColumns } = parse(bytes);
    // Eigener Prüfwert: dieselben Bytes dürfen als Partner- und als Gerätedatei je einmal laufen
    const sha256 = createHash("sha256").update("items\n").update(bytes).digest("hex");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:${sha256}`]);
    if ((await c.query("SELECT 1 FROM import_run WHERE sha256 = $1", [sha256])).rowCount) throw new AppError(409, "IMPORT_ALREADY_DONE");
    const partners = (await c.query("SELECT id, number, coalesce(customer_number, '') AS customer, lower(name) AS name FROM business_partner WHERE status <> 'archived'")).rows;
    const sites = (await c.query("SELECT id, partner_id, lower(name) AS name FROM site")).rows;
    const index = new Map<string, Match>();
    for (const i of (await c.query("SELECT id, number, name, partner_id, serial_number, inventory_number FROM configuration_item WHERE present ORDER BY number")).rows)
      for (const key of keys(i.partner_id, i.serial_number, i.inventory_number, i.name)) if (!index.has(key)) index.set(key, { id: i.id, number: i.number, name: i.name, line: null });

    const report: Report = { dryRun, encoding, unknownColumns, total: doc.rows.length, created: 0, duplicates: 0, errors: 0, rows: [] };
    const created: { line: number; id: string; partner: string }[] = [];
    const column = (field: string) => doc.header[fields.indexOf(field === "PartnerID" ? "Partner" : field === "SiteID" ? "Site" : field)] ?? COLUMNS.find((x) => x[1] === field)?.[0] ?? field;
    for (const { line, cells } of doc.rows) {
      const v: Record<string, string> = {};
      fields.forEach((field, i) => { if (field) v[field] = unescapeFormula((cells[i] ?? "").trim()).trim(); });
      const messages: ItemRow["messages"] = [];
      const problem = (field: string, code: string) => { messages.push({ field, column: column(field), message: message(code, lang) }); };
      if (cells.slice(doc.header.length).some((x) => x.trim())) messages.push({ field: "", column: "", message: message("IMPORT_EXTRA_CELLS", lang) });
      // Nummer schlägt Name; ein mehrfach vergebener Name ist nicht eindeutig
      const wanted = (v.Partner ?? "").toLowerCase();
      const byNumber = partners.filter((x) => [x.number.toLowerCase(), x.customer.toLowerCase()].includes(wanted)), found = wanted ? (byNumber.length ? byNumber : partners.filter((x) => x.name === wanted)) : [];
      if (found.length !== 1) problem("Partner", !wanted ? "REQUIRED" : found.length ? "IMPORT_PARTNER_AMBIGUOUS" : "IMPORT_PARTNER_UNKNOWN");
      const partner: string = found.length === 1 ? found[0].id : "";
      const site = v.Site ? sites.find((s) => s.partner_id === partner && s.name === v.Site!.toLowerCase()) : null;
      if (v.Site && partner && !site) problem("Site", "INVALID_VALUE");
      const pick = <T>(field: string, map: Record<string, T>, allowed: readonly T[], standard: T): T => {
        const raw = v[field] ?? "", value = raw ? map[raw.toLowerCase()] ?? (allowed.includes(raw as T) ? raw as T : undefined) : standard;
        if (value === undefined) { problem(field, "INVALID_VALUE"); return standard; }
        return value;
      };
      const date = (field: string) => { const value = v[field] ? toDate(v[field]!) : null; if (v[field] && !value) problem(field, "INVALID_VALUE"); return value; };
      const body: Row = {
        PartnerID: partner, Name: v.Name ?? "", Type: pick<string>("Type", TYPES, CI_TYPES, "other"), Status: pick<string>("Status", STATUSES, CI_STATUSES, "active"), Criticality: pick("Criticality", LEVELS, [], 2),
        Manufacturer: v.Manufacturer ?? "", Model: v.Model ?? "", SerialNumber: v.SerialNumber ?? "", InventoryNumber: v.InventoryNumber ?? "", SiteID: site?.id ?? null, WarrantyUntil: date("WarrantyUntil"), ExpiresOn: date("ExpiresOn"),
      };
      const rowKeys = partner ? keys(partner, String(body.SerialNumber), String(body.InventoryNumber), String(body.Name)) : [];
      const match = rowKeys.map((k) => index.get(k)).find(Boolean);
      await c.query("SAVEPOINT import_row");
      let id: string | undefined, number: string | undefined;
      if (!messages.length) {
        const res = await service.handle({ method: "POST", url: "ConfigurationItems", headers: {}, body }, p, lang, c);
        const data = JSON.parse(res.body!) as { ID?: string; Number?: string; error?: { message: string; details?: { target: string; message: string }[] } };
        if (res.status === 201) ({ ID: id, Number: number } = data);
        else if (data.error!.details?.length) messages.push(...data.error!.details.map((d) => ({ field: d.target, column: column(d.target), message: d.message })));
        else messages.push({ field: "", column: "", message: data.error!.message });
      }
      const skip = !!match && !includeDuplicates;
      if (!id || skip) await c.query("ROLLBACK TO SAVEPOINT import_row");
      await c.query("RELEASE SAVEPOINT import_row");
      report.rows.push({ line, status: match ? "duplicate" : messages.length ? "error" : "ok", name: v.Name ?? "", messages, ...(match ? { match } : {}) });
      if (match) report.duplicates++;
      if (messages.length && !skip) report.errors++;
      if (id && !skip) {
        created.push({ line, id, partner });
        for (const key of rowKeys) if (!index.has(key)) index.set(key, { id: dryRun ? null : id, number: dryRun ? null : number!, name: String(body.Name), line });
      }
    }
    report.created = created.length;
    if (dryRun || report.errors) throw new Rollback(report);
    if (created.length) {
      const { rows } = await c.query("INSERT INTO import_run (tenant_id, kind, file_name, sha256, total_rows, created_rows, skipped_rows) VALUES ($1,'assets',$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, fileName, sha256, report.total, created.length, report.total - created.length]);
      await c.query("INSERT INTO import_row (tenant_id, run_id, line, partner_id, ci_id) SELECT $1, $2, * FROM unnest($3::int[], $4::uuid[], $5::uuid[])", [p.tenantId, rows[0].id, created.map((x) => x.line), created.map((x) => x.partner), created.map((x) => x.id)]);
    }
    return report;
  }

  // Eigener Bereich, weil der Parser für text/csv nur für seine Routen gilt
  void app.register(async (csv) => {
    csv.addContentTypeParser("text/csv", { parseAs: "buffer", bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));
    csv.post("/api/v1/imports/items", {
      bodyLimit: MAX_BYTES, config: { permission: "ci.write" },
      schema: {
        tags: ["import"], summary: "Geräte aus CSV (text/csv) importieren; standardmäßig nur Probelauf",
        querystring: { type: "object", additionalProperties: false, properties: { dryRun: { type: "string", enum: ["true", "false"] }, includeDuplicates: { type: "string", enum: ["true", "false"] }, fileName: { type: "string", maxLength: 200 } } },
      },
    }, async (req, reply) => {
      const p = requirePrincipal(req), lang = pickLang(req.headers["accept-language"]);
      if (!Buffer.isBuffer(req.body)) throw new AppError(415, "BAD_REQUEST", { hint: "text/csv" });
      const q = req.query as { dryRun?: string; includeDuplicates?: string; fileName?: string };
      try { return await db.asPrincipal(p, (c) => run(c, p, lang, req.body as Buffer, q.fileName || "import.csv", q.dryRun !== "false", q.includeDuplicates === "true")); }
      catch (e) {
        if (!(e instanceof Rollback)) throw e;
        if (e.report.dryRun) return e.report;
        return reply.code(422).send({ ...errorBody(new AppError(422, "IMPORT_HAS_ERRORS"), lang), report: { ...e.report, created: 0 } });
      }
    });
  });

  app.get("/api/v1/exports/items", { config: { permission: "ci.internal" }, schema: { tags: ["import"], summary: "Geräte als CSV im Format des Imports (ohne Notizen und Tresor-Verweise)" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const rows = await db.asPrincipal(p, async (c) => {
      const r = await c.query(
        `SELECT coalesce(b.customer_number, b.number) AS "Partner", i.name AS "Name", i.type AS "Type", i.status AS "Status", i.manufacturer AS "Manufacturer", i.model AS "Model", i.serial_number AS "SerialNumber", i.inventory_number AS "InventoryNumber",
                i.criticality::text AS "Criticality", s.name AS "Site", i.warranty_until::text AS "WarrantyUntil", i.expires_on::text AS "ExpiresOn"
         FROM configuration_item i LEFT JOIN business_partner b ON b.id = i.partner_id LEFT JOIN site s ON s.id = i.site_id ORDER BY i.number`);
      await audit(c, p.tenantId, p.userId, "export", "configuration_item", null, { rows: r.rowCount });
      return r.rows;
    });
    const csv = toCsv([COLUMNS.map(([header]) => header), ...rows.map((r) => COLUMNS.map(([, field]) => String(r[field] ?? "")))]);
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", 'attachment; filename="geraete.csv"').send(`\uFEFF${csv}`);
  });
}
