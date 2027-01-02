import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { CsvError, decodeCsv, normalizeVatId, parseCsv, toCsv, unescapeFormula, type CsvDocument } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../db.ts";
import { AppError, errorBody, message, pickLang, type Lang } from "../errors.ts";
import type { Model, Row } from "../odata/edm.ts";
import { ODataService } from "../odata/service.ts";
import { requirePrincipal } from "./auth.ts";

const MAX_ROWS = 2000;
const MAX_BYTES = 2 * 1024 * 1024;

/** Spalten in Exportreihenfolge: deutsche Überschrift, API-Feld, weitere akzeptierte Überschriften. */
const COLUMNS: [header: string, field: string, ...aliases: string[]][] = [
  ["Art", "Kind", "Kind", "Type"],
  ["Firmenname", "Name", "Company name", "Company", "Name"],
  ["Namenszusatz", "NameAddition", "Name addition"],
  ["Kurzname", "ShortName", "Short name", "Suchname"],
  ["Vorname", "FirstName", "First name"],
  ["Nachname", "LastName", "Last name"],
  ["Kunde", "IsCustomer", "Customer"],
  ["Lieferant", "IsSupplier", "Supplier"],
  ["Interessent", "IsProspect", "Prospect"],
  ["E-Mail", "Email", "Email"],
  ["Telefon", "Phone", "Phone"],
  ["Webseite", "Website", "Website"],
  ["USt-IdNr.", "VatID", "VAT ID"],
  ["Bisherige Nummer", "LegacyNumber", "Previous number", "Alte Nummer", "Kundennummer", "Kunden-Nr.", "KdNr", "Customer number"],
  ["Straße", "Street", "Strasse", "Street"],
  ["PLZ", "PostalCode", "Postal code", "ZIP"],
  ["Ort", "City", "City"],
  ["Land", "Country", "Country"],
  ["Bundesland", "FederalState", "Federal state", "State"],
];
const FIELDS = new Map(COLUMNS.flatMap(([header, field, ...aliases]) => [header, ...aliases].map((h) => [h.toLowerCase(), field] as const)));
const COUNTRIES: Record<string, string> = { deutschland: "DE", germany: "DE", "österreich": "AT", austria: "AT", schweiz: "CH", switzerland: "CH" };
const KINDS: Record<string, string> = { firma: "company", unternehmen: "company", company: "company", person: "person", privatperson: "person" };
const YES = ["ja", "j", "yes", "y", "true", "wahr", "1", "x"];
const NO = ["", "nein", "n", "no", "false", "falsch", "0"];

interface Match { id: string | null; number: string | null; name: string; line: number | null }
export interface ImportRow {
  line: number;
  status: "ok" | "error" | "duplicate" | "completed";
  name: string;
  messages: { field: string; column: string; message: string }[];
  match?: Match;
}
interface Report {
  dryRun: boolean;
  encoding: string;
  unknownColumns: string[];
  total: number;
  created: number;
  /** Vorhandene Geschäftspartner, deren leere Felder ergänzt wurden */
  completed: number;
  duplicates: number;
  errors: number;
  rows: ImportRow[];
}
/** Beendet die Transaktion ohne Änderungen und trägt den Bericht nach außen. */
class Rollback extends Error {
  report: Report;
  constructor(report: Report) { super("rollback"); this.report = report; }
}

const normalizeName = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Vergleichsschlüssel für Dubletten: USt-IdNr., E-Mail oder Name mit Postleitzahl. Die bisherige Nummer taugt nicht dazu: Kunden und Lieferanten zählen im Altsystem oft getrennt. */
function keys(vatId: string, email: string, name: string, postalCodes: string[]): string[] {
  const n = normalizeName(name);
  return [
    ...(vatId ? [`v:${normalizeVatId(vatId)}`] : []),
    ...(email ? [`e:${email.toLowerCase()}`] : []),
    ...(n ? postalCodes.filter(Boolean).map((p) => `n:${n}|${p.replace(/\s/g, "")}`) : []),
  ];
}

async function existingPartners(c: Client) {
  const { rows } = await c.query(
    `SELECT b.id, b.number, b.name, coalesce(b.vat_id, '') AS vat, b.email, array_remove(array_agg(s.postal_code), NULL) AS codes
     FROM business_partner b LEFT JOIN site s ON s.partner_id = b.id GROUP BY b.id ORDER BY b.number`);
  const index = new Map<string, Match>();
  for (const r of rows)
    for (const key of keys(r.vat, r.email, r.name, r.codes))
      if (!index.has(key)) index.set(key, { id: r.id, number: r.number, name: r.name, line: null });
  return index;
}

/** Ergänzt nur, was leer ist: Namenszusatz, Kontakt, USt-IdNr., Rolle „Lieferant“ und, wenn noch kein Standort besteht, die Anschrift. Liefert, ob sich etwas ändert. */
type Write = (method: string, url: string, body: Row, etag?: string) => Promise<void>;
async function complete(c: Client, id: string, body: Row, write: Write): Promise<boolean> {
  const b = (await c.query("SELECT version, name, name_addition, email, phone, website, vat_id, is_customer, is_supplier, EXISTS (SELECT 1 FROM site WHERE partner_id = b.id) AS placed FROM business_partner b WHERE id = $1", [id])).rows[0];
  const next: Row = {};
  for (const [field, have] of [["NameAddition", b.name_addition], ["Email", b.email], ["Phone", b.phone], ["Website", b.website], ["VatID", b.vat_id]] as const) if (!have && body[field]) next[field] = body[field];
  // Steht der Partner unter einem Kurznamen, kommt die Firma aus der Liste als Zusatz dazu; der vertraute Name bleibt
  if (!b.name_addition && !next.NameAddition && body.Name && normalizeName(String(body.Name)) !== normalizeName(b.name)) next.NameAddition = String(body.Name);
  if (body.IsSupplier && !b.is_supplier) next.IsSupplier = true;
  if (body.IsCustomer && !b.is_customer) next.IsCustomer = true;
  const site = (body.Sites as Row[] | undefined)?.[0], place = !b.placed && site;
  if (Object.keys(next).length) await write("PATCH", `BusinessPartners(${id})`, next, `W/"${b.version}"`);
  if (place) await write("POST", "Sites", { ...site, PartnerID: id });
  return !!place || Object.keys(next).length > 0;
}

/** Wandelt eine Zeile in den Rumpf für BusinessPartners um. */
function toPartner(values: Record<string, string>, lang: Lang) {
  const invalid: string[] = [];
  const v = (field: string) => values[field] ?? "";
  const flag = (field: string) => {
    const x = v(field).toLowerCase();
    if (!YES.includes(x) && !NO.includes(x)) invalid.push(field);
    return YES.includes(x);
  };
  const kind = v("Kind") ? (KINDS[v("Kind").toLowerCase()] ?? v("Kind")) : !v("Name") && v("LastName") ? "person" : "company";
  const country = COUNTRIES[v("Country").toLowerCase()] ?? (v("Country").toUpperCase() || "DE");
  const state = v("FederalState").toUpperCase();
  const body: Row = {
    Kind: kind, Name: v("Name"), NameAddition: v("NameAddition"), FirstName: v("FirstName"), LastName: v("LastName"),
    IsCustomer: flag("IsCustomer"), IsSupplier: flag("IsSupplier"), IsProspect: flag("IsProspect"),
    Email: v("Email"), Phone: v("Phone"), Website: v("Website"), VatID: v("VatID") || null, LegacyNumber: v("LegacyNumber"),
  };
  if (v("Street") || v("PostalCode") || v("City") || state || country !== "DE")
    body.Sites = [{
      Name: lang === "en" ? "Main site" : "Hauptstandort", Street: v("Street"), PostalCode: v("PostalCode"), City: v("City"), Country: country,
      FederalState: state ? (state.startsWith("DE-") ? state : `DE-${state}`) : null, IsPrimary: true, IsBilling: true, IsDelivery: true,
    }];
  const name = kind === "person" ? [v("FirstName"), v("LastName")].filter(Boolean).join(" ") : v("Name");
  return { body, invalid, name };
}

function parse(bytes: Buffer) {
  const { text, encoding } = decodeCsv(bytes);
  let doc: CsvDocument;
  try {
    doc = parseCsv(text, { maxRows: MAX_ROWS, maxColumns: 100, maxCellLength: 5000 });
  } catch (e) {
    if (!(e instanceof CsvError)) throw e;
    throw new AppError(422, e.code, { hint: `line ${e.line}` });
  }
  const fields = doc.header.map((h) => FIELDS.get(h.toLowerCase()));
  const known = fields.filter(Boolean);
  if (!known.length) throw new AppError(422, "IMPORT_NO_COLUMNS");
  if (new Set(known).size !== known.length) throw new AppError(422, "IMPORT_COLUMN_TWICE");
  if (!doc.rows.length) throw new AppError(422, "CSV_EMPTY");
  return { doc, encoding, fields, unknownColumns: doc.header.filter((h, i) => h && !fields[i]) };
}

export async function importPlugin(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);
  app.addContentTypeParser("text/csv", { parseAs: "buffer", bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));

  async function run(c: Client, p: Principal, lang: Lang, bytes: Buffer, fileName: string, dryRun: boolean, includeDuplicates: boolean, completing: boolean): Promise<Report> {
    const { doc, encoding, fields, unknownColumns } = parse(bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    // Gleichzeitige Läufe derselben Datei nacheinander
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:${sha256}`]);
    if ((await c.query("SELECT 1 FROM import_run WHERE sha256 = $1", [sha256])).rowCount) throw new AppError(409, "IMPORT_ALREADY_DONE");

    const index = await existingPartners(c);
    // Ergänzen sucht auch nach dem Namen allein; ein Name, den zwei Partner tragen, ist nicht eindeutig
    const byName = new Map<string, Match | null>();
    if (completing) for (const r of (await c.query("SELECT id, number, name FROM business_partner WHERE status <> 'archived'")).rows) { const n = normalizeName(r.name); byName.set(n, byName.has(n) ? null : { id: r.id, number: r.number, name: r.name, line: null }); }
    const report: Report = { dryRun, encoding, unknownColumns, total: doc.rows.length, created: 0, completed: 0, duplicates: 0, errors: 0, rows: [] };
    const created: { line: number; id: string }[] = [];
    const column = (field: string) => doc.header[fields.indexOf(field)] ?? COLUMNS.find((x) => x[1] === field)?.[0] ?? field;
    const problem = (field: string, code: string) => ({ field, column: column(field), message: message(code, lang) });

    for (const { line, cells } of doc.rows) {
      const values: Record<string, string> = {};
      fields.forEach((field, i) => { if (field) values[field] = unescapeFormula((cells[i] ?? "").trim()).trim(); });
      const { body, invalid, name } = toPartner(values, lang);
      const messages = invalid.map((f) => problem(f, "INVALID_VALUE"));
      if (cells.slice(doc.header.length).some((x) => x.trim())) messages.push({ field: "", column: "", message: message("IMPORT_EXTRA_CELLS", lang) });
      const site = (body.Sites as Row[] | undefined)?.[0];
      const rowKeys = keys(String(body.VatID ?? ""), String(body.Email), name, [String(site?.PostalCode ?? "")]);
      const named = completing ? [name, values.ShortName ?? ""].map((n) => byName.get(normalizeName(n))).find((m) => !!m) : undefined;
      const match = rowKeys.map((k) => index.get(k)).find(Boolean) ?? named;
      if (completing && match?.id && !messages.length) {
        await c.query("SAVEPOINT import_row");
        const changed = await complete(c, match.id, body, async (method, url, next, etag) => {
          const res = await service.handle({ method, url, headers: etag ? { "if-match": etag } : {}, body: next }, p, lang, c);
          if (res.status < 300) return;
          const error = (JSON.parse(res.body!) as { error: { message: string; details?: { target: string; message: string }[] } }).error;
          if (error.details?.length) messages.push(...error.details.map((d) => ({ field: d.target, column: column(d.target), message: d.message }))); else messages.push({ field: "", column: "", message: error.message });
        });
        if (messages.length) await c.query("ROLLBACK TO SAVEPOINT import_row");
        await c.query("RELEASE SAVEPOINT import_row");
        const status = messages.length ? "error" : changed ? "completed" : "duplicate";
        report.rows.push({ line, status, name, messages, match });
        if (status === "error") report.errors++; else if (status === "completed") report.completed++; else report.duplicates++;
        continue;
      }

      await c.query("SAVEPOINT import_row");
      let id: string | undefined, number: string | undefined;
      if (!messages.length) {
        // Derselbe Schreibweg wie beim Anlegen über OData: Validierung, Nummernkreise, Audit
        const res = await service.handle({ method: "POST", url: "BusinessPartners", headers: {}, body }, p, lang, c);
        const data = JSON.parse(res.body!) as { ID?: string; Number?: string; error?: { message: string; details?: { target: string; message: string }[] } };
        if (res.status === 201) ({ ID: id, Number: number } = data);
        else if (data.error!.details?.length) messages.push(...data.error!.details.map((d) => ({ field: d.target, column: column(d.target), message: d.message })));
        else messages.push({ field: "", column: "", message: data.error!.message });
      }
      const skip = !!match && !includeDuplicates;
      if (!id || skip) await c.query("ROLLBACK TO SAVEPOINT import_row");
      await c.query("RELEASE SAVEPOINT import_row");

      const status = match ? "duplicate" : messages.length ? "error" : "ok";
      report.rows.push({ line, status, name, messages, ...(match ? { match } : {}) });
      if (match) report.duplicates++;
      // Übersprungene Dubletten blockieren den Import nicht, auch wenn sie Fehler haben
      if (messages.length && !skip) report.errors++;
      if (id && !skip) {
        created.push({ line, id });
        for (const key of rowKeys) if (!index.has(key)) index.set(key, { id: dryRun ? null : id, number: dryRun ? null : number!, name, line });
      }
    }
    report.created = created.length;
    if (dryRun || report.errors) throw new Rollback(report);

    if (created.length) {
      const { rows } = await c.query(
        "INSERT INTO import_run (tenant_id, kind, file_name, sha256, total_rows, created_rows, skipped_rows) VALUES ($1,'partners',$2,$3,$4,$5,$6) RETURNING id",
        [p.tenantId, fileName, sha256, report.total, created.length, report.total - created.length]);
      await c.query(
        "INSERT INTO import_row (tenant_id, run_id, line, partner_id) SELECT $1, $2, * FROM unnest($3::int[], $4::uuid[])",
        [p.tenantId, rows[0].id, created.map((x) => x.line), created.map((x) => x.id)]);
    }
    return report;
  }

  app.post("/api/v1/imports/partners", {
    bodyLimit: MAX_BYTES,
    config: { permission: "partner.write" },
    schema: {
      tags: ["import"], summary: "Geschäftspartner aus CSV (text/csv) importieren; standardmäßig nur Probelauf",
      querystring: {
        type: "object", additionalProperties: false,
        properties: { dryRun: { type: "string", enum: ["true", "false"] }, complete: { type: "string", enum: ["true", "false"], description: "leere Felder und fehlende Anschrift vorhandener Geschäftspartner ergänzen; auch der Kurzname findet sie" }, includeDuplicates: { type: "string", enum: ["true", "false"] }, fileName: { type: "string", maxLength: 200 } },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!Buffer.isBuffer(req.body)) throw new AppError(415, "BAD_REQUEST", { hint: "text/csv" });
    const q = req.query as { dryRun?: string; includeDuplicates?: string; complete?: string; fileName?: string };
    const lang = pickLang(req.headers["accept-language"]);
    try {
      return await db.asPrincipal(p, (c) => run(c, p, lang, req.body as Buffer, q.fileName || "import.csv", q.dryRun !== "false", q.includeDuplicates === "true", q.complete === "true"));
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      if (e.report.dryRun) return e.report;
      return reply.code(422).send({ ...errorBody(new AppError(422, "IMPORT_HAS_ERRORS"), lang), report: { ...e.report, created: 0, completed: 0 } });
    }
  });

  app.get("/api/v1/exports/partners", {
    config: { permission: "partner.read" },
    schema: { tags: ["import"], summary: "Geschäftspartner mit Hauptstandort als CSV (ohne archivierte und interne Angaben)" },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    const rows = await db.asPrincipal(p, async (c) => {
      const result = await c.query<Record<string, unknown>>(
        `SELECT CASE b.kind WHEN 'person' THEN 'Person' ELSE 'Firma' END AS "Kind",
                CASE b.kind WHEN 'person' THEN '' ELSE b.name END AS "Name",
                b.name_addition AS "NameAddition", b.first_name AS "FirstName", b.last_name AS "LastName",
                b.is_customer AS "IsCustomer", b.is_supplier AS "IsSupplier", b.is_prospect AS "IsProspect",
                b.email AS "Email", b.phone AS "Phone", b.website AS "Website", b.vat_id AS "VatID", b.legacy_number AS "LegacyNumber",
                s.street AS "Street", s.postal_code AS "PostalCode", s.city AS "City", s.country::text AS "Country", s.federal_state AS "FederalState"
         FROM business_partner b LEFT JOIN site s ON s.partner_id = b.id AND s.is_primary
         WHERE b.status <> 'archived' ORDER BY lower(b.name) COLLATE "de-x-icu", b.id`);
      await audit(c, p.tenantId, p.userId, "export", "business_partner", null, { rows: result.rowCount });
      return result.rows;
    });
    const cell = (value: unknown) => (typeof value === "boolean" ? (value ? "ja" : "nein") : String(value ?? ""));
    const csv = toCsv([COLUMNS.map(([header]) => header), ...rows.map((r) => COLUMNS.map(([, field]) => cell(r[field])))]);
    const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="geschaeftspartner-${date}.csv"`)
      .send(`\uFEFF${csv}`);
  });
}
