import type { FastifyInstance } from "fastify";
import { add, compare, FREE_STATES, isQuantity, LOCATION_KINDS, serialKey, subtract, type StockState } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { defaults, flag, id, nextNumber, prop, stamps, text } from "../fields.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import {
  actorName, at, batchId, batchSchema, book, day, findSerials, guid, int, invalid, listSet, loadProduct, money, newSerials, noteSchema, nullableDay, nullableUuid, once, amountSchema, percentSchema, priceSchema, qty, quantitySchema,
  requirePermission, reverseMovement, serialsSchema, str, type BatchInput, type Booking, type MovementKind, type Place,
} from "./core.ts";

const cost = { permission: "purchase.read" };
/** OData: Lagerorte und Lieferantenartikel sind änderbar, Listen lesen die Ansichten der Datenbank. */
export const stockModel: Model = {
  StockLocations: {
    name: "StockLocations", type: "StockLocation", table: "stock_location", versioned: true, permissions: { read: "stock.read", create: "stock.write", update: "stock.write" }, search: ["Code", "Name"], defaultOrder: "Code",
    properties: { ...id, Code: text("code", 30), Name: text("name", 100), Kind: text("kind", 20, { immutable: true }), ParentID: guid("parent_id", { immutable: true }), UserID: guid("user_id"), Active: flag("active"), ...stamps },
    navigations: { Parent: { target: "StockLocations", collection: false, local: "ParentID", remote: "ID" } },
    async prepare(c, _p, next, before) {
      defaults(next, { Code: "", Name: "", Kind: "warehouse", Active: true });
      const issues = ["Code", "Name"].filter((f) => !String(next[f]).trim()).map((field) => ({ field, code: "REQUIRED" }));
      if (!/^[A-Za-z0-9._/-]{0,30}$/.test(String(next.Code))) issues.push({ field: "Code", code: "INVALID_VALUE" });
      if (!(LOCATION_KINDS as readonly string[]).includes(String(next.Kind))) issues.push({ field: "Kind", code: "INVALID_VALUE" });
      if ((next.Kind === "bin") !== Boolean(next.ParentID)) issues.push({ field: "ParentID", code: next.ParentID ? "INVALID_VALUE" : "REQUIRED" });
      if (next.UserID && next.Kind !== "vehicle") issues.push({ field: "UserID", code: "INVALID_VALUE" });
      if (next.ParentID && !before && (await c.query("SELECT 1 FROM stock_location WHERE id = $1 AND kind = 'bin'", [next.ParentID])).rowCount) issues.push({ field: "ParentID", code: "INVALID_VALUE" });
      // Ein Lagerort mit Bestand lässt sich nicht stilllegen
      if (before?.Active && !next.Active && (await c.query("SELECT 1 FROM stock_balance WHERE location_id = $1 AND quantity > 0 LIMIT 1", [before.ID])).rowCount) throw new AppError(409, "IN_USE");
      return issues;
    },
  },
  ProductSuppliers: {
    name: "ProductSuppliers", type: "ProductSupplier", table: "product_supplier", versioned: true, permissions: { read: "purchase.read", create: "purchase.write", update: "purchase.write", delete: "purchase.write" },
    search: ["SupplierNumber"], defaultOrder: "Price",
    properties: {
      ...id, ProductID: prop("product_id", "Edm.Guid", { immutable: true }), SupplierID: prop("supplier_id", "Edm.Guid", { immutable: true }), SupplierNumber: text("supplier_number", 100),
      Price: prop("price", "Edm.Decimal", { scale: 4 }), MinimumQuantity: qty("minimum_quantity"), PackSize: qty("pack_size"), LeadDays: int("lead_days"), Preferred: flag("preferred"), Blocked: flag("blocked"), ...stamps,
    },
    navigations: { Supplier: { target: "BusinessPartners", collection: false, local: "SupplierID", remote: "ID" } },
    async prepare(c, _p, next, before) {
      defaults(next, { SupplierNumber: "", Price: "0", MinimumQuantity: "1", PackSize: "1", LeadDays: 0, Preferred: false, Blocked: false });
      const issues = ["ProductID", "SupplierID"].filter((f) => !next[f]).map((field) => ({ field, code: "REQUIRED" }));
      for (const f of ["MinimumQuantity", "PackSize"]) if (!isQuantity(next[f])) issues.push({ field: f, code: "INVALID_VALUE" });
      if (issues.length) return issues;
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [next.SupplierID])).rowCount) return [{ field: "SupplierID", code: "INVALID_VALUE" }];
      if (next.Preferred && !before?.Preferred) await c.query("UPDATE product_supplier SET preferred = false WHERE product_id = $1 AND preferred", [next.ProductID]);
      return [];
    },
  },
  StockProducts: listSet("StockProducts", "StockProduct", "stock_product_list", "stock.read", ["Number", "Name", "Manufacturer", "ManufacturerNumber", "Gtin"], "Name", {
    Number: str("number", 20), Name: str("name"), Unit: str("unit", 20), Tracking: str("tracking", 10), Manufacturer: str("manufacturer"), ManufacturerNumber: { ...str("manufacturer_number"), bareColumn: "manufacturer_key" }, ManufacturerKey: str("manufacturer_key"), Gtin: str("gtin", 14), Active: flag("active"),
    Available: qty("available"), Reserved: qty("reserved"), Blocked: qty("blocked"), Defective: qty("defective"), OnOrder: qty("on_order"), MinimumStock: qty("minimum_stock"), TargetStock: qty("target_stock"), Shortage: flag("shortage"),
  }),
  StockMovements: listSet("StockMovements", "StockMovement", "stock_movement_list", "stock.read", ["ProductNumber", "ProductName", "SerialNumber", "BatchNumber", "DocumentNumber", "Reason"], "Seq desc", {
    Seq: prop("seq", "Edm.Int64"), Kind: str("kind", 30), ProductID: guid("product_id"), ProductNumber: str("product_number", 20), ProductName: str("product_name"), Quantity: qty("quantity"), Unit: str("unit", 20),
    FromLocationID: guid("from_location_id"), FromCode: str("from_code", 30), FromState: str("from_state", 20), ToLocationID: guid("to_location_id"), ToCode: str("to_code", 30), ToState: str("to_state", 20),
    SerialID: guid("serial_id"), SerialNumber: str("serial_number", 100), BatchNumber: str("batch_number", 100), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), UnitCost: money("unit_cost", 4, cost), CostBasis: str("cost_basis", 20),
    DocumentType: str("document_type", 40), DocumentID: guid("document_id"), DocumentNumber: str("document_number", 20), Reason: str("reason", 2000), ReversesID: guid("reverses_id"), Reversed: flag("reversed"),
    CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
  StockSerials: listSet("StockSerials", "StockSerial", "stock_serial_list", "stock.read", ["Number", "ProductNumber", "ProductName", "PartnerName", "CiNumber"], "Number", {
    Number: str("number", 100), ProductID: guid("product_id"), ProductNumber: str("product_number", 20), ProductName: str("product_name"), Manufacturer: str("manufacturer"), Status: str("status", 20), State: str("state", 20),
    LocationID: guid("location_id"), LocationCode: str("location_code", 30), LocationName: str("location_name"), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), OwnerID: guid("owner_id"), OwnerName: str("owner_name"),
    UnitCost: money("unit_cost", 4, cost), WarrantyUntil: day("warranty_until"), CiID: guid("ci_id"), CiNumber: str("ci_number", 20), CreatedAt: at("created_at"), UpdatedAt: at("updated_at"),
  }),
  StockCounts: listSet("StockCounts", "StockCount", "stock_count_list", "stock.read", ["Number", "LocationCode", "LocationName"], "CreatedAt desc", {
    Number: str("number", 20), LocationID: guid("location_id"), LocationCode: str("location_code", 30), LocationName: str("location_name"), CountDay: day("count_day"), Status: str("status", 20), Items: int("items"), Counted: int("counted"),
    Differences: int("differences"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"),
  }),
};

type PostingKind = "transfer" | "state_change" | "opening" | "loss" | "scrap" | "custody_in" | "custody_out";
interface Posting {
  operationId: string; kind: PostingKind; productId: string; quantity: string; fromLocationId?: string | null; fromState?: StockState; toLocationId?: string | null; toState?: StockState;
  serials?: string[]; batch?: BatchInput; ownerId?: string | null; unitCost?: string; reason?: string;
}
/** Umlagerung, Zustandswechsel, Anfangsbestand, Verlust, Verschrottung und Fremdeigentum mit eigenem Lagerbeleg */
export async function postStock(c: Client, p: Principal, b: Posting) {
  const product = await loadProduct(c, b.productId);
  if (!product.stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
  const incoming = ["opening", "custody_in"].includes(b.kind), outgoing = ["loss", "scrap", "custody_out"].includes(b.kind), custody = b.kind.startsWith("custody");
  if (!incoming && !b.fromLocationId) throw invalid("fromLocationId", "REQUIRED");
  if ((incoming || b.kind === "transfer") && !b.toLocationId) throw invalid("toLocationId", "REQUIRED");
  if (["opening", "loss", "scrap"].includes(b.kind) && !b.reason?.trim()) throw invalid("reason", "REASON_REQUIRED");
  if (custody && !b.ownerId) throw invalid("ownerId", "REQUIRED");
  if (b.unitCost !== undefined) { requirePermission(p, "purchase.read"); if (b.kind !== "opening") throw invalid("unitCost"); }
  const from: Place | null = incoming ? null : { locationId: b.fromLocationId!, state: b.fromState ?? "available" };
  const to: Place | null = outgoing ? null : { locationId: b.kind === "state_change" ? b.fromLocationId! : b.toLocationId!, state: b.toState ?? (b.kind === "state_change" ? "available" : from?.state ?? "available") };
  if (from && to && from.locationId === to.locationId && from.state === to.state) throw invalid(b.kind === "transfer" ? "toLocationId" : "toState");
  const serials = product.tracking !== "serial" ? [null]
    : b.kind === "opening" || b.kind === "custody_in" ? await newSerials(c, p, product.id, b.serials ?? [], b.quantity) : await findSerials(c, product.id, b.serials ?? [], b.quantity);
  const batch = product.tracking === "batch" ? await batchId(c, p, product.id, b.batch) : null;
  const number = await nextNumber(c, "stock_document");
  const doc = (await c.query("INSERT INTO stock_document (tenant_id, number, kind, reason) VALUES ($1,$2,$3,$4) RETURNING id", [p.tenantId, number, b.kind, b.reason?.trim() ?? ""])).rows[0].id as string;
  await book(c, p, serials.map((serialId): Booking => ({
    kind: b.kind as MovementKind, productId: product.id, quantity: serialId ? "1" : b.quantity, from, to, serialId, batchId: batch, ownerId: b.ownerId ?? null, partnerId: custody ? b.ownerId! : null,
    ...(b.unitCost === undefined ? {} : { unitCost: b.unitCost, costBasis: "manual" as const }), document: { type: "stock_document", id: doc }, reason: b.reason ?? "", key: `stock_document:${doc}:${serialId ?? ""}`,
  })));
  return { id: doc, number };
}

// ── Grundbestand ──
/** Gängige Mengen für die Erstausstattung, nach Nettoverkaufspreis gestaffelt; Kabel und Kleinteile liegen in größeren Mengen. */
export const BASE_TIERS = { small: "20", to15: "10", to50: "5", to150: "3", to500: "2", over: "1" } as const;
type BaseTier = keyof typeof BASE_TIERS;
/** Artikel ohne jede Bewegung: Wer schon einmal gebucht wurde, hat einen echten Bestand, auch wenn er null ist. */
const BASE_PRODUCTS = `
  SELECT p.id, p.tracking, p.purchase_price, CASE
      WHEN p.sales_price < 50 AND concat_ws(' ', p.name, g.name, o.name) ~* 'kabel|patch|stecker|adapter|kupplung|keystone' THEN 'small'
      WHEN p.sales_price <= 15 THEN 'to15' WHEN p.sales_price <= 50 THEN 'to50' WHEN p.sales_price <= 150 THEN 'to150' WHEN p.sales_price <= 500 THEN 'to500' ELSE 'over' END AS tier
  FROM product p LEFT JOIN product_group g ON g.id = p.group_id LEFT JOIN product_group o ON o.id = g.parent_id
  WHERE p.stocked AND p.active AND NOT EXISTS (SELECT 1 FROM stock_movement m WHERE m.product_id = p.id)`;
const BASE_BATCH = 500;
async function baseStock(c: Client, p: Principal) {
  const found = (await c.query(`SELECT tier, count(*) FILTER (WHERE tracking = 'none')::int AS products, count(*) FILTER (WHERE tracking <> 'none')::int AS tracked, coalesce(sum(purchase_price) FILTER (WHERE tracking = 'none'), 0)::numeric(14,2)::text AS cost FROM (${BASE_PRODUCTS}) x GROUP BY tier`)).rows;
  const settings = (await c.query("SELECT default_location_id AS id FROM supply_settings")).rows[0] as { id: string | null } | undefined;
  const location = settings?.id ?? (await c.query("SELECT id FROM stock_location WHERE active AND kind = 'warehouse' ORDER BY code LIMIT 1")).rows[0]?.id ?? null;
  return {
    locationId: location, tracked: found.reduce((n, x) => n + (x.tracked as number), 0),
    tiers: (Object.keys(BASE_TIERS) as BaseTier[]).map((tier) => { const x = found.find((f) => f.tier === tier); return { tier, quantity: BASE_TIERS[tier], products: (x?.products as number | undefined) ?? 0, ...(p.permissions.has("purchase.read") ? { cost: (x?.cost as string | undefined) ?? "0.00" } : {}) }; }),
  };
}
/** Bucht höchstens einen Schub auf einen Beleg; der Aufrufer wiederholt, bis nichts mehr übrig ist. */
async function postBaseStock(c: Client, p: Principal, locationId: string, quantities: Record<string, string>) {
  if (!(await c.query("SELECT 1 FROM stock_location WHERE id = $1 AND active", [locationId])).rowCount) throw invalid("locationId");
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('base-stock' || $1::uuid, 0))", [p.tenantId]);
  const tiers = Object.entries(quantities).filter(([, q]) => /[1-9]/.test(q)).map(([tier]) => tier);
  const { rows } = await c.query(`SELECT id, tier, purchase_price::text AS cost, count(*) OVER ()::int AS total FROM (${BASE_PRODUCTS}) x WHERE tracking = 'none' AND tier = ANY($1) ORDER BY id LIMIT ${BASE_BATCH}`, [tiers]);
  if (!rows.length) return { booked: 0, remaining: 0, number: null };
  const reason = "Grundbestand nach Preisstaffel, nicht gezählt", number = await nextNumber(c, "stock_document");
  const doc = (await c.query("INSERT INTO stock_document (tenant_id, number, kind, reason) VALUES ($1,$2,'opening',$3) RETURNING id", [p.tenantId, number, reason])).rows[0].id as string;
  await book(c, p, rows.map((x): Booking => ({
    kind: "opening", productId: x.id as string, quantity: quantities[x.tier as string]!, from: null, to: { locationId, state: "available" }, ...(x.cost === null ? {} : { unitCost: x.cost as string, costBasis: "manual" as const }),
    document: { type: "stock_document", id: doc }, reason, key: `stock_document:${doc}:${x.id as string}`,
  })));
  return { booked: rows.length, remaining: (rows[0]!.total as number) - rows.length, number };
}

// ── Inventur ──
const COUNT_ROWS = `
  SELECT product_id, state, owner_id, batch_id, NULL::uuid AS serial_id, quantity FROM stock_balance b WHERE location_id = $1 AND quantity > 0 AND (SELECT tracking FROM product WHERE id = b.product_id) <> 'serial'
  UNION ALL SELECT product_id, state, owner_id, NULL, id, 1 FROM stock_serial WHERE location_id = $1`;
async function lockCount(c: Client, countId: string) {
  const { rows } = await c.query("SELECT * FROM stock_count WHERE id = $1 FOR UPDATE", [countId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  return rows[0] as { id: string; number: string; location_id: string; status: string; version: number; blind: boolean };
}
/** Gleicht die Sollmengen mit dem aktuellen Bestand ab. Geänderte Zeilen verlieren ihr Zählergebnis; liefert deren Zahl. */
async function refreshCount(c: Client, p: Principal, count: { id: string; location_id: string }): Promise<number> {
  const SAME = "x.product_id = i.product_id AND x.state = i.state AND x.owner_id IS NOT DISTINCT FROM i.owner_id AND x.batch_id IS NOT DISTINCT FROM i.batch_id AND x.serial_id IS NOT DISTINCT FROM i.serial_id";
  const changed = await c.query(
    `UPDATE stock_count_item i SET expected_quantity = n.quantity, counted_quantity = NULL, reason = '' FROM (
       SELECT i.id, coalesce(x.quantity, 0) AS quantity FROM stock_count_item i LEFT JOIN (${COUNT_ROWS}) x ON ${SAME} WHERE i.count_id = $2) n
     WHERE n.id = i.id AND n.quantity <> i.expected_quantity`, [count.location_id, count.id]);
  const added = await c.query(
    `INSERT INTO stock_count_item (tenant_id, count_id, product_id, state, owner_id, batch_id, serial_id, expected_quantity)
     SELECT $3, $2, x.product_id, x.state, x.owner_id, x.batch_id, x.serial_id, x.quantity FROM (${COUNT_ROWS}) x WHERE NOT EXISTS (SELECT 1 FROM stock_count_item i WHERE i.count_id = $2 AND ${SAME})`,
    [count.location_id, count.id, p.tenantId]);
  return (changed.rowCount ?? 0) + (added.rowCount ?? 0);
}

interface Found { productId: string; quantity?: string; state?: StockState; serial?: string; batch?: BatchInput; reason?: string }
async function writeCounted(c: Client, countId: string, x: { id: string; quantity: string | null; reason?: string }, name: string) {
  const done = await c.query(
    `UPDATE stock_count_item SET counted_quantity = $3, reason = coalesce($4, reason), counted_by_name = CASE WHEN $3::numeric IS NULL THEN '' ELSE $5 END WHERE id = $1 AND count_id = $2 AND ($3::numeric IS NULL OR serial_id IS NULL OR $3::numeric IN (0, 1))`,
    [x.id, countId, x.quantity, x.reason?.trim() ?? null, name]);
  if (!done.rowCount) throw invalid("counted");
}
/** Nimmt auf, was am Ort liegt, aber nicht auf der Liste stand. */
async function addFound(c: Client, p: Principal, countId: string, found: Found, name: string): Promise<string> {
  const product = await loadProduct(c, found.productId);
  if (!product.stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
  const serial = product.tracking === "serial" ? (await c.query("SELECT id FROM stock_serial WHERE product_id = $1 AND upper(regexp_replace(number, '\\s', '', 'g')) = $2", [product.id, serialKey(found.serial ?? "")])).rows[0]?.id
    ?? (await newSerials(c, p, product.id, [found.serial ?? ""], "1"))[0] : null;
  const batch = product.tracking === "batch" ? await batchId(c, p, product.id, found.batch) : null;
  const quantity = serial ? "1" : found.quantity;
  if (!isQuantity(quantity)) throw invalid("quantity");
  return (await c.query("INSERT INTO stock_count_item (tenant_id, count_id, product_id, state, batch_id, serial_id, expected_quantity, counted_quantity, reason, counted_by_name) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9) RETURNING id",
    [p.tenantId, countId, product.id, found.state ?? "available", batch, serial, quantity, found.reason?.trim() ?? "", name])).rows[0].id;
}

/** Ein Scan der App: ein Stück mehr, eine Seriennummer genau einmal. Ohne `itemId` stand der Posten nicht auf der Liste des Geräts. */
export interface CountScan { itemId?: string; productId: string; serial?: string }
export const COUNT_SCAN_BODY = { type: "object", additionalProperties: false, required: ["productId"], properties: { itemId: uuid, productId: uuid, serial: { type: "string", maxLength: 100 } } };
export async function countScan(c: Client, p: Principal, countId: string, b: CountScan): Promise<string> {
  const count = await lockCount(c, countId), name = await actorName(c, p);
  if (count.status !== "open") throw new AppError(409, "DOCUMENT_FINAL");
  // Zwei Personen können denselben unerwarteten Artikel finden; beide Scans zählen dann auf einen Posten
  const items = (await c.query(
    `SELECT i.id, i.serial_id, i.counted_quantity::text AS counted FROM stock_count_item i LEFT JOIN stock_serial s ON s.id = i.serial_id
     WHERE i.count_id = $1 AND i.product_id = $2 AND ($3::uuid IS NULL OR i.id = $3) AND ($4 = '' OR upper(regexp_replace(s.number, '\\s', '', 'g')) = $4) AND ($3::uuid IS NOT NULL OR $4 <> '' OR (i.state = 'available' AND i.owner_id IS NULL AND i.batch_id IS NULL AND i.serial_id IS NULL))`,
    [count.id, b.productId, b.itemId ?? null, serialKey(b.serial ?? "")])).rows;
  if (b.itemId && !items[0]) throw invalid("itemId", "REFERENCE_INVALID");
  if (items.length > 1) throw new AppError(409, "STATE_INVALID");
  let id = items[0]?.id as string | undefined;
  if (id) await writeCounted(c, count.id, { id, quantity: items[0].serial_id ? "1" : add(items[0].counted ?? "0", "1") }, name);
  else id = await addFound(c, p, count.id, { productId: b.productId, quantity: "1", ...(b.serial ? { serial: b.serial } : {}) }, name);
  await c.query("UPDATE stock_count SET updated_at = now() WHERE id = $1", [count.id]);
  return id;
}
/** Von Hand gesetzte Menge. `seen` ist der Wert, den die Person vor sich hatte; weicht er ab, wird nichts überschrieben. */
export interface CountSet { itemId: string; quantity: string | null; seen: string | null; reason?: string }
export const COUNT_SET_BODY = { type: "object", additionalProperties: false, required: ["itemId", "quantity", "seen"], properties: { itemId: uuid, quantity: { anyOf: [quantitySchema, { type: "null" }] }, seen: { anyOf: [quantitySchema, { type: "null" }] }, reason: noteSchema } };
export async function countSet(c: Client, p: Principal, countId: string, b: CountSet): Promise<string> {
  const count = await lockCount(c, countId);
  if (count.status !== "open") throw new AppError(409, "DOCUMENT_FINAL");
  const item = (await c.query("SELECT counted_quantity::text AS counted FROM stock_count_item WHERE id = $1 AND count_id = $2", [b.itemId, count.id])).rows[0];
  if (!item) throw new AppError(404, "NOT_FOUND");
  if ((item.counted === null) !== (b.seen === null) || (b.seen !== null && compare(item.counted, b.seen) !== 0)) throw new AppError(412, "CONFLICT_VERSION");
  await writeCounted(c, count.id, { id: b.itemId, quantity: b.quantity, ...(b.reason === undefined ? {} : { reason: b.reason }) }, await actorName(c, p));
  await c.query("UPDATE stock_count SET updated_at = now() WHERE id = $1", [count.id]);
  return b.itemId;
}

const SERIAL_LINKS = `
  SELECT DISTINCT ON (x.type, x.id) x.type, x.id, x.number, x.label, x.at FROM (
    SELECT 'purchase_order' AS type, o.id, o.number, b.name AS label, o.created_at AS at FROM stock_movement m JOIN goods_receipt r ON r.id = m.document_id JOIN purchase_order o ON o.id = r.order_id JOIN business_partner b ON b.id = o.supplier_id WHERE m.serial_id = $1 AND m.document_type = 'goods_receipt'
    UNION ALL SELECT 'goods_receipt', r.id, r.number, r.supplier_note, r.created_at FROM stock_movement m JOIN goods_receipt r ON r.id = m.document_id WHERE m.serial_id = $1 AND m.document_type = 'goods_receipt'
    UNION ALL SELECT 'delivery', d.id, d.number, b.name, d.created_at FROM delivery_item_serial s JOIN delivery_item i ON i.id = s.item_id JOIN delivery d ON d.id = i.delivery_id JOIN business_partner b ON b.id = d.partner_id WHERE s.serial_id = $1 AND d.status <> 'cancelled'
    UNION ALL SELECT 'order', k.id, k.number, b.name, k.created_at FROM delivery_item_serial s JOIN delivery_item i ON i.id = s.item_id JOIN delivery d ON d.id = i.delivery_id JOIN sales_item w ON w.id = i.sales_item_id JOIN sales_document k ON k.id = w.document_id JOIN business_partner b ON b.id = d.partner_id WHERE s.serial_id = $1 AND d.status <> 'cancelled'
    UNION ALL SELECT 'service_order', o.id, o.number, o.title, o.created_at FROM stock_movement m JOIN service_order o ON o.id = m.document_id WHERE m.serial_id = $1 AND m.document_type = 'service_order'
    UNION ALL SELECT 'repair', o.id, o.number, o.device_name, o.created_at FROM stock_movement m JOIN repair_order o ON o.id = m.document_id WHERE m.serial_id = $1 AND m.document_type = 'repair'
    UNION ALL SELECT 'configuration_item', i.id, i.number, i.name, a.created_at FROM serial_asset a JOIN configuration_item i ON i.id = a.ci_id WHERE a.serial_id = $1) x ORDER BY x.type, x.id, x.at`;

const SAME_SERIAL = "upper(regexp_replace(serial_number, '\\s', '', 'g'))";
const ASSET_TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"] as const;
/** Exemplare einer gebuchten Lieferung, die noch beim Kunden sind und kein Gerät haben, dazu dessen freie Geräte */
async function openAssets(c: Client, deliveryId: string) {
  const d = (await c.query("SELECT partner_id FROM delivery WHERE id = $1 AND kind = 'delivery' AND status = 'posted'", [deliveryId])).rows[0];
  if (!d) throw new AppError(404, "NOT_FOUND");
  const serials = (await c.query(
    `SELECT s.id, s.number, i.name FROM delivery_item_serial x JOIN delivery_item i ON i.id = x.item_id JOIN stock_serial s ON s.id = x.serial_id
     WHERE i.delivery_id = $1 AND s.partner_id = $2 AND s.owner_id IS NULL AND s.status IN ('delivered', 'installed') AND NOT EXISTS (SELECT 1 FROM serial_asset a WHERE a.serial_id = s.id AND a.ended_at IS NULL) ORDER BY i.position, s.number`, [deliveryId, d.partner_id])).rows;
  const devices = serials.length ? (await c.query(
    `SELECT id, number, name, serial_number AS "serialNumber" FROM configuration_item d WHERE partner_id = $1 AND present AND NOT EXISTS (SELECT 1 FROM serial_asset a WHERE a.ci_id = d.id AND a.ended_at IS NULL)
       AND (serial_number = '' OR ${SAME_SERIAL} = ANY($2)) ORDER BY lower(name), number LIMIT 1000`, [d.partner_id, serials.map((s) => serialKey(s.number))])).rows : [];
  return { serials: serials.map((s) => ({ ...s, matchId: devices.find((x) => x.serialNumber && serialKey(x.serialNumber) === serialKey(s.number))?.id ?? null })), devices };
}

/** Legt aus einem ausgelieferten oder eingebauten Exemplar ein Gerät an oder verknüpft ein vorhandenes. */
async function createAsset(c: Client, p: Principal, serialId: string, b: { ciId?: string; name?: string; type?: string; siteId?: string | null }) {
  const s = (await c.query(
    `SELECT s.*, s.warranty_until::text AS warranty, p.name AS product_name, p.manufacturer, p.manufacturer_number FROM stock_serial s JOIN product p ON p.id = s.product_id WHERE s.id = $1 FOR UPDATE OF s`, [serialId])).rows[0];
  if (!s) throw new AppError(404, "NOT_FOUND");
  if (!["delivered", "installed"].includes(s.status) || !s.partner_id || s.owner_id) throw new AppError(409, "STATE_INVALID");
  if ((await c.query("SELECT 1 FROM serial_asset WHERE serial_id = $1 AND ended_at IS NULL", [serialId])).rowCount) throw new AppError(409, "DUPLICATE");
  let ciId = b.ciId;
  if (ciId) {
    const device = (await c.query(`SELECT serial_number, EXISTS (SELECT 1 FROM serial_asset a WHERE a.ci_id = d.id AND a.ended_at IS NULL) AS taken FROM configuration_item d WHERE d.id = $1 AND d.partner_id = $2 AND d.present FOR UPDATE`, [ciId, s.partner_id])).rows[0];
    if (!device) throw new AppError(409, "REFERENCE_INVALID");
    if (device.taken || (device.serial_number && serialKey(device.serial_number) !== serialKey(s.number))) throw new AppError(409, "ASSET_OTHER_SERIAL");
    if (!(await c.query("UPDATE configuration_item SET serial_number = CASE WHEN serial_number = '' THEN $3 ELSE serial_number END, version = version + 1 WHERE id = $1 AND partner_id = $2", [ciId, s.partner_id, s.number])).rowCount) throw new AppError(409, "REFERENCE_INVALID");
  } else {
    // Steht das Exemplar schon in der Geräteliste des Kunden, wird es verbunden und nicht ein zweites Mal angelegt
    if ((await c.query(`SELECT 1 FROM configuration_item WHERE partner_id = $1 AND present AND serial_number <> '' AND ${SAME_SERIAL} = $2 LIMIT 1`, [s.partner_id, serialKey(s.number)])).rowCount) throw new AppError(409, "ASSET_EXISTS");
    // Standort: Angabe, sonst Lieferort des letzten Belegs
    const site = b.siteId ?? (await c.query(
      `SELECT coalesce((SELECT d.site_id FROM delivery_item_serial x JOIN delivery_item i ON i.id = x.item_id JOIN delivery d ON d.id = i.delivery_id WHERE x.serial_id = $1 AND d.kind = 'delivery' AND d.partner_id = $2 ORDER BY d.created_at DESC LIMIT 1),
         (SELECT o.site_id FROM stock_movement m JOIN service_order o ON o.id = m.document_id WHERE m.serial_id = $1 AND m.document_type = 'service_order' AND o.partner_id = $2 ORDER BY m.seq DESC LIMIT 1)) AS site`, [serialId, s.partner_id])).rows[0].site;
    ciId = (await c.query(
      `INSERT INTO configuration_item (tenant_id, partner_id, number, site_id, name, type, status, manufacturer, model, serial_number, warranty_until) VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10) RETURNING id`,
      [p.tenantId, s.partner_id, await nextNumber(c, "ci"), site ?? null, (b.name?.trim() || s.product_name).slice(0, 200), b.type ?? "other", s.manufacturer.slice(0, 100), s.manufacturer_number.slice(0, 100), s.number, s.warranty])).rows[0].id as string;
  }
  await c.query("INSERT INTO serial_asset (tenant_id, partner_id, serial_id, ci_id) VALUES ($1,$2,$3,$4)", [p.tenantId, s.partner_id, serialId, ciId]);
  // Bei einem Serviceauftrag gehört das neue Gerät auch zu dessen Geräteliste
  await c.query(
    `INSERT INTO service_order_ci (tenant_id, partner_id, order_id, ci_id) SELECT o.tenant_id, o.partner_id, o.id, $2 FROM stock_movement m JOIN service_order o ON o.id = m.document_id
     WHERE m.serial_id = $1 AND m.document_type = 'service_order' AND m.kind IN ('issue_service', 'issue_warranty') AND o.partner_id = $3 AND o.status NOT IN ('completed', 'closed', 'cancelled') ORDER BY m.seq DESC LIMIT 1 ON CONFLICT DO NOTHING`, [serialId, ciId, s.partner_id]);
  return { id: ciId };
}

const SETTINGS = `SELECT version, approval_limit::text AS "approvalLimit", over_delivery_percent::text AS "overDeliveryPercent", price_tolerance_percent::text AS "priceTolerancePercent", price_tolerance_amount::text AS "priceToleranceAmount",
  default_location_id AS "defaultLocationId" FROM supply_settings`;

export async function stockPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const read = { permission: "stock.read" }, write = { permission: "stock.write" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["stock"], summary, ...more });

  app.get("/api/v1/supply/settings", { config: read, schema: meta("Einstellungen für Einkauf und Lager") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(SETTINGS));
    return rows[0];
  });
  app.put("/api/v1/supply/settings", {
    config: { permission: "purchase.approve" },
    schema: meta("Freigabegrenze, Toleranzen und Standardlager ändern; verlangt If-Match", {
      body: { type: "object", additionalProperties: false, required: ["approvalLimit", "overDeliveryPercent", "priceTolerancePercent", "priceToleranceAmount", "defaultLocationId"],
        properties: { approvalLimit: { anyOf: [amountSchema, { type: "null" }] }, overDeliveryPercent: percentSchema, priceTolerancePercent: percentSchema, priceToleranceAmount: amountSchema, defaultLocationId: nullableUuid } },
    }),
  }, async (req) => {
    const b = req.body as Record<string, string | null>;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM supply_settings FOR UPDATE")).rows[0].version);
      await c.query("UPDATE supply_settings SET approval_limit = $1, over_delivery_percent = $2, price_tolerance_percent = $3, price_tolerance_amount = $4, default_location_id = $5",
        [b.approvalLimit, b.overDeliveryPercent, b.priceTolerancePercent, b.priceToleranceAmount, b.defaultLocationId]);
      return (await c.query(SETTINGS)).rows[0];
    });
  });

  app.get("/api/v1/stock/summary", { config: read, schema: meta("Kennzahlen für Lager und Einkauf") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT (SELECT count(*)::int FROM stock_product_list WHERE active) AS products, (SELECT count(*)::int FROM stock_product_list WHERE active AND shortage) AS shortages,
              (SELECT count(*)::int FROM goods_receipt_item WHERE inspection = 'pending') AS inspections, (SELECT count(*)::int FROM purchase_order_list WHERE overdue) AS "overdueOrders",
              (SELECT count(*)::int FROM fulfilment_list WHERE status = 'open' AND ready) AS "readyOrders", (SELECT count(*)::int FROM delivery WHERE status IN ('draft', 'picked')) AS "openDeliveries",
              (SELECT count(*)::int FROM stock_reconciliation) AS deviations`));
    return rows[0];
  });
  app.get("/api/v1/stock/reconciliation", { config: read, schema: meta("Abgleich von Bestandsjournal und Saldo; eine leere Liste bedeutet Übereinstimmung") }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT product_id AS "productId", location_id AS "locationId", state, journal::text, balance::text FROM stock_reconciliation`));
    return { value: rows };
  });

  app.get("/api/v1/stock/products/:id", { config: read, schema: meta("Bestand, Disposition, Reservierungen und offene Bestellungen eines Artikels", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const q = async (sql: string) => (await c.query(sql, [idOf(req)])).rows;
      const [product] = await q(
        `SELECT l.id, l.number, l.name, l.unit, l.tracking, l.manufacturer, l.manufacturer_number AS "manufacturerNumber", l.gtin, l.active, l.available::text, l.reserved::text, l.blocked::text, l.defective::text, l.on_order::text AS "onOrder",
                l.minimum_stock::text AS "minimumStock", l.target_stock::text AS "targetStock", l.shortage, d.location_id AS "locationId", coalesce(d.version, 0) AS "planningVersion" FROM stock_product_list l LEFT JOIN product_planning d ON d.product_id = l.id WHERE l.id = $1`);
      if (!product) throw new AppError(404, "NOT_FOUND");
      return {
        ...product,
        balances: await q(
          `SELECT b.location_id AS "locationId", l.code, l.name, l.kind, b.state, b.owner_id AS "ownerId", o.name AS "ownerName", x.number AS batch, x.expires_on::text AS "expiresOn", b.quantity::text FROM stock_balance b JOIN stock_location l ON l.id = b.location_id
           LEFT JOIN business_partner o ON o.id = b.owner_id LEFT JOIN stock_batch x ON x.id = b.batch_id WHERE b.product_id = $1 AND b.quantity > 0 ORDER BY l.code, b.state, x.number`),
        reservations: await q(
          `SELECT r.id, r.open_quantity::text AS quantity, l.code, s.number AS serial, b.name AS partner, d.id AS "salesDocumentId", d.number AS "salesNumber", o.id AS "serviceOrderId", o.number AS "serviceNumber", w.id AS "repairOrderId", w.number AS "repairNumber", r.created_by_name AS "createdBy", r.created_at AS "createdAt"
           FROM stock_reservation r JOIN stock_location l ON l.id = r.location_id JOIN business_partner b ON b.id = r.partner_id LEFT JOIN stock_serial s ON s.id = r.serial_id LEFT JOIN sales_item i ON i.id = r.sales_item_id
           LEFT JOIN sales_document d ON d.id = i.document_id LEFT JOIN service_order o ON o.id = r.service_order_id LEFT JOIN repair_order w ON w.id = r.repair_order_id WHERE r.product_id = $1 AND r.open_quantity > 0 ORDER BY r.created_at`),
        purchases: p.permissions.has("purchase.read") ? await q(
          `SELECT h.id, h.number, h.status, b.name AS supplier, g.open::text, coalesce(i.confirmed_on, i.expected_on, h.expected_on)::text AS "expectedOn" FROM purchase_order_item i JOIN purchase_order h ON h.id = i.order_id JOIN business_partner b ON b.id = h.supplier_id
           JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.product_id = $1 AND g.open > 0 AND h.status NOT IN ('completed', 'cancelled') ORDER BY h.number`) : [],
      };
    });
  });
  app.put("/api/v1/stock/products/:id/planning", {
    config: write, schema: meta("Mindest- und Zielbestand festlegen; verlangt If-Match (W/\"0\" beim ersten Mal)", {
      params: idParams, body: { type: "object", additionalProperties: false, required: ["minimumStock", "targetStock"], properties: { minimumStock: quantitySchema, targetStock: quantitySchema, locationId: nullableUuid } },
    }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { minimumStock: string; targetStock: string; locationId?: string | null };
    if (compare(b.targetStock, b.minimumStock) < 0) throw invalid("targetStock");
    await db.asPrincipal(p, async (c) => {
      if (!(await loadProduct(c, idOf(req))).stocked) throw new AppError(409, "PRODUCT_NOT_STOCKED");
      const known = (await c.query("SELECT version FROM product_planning WHERE product_id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      assertVersion(req.headers["if-match"], known?.version ?? 0);
      await c.query(known ? "UPDATE product_planning SET minimum_stock = $3, target_stock = $4, location_id = $5 WHERE product_id = $2 AND tenant_id = $1"
        : "INSERT INTO product_planning (tenant_id, product_id, minimum_stock, target_stock, location_id) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, idOf(req), b.minimumStock, b.targetStock, b.locationId ?? null]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/stock/postings", {
    config: write, schema: meta("Umlagern, Zustand ändern, Anfangsbestand, Verlust, Verschrottung oder Fremdeigentum buchen; die operationId macht Wiederholungen unschädlich", {
      body: { type: "object", additionalProperties: false, required: ["operationId", "kind", "productId", "quantity"], properties: {
        operationId: uuid, kind: { type: "string", enum: ["transfer", "state_change", "opening", "loss", "scrap", "custody_in", "custody_out"] }, productId: uuid, quantity: quantitySchema, fromLocationId: nullableUuid, toLocationId: nullableUuid,
        fromState: { type: "string", enum: FREE_STATES }, toState: { type: "string", enum: FREE_STATES }, serials: serialsSchema, batch: batchSchema, ownerId: nullableUuid, unitCost: priceSchema, reason: noteSchema } },
    }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as Posting;
    if (!isQuantity(b.quantity)) throw invalid("quantity");
    const { operationId, ...payload } = b;
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "stock.posting", payload, () => postStock(c, p, b))));
  });
  app.get("/api/v1/stock/base-stock", { config: write, schema: meta("Vorschlag für den Grundbestand: Artikel ohne jede Lagerbewegung, nach Preis gestaffelt") }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => baseStock(c, p));
  });
  app.post("/api/v1/stock/base-stock", {
    config: write, schema: meta("Grundbestand für Artikel ohne jede Lagerbewegung buchen, je Aufruf höchstens 500 Artikel auf einem Beleg; remaining nennt den Rest", {
      body: { type: "object", additionalProperties: false, required: ["operationId", "locationId", "quantities"], properties: { operationId: uuid, locationId: uuid,
        quantities: { type: "object", additionalProperties: false, minProperties: 1, properties: Object.fromEntries(Object.keys(BASE_TIERS).map((t) => [t, quantitySchema])) } } },
    }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; locationId: string; quantities: Record<string, string> };
    for (const [tier, q] of Object.entries(b.quantities)) if (/[1-9]/.test(q) && !isQuantity(q)) throw invalid(tier);
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "stock.base", b, () => postBaseStock(c, p, b.locationId, b.quantities))));
  });
  app.post("/api/v1/stock/movements/:id/reverse", {
    config: write, schema: meta("Bewegung eines Lagerbelegs durch eine Gegenbewegung zurücknehmen", { params: idParams, body: { type: "object", additionalProperties: false, required: ["operationId", "reason"], properties: { operationId: uuid, reason: { ...noteSchema, minLength: 1 } } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, reason } = req.body as { operationId: string; reason: string };
    if (!reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "stock.reverse", { id: idOf(req), reason }, async () => {
      const m = (await c.query("SELECT document_type FROM stock_movement WHERE id = $1", [idOf(req)])).rows[0];
      if (!m) throw new AppError(404, "NOT_FOUND");
      // Wareneingang, Lieferung, Inventur und Auftragsmaterial haben eigene Gegenbelege
      if (m.document_type !== "stock_document") throw new AppError(409, "STATE_INVALID");
      const number = await nextNumber(c, "stock_document");
      const doc = (await c.query("INSERT INTO stock_document (tenant_id, number, kind, reason) VALUES ($1,$2,'reversal',$3) RETURNING id", [p.tenantId, number, reason.trim()])).rows[0].id as string;
      await reverseMovement(c, p, idOf(req), { type: "stock_document", id: doc }, reason);
      return { id: doc, number };
    })));
  });

  // ── Exemplare ──
  app.get("/api/v1/stock/serials/:id", { config: read, schema: meta("Serienakte: Stammdaten, Lebenslauf und verknüpfte Belege", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const s = (await c.query(
        `SELECT id, number, product_id AS "productId", product_number AS "productNumber", product_name AS "productName", manufacturer, status, state, location_id AS "locationId", location_code AS "locationCode", location_name AS "locationName",
                partner_id AS "partnerId", partner_name AS "partnerName", owner_name AS "ownerName", unit_cost::text AS "unitCost", warranty_until::text AS "warrantyUntil", ci_id AS "ciId", ci_number AS "ciNumber",
                (SELECT version FROM stock_serial x WHERE x.id = l.id) AS version FROM stock_serial_list l WHERE id = $1`, [idOf(req)])).rows[0];
      if (!s) throw new AppError(404, "NOT_FOUND");
      if (!p.permissions.has("purchase.read")) delete s.unitCost;
      const links = (await c.query(SERIAL_LINKS, [s.id])).rows as { type: string; at: Date }[];
      return {
        ...s, links: links.sort((a, b) => a.at.getTime() - b.at.getTime()),
        movements: (await c.query(
          `SELECT id, kind, from_code AS "from", from_state AS "fromState", to_code AS "to", to_state AS "toState", partner_name AS "partnerName", document_type AS "documentType", document_id AS "documentId", document_number AS "documentNumber", reason,
                  created_by_name AS "createdBy", created_at AS "createdAt" FROM stock_movement_list WHERE serial_id = $1 ORDER BY seq`, [s.id])).rows,
      };
    });
  });
  app.patch("/api/v1/stock/serials/:id", {
    config: write, schema: meta("Garantieende eines Exemplars ändern; verlangt If-Match", { params: idParams, body: { type: "object", additionalProperties: false, required: ["warrantyUntil"], properties: { warrantyUntil: nullableDay } } }),
  }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const s = (await c.query("SELECT version FROM stock_serial WHERE id = $1", [idOf(req)])).rows[0];
      if (!s) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], s.version);
      const done = await c.query("UPDATE stock_serial SET warranty_until = $2 WHERE id = $1 AND version = $3", [idOf(req), (req.body as { warrantyUntil: string | null }).warrantyUntil, s.version]);
      if (!done.rowCount) throw new AppError(412, "CONFLICT_VERSION");
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/stock/serials/:id/asset", {
    config: { permission: "ci.write" }, schema: meta("Aus einem ausgelieferten oder eingebauten Exemplar ein Gerät anlegen oder ein vorhandenes verknüpfen", {
      params: idParams, body: { type: "object", additionalProperties: false, properties: { ciId: uuid, name: { type: "string", maxLength: 200 }, siteId: nullableUuid,
        type: { type: "string", enum: ASSET_TYPES } } },
    }),
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    requirePermission(p, "stock.read");
    return reply.code(201).send(await db.asPrincipal(p, (c) => createAsset(c, p, idOf(req), req.body as object)));
  });
  app.get("/api/v1/deliveries/:id/assets", { config: { permission: "ci.write" }, schema: meta("Gelieferte Exemplare ohne Gerät mit Vorschlag gleicher Seriennummer", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    requirePermission(p, "stock.read");
    return db.asPrincipal(p, (c) => openAssets(c, idOf(req)));
  });
  app.post("/api/v1/deliveries/:id/assets", {
    config: { permission: "ci.write" }, schema: meta("Geräte zu gelieferten Exemplaren anlegen oder verbinden; alle oder keines", {
      params: idParams, body: { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", minItems: 1, maxItems: 300, items: { type: "object", additionalProperties: false, required: ["serialId"], properties: { serialId: uuid, ciId: uuid, name: { type: "string", maxLength: 200 }, type: { type: "string", enum: ASSET_TYPES } } } } } },
    }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), { items } = req.body as { items: { serialId: string; ciId?: string; name?: string; type?: string }[] };
    requirePermission(p, "stock.read");
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const open = new Set((await openAssets(c, idOf(req))).serials.map((s) => s.id)), value: { id: string }[] = [];
      if (items.some((i) => !open.has(i.serialId))) throw new AppError(409, "DUPLICATE");
      for (const { serialId, ...b } of items) value.push(await createAsset(c, p, serialId, b));
      return { value };
    }));
  });
  app.get("/api/v1/stock/assets/:id/origin", { config: read, schema: meta("Exemplare im Lager, aus denen das Gerät stammt, mit Lieferung oder Serviceauftrag", { params: idParams }) }, async (req) => {
    const p = requirePrincipal(req);
    requirePermission(p, "ci.read");
    return db.asPrincipal(p, async (c) => ({
      value: (await c.query(
        `SELECT s.id, s.number, a.name AS "productName", s.product_id AS "productId", x.created_at AS "linkedAt", x.created_by_name AS "linkedBy", x.ended_at AS "endedAt", m.document_type AS "documentType", m.document_id AS "documentId", coalesce(d.number, o.number) AS "documentNumber"
         FROM serial_asset x JOIN stock_serial s ON s.id = x.serial_id JOIN product a ON a.id = s.product_id
         LEFT JOIN LATERAL (SELECT document_type, document_id FROM stock_movement m WHERE m.serial_id = s.id AND m.kind IN ('delivery', 'issue_service', 'issue_warranty') AND m.document_type IN ('delivery', 'service_order') AND m.created_at <= x.created_at ORDER BY m.seq DESC LIMIT 1) m ON true
         LEFT JOIN delivery d ON m.document_type = 'delivery' AND d.id = m.document_id LEFT JOIN service_order o ON m.document_type = 'service_order' AND o.id = m.document_id
         WHERE x.ci_id = $1 ORDER BY x.created_at DESC`, [idOf(req)])).rows,
    }));
  });

  // ── Suche per Nummer oder Scanner ──
  app.get("/api/v1/stock/find", {
    config: read, schema: meta("Artikel, Exemplar, Gerät oder Lagerort zu einer eingegebenen oder gescannten Nummer finden", { querystring: { type: "object", additionalProperties: false, required: ["code"], properties: { code: { type: "string", minLength: 1, maxLength: 300 } } } }),
  }, async (req) => {
    const p = requirePrincipal(req), raw = (req.query as { code: string }).code.trim();
    // Eigene QR-Codes enthalten die Adresse der Seite; gesucht wird dann nach der Kennung
    const own = /#\/(?:stock\/serials|assets)\/([0-9a-f-]{36})$/.exec(raw)?.[1] ?? null, key = serialKey(raw);
    const { rows } = await db.asPrincipal(p, (c) => c.query(
      `SELECT 'serial' AS type, id, number, product_name AS name, status AS detail FROM stock_serial_list WHERE id = $1::uuid OR upper(regexp_replace(number, '\\s', '', 'g')) = $2
       UNION ALL SELECT 'product', id, number, name, unit FROM stock_product_list l WHERE upper(number) = $2 OR EXISTS (SELECT 1 FROM product a WHERE a.id = l.id AND upper(a.previous_number) = $2) OR gtin = $2 OR (manufacturer_number <> '' AND upper(manufacturer_number) = $2)
       UNION ALL SELECT 'location', id, code, name, kind FROM stock_location WHERE upper(code) = $2
       UNION ALL SELECT 'asset', id, number, name, status FROM configuration_item WHERE $3 AND (id = $1::uuid OR upper(number) = $2 OR (serial_number <> '' AND upper(serial_number) = $2) OR (inventory_number <> '' AND upper(inventory_number) = $2)) LIMIT 50`,
      [own, key, p.permissions.has("ci.read")]));
    return { value: rows };
  });

  // ── Inventur ──
  app.post("/api/v1/stock/counts", {
    config: write, schema: meta("Zählliste für einen Lagerort anlegen", { body: { type: "object", additionalProperties: false, required: ["locationId"], properties: { locationId: uuid, blind: { type: "boolean" }, note: noteSchema } } }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { locationId: string; blind?: boolean; note?: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const number = await nextNumber(c, "stock_count");
      const { rows } = await c.query("INSERT INTO stock_count (tenant_id, number, location_id, count_day, blind, note) VALUES ($1,$2,$3,(now() AT TIME ZONE 'Europe/Berlin')::date,$4,$5) RETURNING id", [p.tenantId, number, b.locationId, b.blind ?? true, b.note ?? ""]);
      await refreshCount(c, p, { id: rows[0].id, location_id: b.locationId });
      return { id: rows[0].id, number };
    }));
  });
  app.get("/api/v1/stock/counts/:id", { config: read, schema: meta("Zählliste; bei verdeckter Zählung fehlen offene Sollmengen", { params: idParams }) }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const n = (await c.query(
      `SELECT n.id, n.number, n.location_id AS "locationId", l.code, l.name AS "locationName", n.count_day::text AS "countDay", n.blind, n.status, n.note, n.version, n.created_by_name AS "createdBy", n.created_at AS "createdAt", n.posted_by_name AS "postedBy", n.posted_at AS "postedAt"
       FROM stock_count n JOIN stock_location l ON l.id = n.location_id WHERE n.id = $1`, [idOf(req)])).rows[0];
    if (!n) throw new AppError(404, "NOT_FOUND");
    const items = (await c.query(
      `SELECT i.id, i.product_id AS "productId", p.number AS "productNumber", p.name AS "productName", p.unit, p.tracking, i.state, o.name AS "ownerName", b.number AS batch, s.number AS serial,
              CASE WHEN $2 AND i.counted_quantity IS NULL THEN NULL ELSE i.expected_quantity::text END AS expected, i.counted_quantity::text AS counted, i.reason, i.counted_by_name AS "countedBy"
       FROM stock_count_item i JOIN product p ON p.id = i.product_id LEFT JOIN business_partner o ON o.id = i.owner_id LEFT JOIN stock_batch b ON b.id = i.batch_id LEFT JOIN stock_serial s ON s.id = i.serial_id WHERE i.count_id = $1
       ORDER BY lower(p.name), i.state, b.number, s.number`, [n.id, n.blind && n.status === "open"])).rows;
    return { ...n, items };
  }));
  app.put("/api/v1/stock/counts/:id/items", {
    config: write, schema: meta("Zählergebnisse speichern; verlangt If-Match. Nicht erwartete Artikel lassen sich ergänzen.", {
      params: idParams, body: { type: "object", additionalProperties: false, properties: {
        counted: { type: "array", maxItems: 1000, items: { type: "object", additionalProperties: false, required: ["id", "quantity"], properties: { id: uuid, quantity: { anyOf: [quantitySchema, { type: "null" }] }, reason: noteSchema } } },
        found: { type: "object", additionalProperties: false, required: ["productId"], properties: { productId: uuid, quantity: quantitySchema, state: { type: "string", enum: FREE_STATES }, serial: { type: "string", maxLength: 100 }, batch: batchSchema, reason: noteSchema } } } },
    }),
  }, async (req) => {
    const p = requirePrincipal(req);
    const b = req.body as { counted?: { id: string; quantity: string | null; reason?: string }[]; found?: Found };
    return db.asPrincipal(p, async (c) => {
      const count = await lockCount(c, idOf(req));
      assertVersion(req.headers["if-match"], count.version);
      const name = await actorName(c, p);
      for (const x of b.counted ?? []) await writeCounted(c, count.id, x, name);
      if (b.found) await addFound(c, p, count.id, b.found, name);
      return (await c.query("UPDATE stock_count SET updated_at = now() WHERE id = $1 RETURNING version", [count.id])).rows[0];
    });
  });
  app.post("/api/v1/stock/counts/:id/post", {
    config: write, schema: meta("Inventur buchen: Differenzen verlangen einen Grund und werden zu Bewegungen; verlangt If-Match", { params: idParams }),
  }, async (req) => {
    const p = requirePrincipal(req);
    // Änderungen am Bestand seit der Zählung werden gespeichert und gemeldet; gebucht wird erst nach erneuter Zählung
    const result = await db.asPrincipal(p, async (c) => {
      const count = await lockCount(c, idOf(req));
      assertVersion(req.headers["if-match"], count.version);
      if (count.status !== "open") throw new AppError(409, "DOCUMENT_FINAL");
      await c.query("SELECT 1 FROM stock_balance WHERE location_id = $1 ORDER BY product_id, id FOR SHARE", [count.location_id]);
      if (await refreshCount(c, p, count)) { await c.query("UPDATE stock_count SET updated_at = now() WHERE id = $1", [count.id]); return null; }
      const items = (await c.query("SELECT id, product_id, state, owner_id, batch_id, serial_id, expected_quantity::text AS expected, counted_quantity::text AS counted, reason FROM stock_count_item WHERE count_id = $1", [count.id])).rows;
      if (items.some((i) => i.counted === null)) throw new AppError(409, "COUNT_INCOMPLETE");
      const different = items.filter((i) => compare(i.counted, i.expected) !== 0);
      if (different.some((i) => !i.reason.trim())) throw new AppError(422, "REASON_REQUIRED");
      // Welche Reservierung bei Fehlmengen entfällt, entscheidet ein Mensch am Auftrag
      if (different.some((i) => i.state === "reserved")) throw new AppError(409, "COUNT_RESERVED");
      await book(c, p, different.map((i): Booking => {
        const gain = compare(i.counted, i.expected) > 0, place: Place = { locationId: count.location_id, state: i.state };
        return { kind: gain ? "inventory_gain" : "inventory_loss", productId: i.product_id, quantity: subtract(gain ? i.counted : i.expected, gain ? i.expected : i.counted), from: gain ? null : place, to: gain ? place : null, serialId: i.serial_id, batchId: i.batch_id,
          ownerId: i.owner_id, document: { type: "stock_count", id: count.id, itemId: i.id }, reason: i.reason, key: `stock_count:${i.id}` };
      }));
      await c.query("UPDATE stock_count SET status = 'posted', posted_at = now(), posted_by_name = $2 WHERE id = $1", [count.id, await actorName(c, p)]);
      return { differences: different.length, items: items.length };
    });
    if (!result) throw new AppError(409, "COUNT_OUTDATED");
    return result;
  });
  app.post("/api/v1/stock/counts/:id/cancel", { config: write, schema: meta("Zählliste verwerfen; verlangt If-Match", { params: idParams }) }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const count = await lockCount(c, idOf(req));
      assertVersion(req.headers["if-match"], count.version);
      if (count.status !== "open") throw new AppError(409, "DOCUMENT_FINAL");
      await c.query("UPDATE stock_count SET status = 'cancelled' WHERE id = $1", [count.id]);
    });
    return reply.code(204).send();
  });
}
