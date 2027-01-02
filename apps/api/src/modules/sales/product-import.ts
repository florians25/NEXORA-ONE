import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { CsvError, MATERIAL_TYPES, decodeCsv, parseCsv, toCsv, UNITS, unescapeFormula, type CsvDocument } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, errorBody, message, pickLang, type Lang } from "../../errors.ts";
import { mayUse, type Model, type Row } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { refillNumbers, reserveNumbers } from "../fields.ts";
import { postStock } from "../supply/stock.ts";
import { today } from "./pricing.ts";

const MAX_ROWS = 10_000, MAX_BYTES = 8 * 1024 * 1024;
/** Spalten in Exportreihenfolge: deutsche Überschrift, API-Feld, weitere akzeptierte Überschriften. */
const COLUMNS: [header: string, field: string, ...aliases: string[]][] = [
  ["Artikelnummer", "Number", "Product number", "Number", "Nummer"], ["Bezeichnung", "Name", "Name", "Artikelbezeichnung", "Produktname"], ["Beschreibung", "Description", "Description"], ["Art", "Type", "Type", "Kind", "Artikelart", "Materialart"], ["Artikelgruppe", "Group", "Product group", "Gruppe", "Group", "Warengruppe"], ["Untergruppe", "Subgroup", "Subgroup", "Warenuntergruppe"],
  ["Einheit", "Unit", "Unit"], ["Steuerklasse", "TaxClass", "Tax class"], ["Verkaufspreis", "SalesPrice", "Sales price", "VK netto", "Verkaufspreis netto"], ["Einkaufspreis", "PurchasePrice", "Purchase price", "EK netto", "Einkaufspreis netto", "EK netto wirksam"], ["Hersteller", "Manufacturer", "Manufacturer", "Hersteller / Marke", "Marke"],
  ["Herstellernummer", "ManufacturerNumber", "Manufacturer number", "MPN", "Herstellerteilenummer", "Hersteller-Teilenummer", "Manufacturer part number"], ["GTIN", "Gtin", "EAN", "EAN / GTIN", "GTIN / EAN", "Barcode"], ["PLU", "Plu"], ["Lagerartikel", "Stocked", "Stocked"], ["Verfolgung", "Tracking", "Tracking"], ["Aktiv", "Active", "Active"], ["Verkauf an der Kasse", "ForShop", "Kassenartikel", "Kasse", "For shop"], ["Für Dienstleistung", "ForService", "Dienstleistungsartikel", "For service"],
  ["Vertrieb", "Usage", "Verwendung", "Usage"], ["Interne Notiz", "InternalNote", "Internal note", "Hinweis"],
  ["Zeitbedarf (Minuten)", "PlannedMinutes", "Planned minutes"], ["Garantie (Monate)", "WarrantyMonths", "Warranty months"], ["Bestelltext", "PurchaseText", "Purchase text"],
  ["Lieferant", "Supplier", "Supplier", "Onlineshop"], ["Lieferantenartikelnummer", "SupplierNumber", "Supplier product number", "Shop-Art.-Nr.", "Lieferanten-Art.-Nr."], ["Lieferantenpreis", "SupplierPrice", "Supplier price"], ["Lieferantenadresse", "SupplierWebsite", "Supplier website", "Shop-URL"],
  ["Anfangsbestand", "Opening", "Opening stock", "Anfangsbestand (VE)"],
];
/** nur beim Einlesen: im Export stehen dieselben Angaben in eigenen Spalten */
const IMPORT_ONLY = ["Usage", "Opening"];
/** Überschriften gelten ohne Zusatz in Klammern und ohne Satzzeichen: „VK netto (Plan)“ ist „VK netto“ */
const plainHeader = (h: string) => h.toLowerCase().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9äöüß]/g, "");
const FIELDS = new Map(COLUMNS.flatMap(([header, field, ...aliases]) => [header, ...aliases].map((h) => [plainHeader(h), field] as const)));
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

/** Übliche Schreibweisen in Preislisten; ein Vertrag wird je Stück verkauft */
const UNIT_WORDS: Record<string, string[]> = { C62: ["stk", "stk.", "st", "stck", "pcs", "piece", "vertrag"], XPK: ["ve", "pack", "pck", "pkg", "paket", "pack."], XRO: ["rl", "roll"], HUR: ["std", "std.", "h"], MTR: ["m", "lfm"], KMT: ["km"], KGM: ["kg"] };
const unitOf = (value: string) => { const v = value.toLowerCase(); return UNITS.find((u) => u.name.toLowerCase() === v || u.code.toLowerCase() === v || UNIT_WORDS[u.code]?.includes(v)); };
const bareNumber = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, ""), bareGtin = (value: string) => value.replace(/^0+/, "");

/** "1.234,50" und "1234.50" werden erkannt; ein einzelnes Trennzeichen mit genau drei Folgeziffern ist mehrdeutig und wird abgelehnt. */
export function parseAmount(value: string): string | null {
  const text = value.replace(/\s|€|EUR/gi, "");
  if (/^\d+$/.test(text)) return text;
  if (/^\d{1,3}(\.\d{3})+,\d{1,4}$/.test(text) || (/^\d+,\d{1,4}$/.test(text) && !/^[1-9]\d{0,2},\d{3}$/.test(text))) return text.replaceAll(".", "").replace(",", ".");
  if (/^\d{1,3}(,\d{3})+\.\d{1,4}$/.test(text) || (/^\d+\.\d{1,4}$/.test(text) && !/^[1-9]\d{0,2}\.\d{3}$/.test(text))) return text.replaceAll(",", "");
  return null;
}

/** Lieferant aus der Datei: neue Zuordnung oder geänderte Nummer, Adresse und Preis; der erste Lieferant wird Hauptlieferant. */
async function saveOffer(c: Client, p: Principal, productId: string, supplierId: string, number: string | null, price: string | null, website: string | null): Promise<boolean> {
  return !!(await c.query(
    `INSERT INTO product_supplier AS s (tenant_id, product_id, supplier_id, supplier_number, price, website, preferred) VALUES ($1,$2,$3,coalesce($4, ''),coalesce($5::numeric, 0),coalesce($6, ''), NOT EXISTS (SELECT 1 FROM product_supplier x WHERE x.product_id = $2))
     ON CONFLICT (tenant_id, product_id, supplier_id) DO UPDATE SET supplier_number = coalesce($4, s.supplier_number), price = coalesce($5::numeric, s.price), website = coalesce($6, s.website)
     WHERE (s.supplier_number, s.price, s.website) IS DISTINCT FROM (coalesce($4, s.supplier_number), coalesce($5::numeric, s.price), coalesce($6, s.website))`,
    [p.tenantId, productId, supplierId, number, price, website])).rowCount;
}

type Note = { field: string; column: string; message: string };
interface ImportRow { line: number; /** merged: derselbe Artikel steht schon weiter oben, nur der Lieferant kommt dazu */ status: "new" | "update" | "unchanged" | "merged" | "error"; number: string; name: string; messages: Note[]; notes: Note[] }
interface Report {
  dryRun: boolean; encoding: string; unknownColumns: string[]; total: number; created: number; updated: number; unchanged: number; merged: number; errors: number;
  /** neu angelegte Warengruppen und Lieferanten, gebuchte Anfangsbestände */
  groups: string[]; suppliers: string[]; openings: number; /** Dieselbe Datei wurde schon importiert: nur Bestände nachholen */ repeat: boolean; /** Die Datei nennt Lieferanten, die es noch nicht gibt */ unknownSuppliers: string[]; hasOpening: boolean; rows: ImportRow[];
}
export interface ImportOptions { dryRun: boolean; /** fehlerhafte Zeilen auslassen statt alles abzulehnen */ skipErrors: boolean; createSuppliers: boolean; /** Anfangsbestände auf diesen Lagerort buchen, nur für Artikel ohne jede Lagerbewegung */ locationId?: string }
interface Known { id: string; version: number; number: string; name: string; gtin: string; maker: string; key: string }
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
    const fields = doc.header.map((h) => FIELDS.get(plainHeader(h))), known = fields.filter(Boolean);
    if (!known.length) throw new AppError(422, "IMPORT_NO_COLUMNS");
    if (new Set(known).size !== known.length) throw new AppError(422, "IMPORT_COLUMN_TWICE");
    if (!doc.rows.length) throw new AppError(422, "CSV_EMPTY");
    return { doc, encoding, fields };
  }

  /** Artikel, die es schon gibt: Nummer, dann GTIN, Hersteller mit Herstellernummer, Lieferantennummer und zuletzt die Bezeichnung */
  async function catalogue(c: Client) {
    const number = new Map<string, Known>(), gtin = new Map<string, Known>(), maker = new Map<string, Known | null>(), supplier = new Map<string, Known | null>(), name = new Map<string, Known | null>(), fresh = new Set<string>();
    const once = (map: Map<string, Known | null>, key: string, x: Known) => map.set(key, map.has(key) && map.get(key)?.id !== x.id ? null : x);
    const add = (x: Known, previous = "") => {
      if (previous) number.set(previous, number.get(previous) ?? x);
      if (x.number) number.set(x.number, x);
      if (x.gtin) gtin.set(x.gtin, x);
      if (x.maker && x.key) once(maker, `${x.maker}|${x.key}`, x);
    };
    const byId = new Map<string, Known>();
    for (const r of (await c.query("SELECT id, version, number, previous_number, name, coalesce(gtin, '') AS gtin, lower(manufacturer) AS maker, manufacturer_key AS key FROM product")).rows) {
      const x: Known = { id: r.id, version: r.version, number: r.number, name: r.name, gtin: bareGtin(r.gtin), maker: r.maker, key: r.key };
      byId.set(x.id, x); add(x, r.previous_number); once(name, x.name.toLowerCase(), x);
    }
    for (const r of (await c.query("SELECT product_id, supplier_id, lower(supplier_number) AS number FROM product_supplier WHERE supplier_number <> ''")).rows) once(supplier, `${r.supplier_id}|${r.number}`, byId.get(r.product_id)!);
    return {
      number, gtin, fresh, add, offer: (supplierId: string, no: string, x: Known) => once(supplier, `${supplierId}|${no.toLowerCase()}`, x),
      find(v: { gtin: string; maker: string; key: string; supplierId: string; supplierNumber: string; name: string }) {
        const same = (x: Known | null | undefined) => x && !(x.gtin && v.gtin && x.gtin !== v.gtin) && !(x.key && v.key && x.key !== v.key) ? x : undefined;
        return same(v.gtin ? gtin.get(v.gtin) : undefined) ?? same(v.maker && v.key ? maker.get(`${v.maker}|${v.key}`) : undefined) ?? same(v.supplierId && v.supplierNumber ? supplier.get(`${v.supplierId}|${v.supplierNumber.toLowerCase()}`) : undefined)
          ?? (!v.gtin && !v.key ? same(name.get(v.name.toLowerCase())) : undefined);
      },
    };
  }

  async function run(c: Client, p: Principal, lang: Lang, bytes: Buffer, fileName: string, o: ImportOptions): Promise<Report> {
    const { doc, encoding, fields } = parse(bytes), { dryRun } = o;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:product:${sha256}`]);
    // Dieselbe Datei ein zweites Mal holt nur vergessene Bestände nach; Preise und Texte, die inzwischen gepflegt wurden, bleiben
    const again = !!(await c.query("SELECT 1 FROM product_import WHERE sha256 = $1", [sha256])).rowCount;
    if (again && !o.locationId) throw new AppError(409, "IMPORT_ALREADY_DONE");
    if (o.locationId) {
      if (!p.permissions.has("stock.write")) throw new AppError(403, "FORBIDDEN");
      if (!(await c.query("SELECT 1 FROM stock_location WHERE id = $1 AND active", [o.locationId])).rowCount) throw new AppError(422, "REFERENCE_INVALID", { hint: "locationId" });
    }
    const column = (field: string) => doc.header[fields.indexOf(field)] ?? COLUMNS.find((x) => x[1] === field)?.[0] ?? field;
    const problem = (field: string, code: string): Note => ({ field, column: column(field), message: message(code, lang) });
    const known = await catalogue(c), groups = new Map<string, string>(), suppliers = new Map<string, string | null>();
    for (const g of (await c.query("SELECT id, parent_id, lower(name) AS name FROM product_group ORDER BY parent_id NULLS FIRST, name")).rows) {
      groups.set(`${g.parent_id ?? ""}|${g.name}`, g.id);
      // Ohne Warengruppe davor meint ein Name auch eine Untergruppe
      if (g.parent_id && !groups.has(`|${g.name}`)) groups.set(`|${g.name}`, g.id);
    }
    for (const b of (await c.query("SELECT id, lower(name) AS name, lower(coalesce(supplier_number, '')) AS number FROM business_partner WHERE is_supplier AND status <> 'archived'")).rows) {
      suppliers.set(b.name, suppliers.has(b.name) && suppliers.get(b.name) !== b.id ? null : b.id);
      if (b.number) suppliers.set(b.number, b.id);
    }
    const set = model.Products!, report: Report = {
      dryRun, encoding, unknownColumns: doc.header.filter((h, i) => h && !fields[i]), total: doc.rows.length, created: 0, updated: 0, unchanged: 0, merged: 0, errors: 0, groups: [], suppliers: [], openings: 0, repeat: again, unknownSuppliers: [], hasOpening: fields.includes("Opening"), rows: [],
    };
    const seen = new Set<string>();
    // Eine Preisliste ohne Spalte „Art“, aber mit Hersteller- oder Lieferantennummern, enthält Handelsware
    const goodsList = !fields.includes("Type") && fields.some((f) => f === "Gtin" || f === "ManufacturerNumber" || f === "SupplierNumber");

    for (const { line, cells } of doc.rows) {
      const values: Record<string, string> = {};
      fields.forEach((field, i) => { if (field) values[field] = unescapeFormula((cells[i] ?? "").trim()).trim(); });
      const messages: Note[] = [], notes: Note[] = [], body: Row = {}, made: { map: Map<string, unknown>; key: string; list: string[] }[] = [];
      if (cells.slice(doc.header.length).some((x) => x.trim())) messages.push({ field: "", column: "", message: message("IMPORT_EXTRA_CELLS", lang) });
      let before: Known | undefined;
      if (values.Number) {
        before = known.number.get(values.Number);
        // Eine unbekannte Nummer ist ein Fehler: Nummern vergibt der Nummernkreis
        if (!before) messages.push(problem("Number", "NOT_FOUND"));
        else if (seen.has(values.Number)) messages.push(problem("Number", "DUPLICATE"));
        seen.add(values.Number);
      }
      await refillNumbers(c);
      await c.query("SAVEPOINT import_row");
      // Zeichen wie „+“ oder „-“ sind kein Hersteller
      if (values.Manufacturer && !/[\p{L}\d]/u.test(values.Manufacturer)) values.Manufacturer = "";
      if (values.InternalNote && values.ManufacturerNumber && /^Hersteller-(Art\.-)?Nr\.:/i.test(values.InternalNote) && values.InternalNote.endsWith(values.ManufacturerNumber)) values.InternalNote = "";
      if (values.Usage) {
        const shop = /kasse|laden|shop|beide|both/i.test(values.Usage), service = /dienst|service|beide|both/i.test(values.Usage);
        if (!shop && !service) messages.push(problem("Usage", "INVALID_VALUE")); else Object.assign(body, { ForShop: shop, ForService: service });
      }
      const createGroup = async (name: string, parentId: string | null): Promise<string | undefined> => {
        const key = `${parentId ?? ""}|${name.toLowerCase()}`, found = groups.get(key);
        if (found) return found;
        if (name.length > 100) { messages.push(problem(parentId ? "Subgroup" : "Group", "TOO_LONG")); return undefined; }
        const id = (await c.query("INSERT INTO product_group (tenant_id, name, parent_id) VALUES ($1, $2, $3) RETURNING id", [p.tenantId, name, parentId])).rows[0].id as string;
        groups.set(key, id); made.push({ map: groups, key, list: report.groups }); report.groups.push(parentId ? `${values.Group} / ${name}` : name);
        return id;
      };
      for (const [field, value] of Object.entries(values)) {
        // Leere Zellen ändern vorhandene Artikel nicht
        if (["Number", "Usage", "Group", "Subgroup"].includes(field) || !value) continue;
        if (field.startsWith("Supplier")) {
          if (!p.permissions.has("purchase.write")) messages.push(problem(field, "FORBIDDEN"));
          continue;
        }
        if (field === "Opening") {
          if (!/^\d{1,7}([.,]\d{1,3})?$/.test(value)) messages.push(problem(field, "INVALID_VALUE"));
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
          const unit = unitOf(value);
          if (!unit) messages.push(problem(field, "INVALID_VALUE")); else Object.assign(body, { Unit: unit.name, UnitCode: unit.code });
        } else body[field] = value;
      }
      if (values.Group || values.Subgroup) {
        const top = values.Group ? await createGroup(values.Group, null) : null, group = values.Subgroup && top !== undefined ? await createGroup(values.Subgroup, top) : top;
        if (group) body.GroupID = group;
      }
      const offer = { supplier: "", price: null as string | null };
      if (!messages.length && (values.Supplier || values.SupplierNumber || values.SupplierPrice)) {
        const key = (values.Supplier ?? "").toLowerCase(), found = suppliers.get(key);
        if (found) offer.supplier = found;
        else if (!key || found === null) messages.push(problem("Supplier", key ? "SUPPLIER_AMBIGUOUS" : "REQUIRED"));
        else if (!o.createSuppliers) { messages.push(problem("Supplier", "NOT_FOUND")); if (!report.unknownSuppliers.includes(values.Supplier!)) report.unknownSuppliers.push(values.Supplier!); } else {
          const res = await service.handle({ method: "POST", url: "BusinessPartners", headers: {}, body: { Name: values.Supplier, IsSupplier: true, IsCustomer: false } }, p, lang, c), partner = JSON.parse(res.body!) as Row & { error?: { message: string } };
          if (res.status >= 300) messages.push({ ...problem("Supplier", "INVALID_VALUE"), message: partner.error!.message });
          else { offer.supplier = String(partner.ID); suppliers.set(key, offer.supplier); made.push({ map: suppliers, key, list: report.suppliers }); report.suppliers.push(values.Supplier!); }
        }
        // Ohne eigenen Lieferantenpreis gilt der Einkaufspreis der Zeile
        if (values.SupplierPrice && (offer.price = parseAmount(values.SupplierPrice)) === null) messages.push(problem("SupplierPrice", "INVALID_VALUE"));
        offer.price ??= body.PurchasePrice as string | undefined ?? null;
      }
      const gtin = bareGtin(values.Gtin ?? ""), own = { gtin, maker: (values.Manufacturer ?? "").toLowerCase(), key: bareNumber(values.ManufacturerNumber ?? ""), supplierId: offer.supplier, supplierNumber: values.SupplierNumber ?? "", name: values.Name ?? "" };
      if (!values.Number && !messages.length) {
        before = known.find(own);
        const holder = gtin ? known.gtin.get(gtin) : undefined;
        if (holder && holder.id !== before?.id) { notes.push({ field: "Gtin", column: column("Gtin"), message: message("IMPORT_GTIN_DROPPED", lang) }); delete body.Gtin; own.gtin = ""; }
      }
      if (before && body.Gtin && before.gtin === gtin) delete body.Gtin;
      const merged = !!before && !values.Number && known.fresh.has(before.id);
      let changed = false, name = values.Name || before?.name || "", number = before?.number ?? values.Number ?? "";
      const website = values.SupplierWebsite?.slice(0, 500) || null, supplierNumber = values.SupplierNumber?.slice(0, 100) || null;
      if (!messages.length && merged) {
        if (dryRun) number = "";
        notes.push({ field: "", column: "", message: message("IMPORT_MERGED", lang) });
        if (offer.supplier) await saveOffer(c, p, before!.id, offer.supplier, supplierNumber, offer.price, website);
      } else if (!messages.length) {
        if (!before && goodsList) { Object.assign(body, { Kind: "goods", MaterialType: "trade" }); body.Stocked ??= !/^vertrag$/i.test(values.Unit ?? ""); }
        // Die Version steigt mit jedem Speichern; geändert ist ein Artikel nur, wenn sein Inhalt anders ist
        const unitCost = body.PurchasePrice;
        const content = async () => (await c.query("SELECT md5((to_jsonb(p) - 'version' - 'updated_at')::text) AS hash FROM product p WHERE id = $1", [before!.id])).rows[0]?.hash as string | undefined, old = before && await content();
        const res = again && before ? { status: 200, body: JSON.stringify((await c.query('SELECT number AS "Number", name AS "Name", kind AS "Kind", stocked AS "Stocked", tracking AS "Tracking" FROM product WHERE id = $1', [before.id])).rows[0]) } : await service.handle(before
          ? { method: "PATCH", url: `Products(${before.id})`, headers: { "if-match": `W/"${before.version}"` }, body } : { method: "POST", url: "Products", headers: {}, body }, p, lang, c);
        const data = JSON.parse(res.body!) as Row & { error?: { message: string; details?: { target: string; message: string }[] } };
        if (res.status < 300) {
          changed = !before || old !== await content(); name = String(data.Name);
          // Der Probelauf vergibt keine Nummern, sie wären beim Import andere
          number = before || !dryRun ? String(data.Number) : "";
          const item: Known = before ?? { id: String(data.ID), version: 1, number: String(data.Number), name, gtin: own.gtin, maker: own.maker, key: own.key };
          if (offer.supplier && data.Kind === "bundle") messages.push(problem("Supplier", "INVALID_VALUE"));
          else if (offer.supplier && !(again && before)) changed = await saveOffer(c, p, item.id, offer.supplier, supplierNumber, offer.price, website) || changed;
          const quantity = (values.Opening ?? "").replace(",", ".");
          // Auch bei vorhandenen Artikeln, solange noch nie etwas gebucht wurde: So lässt sich der Bestand mit derselben Liste nachholen
          if (!messages.length && o.locationId && data.Stocked === true && /[1-9]/.test(quantity) && (!before || !(await c.query("SELECT 1 FROM stock_movement WHERE product_id = $1 LIMIT 1", [item.id])).rowCount)) {
            if (data.Tracking !== "none") notes.push(problem("Opening", "IMPORT_OPENING_TRACKED"));
            else {
              await postStock(c, p, { operationId: "", kind: "opening", productId: item.id, quantity, toLocationId: o.locationId, reason: `Übernahme aus ${fileName}`.slice(0, 200), ...(unitCost && p.permissions.has("purchase.read") ? { unitCost: String(unitCost) } : {}) });
              report.openings++; changed = true;
            }
          }
          if (!messages.length) { known.fresh.add(item.id); if (!before) { known.add(item); if (offer.supplier && supplierNumber) known.offer(offer.supplier, supplierNumber, item); } }
        } else if (data.error!.details?.length) messages.push(...data.error!.details.map((d) => ({ field: d.target, column: column(d.target), message: d.message })));
        else messages.push({ field: "", column: "", message: data.error!.message });
      }
      if (messages.length) {
        await c.query("ROLLBACK TO SAVEPOINT import_row");
        // Mit dem Sicherungspunkt verschwinden auch in dieser Zeile angelegte Gruppen und Lieferanten
        for (const m of made) { m.map.delete(m.key); m.list.pop(); }
      }
      await c.query("RELEASE SAVEPOINT import_row");
      const status = messages.length ? "error" : merged ? "merged" : !before ? "new" : changed ? "update" : "unchanged";
      report.rows.push({ line, status, number, name, messages, notes });
      if (status === "error") report.errors++; else if (status === "new") report.created++; else if (status === "update") report.updated++; else if (status === "merged") report.merged++; else report.unchanged++;
    }
    if (dryRun || (report.errors && !o.skipErrors) || report.errors === report.total) throw new Rollback(report);
    if (report.created + report.updated)
      await c.query("INSERT INTO product_import (tenant_id, file_name, sha256, total_rows, created_rows, updated_rows) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", [p.tenantId, fileName, sha256, report.total, report.created, report.updated]);
    return report;
  }

  app.post("/api/v1/imports/products", {
    bodyLimit: MAX_BYTES, config: { permission: "product.write" },
    schema: {
      tags: ["import"], summary: "Artikel aus CSV (text/csv) anlegen oder aktualisieren; standardmäßig nur Probelauf",
      description: "Ohne Artikelnummer erkennt der Import vorhandene Artikel an GTIN, Hersteller mit Herstellernummer, Lieferantennummer oder Bezeichnung; neue erhalten die nächste freie Nummer. Warengruppen und Untergruppen entstehen von selbst.",
      querystring: { type: "object", additionalProperties: false, properties: { dryRun: { type: "string", enum: ["true", "false"] }, fileName: { type: "string", maxLength: 200 },
        skipErrors: { type: "string", enum: ["true", "false"], description: "fehlerhafte Zeilen auslassen; sonst lehnt ein Fehler die ganze Datei ab" }, createSuppliers: { type: "string", enum: ["true", "false"], description: "unbekannte Lieferanten anlegen" },
        locationId: { type: "string", format: "uuid", description: "Anfangsbestände auf diesen Lagerort buchen; nur für Artikel ohne jede Lagerbewegung" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (!Buffer.isBuffer(req.body)) throw new AppError(415, "BAD_REQUEST", { hint: "text/csv" });
    const q = req.query as { dryRun?: string; fileName?: string; skipErrors?: string; createSuppliers?: string; locationId?: string }, lang = pickLang(req.headers["accept-language"]);
    try { return await db.asPrincipal(p, (c) => reserveNumbers(c, ["product", "stock_document"], () => run(c, p, lang, req.body as Buffer, q.fileName || "import.csv", { dryRun: q.dryRun !== "false", skipErrors: q.skipErrors === "true", createSuppliers: q.createSuppliers === "true", ...(q.locationId ? { locationId: q.locationId } : {}) }))); } catch (e) {
      if (!(e instanceof Rollback)) throw e;
      if (e.report.dryRun) return e.report;
      return reply.code(422).send({ ...errorBody(new AppError(422, "IMPORT_HAS_ERRORS"), lang), report: { ...e.report, created: 0, updated: 0, merged: 0, openings: 0, groups: [], suppliers: [] } });
    }
  });

  app.get("/api/v1/exports/products", {
    config: { permission: "product.read" }, schema: { tags: ["import"], summary: "Artikel als CSV; Einkaufspreise nur mit sales.internal oder purchase.read" },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    const columns = COLUMNS.filter(([, field]) => !IMPORT_ONLY.includes(field)).filter(([, field]) => field.startsWith("Supplier") ? p.permissions.has("purchase.read") : !model.Products!.properties[field] || mayUse(p, model.Products!.properties[field]!));
    const rows = await db.asPrincipal(p, async (c) => {
      const result = await c.query<Record<string, unknown>>(
        `SELECT p.number AS "Number", p.name AS "Name", p.description AS "Description", CASE p.kind WHEN 'goods' THEN p.material_type ELSE p.kind END AS "Type", coalesce(h.name, g.name) AS "Group", CASE WHEN h.id IS NOT NULL THEN g.name END AS "Subgroup", p.internal_note AS "InternalNote", p.unit AS "Unit", p.tax_class AS "TaxClass", p.sales_price::text AS "SalesPrice", p.purchase_price::text AS "PurchasePrice",
                p.manufacturer AS "Manufacturer", p.manufacturer_number AS "ManufacturerNumber", p.gtin AS "Gtin", p.plu AS "Plu", p.stocked AS "Stocked", p.tracking AS "Tracking", p.active AS "Active", p.for_shop AS "ForShop", p.for_service AS "ForService", p.planned_minutes AS "PlannedMinutes", p.warranty_months AS "WarrantyMonths", p.purchase_text AS "PurchaseText",
                coalesce(nullif(b.supplier_number, ''), b.name) AS "Supplier", s.supplier_number AS "SupplierNumber", s.price::text AS "SupplierPrice", s.website AS "SupplierWebsite"
         FROM product p LEFT JOIN product_group g ON g.id = p.group_id LEFT JOIN product_group h ON h.id = g.parent_id
         LEFT JOIN LATERAL (SELECT * FROM product_supplier x WHERE x.product_id = p.id AND NOT x.blocked ORDER BY x.preferred DESC, x.price LIMIT 1) s ON true LEFT JOIN business_partner b ON b.id = s.supplier_id ORDER BY p.number`);
      await audit(c, p.tenantId, p.userId, "export", "product", null, { rows: result.rowCount });
      return result.rows;
    });
    const cell = (field: string, value: unknown) => value === null || value === undefined ? "" : WORDS[field] ? WORDS[field][String(value)]![0]! : field.endsWith("Price") ? String(value).replace(".", ",") : String(value);
    const csv = toCsv([columns.map(([header]) => header), ...rows.map((r) => columns.map(([, field]) => cell(field, r[field])))]);
    return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="artikel-${today()}.csv"`).send(`\uFEFF${csv}`);
  });
}
