import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { CsvError, MATERIAL_TYPES, decodeCsv, parseCsv, toCsv, UNITS, unescapeFormula, type CsvDocument } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, errorBody, message, pickLang, type Lang } from "../../errors.ts";
import { mayUse, type Model, type Row } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { today } from "./pricing.ts";

const MAX_ROWS = 2000, MAX_BYTES = 2 * 1024 * 1024;
/** Spalten in Exportreihenfolge: deutsche Überschrift, API-Feld, weitere akzeptierte Überschriften. */
const COLUMNS: [header: string, field: string, ...aliases: string[]][] = [
  ["Artikelnummer", "Number", "Product number", "Number", "Nummer"], ["Bezeichnung", "Name", "Name"], ["Beschreibung", "Description", "Description"], ["Art", "Type", "Type", "Kind", "Artikelart", "Materialart"], ["Artikelgruppe", "Group", "Product group", "Gruppe", "Group"],
  ["Einheit", "Unit", "Unit"], ["Steuerklasse", "TaxClass", "Tax class"], ["Verkaufspreis", "SalesPrice", "Sales price"], ["Einkaufspreis", "PurchasePrice", "Purchase price"], ["Hersteller", "Manufacturer", "Manufacturer"],
  ["Herstellernummer", "ManufacturerNumber", "Manufacturer number", "MPN", "Herstellerteilenummer", "Hersteller-Teilenummer", "Manufacturer part number"], ["GTIN", "Gtin", "EAN"], ["PLU", "Plu"], ["Lagerartikel", "Stocked", "Stocked"], ["Verfolgung", "Tracking", "Tracking"], ["Aktiv", "Active", "Active"], ["Verkauf an der Kasse", "ForShop", "Kassenartikel", "Kasse", "For shop"], ["Für Dienstleistung", "ForService", "Dienstleistungsartikel", "For service"],
  ["Zeitbedarf (Minuten)", "PlannedMinutes", "Planned minutes"], ["Garantie (Monate)", "WarrantyMonths", "Warranty months"], ["Bestelltext", "PurchaseText", "Purchase text"],
  ["Lieferant", "Supplier", "Supplier"], ["Lieferantenartikelnummer", "SupplierNumber", "Supplier product number"], ["Lieferantenpreis", "SupplierPrice", "Supplier price"],
];
const FIELDS = new Map(COLUMNS.flatMap(([header, field, ...aliases]) => [header, ...aliases].map((h) => [h.toLowerCase(), field] as const)));
// Der erste Begriff je Wert ist der Exporttext
const WORDS: Record<string, Record<string, string[]>> = {
  Type: {
    service: ["Leistung", "Dienstleistung", "DIEN", "service"], flat: ["Pauschale", "Pauschalartikel", "flat"], trade: ["Handelsware", "Ware", "HAWA", "goods", "trade"], spare: ["Ersatzteil", "ERSA", "spare"], consumable: ["Verbrauchsmaterial", "VERB", "consumable"], accessory: ["Zubehör", "accessory"],
    license: ["Lizenz", "license"], bundle: ["Bundle", "Servicepaket"],
  },
  TaxClass: { standard: ["Regelsatz", "19", "19 %", "standard"], reduced: ["Ermäßigt", "7", "7 %", "reduced"], exempt: ["Steuerfrei", "0", "0 %", "exempt"] },
  Tracking: { none: ["Keine", "none"], serial: ["Seriennummer", "serial"], batch: ["Charge", "batch"] },
  Stocked: { true: ["ja", "j", "yes", "y", "true", "1", "x"], false: ["nein", "n", "no", "false", "0"] },
  Active: { true: ["ja", "j", "yes", "y", "true", "1", "x"], false: ["nein", "n", "no", "false", "0"] }, ForShop: { true: ["ja", "j", "yes", "y", "true", "1", "x"], false: ["nein", "n", "no", "false", "0"] }, ForService: { true: ["ja", "j", "yes", "y", "true", "1", "x"], false: ["nein", "n", "no", "false", "0"] },
};
const lookup = (field: string, value: string) => Object.entries(WORDS[field]!).find(([, words]) => words.some((w) => w.toLowerCase() === value.toLowerCase()))?.[0];

/** "1.234,50" und "1234.50" werden erkannt; ein einzelnes Trennzeichen mit genau drei Folgeziffern ist mehrdeutig und wird abgelehnt. */
export function parseAmount(value: string): string | null {
  const text = value.replace(/\s|€|EUR/gi, "");
  if (/^\d+$/.test(text)) return text;
  if (/^\d{1,3}(\.\d{3})+,\d{1,4}$/.test(text) || (/^\d+,\d{1,4}$/.test(text) && !/^[1-9]\d{0,2},\d{3}$/.test(text))) return text.replaceAll(".", "").replace(",", ".");
  if (/^\d{1,3}(,\d{3})+\.\d{1,4}$/.test(text) || (/^\d+\.\d{1,4}$/.test(text) && !/^[1-9]\d{0,2}\.\d{3}$/.test(text))) return text.replaceAll(",", "");
  return null;
}

/** Lieferant aus der Datei: neue Zuordnung oder geänderte Nummer und Preis; der erste Lieferant wird Hauptlieferant. */
async function saveOffer(c: Client, p: Principal, productId: string, supplierId: string, number: string | null, price: string | null): Promise<boolean> {
  return !!(await c.query(
    `INSERT INTO product_supplier AS s (tenant_id, product_id, supplier_id, supplier_number, price, preferred) VALUES ($1,$2,$3,coalesce($4, ''),coalesce($5::numeric, 0), NOT EXISTS (SELECT 1 FROM product_supplier x WHERE x.product_id = $2))
     ON CONFLICT (tenant_id, product_id, supplier_id) DO UPDATE SET supplier_number = coalesce($4, s.supplier_number), price = coalesce($5::numeric, s.price) WHERE (s.supplier_number, s.price) IS DISTINCT FROM (coalesce($4, s.supplier_number), coalesce($5::numeric, s.price))`,
    [p.tenantId, productId, supplierId, number, price])).rowCount;
}

interface ImportRow { line: number; status: "new" | "update" | "unchanged" | "error"; number: string; name: string; messages: { field: string; column: string; message: string }[] }
interface Report { dryRun: boolean; encoding: string; unknownColumns: string[]; total: number; created: number; updated: number; unchanged: number; errors: number; rows: ImportRow[] }
class Rollback extends Error { report: Report; constructor(report: Report) { super("rollback"); this.report = report; } }

export async function productImportPlugin(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  const service = new ODataService(model, db);
  app.addContentTypeParser("text/csv", { parseAs: "buffer", bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));

  function parse(bytes: Buffer) {
    const { text, encoding } = decodeCsv(bytes);
    let doc: CsvDocument;
    try { doc = parseCsv(text, { maxRows: MAX_ROWS, maxColumns: 100, maxCellLength: 5000 }); } catch (e) {
      if (!(e instanceof CsvError)) throw e;
      throw new AppError(422, e.code, { hint: `line ${e.line}` });
    }
    const fields = doc.header.map((h) => FIELDS.get(h.toLowerCase())), known = fields.filter(Boolean);
    if (!known.length) throw new AppError(422, "IMPORT_NO_COLUMNS");
    if (new Set(known).size !== known.length) throw new AppError(422, "IMPORT_COLUMN_TWICE");
    if (!doc.rows.length) throw new AppError(422, "CSV_EMPTY");
    return { doc, encoding, fields };
  }

  async function run(c: Client, p: Principal, lang: Lang, bytes: Buffer, fileName: string, dryRun: boolean): Promise<Report> {
    const { doc, encoding, fields } = parse(bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:product:${sha256}`]);
    if ((await c.query("SELECT 1 FROM product_import WHERE sha256 = $1", [sha256])).rowCount) throw new AppError(409, "IMPORT_ALREADY_DONE");
    const column = (field: string) => doc.header[fields.indexOf(field)] ?? COLUMNS.find((x) => x[1] === field)?.[0] ?? field;
    const problem = (field: string, code: string) => ({ field, column: column(field), message: message(code, lang) });
    const groups = new Map((await c.query("SELECT id, lower(name) AS name FROM product_group")).rows.map((g) => [g.name, g.id as string]));
    const set = model.Products!, report: Report = { dryRun, encoding, unknownColumns: doc.header.filter((h, i) => h && !fields[i]), total: doc.rows.length, created: 0, updated: 0, unchanged: 0, errors: 0, rows: [] };
    const seen = new Set<string>();

    for (const { line, cells } of doc.rows) {
      const values: Record<string, string> = {};
      fields.forEach((field, i) => { if (field) values[field] = unescapeFormula((cells[i] ?? "").trim()).trim(); });
      const messages: ImportRow["messages"] = [];
      if (cells.slice(doc.header.length).some((x) => x.trim())) messages.push({ field: "", column: "", message: message("IMPORT_EXTRA_CELLS", lang) });
      const body: Row = {};
      let before: { id: string; version: number } | undefined;
      if (values.Number) {
        before = (await c.query("SELECT id, version FROM product WHERE $1 IN (number, nullif(previous_number, '')) ORDER BY number = $1 DESC LIMIT 1", [values.Number])).rows[0];
        // Eine unbekannte Nummer ist ein Fehler: Nummern vergibt der Nummernkreis
        if (!before) messages.push(problem("Number", "NOT_FOUND"));
        else if (seen.has(values.Number)) messages.push(problem("Number", "DUPLICATE"));
        seen.add(values.Number);
      }
      await c.query("SAVEPOINT import_row");
      for (const [field, value] of Object.entries(values)) {
        // Leere Zellen ändern vorhandene Artikel nicht
        if (field === "Number" || !value) continue;
        if (field.startsWith("Supplier")) {
          if (!p.permissions.has("purchase.write")) messages.push(problem(field, "FORBIDDEN"));
          continue;
        }
        const property = set.properties[field];
        if (property && !mayUse(p, property)) { messages.push(problem(field, "FORBIDDEN")); continue; }
        if (field === "SalesPrice" || field === "PurchasePrice") {
          const amount = parseAmount(value);
          if (amount === null) messages.push(problem(field, "INVALID_VALUE")); else body[field] = amount;
        } else if (WORDS[field]) {
          const word = lookup(field, value);
          if (!word) messages.push(problem(field, "INVALID_VALUE"));
          else if (field === "Type") Object.assign(body, MATERIAL_TYPES.some((m) => m === word) ? { Kind: "goods", MaterialType: word } : { Kind: word, MaterialType: "trade" });
          else body[field] = ["true", "false"].includes(word) ? word === "true" : word;
        } else if (field === "PlannedMinutes" || field === "WarrantyMonths") {
          if (/^\d{1,5}$/.test(value)) body[field] = Number(value); else messages.push(problem(field, "INVALID_VALUE"));
        } else if (field === "Unit") {
          const unit = UNITS.find((u) => u.name.toLowerCase() === value.toLowerCase() || u.code === value.toUpperCase());
          if (!unit) messages.push(problem(field, "INVALID_VALUE")); else Object.assign(body, { Unit: unit.name, UnitCode: unit.code });
        } else if (field === "Group") {
          let groupId = groups.get(value.toLowerCase());
          if (!groupId && value.length <= 100) {
            groupId = (await c.query("INSERT INTO product_group (tenant_id, name) VALUES ($1, $2) RETURNING id", [p.tenantId, value])).rows[0].id as string;
            groups.set(value.toLowerCase(), groupId);
          }
          if (groupId) body.GroupID = groupId; else messages.push(problem(field, "TOO_LONG"));
        } else body[field] = value;
      }
      const offer = { supplier: "", price: null as string | null };
      if (messages.length === 0 && (values.Supplier || values.SupplierNumber || values.SupplierPrice)) {
        const found = values.Supplier ? (await c.query("SELECT id FROM business_partner WHERE is_supplier AND (supplier_number = $1 OR lower(name) = lower($1)) LIMIT 2", [values.Supplier])).rows : [];
        if (found.length === 1) offer.supplier = found[0].id; else messages.push(problem("Supplier", values.Supplier ? (found.length ? "SUPPLIER_AMBIGUOUS" : "NOT_FOUND") : "REQUIRED"));
        if (values.SupplierPrice && (offer.price = parseAmount(values.SupplierPrice)) === null) messages.push(problem("SupplierPrice", "INVALID_VALUE"));
      }
      let changed = false, number = values.Number ?? "", name = values.Name ?? "";
      if (!messages.length) {
        const res = await service.handle(before
          ? { method: "PATCH", url: `Products(${before.id})`, headers: { "if-match": `W/"${before.version}"` }, body } : { method: "POST", url: "Products", headers: {}, body }, p, lang, c);
        const data = JSON.parse(res.body!) as Row & { error?: { message: string; details?: { target: string; message: string }[] } };
        if (res.status < 300) { changed = !before || data["@odata.etag"] !== `W/"${before.version}"`; number = before ? number : ""; name = String(data.Name);
          if (offer.supplier && data.Kind === "bundle") messages.push(problem("Supplier", "INVALID_VALUE"));
          else if (offer.supplier) changed = await saveOffer(c, p, String(data.ID), offer.supplier, values.SupplierNumber?.slice(0, 100) || null, offer.price) || changed;
        }
        else if (data.error!.details?.length) messages.push(...data.error!.details.map((d) => ({ field: d.target, column: column(d.target), message: d.message })));
        else messages.push({ field: "", column: "", message: data.error!.message });
      }
      if (messages.length) {
        await c.query("ROLLBACK TO SAVEPOINT import_row");
        // Mit dem Sicherungspunkt verschwinden auch in dieser Zeile angelegte Gruppen
        for (const [key, id] of groups) if (!(await c.query("SELECT 1 FROM product_group WHERE id = $1", [id])).rowCount) groups.delete(key);
      }
      await c.query("RELEASE SAVEPOINT import_row");
      const status = messages.length ? "error" : !before ? "new" : changed ? "update" : "unchanged";
      report.rows.push({ line, status, number, name, messages });
      if (status === "error") report.errors++; else if (status === "new") report.created++; else if (status === "update") report.updated++; else report.unchanged++;
    }
    if (dryRun || report.errors) throw new Rollback(report);
    if (report.created + report.updated)
      await c.query("INSERT INTO product_import (tenant_id, file_name, sha256, total_rows, created_rows, updated_rows) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, fileName, sha256, report.total, report.created, report.updated]);
    return report;
  }

  app.post("/api/v1/imports/products", {
    bodyLimit: MAX_BYTES, config: { permission: "product.write" },
    schema: {
      tags: ["import"], summary: "Artikel aus CSV (text/csv) anlegen oder über die Artikelnummer aktualisieren; standardmäßig nur Probelauf",
      querystring: { type: "object", additionalProperties: false, properties: { dryRun: { type: "string", enum: ["true", "false"] }, fileName: { type: "string", maxLength: 200 } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!Buffer.isBuffer(req.body)) throw new AppError(415, "BAD_REQUEST", { hint: "text/csv" });
    const q = req.query as { dryRun?: string; fileName?: string }, lang = pickLang(req.headers["accept-language"]);
    try { return await db.asPrincipal(p, (c) => run(c, p, lang, req.body as Buffer, q.fileName || "import.csv", q.dryRun !== "false")); } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      if (e.report.dryRun) return e.report;
      return reply.code(422).send({ ...errorBody(new AppError(422, "IMPORT_HAS_ERRORS"), lang), report: { ...e.report, created: 0, updated: 0 } });
    }
  });

  app.get("/api/v1/exports/products", {
    config: { permission: "product.read" }, schema: { tags: ["import"], summary: "Artikel als CSV; Einkaufspreise nur mit sales.internal oder purchase.read" },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    const columns = COLUMNS.filter(([, field]) => field.startsWith("Supplier") ? p.permissions.has("purchase.read") : !model.Products!.properties[field] || mayUse(p, model.Products!.properties[field]!));
    const rows = await db.asPrincipal(p, async (c) => {
      const result = await c.query<Record<string, unknown>>(
        `SELECT p.number AS "Number", p.name AS "Name", p.description AS "Description", CASE p.kind WHEN 'goods' THEN p.material_type ELSE p.kind END AS "Type", g.name AS "Group", p.unit AS "Unit", p.tax_class AS "TaxClass", p.sales_price::text AS "SalesPrice", p.purchase_price::text AS "PurchasePrice",
                p.manufacturer AS "Manufacturer", p.manufacturer_number AS "ManufacturerNumber", p.gtin AS "Gtin", p.plu AS "Plu", p.stocked AS "Stocked", p.tracking AS "Tracking", p.active AS "Active", p.for_shop AS "ForShop", p.for_service AS "ForService", p.planned_minutes AS "PlannedMinutes", p.warranty_months AS "WarrantyMonths", p.purchase_text AS "PurchaseText",
                coalesce(nullif(b.supplier_number, ''), b.name) AS "Supplier", s.supplier_number AS "SupplierNumber", s.price::text AS "SupplierPrice"
         FROM product p LEFT JOIN product_group g ON g.id = p.group_id
         LEFT JOIN LATERAL (SELECT * FROM product_supplier x WHERE x.product_id = p.id AND NOT x.blocked ORDER BY x.preferred DESC, x.price LIMIT 1) s ON true LEFT JOIN business_partner b ON b.id = s.supplier_id ORDER BY p.number`);
      await audit(c, p.tenantId, p.userId, "export", "product", null, { rows: result.rowCount });
      return result.rows;
    });
    const cell = (field: string, value: unknown) => value === null || value === undefined ? "" : WORDS[field] ? WORDS[field][String(value)]![0]! : field.endsWith("Price") ? String(value).replace(".", ",") : String(value);
    const csv = toCsv([columns.map(([header]) => header), ...rows.map((r) => columns.map(([, field]) => cell(field, r[field])))]);
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="artikel-${today()}.csv"`).send(`\uFEFF${csv}`);
  });
}
