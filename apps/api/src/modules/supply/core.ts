import { add, compare, isWhole, lineAmount, multiply, negate, serialKey, subtract, type StockState, type TaxClass } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { EntitySet } from "../../odata/edm.ts";
import { addBillable, type DocumentRef } from "../erp.ts";
import { id, prop, text } from "../fields.ts";
import { uuid } from "../rest.ts";

// Gemeinsame Bausteine für Einkauf und Lager. Jede Bestandsänderung läuft über `book`; Saldo und Exemplare schreibt die Datenbank.

export type MovementKind =
  | "receipt" | "opening" | "delivery_return" | "issue_return" | "inventory_gain" | "custody_in"
  | "delivery" | "issue_service" | "issue_consumable" | "issue_warranty" | "loss" | "scrap" | "supplier_return" | "inventory_loss" | "custody_out"
  | "transfer" | "state_change" | "reserve" | "release" | "reversal";
export interface Place { locationId: string; state: StockState }
export interface Booking {
  kind: MovementKind;
  productId: string;
  quantity: string;
  from?: Place | null;
  to?: Place | null;
  serialId?: string | null;
  batchId?: string | null;
  ownerId?: string | null;
  partnerId?: string | null;
  /** ohne Angabe ermittelt der Server die Kostenbasis aus Exemplar, Charge oder letztem Zugang */
  unitCost?: string | null;
  costBasis?: "document" | "manual" | undefined;
  document: DocumentRef;
  reason?: string;
  costCenterId?: string | null;
  originId?: string | null;
  reversesId?: string | null;
  /** Idempotenzschlüssel: dieselbe Belegposition bucht nie zweimal */
  key: string;
}
export interface Booked { id: string; key: string; quantity: string; unitCost: string | null }

const COST = `
  SELECT * FROM (
    SELECT 1 AS rank, s.unit_cost::text AS cost, 'serial' AS basis FROM stock_serial s WHERE s.id = $2
    UNION ALL (SELECT 2, m.unit_cost::text, 'batch' FROM stock_movement m WHERE m.batch_id = $3 AND m.kind IN ('receipt', 'opening') AND m.owner_id IS NULL ORDER BY m.seq DESC LIMIT 1)
    UNION ALL (SELECT 3, m.unit_cost::text, 'last_receipt' FROM stock_movement m WHERE m.product_id = $1 AND m.kind IN ('receipt', 'opening') AND m.owner_id IS NULL AND m.unit_cost IS NOT NULL ORDER BY m.seq DESC LIMIT 1)
    UNION ALL SELECT 4, p.purchase_price::text, 'list_price' FROM product p WHERE p.id = $1) x
  WHERE cost IS NOT NULL ORDER BY rank LIMIT 1`;

/** Schreibt Bewegungen in fester Reihenfolge (Artikel, Schlüssel), damit gleichzeitige Buchungen sich nicht gegenseitig blockieren. */
export async function book(c: Client, p: Principal, bookings: Booking[]): Promise<Booked[]> {
  const out: Booked[] = [];
  for (const b of [...bookings].sort((x, y) => (x.productId + x.key < y.productId + y.key ? -1 : 1))) {
    let cost = b.unitCost ?? null, basis: string = b.costBasis ?? (cost === null ? "none" : "document");
    if (b.unitCost === undefined && !b.ownerId) {
      const found = (await c.query(COST, [b.productId, b.serialId ?? null, b.batchId ?? null])).rows[0];
      if (found) [cost, basis] = [found.cost, found.basis];
    }
    const { rows } = await c.query(
      `INSERT INTO stock_movement (tenant_id, kind, product_id, quantity, unit, from_location_id, from_state, to_location_id, to_state, owner_id, serial_id, batch_id, partner_id, unit_cost, cost_basis,
         document_type, document_id, document_item_id, cost_center_id, reason, origin_id, reverses_id, idempotency_key)
       SELECT $1,$2,id,$4,unit,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22 FROM product WHERE id = $3 RETURNING id`,
      [p.tenantId, b.kind, b.productId, b.quantity, b.from?.locationId ?? null, b.from?.state ?? null, b.to?.locationId ?? null, b.to?.state ?? null, b.ownerId ?? null, b.serialId ?? null, b.batchId ?? null,
        b.partnerId ?? null, cost, basis, b.document.type, b.document.id, b.document.itemId ?? null, b.costCenterId ?? null, b.reason?.trim() ?? "", b.originId ?? null, b.reversesId ?? null, b.key]);
    if (!rows[0]) throw new AppError(409, "REFERENCE_INVALID");
    out.push({ id: rows[0].id, key: b.key, quantity: b.quantity, unitCost: cost });
  }
  return out;
}

/** Bucht eine Bewegung durch ihre Gegenbewegung zurück; je Bewegung höchstens einmal. */
export async function reverseMovement(c: Client, p: Principal, movementId: string, document: DocumentRef, reason: string): Promise<Booked> {
  const m = (await c.query("SELECT *, quantity::text AS quantity, unit_cost::text AS unit_cost FROM stock_movement WHERE id = $1", [movementId])).rows[0];
  if (!m) throw new AppError(404, "NOT_FOUND");
  if (m.kind === "reversal" || (await c.query("SELECT 1 FROM stock_movement WHERE reverses_id = $1", [movementId])).rowCount) throw new AppError(409, "MOVEMENT_REVERSED");
  const place = (location: string | null, state: StockState): Place | null => (location ? { locationId: location, state } : null);
  const [done] = await book(c, p, [{
    kind: "reversal", productId: m.product_id, quantity: m.quantity, from: place(m.to_location_id, m.to_state), to: place(m.from_location_id, m.from_state), serialId: m.serial_id, batchId: m.batch_id, ownerId: m.owner_id,
    partnerId: m.partner_id, unitCost: m.unit_cost, document, reason, reversesId: m.id, key: `reversal:${m.id}`,
  }]);
  return done!;
}

/** Führt einen Befehl mit der UUID des Aufrufers genau einmal aus; eine Wiederholung liefert das erste Ergebnis. */
export async function once<T extends object>(c: Client, p: Principal, operationId: string, action: string, payload: object, run: () => Promise<T>): Promise<T> {
  const body = JSON.stringify(payload);
  const fresh = await c.query("INSERT INTO supply_operation (id, tenant_id, user_id, action, payload) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [operationId, p.tenantId, p.userId, action, body]);
  if (!fresh.rowCount) {
    const known = (await c.query("SELECT result, action = $2 AND payload = $3::jsonb AS same FROM supply_operation WHERE id = $1", [operationId, action, body])).rows[0];
    if (!known?.same) throw new AppError(409, "OPERATION_REUSED");
    return known.result as T;
  }
  const result = await run();
  await c.query("UPDATE supply_operation SET result = $2 WHERE id = $1", [operationId, JSON.stringify(result)]);
  return result;
}

export const today = async (c: Client): Promise<string> => (await c.query("SELECT (now() AT TIME ZONE 'Europe/Berlin')::date::text AS day")).rows[0].day;
export const actorName = async (c: Client, p: Principal): Promise<string> => (await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0]?.display_name ?? "System";
export const invalid = (field: string, code = "INVALID_VALUE") => validationError([{ field, code }]);
export const requirePermission = (p: Principal, permission: string) => { if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN"); };

export interface StockProduct { manufacturer_number: string; id: string; number: string; name: string; description: string; unit: string; unit_code: string; tracking: "none" | "serial" | "batch"; stocked: boolean; sales_price: string; purchase_price: string | null; tax_class: TaxClass; purchase_text: string }
export async function loadProduct(c: Client, productId: string): Promise<StockProduct> {
  const { rows } = await c.query("SELECT id, number, name, description, unit, unit_code, tracking, stocked, sales_price::text, purchase_price::text, tax_class, purchase_text, manufacturer_number FROM product WHERE id = $1", [productId]);
  if (!rows[0]) throw new AppError(409, "REFERENCE_INVALID");
  return rows[0];
}
/** Lagerort einer bestimmten Art, z. B. Transit oder Quarantäne */
export async function locationOfKind(c: Client, kind: string): Promise<string> {
  const { rows } = await c.query("SELECT id FROM stock_location WHERE kind = $1 AND active ORDER BY code LIMIT 1", [kind]);
  if (!rows[0]) throw new AppError(409, "LOCATION_MISSING");
  return rows[0].id;
}

// ── Seriennummern und Chargen ──
function cleanSerials(numbers: string[], quantity: string): string[] {
  const list = numbers.map((n) => n.trim()).filter(Boolean);
  if (!isWhole(quantity) || compare(quantity, String(list.length)) !== 0) throw invalid("serials", "SERIAL_COUNT");
  if (new Set(list.map(serialKey)).size !== list.length) throw invalid("serials", "SERIAL_DUPLICATE");
  return list;
}
/** Legt Exemplare für einen Zugang an. Bekannte Nummern sind nur zulässig, wenn das Exemplar den Bestand verlassen hat und zu uns zurückkommt. */
export async function newSerials(c: Client, p: Principal, productId: string, numbers: string[], quantity: string, warrantyUntil?: string | null): Promise<string[]> {
  const ids: string[] = [];
  for (const number of cleanSerials(numbers, quantity)) {
    const created = await c.query("INSERT INTO stock_serial (tenant_id, product_id, number, warranty_until) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id", [p.tenantId, productId, number, warrantyUntil ?? null]);
    if (created.rows[0]) { ids.push(created.rows[0].id); continue; }
    const known = (await c.query("SELECT id, status FROM stock_serial WHERE product_id = $1 AND upper(regexp_replace(number, '\\s', '', 'g')) = $2", [productId, serialKey(number)])).rows[0];
    if (!known || !["new", "voided", "returned_supplier"].includes(known.status)) throw new AppError(409, "SERIAL_DUPLICATE", { hint: number });
    ids.push(known.id);
  }
  return ids;
}
export async function findSerials(c: Client, productId: string, numbers: string[], quantity: string): Promise<string[]> {
  const list = cleanSerials(numbers, quantity);
  const { rows } = await c.query("SELECT id, upper(regexp_replace(number, '\\s', '', 'g')) AS key FROM stock_serial WHERE product_id = $1 AND upper(regexp_replace(number, '\\s', '', 'g')) = ANY($2)", [productId, list.map(serialKey)]);
  const known = new Map(rows.map((r) => [r.key as string, r.id as string]));
  return list.map((n) => { const found = known.get(serialKey(n)); if (!found) throw new AppError(409, "SERIAL_UNKNOWN", { hint: n }); return found; });
}
export interface BatchInput { number: string; expiresOn?: string | null | undefined }
export async function batchId(c: Client, p: Principal, productId: string, batch: BatchInput | undefined): Promise<string> {
  if (!batch?.number.trim()) throw invalid("batch", "REQUIRED");
  await c.query("INSERT INTO stock_batch (tenant_id, product_id, number, expires_on) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [p.tenantId, productId, batch.number.trim(), batch.expiresOn ?? null]);
  return (await c.query("SELECT id FROM stock_batch WHERE product_id = $1 AND upper(regexp_replace(number, '\\s', '', 'g')) = $2", [productId, serialKey(batch.number)])).rows[0].id;
}

// ── Reservierung und Entnahme ──
export interface Demand { salesItemId?: string | null; serviceOrderId?: string | null; repairOrderId?: string | null }
export interface Pick { locationId: string; batchId: string | null; serialId: string | null; quantity: string }
const demandFilter = (d: Demand) => [d.salesItemId ?? null, d.serviceOrderId ?? null, d.repairOrderId ?? null];
const OPEN_FOR = "open_quantity > 0 AND (sales_item_id = $1 OR service_order_id = $2 OR repair_order_id = $3)";

/** Vorschlag, woher verfügbarer eigener Bestand kommt: erst der Standardort, dann Lager vor Fahrzeug, ältere Chargen und Exemplare zuerst. */
export async function suggestPicks(c: Client, product: StockProduct, quantity: string, locationId?: string | null): Promise<Pick[]> {
  const order = `ORDER BY (l.id = coalesce((SELECT location_id FROM product_planning WHERE product_id = $1), (SELECT default_location_id FROM supply_settings LIMIT 1))) DESC NULLS LAST, l.kind = 'vehicle', l.code`;
  const place = "($2::uuid IS NULL AND l.kind NOT IN ('transit', 'quarantine') OR l.id = $2)";
  const rows: Pick[] = product.tracking === "serial"
    ? (await c.query(`SELECT s.location_id AS "locationId", NULL AS "batchId", s.id AS "serialId", '1' AS quantity FROM stock_serial s JOIN stock_location l ON l.id = s.location_id
        WHERE s.product_id = $1 AND s.state = 'available' AND s.owner_id IS NULL AND ${place} ${order}, s.created_at, s.number LIMIT ceil($3::numeric)::int`, [product.id, locationId ?? null, quantity])).rows
    : (await c.query(`SELECT b.location_id AS "locationId", b.batch_id AS "batchId", NULL AS "serialId", b.quantity::text AS quantity FROM stock_balance b JOIN stock_location l ON l.id = b.location_id LEFT JOIN stock_batch x ON x.id = b.batch_id
        WHERE b.product_id = $1 AND b.state = 'available' AND b.owner_id IS NULL AND b.quantity > 0 AND ${place} ${order}, x.expires_on NULLS LAST, b.quantity DESC`, [product.id, locationId ?? null])).rows;
  const picks: Pick[] = [];
  let rest = quantity;
  for (const r of rows) {
    if (compare(rest, "0") <= 0) break;
    const take = compare(r.quantity, rest) > 0 ? rest : r.quantity;
    if (product.tracking === "serial" && compare(rest, "1") < 0) break;
    picks.push({ ...r, quantity: take });
    rest = subtract(rest, take);
  }
  return picks;
}

/** Reserviert verfügbaren Bestand für eine Auftragsposition, einen Serviceauftrag oder eine Reparatur und liefert die reservierte Menge. */
export async function reserveStock(c: Client, p: Principal, product: StockProduct, quantity: string, demand: Demand, partnerId: string, document: DocumentRef, picks?: Pick[]): Promise<string> {
  let reserved = "0";
  for (const pick of picks ?? (await suggestPicks(c, product, quantity))) {
    const { rows } = await c.query(
      `INSERT INTO stock_reservation (tenant_id, partner_id, product_id, location_id, serial_id, batch_id, quantity, open_quantity, sales_item_id, service_order_id, repair_order_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10) RETURNING id`,
      [p.tenantId, partnerId, product.id, pick.locationId, pick.serialId, pick.batchId, pick.quantity, ...demandFilter(demand)]);
    await book(c, p, [{
      kind: "reserve", productId: product.id, quantity: pick.quantity, from: { locationId: pick.locationId, state: "available" }, to: { locationId: pick.locationId, state: "reserved" }, serialId: pick.serialId, batchId: pick.batchId,
      partnerId, document, key: `reserve:${rows[0].id}`,
    }]);
    reserved = add(reserved, pick.quantity);
  }
  return reserved;
}

interface Reservation { id: string; product_id: string; partner_id: string; location_id: string; batch_id: string | null; serial_id: string | null; open: string; version: number; sales_item_id: string | null; service_order_id: string | null; repair_order_id: string | null }
const RESERVATION = "SELECT id, product_id, partner_id, location_id, batch_id, serial_id, open_quantity::text AS open, version, sales_item_id, service_order_id, repair_order_id FROM stock_reservation";
export async function openReservations(c: Client, demand: Demand, productId?: string): Promise<Reservation[]> {
  return (await c.query(`${RESERVATION} WHERE ${OPEN_FOR} AND ($4::uuid IS NULL OR product_id = $4) ORDER BY created_at, id FOR UPDATE`, [...demandFilter(demand), productId ?? null])).rows;
}
export async function lockReservation(c: Client, reservationId: string): Promise<Reservation> {
  const { rows } = await c.query(`${RESERVATION} WHERE id = $1 FOR UPDATE`, [reservationId]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  return rows[0];
}
const documentOf = async (c: Client, r: Reservation): Promise<DocumentRef> => (r.service_order_id
  ? { type: "service_order", id: r.service_order_id }
  : r.repair_order_id ? { type: "repair", id: r.repair_order_id }
  : { type: "order", id: (await c.query("SELECT document_id FROM sales_item WHERE id = $1", [r.sales_item_id])).rows[0].document_id, itemId: r.sales_item_id });
/** Gibt reservierten Bestand wieder frei. */
export async function releaseReservation(c: Client, p: Principal, r: Reservation, quantity = r.open): Promise<void> {
  if (compare(r.open, "0") <= 0) return;
  await c.query("UPDATE stock_reservation SET open_quantity = open_quantity - $2 WHERE id = $1", [r.id, quantity]);
  await book(c, p, [{
    kind: "release", productId: r.product_id, quantity, from: { locationId: r.location_id, state: "reserved" }, to: { locationId: r.location_id, state: "available" }, serialId: r.serial_id, batchId: r.batch_id,
    partnerId: r.partner_id, document: await documentOf(c, r), key: `release:${r.id}:${r.version}`,
  }]);
}

/**
 * Entnimmt Bestand endgültig. Reservierte Mengen dieses Bedarfs werden zuerst verbraucht, der Rest kommt aus dem verfügbaren Bestand desselben Ortes.
 * Jede Bewegung trägt den Schlüssel der Belegposition; eine zweite Buchung derselben Position scheitert in der Datenbank.
 */
export async function takeStock(c: Client, p: Principal, take: {
  kind: MovementKind; product: StockProduct; quantity: string; locationId: string; batchId?: string | null; serialIds?: string[]; demand: Demand; partnerId: string; document: DocumentRef; reason?: string; key: string;
}): Promise<Booked[]> {
  const { product, demand } = take;
  const bookings: Booking[] = [];
  const line = (quantity: string, state: StockState, key: string, serialId: string | null = null): Booking => ({
    kind: take.kind, productId: product.id, quantity, from: { locationId: take.locationId, state }, serialId, batchId: take.batchId ?? null, partnerId: take.partnerId, document: take.document, reason: take.reason ?? "", key: `${take.key}:${key}`,
  });
  const consume = (r: Reservation, quantity: string) => c.query("UPDATE stock_reservation SET open_quantity = open_quantity - $2 WHERE id = $1", [r.id, quantity]);
  let own = demand.salesItemId || demand.serviceOrderId || demand.repairOrderId ? await openReservations(c, demand, product.id) : [];
  if (product.tracking === "serial") {
    const serials = take.serialIds ?? [];
    if (compare(take.quantity, String(serials.length)) !== 0) throw invalid("serials", "SERIAL_COUNT");
    for (const serialId of serials) {
      const reserved = own.find((r) => r.serial_id === serialId);
      if (reserved) { await consume(reserved, "1"); own = own.filter((r) => r !== reserved); }
      bookings.push(line("1", reserved ? "reserved" : "available", serialId, serialId));
    }
    // Statt eines reservierten wurde ein anderes Exemplar entnommen: die überzähligen Reservierungen entfallen
    for (const r of own.slice(0, bookings.filter((b) => b.from!.state === "available").length)) await releaseReservation(c, p, r);
  } else {
    let rest = take.quantity;
    for (const r of own.filter((x) => x.location_id === take.locationId && x.batch_id === (take.batchId ?? null))) {
      if (compare(rest, "0") <= 0) break;
      const part = compare(r.open, rest) > 0 ? rest : r.open;
      await consume(r, part);
      bookings.push(line(part, "reserved", r.id));
      rest = subtract(rest, part);
    }
    if (compare(rest, "0") > 0) bookings.push(line(rest, "available", "free"));
  }
  return book(c, p, bookings);
}

/** Gibt Reservierungen frei, die über den verbleibenden Bedarf einer Auftragsposition hinausgehen. */
export async function trimReservations(c: Client, p: Principal, salesItemId: string): Promise<void> {
  const need = (await c.query("SELECT open::text FROM sales_item_supply WHERE id = $1", [salesItemId])).rows[0]?.open ?? "0";
  const own = await openReservations(c, { salesItemId });
  let surplus = subtract(own.reduce((sum, r) => add(sum, r.open), "0"), need);
  for (const r of own.reverse()) {
    if (compare(surplus, "0") <= 0) return;
    const part = compare(r.open, surplus) > 0 ? surplus : r.open;
    await releaseReservation(c, p, r, part);
    surplus = subtract(surplus, part);
  }
}

/** Kosten mehrerer Bewegungen; null, sobald für eine keine Kostenbasis bekannt ist. */
export const totalCost = (booked: Booked[]): string | null =>
  booked.reduce<string | null>((sum, b) => (sum === null || b.unitCost === null ? null : add(sum, multiply([b.quantity, b.unitCost]))), "0.00");

/**
 * Nimmt eine Menge aus der Abrechnung zurück: offene Zeilen werden gekürzt oder entfallen, bereits übernommene erhalten eine negative Gegenzeile.
 * `source` ist die Herkunft der ursprünglichen Zeile, `counter` die der Rückgabe.
 */
export async function creditBillable(c: Client, p: Principal, source: { type: string; id: string }, counter: { type: string; id: string }, quantity: string, day: string): Promise<"none" | "reduced" | "cancelled" | "credited"> {
  const parts = (await c.query(
    `SELECT id, partner_id, status, reference_type, reference_id, reference_label, product_id, cost_center_id, name, description, quantity::text, unit, unit_code, unit_price::text, discount_percent::text, tax_class, cost_amount::text
     FROM billable_item WHERE source_type = $1 AND source_id = $2 AND (source_key = '' OR split_from IS NOT NULL) AND status <> 'cancelled' ORDER BY array_position(ARRAY['open', 'blocked', 'drafted', 'invoiced'], status), created_at, id FOR UPDATE`, [source.type, source.id])).rows;
  if (!parts.length) return "none";
  // Geteilte Leistung: zuerst offene Teile kürzen, erst der Rest wird gutgeschrieben
  let left = quantity, result: "none" | "reduced" | "cancelled" | "credited" = "none";
  for (const [n, b] of parts.entries()) {
    if (compare(left, "0") <= 0) break;
    const take = n === parts.length - 1 || compare(b.quantity, left) > 0 ? left : b.quantity as string;
    const done = await creditPart(c, p, b, { ...counter, key: result === "credited" ? `teil${n}` : "" }, take, day);
    result = done === "credited" || result === "none" ? done : result;
    left = subtract(left, take);
  }
  return result;
}
async function creditPart(c: Client, p: Principal, b: Record<string, any>, counter: { type: string; id: string; key: string }, quantity: string, day: string): Promise<"reduced" | "cancelled" | "credited"> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (["open", "blocked"].includes(b.status)) {
    const rest = subtract(b.quantity, quantity);
    if (compare(rest, "0") <= 0) { await c.query("UPDATE billable_item SET status = 'cancelled' WHERE id = $1", [b.id]); return "cancelled"; }
    await c.query("UPDATE billable_item SET quantity = $2, net_amount = $3, cost_amount = round(cost_amount * $2 / quantity, 2) WHERE id = $1", [b.id, rest, lineAmount(rest, b.unit_price, b.discount_percent)]);
    return "reduced";
  }
  const cost = b.cost_amount === null ? null : (await c.query("SELECT round(-$1::numeric * $2 / $3, 2)::text AS cost", [b.cost_amount, quantity, b.quantity])).rows[0].cost;
  await addBillable(c, p, {
    partnerId: b.partner_id, source: counter, ...(b.reference_id ? { reference: { type: b.reference_type, id: b.reference_id, label: b.reference_label } } : {}), productId: b.product_id, costCenterId: b.cost_center_id,
    name: b.name, description: `Rückgabe ${b.description}`.trim(), serviceFrom: day, serviceTo: day, quantity: negate(quantity), unit: b.unit, unitCode: b.unit_code, unitPrice: b.unit_price, discountPercent: b.discount_percent, taxClass: b.tax_class,
    costAmount: cost,
  });
  return "credited";
}

// ── OData und Schemas ──
/** Schreibgeschützte Liste über eine Ansicht der Datenbank */
export const listSet = (name: string, type: string, table: string, read: string, search: string[], defaultOrder: string, properties: EntitySet["properties"]): EntitySet =>
  ({ name, type, table, versioned: false, permissions: { read }, search, defaultOrder, properties: { ...id, ...properties }, navigations: {} });
export const guid = (column: string, more: object = {}) => prop(column, "Edm.Guid", { nullable: true, ...more });
export const day = (column: string) => prop(column, "Edm.Date", { nullable: true });
export const at = (column: string) => prop(column, "Edm.DateTimeOffset", { nullable: true });
export const int = (column: string) => prop(column, "Edm.Int32");
export const qty = (column: string, more: object = {}) => prop(column, "Edm.Decimal", { scale: 3, ...more });
export const money = (column: string, scale = 2, more: object = {}) => prop(column, "Edm.Decimal", { scale, nullable: true, ...more });
export const str = (column: string, length = 200) => text(column, length, { nullable: true });

export const quantitySchema = { type: "string", pattern: "^\\d{1,11}(\\.\\d{1,3})?$", description: "Menge als Zeichenkette, bis zu drei Nachkommastellen" } as const;
export const priceSchema = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,4})?$", description: "Preis als Zeichenkette, bis zu vier Nachkommastellen" } as const;
export const amountSchema = { type: "string", pattern: "^\\d{1,12}(\\.\\d{1,2})?$", description: "Betrag als Zeichenkette" } as const;
export const percentSchema = { type: "string", pattern: "^\\d{1,3}(\\.\\d{1,2})?$" } as const;
export const serialsSchema = { type: "array", maxItems: 500, items: { type: "string", maxLength: 100 } } as const;
export const batchSchema = { type: "object", required: ["number"], additionalProperties: false, properties: { number: { type: "string", maxLength: 100 }, expiresOn: { type: ["string", "null"], format: "date" } } } as const;
export const noteSchema = { type: "string", maxLength: 2000 } as const;
export const nullableUuid = { type: ["string", "null"], format: "uuid" } as const;
export const nullableDay = { type: ["string", "null"], format: "date" } as const;
export { uuid };

/** Nach dem Storno eines Kundenauftrags: zurückgelegte Ware wird frei, offene Bedarfe entfallen, Lieferentwürfe nur für ihn werden verworfen. */
export async function dropOrder(c: Client, p: Principal, orderId: string) {
  await c.query("UPDATE delivery SET status = 'cancelled' WHERE sales_document_id = $1 AND kind = 'delivery' AND status IN ('draft', 'picked') AND NOT EXISTS (SELECT 1 FROM delivery_order o WHERE o.delivery_id = delivery.id AND o.sales_document_id <> $1)", [orderId]);
  for (const { id: salesItemId } of (await c.query("SELECT id FROM sales_item WHERE document_id = $1", [orderId])).rows) for (const r of await openReservations(c, { salesItemId })) await releaseReservation(c, p, r);
  await c.query("UPDATE purchase_request SET status = 'cancelled' WHERE status = 'open' AND sales_item_id IN (SELECT id FROM sales_item WHERE document_id = $1)", [orderId]);
}

/** Angaben zum Lieferanten für die Kopfdaten einer Seite; verlangt `business_partner b` */
export const SUPPLIER_HEAD = `b.supplier_number AS "supplierNumber", b.phone AS "supplierPhone", b.email AS "supplierMail", (SELECT concat_ws(E'\\n', nullif(a.street, ''), nullif(trim(a.postal_code || ' ' || a.city), ''))
  FROM site a WHERE a.tenant_id = b.tenant_id AND a.partner_id = b.id ORDER BY a.is_primary DESC, a.created_at LIMIT 1) AS "supplierAddress"`;
