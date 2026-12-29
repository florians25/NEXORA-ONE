import type { FastifyInstance } from "fastify";
import { add, compare, isQuantity, isWhole, serialKey, type StockState } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { requirePrincipal } from "../auth.ts";
import { linkDocuments } from "../erp.ts";
import { flag, nextNumber } from "../fields.ts";
import { UNPRICED } from "../form.ts";
import { createRepair } from "../repair/orders.ts";
import { recipient, sendPdf } from "../repair/papers.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { lockDocument } from "../sales/documents.ts";
import { actorName, at, book, day, findSerials, guid, int, invalid, listSet, loadProduct, locationOfKind, noteSchema, nullableDay, nullableUuid, once, quantitySchema, requirePermission, reserveStock, reverseMovement, serialsSchema, str, today, type MovementKind } from "./core.ts";
import { completeDelivery, resolveLines, returnDelivery } from "./deliveries.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, storedPaper, storePaper, type PaperContent } from "./pdf.ts";
import { lockPurchase, refreshOrder, returnToSupplier } from "./purchasing.ts";

/**
 * Reklamationen und Retouren zu verkaufter, eingekaufter oder gelagerter Ware.
 * Dieses Modul bucht nichts selbst, was es schon gibt: Rücknahme, Gutschrift und Ersatz laufen über die Lieferung, Rücksendungen über die Bestellung.
 * Bis zur Entscheidung liegt angekommene Ware als Eigentum des Kunden im Lager. So kann sie auch abgelehnt zurückgehen oder in die Werkstatt.
 */
export const CLAIM_REASONS = ["defective", "wrong_item", "damaged_in_transit", "not_as_described", "not_wanted", "surplus"] as const;
const WISHES = ["replacement", "credit", "repair", "none"] as const;
const OUTCOMES = ["replacement", "credit", "repair", "rejected"] as const;
type Outcome = (typeof OUTCOMES)[number];
type State = Exclude<StockState, "reserved">;
const REASON: Record<string, string> = { defective: "Defekt", wrong_item: "Falsche Ware", damaged_in_transit: "Transportschaden", not_as_described: "Nicht wie beschrieben", not_wanted: "Nicht gewünscht", surplus: "Zu viel geliefert" };
const WISH: Record<string, string> = { replacement: "Ersatzlieferung", credit: "Gutschrift", repair: "Reparatur", none: "Noch offen" };

export const claimModel: Model = {
  Claims: listSet("Claims", "Claim", "claim_list", "stock.read", ["Number", "PartnerName", "Goods", "Serials", "PartnerReference", "DocumentNumber"], "CreatedAt desc", {
    Number: str("number", 20), Side: str("side", 20), Status: str("status", 20), Reason: str("reason", 40), Wish: str("wish", 20), Outcome: str("outcome", 20), PartnerID: guid("partner_id"), PartnerName: str("partner_name"), ResponsibleID: guid("responsible_id"),
    ResponsibleName: str("responsible_name"), DueOn: day("due_on"), PartnerReference: str("partner_reference"), TrackingNumber: str("tracking_number"), DocumentNumber: str("document_number", 20), Items: int("items"), Goods: str("goods", 100000), Serials: str("serials", 100000),
    Open: flag("open"), Overdue: flag("overdue"), CreatedByName: str("created_by_name"), CreatedAt: at("created_at"), ClosedAt: at("closed_at"),
  }),
};

interface Claim {
  id: string; number: string; side: "customer" | "supplier"; partner_id: string; status: string; reason: string; description: string; wish: string; outcome: Outcome | null; order_id: string | null; task_id: string | null; source_id: string | null; partner_reference: string; version: number;
}
interface Item { id: string; product_id: string; name: string; quantity: string; unit: string; delivery_item_id: string | null; order_item_id: string | null; batch_id: string | null; location_id: string | null; state: State | null; delivery_id: string | null; sales_item_id: string | null; sales_document_id: string | null; serials: { id: string; number: string }[] }

async function lockClaim(c: Client, id: string, ifMatch: string | undefined): Promise<Claim> {
  const { rows } = await c.query("SELECT * FROM claim WHERE id = $1 FOR UPDATE", [id]);
  if (!rows[0]) throw new AppError(404, "NOT_FOUND");
  assertVersion(ifMatch, rows[0].version);
  return rows[0];
}
const expect = (k: Claim, side: Claim["side"], ...states: string[]) => { if (k.side !== side || !states.includes(k.status)) throw new AppError(409, "STATE_INVALID"); };
/** Kunden betreut das Lager, Lieferanten der Einkauf */
const mayWrite = (p: Principal, side: Claim["side"]) => requirePermission(p, side === "customer" ? "stock.write" : "purchase.write");
const loadItems = async (c: Client, claimId: string): Promise<Item[]> => (await c.query(
  `SELECT i.id, i.product_id, i.name, i.quantity::text, i.unit, i.delivery_item_id, i.order_item_id, i.batch_id, i.location_id, i.state, d.delivery_id, d.sales_item_id, s.document_id AS sales_document_id,
          ARRAY(SELECT json_build_object('id', n.id, 'number', n.number) FROM claim_item_serial x JOIN stock_serial n ON n.id = x.serial_id WHERE x.item_id = i.id ORDER BY n.number) AS serials
   FROM claim_item i LEFT JOIN delivery_item d ON d.id = i.delivery_item_id LEFT JOIN sales_item s ON s.id = d.sales_item_id WHERE i.claim_id = $1 ORDER BY i.position`, [claimId])).rows;
const logEvent = (c: Client, p: Principal, claimId: string, kind: string, text = "") => c.query("INSERT INTO claim_event (tenant_id, claim_id, kind, text) VALUES ($1,$2,$3,$4)", [p.tenantId, claimId, kind, text]);
const version = async (c: Client, id: string) => (await c.query("SELECT id, number, version, status FROM claim WHERE id = $1", [id])).rows[0] as { id: string; number: string; version: number; status: string };
const reasonText = (k: Claim) => [`${k.number} ${REASON[k.reason]}`, k.description].filter(Boolean).join(": ");

// ── Woher die Ware stammt ──
/** Mengen, die schon in einer laufenden Reklamation stecken. Was zurückgenommen ist, zählt bei der Lieferung selbst. */
const BUSY = "(k.status IN ('open', 'received') OR k.status = 'decided' AND k.outcome IN ('repair', 'rejected'))";
export interface Source {
  itemId: string; documentId: string; documentNumber: string; partnerId: string; partnerName: string; productId: string; productNumber: string; name: string; unit: string; tracking: string; quantity: string; free: string;
  day: string; days: number; serials: { id: string; number: string }[]; matched: string[]; wanted: string | null;
}
interface Query { side: Claim["side"]; deliveryId?: string; salesDocumentId?: string; partnerId?: string; ticketId?: string; serialId?: string; productId?: string; receiptId?: string; orderId?: string; claimId?: string; itemIds?: string[]; q?: string }

/** Gelieferte Positionen eines Kunden, die sich noch reklamieren lassen; neueste zuerst. `days` ist die reine Zeit seit der Übergabe. */
async function customerSources(c: Client, q: Query): Promise<Source[]> {
  const { rows } = await c.query(
    `SELECT i.id AS "itemId", d.id AS "documentId", d.number AS "documentNumber", d.partner_id AS "partnerId", b.name AS "partnerName", p.id AS "productId", p.number AS "productNumber", i.name, i.unit, p.tracking, i.quantity::text, z.free::numeric(14,3)::text, h.day::text, t.today - h.day AS days, s.serials,
            CASE WHEN $5::uuid IS NULL THEN '{}' ELSE ARRAY[$5::text] END AS matched, NULL AS wanted
     FROM delivery_item i JOIN delivery d ON d.id = i.delivery_id JOIN business_partner b ON b.id = d.partner_id JOIN product p ON p.id = i.product_id LEFT JOIN sales_item w ON w.id = i.sales_item_id LEFT JOIN delivery_handover o ON o.delivery_id = d.id
     CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'Europe/Berlin')::date AS today) t CROSS JOIN LATERAL (SELECT coalesce((o.handed_over_at AT TIME ZONE 'Europe/Berlin')::date, d.delivered_on) AS day) h
     CROSS JOIN LATERAL (SELECT coalesce(json_agg(json_build_object('id', n.id, 'number', n.number) ORDER BY n.number), '[]') AS serials, count(*) AS count FROM delivery_item_serial x JOIN stock_serial n ON n.id = x.serial_id
       WHERE x.item_id = i.id AND n.partner_id = d.partner_id AND n.location_id IS NULL AND n.status IN ('delivered', 'installed') AND NOT EXISTS (SELECT 1 FROM claim_item_serial y JOIN claim_item j ON j.id = y.item_id JOIN claim k ON k.id = j.claim_id WHERE y.serial_id = n.id AND k.side = 'customer' AND ${BUSY})) s
     CROSS JOIN LATERAL (SELECT least(i.quantity - (SELECT coalesce(sum(r.quantity), 0) FROM delivery_item r JOIN delivery g ON g.id = r.delivery_id WHERE r.returns_item_id = i.id AND g.status = 'posted')
       - (SELECT coalesce(sum(j.quantity), 0) FROM claim_item j JOIN claim k ON k.id = j.claim_id WHERE j.delivery_item_id = i.id AND ${BUSY}), CASE WHEN p.tracking = 'serial' THEN s.count END) AS free) z
     WHERE d.kind = 'delivery' AND d.status = 'posted' AND z.free > 0 AND ($1::uuid IS NULL OR d.id = $1) AND ($2::uuid IS NULL OR w.document_id = $2) AND ($3::uuid IS NULL OR d.partner_id = $3) AND ($4::uuid IS NULL OR d.partner_id = (SELECT partner_id FROM task WHERE id = $4))
       AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM delivery_item_serial x JOIN stock_serial n ON n.id = x.serial_id WHERE x.item_id = i.id AND x.serial_id = $5 AND n.partner_id = d.partner_id)) AND ($6::uuid IS NULL OR p.id = $6) AND ($7::uuid[] IS NULL OR i.id = ANY($7))
       AND ($8::text IS NULL OR strpos(lower(concat_ws(' ', d.number, i.name, p.number)), lower($8)) > 0 OR EXISTS (SELECT 1 FROM delivery_item_serial x JOIN stock_serial n ON n.id = x.serial_id WHERE x.item_id = i.id AND lower(n.number) = lower($8)))
     ORDER BY d.delivered_on DESC, d.number DESC, i.position LIMIT 300`,
    [q.deliveryId ?? null, q.salesDocumentId ?? null, q.partnerId ?? null, q.ticketId ?? null, q.serialId ?? null, q.productId ?? null, q.itemIds ?? null, q.q?.trim() || null]);
  return rows;
}
/** Bestellpositionen, aus denen Ware stammt; zuerst die, zu der die gesuchte Seriennummer eintraf, dann die neuesten Eingänge. */
async function supplierSources(c: Client, q: Query): Promise<Source[]> {
  const claimed = q.claimId ? (await c.query("SELECT i.product_id, i.quantity::text, ARRAY(SELECT serial_id::text FROM claim_item_serial x WHERE x.item_id = i.id) AS serials FROM claim_item i WHERE i.claim_id = $1", [q.claimId])).rows as { product_id: string; quantity: string; serials: string[] }[] : [];
  const serials = q.serialId ? [q.serialId] : claimed.flatMap((x) => x.serials), products = q.productId ? [q.productId] : claimed.length ? claimed.map((x) => x.product_id) : null;
  const { rows } = await c.query(
    `SELECT i.id AS "itemId", o.id AS "documentId", o.number AS "documentNumber", o.supplier_id AS "partnerId", b.name AS "partnerName", p.id AS "productId", p.number AS "productNumber", i.name, i.unit, p.tracking, g.received::text AS quantity, z.free::numeric(14,3)::text, r.day::text, t.today - r.day AS days, s.serials, s.matched, NULL AS wanted
     FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id JOIN business_partner b ON b.id = o.supplier_id JOIN product p ON p.id = i.product_id AND p.stocked JOIN purchase_order_item_progress g ON g.id = i.id
     CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'Europe/Berlin')::date AS today) t CROSS JOIN LATERAL (SELECT max(h.delivered_on) AS day FROM goods_receipt_item x JOIN goods_receipt h ON h.id = x.receipt_id WHERE x.order_item_id = i.id AND h.kind = 'receipt') r
     CROSS JOIN LATERAL (SELECT coalesce(json_agg(json_build_object('id', n.id, 'number', n.number) ORDER BY n.number), '[]') AS serials, count(*) AS count, coalesce(array_agg(n.id::text) FILTER (WHERE n.id = ANY($1::uuid[])), '{}') AS matched FROM stock_serial n
       WHERE n.product_id = p.id AND n.location_id IS NOT NULL AND n.owner_id IS NULL AND EXISTS (SELECT 1 FROM stock_movement m JOIN goods_receipt_item x ON x.id = m.document_item_id WHERE m.serial_id = n.id AND m.document_type = 'goods_receipt' AND m.kind = 'receipt' AND x.order_item_id = i.id)
         AND NOT EXISTS (SELECT 1 FROM claim_item_serial y JOIN claim_item j ON j.id = y.item_id JOIN claim k ON k.id = j.claim_id WHERE y.serial_id = n.id AND k.side = 'supplier' AND k.status = 'open')) s
     CROSS JOIN LATERAL (SELECT least(g.received - g.returned - (SELECT coalesce(sum(j.quantity), 0) FROM claim_item j JOIN claim k ON k.id = j.claim_id WHERE j.order_item_id = i.id AND k.status = 'open'), CASE WHEN p.tracking = 'serial' THEN s.count END) AS free) z
     WHERE o.status IN ('ordered', 'completed') AND z.free > 0 AND ($2::uuid[] IS NULL OR p.id = ANY($2)) AND ($3::uuid IS NULL OR o.id = $3) AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM goods_receipt_item x WHERE x.receipt_id = $4 AND x.order_item_id = i.id)) AND ($5::uuid[] IS NULL OR i.id = ANY($5))
       AND ($6::uuid IS NULL OR $6 = ANY(s.matched::uuid[]))
       AND ($7::text IS NULL OR strpos(lower(concat_ws(' ', o.number, i.name, p.number, b.name)), lower($7)) > 0 OR EXISTS (SELECT 1 FROM json_array_elements(s.serials) x WHERE lower(x->>'number') = lower($7)))
     ORDER BY cardinality(s.matched) DESC, r.day DESC, o.number DESC, i.position LIMIT 100`,
    [serials, products, q.orderId ?? null, q.receiptId ?? null, q.itemIds ?? null, q.serialId ?? null, q.q?.trim() || null]);
  // Vorschlag: aus der ersten passenden Bestellung so viel, wie der Kunde reklamiert hat
  for (const x of claimed) {
    const first = rows.find((r) => r.documentId === rows[0].documentId && r.productId === x.product_id && r.wanted === null);
    if (first) first.wanted = x.serials.length ? first.matched.length ? `${first.matched.length}.000` : null : compare(x.quantity, first.free) > 0 ? first.free : x.quantity;
  }
  return rows;
}

// ── Anlegen ──
export interface ClaimInput {
  operationId: string; side: Claim["side"]; reason: string; description?: string; wish: string; dueOn?: string | null; responsibleId?: string | null; contactId?: string | null; ticketId?: string | null; sourceId?: string | null; partnerReference?: string;
  items: { itemId: string; quantity: string; serials?: string[] }[];
}
export async function createClaim(c: Client, p: Principal, b: ClaimInput): Promise<{ id: string; number: string; version: number }> {
  mayWrite(p, b.side);
  const customer = b.side === "customer", ids = b.items.map((i) => i.itemId);
  if (new Set(ids).size !== ids.length) throw invalid("items", "DUPLICATE");
  // Sperrt die Positionen, damit zwei Reklamationen dieselbe Menge nicht doppelt belegen
  await c.query(customer ? "SELECT pg_advisory_xact_lock(hashtextextended('claim' || x, 0)) FROM (SELECT unnest($1::text[]) AS x ORDER BY 1) y" : "SELECT id FROM purchase_order WHERE id IN (SELECT order_id FROM purchase_order_item WHERE id = ANY($1::uuid[])) ORDER BY id FOR UPDATE", [ids]);
  const sources = await (customer ? customerSources : supplierSources)(c, { side: b.side, itemIds: ids });
  const chosen = b.items.map((x, index) => {
    const from = sources.find((s) => s.itemId === x.itemId);
    if (!from) throw invalid(`items/${index}/itemId`, "CLAIM_NOTHING_LEFT");
    if (!isQuantity(x.quantity) || compare(x.quantity, "0") <= 0 || (from.tracking === "serial" && !isWhole(x.quantity))) throw invalid(`items/${index}/quantity`);
    if (compare(x.quantity, from.free) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    const serials = from.tracking !== "serial" ? [] : (x.serials ?? []).map((n) => {
      const found = from.serials.find((s) => serialKey(s.number) === serialKey(n));
      if (!found) throw invalid(`items/${index}/serials`, "SERIAL_UNKNOWN");
      return found.id;
    });
    if (from.tracking === "serial" && (compare(x.quantity, String(new Set(serials).size)) !== 0 || serials.length !== new Set(serials).size)) throw invalid(`items/${index}/serials`, "SERIAL_COUNT");
    return { from, quantity: x.quantity, serials };
  });
  const head = chosen[0]!.from, documents = [...new Set(chosen.map((x) => x.from.documentId))];
  if (chosen.some((x) => x.from.partnerId !== head.partnerId) || (!customer && documents.length > 1)) throw invalid("items", "CLAIM_MIXED");
  if (b.dueOn && b.dueOn < (await today(c))) throw invalid("dueOn");
  let source: Claim | undefined;
  if (b.sourceId) {
    source = (await c.query("SELECT * FROM claim WHERE id = $1 FOR UPDATE", [b.sourceId])).rows[0];
    if (customer || !source || source.side !== "customer") throw invalid("sourceId", "REFERENCE_INVALID");
    if (!["decided", "done"].includes(source.status) || !["replacement", "credit"].includes(source.outcome ?? "")) throw new AppError(409, "CLAIM_UNDECIDED");
    if ((await c.query("SELECT 1 FROM claim WHERE source_id = $1 AND status <> 'cancelled'", [source.id])).rowCount) throw new AppError(409, "DUPLICATE");
  }
  const orders = customer ? (await c.query("SELECT DISTINCT s.document_id AS id FROM delivery_item i JOIN sales_item s ON s.id = i.sales_item_id WHERE i.id = ANY($1::uuid[])", [ids])).rows.map((r) => r.id as string) : [];
  const task = b.ticketId ?? null;
  if (task && !(await c.query("SELECT 1 FROM task WHERE id = $1 AND partner_id = $2", [task, head.partnerId])).rowCount) throw invalid("ticketId", "REFERENCE_INVALID");
  const number = await nextNumber(c, "claim");
  const { id } = (await c.query(
    `INSERT INTO claim (tenant_id, number, side, partner_id, contact_id, reason, description, wish, responsible_id, due_on, delivery_id, sales_document_id, order_id, task_id, source_id, partner_reference) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [p.tenantId, number, b.side, head.partnerId, b.contactId ?? null, b.reason, b.description?.trim() ?? "", b.wish, b.responsibleId === undefined ? p.userId : b.responsibleId, b.dueOn ?? null, customer && documents.length === 1 ? documents[0] : null, orders.length === 1 ? orders[0] : null, customer ? null : head.documentId, task,
      source?.id ?? null, b.partnerReference?.trim() ?? ""])).rows[0] as { id: string };
  for (const [index, x] of chosen.entries()) {
    const line = (await c.query(
      `INSERT INTO claim_item (tenant_id, claim_id, position, product_id, name, quantity, unit, ${customer ? "delivery_item_id" : "order_item_id"}, batch_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,${customer ? "(SELECT batch_id FROM delivery_item WHERE id = $8)" : "NULL"}) RETURNING id`,
      [p.tenantId, id, index + 1, x.from.productId, x.from.name, x.quantity, x.from.unit, x.from.itemId])).rows[0].id as string;
    for (const serial of x.serials) await c.query("INSERT INTO claim_item_serial (tenant_id, item_id, serial_id) VALUES ($1,$2,$3)", [p.tenantId, line, serial]);
  }
  await logEvent(c, p, id, "created", b.description?.trim() ?? "");
  for (const document of documents) await linkDocuments(c, p, { type: customer ? "delivery" : "purchase_order", id: document }, { type: "claim", id });
  if (task) await linkDocuments(c, p, { type: "ticket", id: task }, { type: "claim", id });
  if (source) {
    await linkDocuments(c, p, { type: "claim", id: source.id }, { type: "claim", id });
    await logEvent(c, p, source.id, "passed_on", number);
  }
  return version(c, id);
}

// ── Kundenseite ──
/** Ware des Kunden ein- oder ausbuchen; sie gehört ihm, bis Ersatz oder Gutschrift entschieden ist */
async function custody(c: Client, p: Principal, k: Claim, items: Item[], direction: "in" | "out") {
  const kind: MovementKind = direction === "in" ? "custody_in" : "custody_out";
  await book(c, p, items.flatMap((i) => (i.serials.length ? i.serials.map((s) => s.id) : [null]).map((serialId) => {
    const place = { locationId: i.location_id!, state: i.state! };
    return { kind, productId: i.product_id, quantity: serialId ? "1" : i.quantity, ...(direction === "in" ? { to: place } : { from: place }), serialId, batchId: i.batch_id, ownerId: k.partner_id, partnerId: k.partner_id, document: { type: "claim", id: k.id, itemId: i.id }, reason: k.number, key: `claim:${i.id}:${direction}:${serialId ?? ""}` };
  })));
}
interface Arrival { operationId: string; state?: State; locationId?: string | null; items?: { id: string; quantity: string; serials?: string[] }[] }
async function arrive(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: Arrival) {
  const k = await lockClaim(c, id, ifMatch);
  expect(k, "customer", "open");
  const state = b.state ?? (["not_wanted", "surplus"].includes(k.reason) ? "available" : "defective"), short: string[] = [];
  const locationId = b.locationId ?? (state === "available" ? (await c.query("SELECT default_location_id AS id FROM supply_settings")).rows[0]?.id as string | null ?? null : await locationOfKind(c, "quarantine"));
  if (!locationId) throw invalid("locationId", "REQUIRED");
  // Es kam weniger als angekündigt: Weiter geht es mit dem, was da ist
  const before = await loadItems(c, k.id);
  for (const [index, x] of (b.items ?? []).entries()) {
    const i = before.find((o) => o.id === x.id);
    if (!i) throw invalid(`items/${index}/id`, "REFERENCE_INVALID");
    if (!isQuantity(x.quantity) || compare(x.quantity, i.quantity) > 0) throw invalid(`items/${index}/quantity`, "QUANTITY_EXCEEDED");
    if (compare(x.quantity, i.quantity) === 0) continue;
    const none = compare(x.quantity, "0") === 0, keep = i.serials.length && !none ? await findSerials(c, i.product_id, x.serials ?? [], x.quantity) : [];
    if (keep.some((s) => !i.serials.some((o) => o.id === s))) throw invalid(`items/${index}/serials`, "SERIAL_UNKNOWN");
    short.push(`${i.name}: ${germanNumber(x.quantity)} statt ${germanNumber(i.quantity)} ${i.unit}`);
    await c.query("DELETE FROM claim_item_serial WHERE item_id = $1 AND NOT serial_id = ANY($2::uuid[])", [i.id, keep]);
    if (none) await c.query("DELETE FROM claim_item WHERE id = $1", [i.id]);
    else await c.query("UPDATE claim_item SET quantity = $2 WHERE id = $1", [i.id, x.quantity]);
  }
  await c.query("UPDATE claim_item SET location_id = $2, state = $3 WHERE claim_id = $1", [k.id, locationId, state]);
  const items = await loadItems(c, k.id);
  if (!items.length) throw invalid("items", "REQUIRED");
  const serials = items.flatMap((i) => i.serials.map((s) => s.id));
  if (serials.length && (await c.query("SELECT count(*)::int AS n FROM stock_serial WHERE id = ANY($1::uuid[]) AND partner_id = $2 AND location_id IS NULL", [serials, k.partner_id])).rows[0].n !== serials.length) throw new AppError(409, "SERIAL_ELSEWHERE");
  await custody(c, p, k, items, "in");
  await c.query("UPDATE claim SET status = 'received', received_at = now() WHERE id = $1", [k.id]);
  await logEvent(c, p, k.id, "received", short.join("\n"));
  return version(c, k.id);
}

const finish = (c: Client, claimId: string, more = "", ...values: unknown[]) => c.query(`UPDATE claim SET status = 'done', closed_at = now()${more} WHERE id = $1`, [claimId, ...values]);
async function decide(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: { operationId: string; outcome: Outcome; note?: string }) {
  const k = await lockClaim(c, id, ifMatch), note = b.note?.trim() ?? "", rejected = b.outcome === "rejected";
  // Ablehnen lässt sich auch, bevor die Ware da ist
  expect(k, "customer", "received", ...(rejected ? ["open"] : []));
  if (rejected && !note) throw invalid("note", "REASON_REQUIRED");
  if (b.outcome === "repair") requirePermission(p, "repair.write");
  const items = await loadItems(c, k.id);
  await c.query("UPDATE claim SET status = 'decided', outcome = $2, outcome_note = $3, decided_at = now() WHERE id = $1", [k.id, b.outcome, note]);
  await logEvent(c, p, k.id, "decided", [b.outcome, note].filter(Boolean).join("|"));
  if (rejected) {
    if (k.status === "open") { await finish(c, k.id); await logEvent(c, p, k.id, "done"); }
    return version(c, k.id);
  }
  await custody(c, p, k, items, "out");
  if (b.outcome === "repair") {
    // Je Gerät eine Reparatur; die Ware gehört dem Kunden und steht nun in der Werkstatt
    for (const i of items) for (const serial of i.serials.length ? i.serials : [null]) {
      const ciId = serial && (await c.query("SELECT a.ci_id FROM serial_asset a JOIN configuration_item g ON g.id = a.ci_id WHERE a.serial_id = $1 AND a.ended_at IS NULL AND g.present", [serial.id])).rows[0]?.ci_id as string | undefined;
      const amount = !serial && compare(i.quantity, "1") > 0 ? `${germanNumber(i.quantity)} ${i.unit} ` : "";
      const repair = await createRepair(c, p, { partnerId: k.partner_id, deviceName: `${amount}${i.name}`, symptom: k.description || REASON[k.reason]!, ...(serial ? { serialNumber: serial.number } : {}), ...(ciId ? { ciId } : {}), ...(k.task_id ? { taskId: k.task_id } : {}) });
      await linkDocuments(c, p, { type: "claim", id: k.id }, { type: "repair", id: repair.id });
    }
    return version(c, k.id);
  }
  const replacement = b.outcome === "replacement";
  if (replacement && items.some((i) => !i.sales_item_id)) throw new AppError(409, "STATE_INVALID");
  for (const [deliveryId, group] of Map.groupBy(items, (i) => i.delivery_id!)) {
    const back = await returnDelivery(c, p, deliveryId, { operationId: b.operationId, replacement, credit: true, reason: reasonText(k), items: group.map((i) => ({ itemId: i.delivery_item_id!, quantity: i.quantity, locationId: i.location_id!, state: i.state!, serials: i.serials.map((s) => s.number) })) });
    await linkDocuments(c, p, { type: "claim", id: k.id }, { type: "delivery", id: back.id });
  }
  if (replacement) for (const i of items) {
    // Was da ist, gleich zurücklegen, damit es niemand anderes mitnimmt
    const need = (await c.query("SELECT least(greatest(open - reserved, 0), $2::numeric)::text AS need FROM sales_item_supply WHERE id = $1", [i.sales_item_id, i.quantity])).rows[0]?.need as string | undefined;
    if (need && compare(need, "0") > 0) await reserveStock(c, p, await loadProduct(c, i.product_id), need, { salesItemId: i.sales_item_id }, k.partner_id, { type: "order", id: i.sales_document_id!, itemId: i.sales_item_id });
  }
  else { await finish(c, k.id); await logEvent(c, p, k.id, "done"); }
  return version(c, k.id);
}
/** Was vom Ersatz noch aussteht und ob es bereitliegt */
const replacementState = async (c: Client, items: Item[]) => (await c.query(
  `SELECT s.id AS "salesItemId", s.document_id AS "documentId", least(greatest(s.open - s.planned, 0), x.quantity)::text AS quantity, s.planned > 0 AS planned, s.on_order > 0 AS "onOrder", s.requested > 0 AS requested,
          least(greatest(s.open - s.planned, 0), x.quantity) <= greatest(s.reserved - s.planned, 0) + (SELECT coalesce(sum(b.quantity), 0) FROM stock_balance b JOIN stock_location l ON l.id = b.location_id WHERE b.product_id = s.product_id AND b.state = 'available' AND b.owner_id IS NULL AND l.kind NOT IN ('transit', 'quarantine')) AS ready
   FROM unnest($1::uuid[], $2::numeric[]) AS y(id, quantity) JOIN LATERAL (SELECT y.id, y.quantity) x ON true JOIN sales_item_supply s ON s.id = x.id`,
  (() => { const sums = new Map<string, string>(); for (const i of items) if (i.sales_item_id) sums.set(i.sales_item_id, add(sums.get(i.sales_item_id) ?? "0", i.quantity)); return [[...sums.keys()], [...sums.values()]]; })())).rows as { salesItemId: string; documentId: string; quantity: string; planned: boolean; onOrder: boolean; requested: boolean; ready: boolean }[];
async function deliverReplacement(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: { shipping?: string }) {
  const k = await lockClaim(c, id, ifMatch);
  expect(k, "customer", "decided");
  if (k.outcome !== "replacement") throw new AppError(409, "STATE_INVALID");
  const open = (await replacementState(c, await loadItems(c, k.id))).filter((x) => compare(x.quantity, "0") > 0);
  if (!open.length || open.some((x) => !x.ready)) throw new AppError(409, "PARTS_NOT_READY");
  for (const [orderId, group] of Map.groupBy(open, (x) => x.documentId)) {
    const order = await lockDocument(c, orderId, "order");
    const made = await completeDelivery(c, p, { partnerId: order.partner_id, siteId: order.site_id, salesDocumentId: order.id, deliveredOn: await today(c), shipping: b.shipping ?? "own", items: await resolveLines(c, p, [order.id], group.map((x) => ({ salesItemId: x.salesItemId, quantity: x.quantity }))) });
    await linkDocuments(c, p, { type: "claim", id: k.id }, { type: "delivery", id: made.id });
    await logEvent(c, p, k.id, "delivered", made.number);
  }
  return version(c, k.id);
}
async function giveBack(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: { carrier?: string; trackingNumber?: string }) {
  const k = await lockClaim(c, id, ifMatch);
  expect(k, "customer", "decided");
  if (k.outcome !== "rejected") throw new AppError(409, "STATE_INVALID");
  await custody(c, p, k, await loadItems(c, k.id), "out");
  await finish(c, k.id, ", carrier = $2, tracking_number = $3", b.carrier?.trim() ?? "", b.trackingNumber?.trim() ?? "");
  await logEvent(c, p, k.id, "given_back", [b.carrier?.trim(), b.trackingNumber?.trim()].filter(Boolean).join(" "));
  await storePaper(c, p, "claim", k.id, 1, await paper(c, p, k.id));
  return version(c, k.id);
}

// ── Lieferantenseite ──
interface Place { locationId: string; code: string; name: string; state: State; quantity: string; batchId: string | null; batch: string | null }
/** Eigener Bestand, aus dem eine Position zurückgeht; Defektes und Gesperrtes zuerst */
async function placesOf(c: Client, k: { source_id: string | null }, i: Item): Promise<Place[]> {
  if (i.serials.length) return (await c.query(
    `SELECT l.id AS "locationId", l.code, l.name, s.state, count(*)::text AS quantity, NULL AS "batchId", NULL AS batch FROM stock_serial s JOIN stock_location l ON l.id = s.location_id WHERE s.id = ANY($1::uuid[]) AND s.owner_id IS NULL AND s.state <> 'reserved' GROUP BY l.id, s.state`, [i.serials.map((s) => s.id)])).rows;
  return (await c.query(
    `SELECT l.id AS "locationId", l.code, l.name, b.state, b.quantity::text, b.batch_id AS "batchId", x.number AS batch FROM stock_balance b JOIN stock_location l ON l.id = b.location_id LEFT JOIN stock_batch x ON x.id = b.batch_id
     WHERE b.product_id = $1 AND b.owner_id IS NULL AND b.state <> 'reserved' AND b.quantity > 0 AND l.kind <> 'transit'
     ORDER BY EXISTS (SELECT 1 FROM claim_item y WHERE y.claim_id = $2 AND y.product_id = b.product_id AND y.location_id = b.location_id AND y.state = b.state AND y.batch_id IS NOT DISTINCT FROM b.batch_id) DESC,
       b.quantity >= $3 DESC, array_position(ARRAY['defective', 'blocked', 'available'], b.state), l.code`, [i.product_id, k.source_id, i.quantity])).rows;
}
interface Sending { operationId: string; partnerReference?: string; carrier?: string; trackingNumber?: string; items?: { id: string; locationId: string; state: State }[] }
async function send(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: Sending) {
  const k = await lockClaim(c, id, ifMatch);
  expect(k, "supplier", "open");
  requirePermission(p, "stock.write");
  const reference = b.partnerReference?.trim() ?? k.partner_reference, lines = [];
  for (const i of await loadItems(c, k.id)) {
    const places = await placesOf(c, k, i), wish = b.items?.find((x) => x.id === i.id);
    if (i.serials.length) {
      // Exemplare gehen von dort ab, wo sie liegen
      if (places.length !== 1 || compare(places[0]!.quantity, i.quantity) !== 0) throw new AppError(409, "SERIAL_ELSEWHERE");
    }
    const place = wish && !i.serials.length ? places.find((x) => x.locationId === wish.locationId && x.state === wish.state) : places[0];
    if (!place || compare(place.quantity, i.quantity) < 0) throw new AppError(409, "STOCK_INSUFFICIENT", { hint: i.name });
    await c.query("UPDATE claim_item SET location_id = $2, state = $3, batch_id = $4 WHERE id = $1", [i.id, place.locationId, place.state, place.batchId]);
    lines.push({ orderItemId: i.order_item_id!, quantity: i.quantity, locationId: place.locationId, state: place.state, serials: i.serials.map((s) => s.number), ...(place.batch ? { batch: { number: place.batch } } : {}), reason: reasonText(k) });
  }
  // Kommt Ersatz oder die reparierte Ware, ist die Menge an der Bestellung wieder offen
  const back = await returnToSupplier(c, p, k.order_id!, { operationId: b.operationId, replacement: ["replacement", "repair"].includes(k.wish), supplierNote: reference, items: lines });
  await linkDocuments(c, p, { type: "claim", id: k.id }, { type: "goods_receipt", id: back.id });
  await c.query("UPDATE claim SET status = 'sent', sent_at = now(), partner_reference = $2, carrier = $3, tracking_number = $4 WHERE id = $1", [k.id, reference, b.carrier?.trim() ?? "", b.trackingNumber?.trim() ?? ""]);
  await logEvent(c, p, k.id, "sent", [b.carrier?.trim(), b.trackingNumber?.trim()].filter(Boolean).join(" "));
  await storePaper(c, p, "claim", k.id, 1, await paper(c, p, k.id));
  return version(c, k.id);
}
interface Closing { outcome: "credit" | "rejected" | "none"; creditNumber?: string; note?: string; goodsBack?: boolean }
/** Antwort des Lieferanten, wenn kein Ersatz eintrifft. Ohne Rücksendung geht das auch direkt, etwa bei Gutschrift ohne Einsendung. */
async function closeSupplier(c: Client, p: Principal, id: string, ifMatch: string | undefined, b: Closing) {
  const k = await lockClaim(c, id, ifMatch), note = b.note?.trim() ?? "", credit = b.outcome === "credit" ? b.creditNumber?.trim() ?? "" : "";
  expect(k, "supplier", "open", "sent");
  if (b.outcome === "rejected" && !note) throw invalid("note", "REASON_REQUIRED");
  if (b.outcome === "credit" && !credit) throw invalid("creditNumber", "REQUIRED");
  if (k.status === "sent") {
    const order = await lockPurchase(c, k.order_id!, undefined, false);
    // Der erwartete Ersatz kommt nicht mehr
    if (["replacement", "repair"].includes(k.wish)) {
      await c.query(
        `UPDATE purchase_order_item i SET closed_quantity = i.closed_quantity + least(g.open, x.quantity), close_reason = $2 FROM purchase_order_item_progress g, (SELECT order_item_id, sum(quantity) AS quantity FROM claim_item WHERE claim_id = $1 GROUP BY order_item_id) x
         WHERE i.id = x.order_item_id AND g.id = i.id AND g.open > 0`, [k.id, k.number]);
      await refreshOrder(c, order.id);
    }
    if (b.goodsBack) {
      requirePermission(p, "stock.write");
      for (const m of (await c.query("SELECT m.id FROM stock_movement m JOIN document_flow f ON f.from_type = 'claim' AND f.from_id = $1 AND f.to_type = 'goods_receipt' AND f.to_id = m.document_id WHERE m.document_type = 'goods_receipt' AND m.kind = 'supplier_return' ORDER BY m.seq", [k.id])).rows)
        await reverseMovement(c, p, m.id, { type: "claim", id: k.id }, `${k.number}: vom Lieferanten zurück`);
    }
  } else if (b.goodsBack) throw invalid("goodsBack");
  await finish(c, k.id, ", outcome = $2, outcome_note = $3, credit_number = $4", b.outcome === "none" ? null : b.outcome, note, credit);
  await logEvent(c, p, k.id, b.outcome === "credit" ? "credited" : b.outcome === "rejected" ? "refused" : "done", [credit, note].filter(Boolean).join(" · "));
  if (b.goodsBack) await logEvent(c, p, k.id, "returned");
  return version(c, k.id);
}

// ── Begleitschein ──
async function paper(c: Client, p: Principal, id: string): Promise<PaperContent> {
  const k = (await c.query(
    `SELECT k.*, b.number AS partner_number, b.customer_number, b.supplier_number, o.number AS order_number, d.number AS delivery_number, s.number AS sales_number, s.customer_reference, (now() AT TIME ZONE 'Europe/Berlin')::date::text AS day, u.display_name AS responsible
     FROM claim k JOIN business_partner b ON b.id = k.partner_id LEFT JOIN purchase_order o ON o.id = k.order_id LEFT JOIN delivery d ON d.id = k.delivery_id LEFT JOIN sales_document s ON s.id = k.sales_document_id LEFT JOIN app_user u ON u.id = k.responsible_id WHERE k.id = $1`, [id])).rows[0];
  if (!k) throw new AppError(404, "NOT_FOUND");
  const tenant = await paperTenant(c, p), supplier = k.side === "supplier", refused = k.outcome === "rejected" && !supplier, items = await loadItems(c, id);
  const numbers = new Map((await c.query("SELECT i.id, p.number, coalesce((SELECT o.supplier_number FROM product_supplier o WHERE o.product_id = p.id AND o.supplier_id = $2), '') AS theirs, x.number AS batch FROM claim_item i JOIN product p ON p.id = i.product_id LEFT JOIN stock_batch x ON x.id = i.batch_id WHERE i.claim_id = $1", [id, k.partner_id])).rows.map((r) => [r.id as string, r]));
  return {
    title: refused ? "Rückgabeschein" : "Retourenbegleitschein", number: k.number, draft: false, createdAt: new Date(), createdBy: await actorName(c, p), tenant, recipient: await recipient(c, k.partner_id, k.contact_id),
    codes: [["Reklamation Nr:", k.number], ...(k.partner_reference ? [["Ihr Vorgang:", k.partner_reference] as [string, string]] : [])],
    facts: [["Datum", germanDay(k.day)], ["Reklamation", ""], [supplier ? "Ihre Vorgangsnummer" : "Ihr Zeichen", k.partner_reference], [supplier ? "Unsere Bestellung" : "Lieferschein", supplier ? k.order_number : k.delivery_number ?? ""], [supplier ? "Lieferanten-Nummer" : "Auftrag", supplier ? k.supplier_number ?? "" : k.sales_number ?? ""],
      [supplier ? "" : "Kunden-Nummer", supplier ? "" : k.customer_number ?? ""], ["Grund", REASON[k.reason]!], ["Gewünscht", refused || k.wish === "none" ? "" : WISH[k.wish]!], ["Sendung", [k.carrier, k.tracking_number].filter(Boolean).join(" ")], ["Bearbeiter", k.responsible ?? ""]].filter(([label, value]) => label && value) as [string, string][],
    intro: refused ? "Wir geben Ihnen folgende Ware zurück." : supplier ? "Wir senden Ihnen folgende Ware zurück. Bitte nennen Sie unsere Reklamationsnummer in Ihrer Antwort." : "Bitte legen Sie diesen Schein der Ware bei, damit wir die Rücksendung sofort zuordnen können.",
    columns: UNPRICED, onePage: true,
    rows: items.map((i, n) => {
      const x = numbers.get(i.id)!;
      return [String(n + 1), x.number, [i.name, supplier && x.theirs && `Ihre Artikelnummer: ${x.theirs}`, x.batch && `Charge ${x.batch}`, i.serials.length && `Seriennummern: ${i.serials.map((s) => s.number).join(", ")}`].filter(Boolean).join("\n"), `${germanNumber(i.quantity)} ${i.unit}`];
    }),
    totals: [], closing: [k.description ? `Beschreibung: ${k.description}` : "", refused && k.outcome_note ? `Begründung: ${k.outcome_note}` : "", supplier || refused ? "" : `Rücksendung an: ${tenant.name}, ${tenant.address}`, "Dieser Beleg ist keine Rechnung."],
  };
}

// ── Routen ──
const EDITABLE = { description: "description", dueOn: "due_on", responsibleId: "responsible_id", wish: "wish", partnerReference: "partner_reference", carrier: "carrier", trackingNumber: "tracking_number" } as const;
const FREE = ["partnerReference", "carrier", "trackingNumber"];
async function detail(c: Client, p: Principal, id: string) {
  const k = (await c.query(
    `SELECT k.id, k.number, k.side, k.status, k.version, k.reason, k.description, k.wish, k.outcome, k.outcome_note AS "outcomeNote", k.partner_id AS "partnerId", b.name AS "partnerName", k.responsible_id AS "responsibleId", u.display_name AS "responsibleName", k.due_on::text AS "dueOn", k.order_id AS "orderId", k.source_id AS "sourceId",
            k.partner_reference AS "partnerReference", k.carrier, k.tracking_number AS "trackingNumber", k.credit_number AS "creditNumber", k.created_by_name AS "createdBy", k.created_at AS "createdAt", l.overdue, l.document_number AS "documentNumber", k.delivery_id AS "deliveryId",
            q.number AS "sourceNumber", n.id AS "supplierClaimId", n.number AS "supplierClaimNumber", coalesce(n.status IN ('open', 'sent') AND n.wish IN ('replacement', 'repair'), false) AS "replacementComing"
     FROM claim k LEFT JOIN claim q ON q.id = k.source_id LEFT JOIN claim n ON n.source_id = k.id AND n.status <> 'cancelled' JOIN claim_list l ON l.id = k.id JOIN business_partner b ON b.id = k.partner_id LEFT JOIN app_user u ON u.id = k.responsible_id WHERE k.id = $1`, [id])).rows[0];
  if (!k) throw new AppError(404, "NOT_FOUND");
  const rows = await loadItems(c, id), customer = k.side === "customer", may = (x: string) => p.permissions.has(x);
  const more = new Map((await c.query(
    `SELECT i.id, p.number AS "productNumber", l.code AS location, x.number AS batch, coalesce(d.number, o.number) AS "documentNumber", coalesce(d.id, o.id) AS "documentId", coalesce(h.handed_over, d.delivered_on, r.day)::text AS "day", (now() AT TIME ZONE 'Europe/Berlin')::date - coalesce(h.handed_over, d.delivered_on, r.day) AS days
     FROM claim_item i JOIN product p ON p.id = i.product_id LEFT JOIN stock_location l ON l.id = i.location_id LEFT JOIN stock_batch x ON x.id = i.batch_id LEFT JOIN delivery_item e ON e.id = i.delivery_item_id LEFT JOIN delivery d ON d.id = e.delivery_id
     LEFT JOIN LATERAL (SELECT (handed_over_at AT TIME ZONE 'Europe/Berlin')::date AS handed_over FROM delivery_handover WHERE delivery_id = d.id) h ON true LEFT JOIN purchase_order_item f ON f.id = i.order_item_id LEFT JOIN purchase_order o ON o.id = f.order_id
     LEFT JOIN LATERAL (SELECT max(g.delivered_on) AS day FROM goods_receipt_item y JOIN goods_receipt g ON g.id = y.receipt_id WHERE y.order_item_id = f.id AND g.kind = 'receipt') r ON true WHERE i.claim_id = $1`, [id])).rows.map((r) => [r.id as string, r]));
  const items = [];
  for (const i of rows) {
    const { id: _id, ...x } = more.get(i.id)!;
    items.push({ id: i.id, productId: i.product_id, name: i.name, quantity: i.quantity, unit: i.unit, serials: i.serials, state: i.state, locationId: i.location_id, ...x, ...(k.side === "supplier" && k.status === "open" ? { places: await placesOf(c, { source_id: k.sourceId }, i) } : {}) });
  }
  const passOn = customer && !k.supplierClaimId && ["decided", "done"].includes(k.status) && ["replacement", "credit"].includes(k.outcome) && rows.some((i) => i.state !== "available");
  let next: string | null = null, replacement: { missing: { salesItemId: string; productId: string; quantity: string }[]; documentId: string } | undefined;
  if (customer) {
    if (k.status === "open") next = "arrival";
    else if (k.status === "received") next = "decision";
    else if (k.status === "decided" && k.outcome === "rejected") next = "give_back";
    else if (k.status === "decided" && k.outcome === "repair") next = "repair";
    else if (k.status === "decided") {
      const open = await replacementState(c, rows), wanting = open.filter((x) => compare(x.quantity, "0") > 0);
      next = !wanting.length ? "wait_delivery" : wanting.every((x) => x.ready) ? "deliver" : passOn && may("purchase.write") ? "pass_on" : wanting.every((x) => x.ready || x.onOrder || x.requested) || k.replacementComing ? "wait_goods" : "order_goods";
      replacement = { documentId: open[0]?.documentId ?? "", missing: wanting.filter((x) => !x.ready && !x.onOrder && !x.requested).map((x) => ({ salesItemId: x.salesItemId, productId: rows.find((i) => i.sales_item_id === x.salesItemId)!.product_id, quantity: x.quantity })) };
    } else if (k.status === "done" && passOn) next = "pass_on";
  } else if (k.status === "open") next = "send";
  else if (k.status === "sent") next = ["replacement", "repair"].includes(k.wish) ? "receive" : k.wish === "credit" ? "credit" : "finish";
  // Der Abschluss entsteht in der Datenbank kurz vor dem Eintrag, der ihn auslöst; gezeigt wird er danach
  const repairs = (await c.query("SELECT o.id, o.number FROM document_flow f JOIN repair_order o ON o.id = f.to_id WHERE f.from_type = 'claim' AND f.from_id = $1 AND f.to_type = 'repair' ORDER BY o.number", [id])).rows;
  return { ...k, items, next, passOn, ...(replacement ? { replacement } : {}), repairs, events: (await c.query('SELECT kind, text, created_by_name AS "by", created_at AS at FROM claim_event WHERE claim_id = $1 ORDER BY created_at + CASE kind WHEN \'done\' THEN interval \'1 second\' ELSE interval \'0\' END, id', [id])).rows };
}

export async function claimsPlugin(app: FastifyInstance, { db }: { db: Database }) {
  // Welche Seite ein Vorgang hat, steht erst in der Datenbank; das genaue Schreibrecht prüft deshalb jeder Schritt
  const read = { permission: "stock.read" };
  const meta = (summary: string, more: object = {}) => ({ tags: ["claims"], summary, ...more });
  const object = (properties: object, required: string[] = []) => ({ type: "object", additionalProperties: false, required, properties });
  const line = (max: number) => ({ type: "string", maxLength: max }) as const;
  const state = { type: "string", enum: ["available", "blocked", "defective"] } as const;
  const query = Object.fromEntries(["deliveryId", "salesDocumentId", "partnerId", "ticketId", "serialId", "productId", "receiptId", "orderId", "claimId"].map((k) => [k, uuid]));

  app.get("/api/v1/claims/sources", { config: read, schema: meta("Gelieferte oder eingekaufte Positionen, die sich reklamieren lassen, mit freier Menge, Seriennummern und Tagen seit der Übergabe", { querystring: object({ side: { type: "string", enum: ["customer", "supplier"] }, q: { ...line(100), minLength: 2 }, ...query }, ["side"]) }) }, async (req) => {
    const p = requirePrincipal(req), q = req.query as Query;
    if (Object.keys(q).length < 2) throw invalid("side", "REQUIRED");
    return { value: await db.asPrincipal(p, (c) => (q.side === "customer" ? customerSources(c, q) : supplierSources(c, q))) };
  });
  app.post("/api/v1/claims", {
    config: read, schema: meta("Reklamation eines Kunden (verlangt stock.write) oder bei einem Lieferanten (verlangt purchase.write) anlegen", { body: object({
      operationId: uuid, side: { type: "string", enum: ["customer", "supplier"] }, reason: { type: "string", enum: CLAIM_REASONS }, description: noteSchema, wish: { type: "string", enum: WISHES }, dueOn: nullableDay, responsibleId: nullableUuid, contactId: nullableUuid, ticketId: nullableUuid, sourceId: nullableUuid, partnerReference: line(100),
      items: { type: "array", minItems: 1, maxItems: 100, items: object({ itemId: uuid, quantity: quantitySchema, serials: serialsSchema }, ["itemId", "quantity"]) } }, ["operationId", "side", "reason", "wish", "items"]) }),
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as ClaimInput, { operationId, ...payload } = b;
    mayWrite(p, b.side);
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "claim.create", payload, () => createClaim(c, p, b))));
  });
  app.get("/api/v1/claims/:id", { config: read, schema: meta("Reklamation mit Positionen, nächstem Schritt und Verlauf", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req), body = await db.asPrincipal(p, (c) => detail(c, p, idOf(req)));
    return reply.header("etag", `W/"${body.version}"`).send(body);
  });
  app.patch("/api/v1/claims/:id", {
    config: read, schema: meta("Angaben ändern; nach dem Abschluss nur noch Vorgangsnummer und Versand. Verlangt If-Match", { params: idParams, body: { ...object({ description: noteSchema, dueOn: nullableDay, responsibleId: nullableUuid, wish: { type: "string", enum: WISHES }, partnerReference: line(100), carrier: line(100), trackingNumber: line(100) }), minProperties: 1 } }),
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Partial<Record<keyof typeof EDITABLE, string | null>>;
    return db.asPrincipal(p, async (c) => {
      const k = await lockClaim(c, idOf(req), req.headers["if-match"]), keys = Object.keys(b) as (keyof typeof EDITABLE)[];
      mayWrite(p, k.side);
      if (["done", "cancelled"].includes(k.status) && keys.some((x) => !FREE.includes(x))) throw new AppError(409, "DOCUMENT_FINAL");
      // Mit der Rücksendung steht an der Bestellung fest, was erwartet wird
      if (b.wish !== undefined && b.wish !== k.wish && !["open", "received"].includes(k.status)) throw new AppError(409, "STATE_INVALID");
      await c.query(`UPDATE claim SET ${keys.map((x, i) => `${EDITABLE[x]} = $${i + 2}`).join(", ")} WHERE id = $1`, [k.id, ...keys.map((x) => (typeof b[x] === "string" ? b[x].trim() : b[x]))]);
      return version(c, k.id);
    });
  });

  /** Ein Schritt des Ablaufs: einmal je Vorgangskennung, mit If-Match */
  const step = <B extends { operationId: string }>(path: string, side: Claim["side"] | null, summary: string, properties: object, required: string[], run: (c: Client, p: Principal, id: string, ifMatch: string | undefined, b: B) => Promise<object>) =>
    app.post(`/api/v1/claims/:id/${path}`, { config: read, schema: meta(`${summary}. Verlangt If-Match`, { params: idParams, body: object({ operationId: uuid, ...properties }, ["operationId", ...required]) }) }, async (req) => {
      const p = requirePrincipal(req), b = req.body as B, { operationId, ...payload } = b, id = idOf(req);
      if (side) mayWrite(p, side);
      return db.asPrincipal(p, async (c) => {
        if (!side) { const k = (await c.query("SELECT side FROM claim WHERE id = $1", [id])).rows[0]; if (!k) throw new AppError(404, "NOT_FOUND"); mayWrite(p, k.side); }
        return once(c, p, operationId, `claim.${path}`, { claim: id, ...payload }, () => run(c, p, id, req.headers["if-match"], b));
      });
    });
  step<Arrival>("arrival", "customer", "Ware des Kunden ist angekommen; sie bleibt bis zur Entscheidung sein Eigentum. Weniger als angekündigt ist möglich", { state, locationId: nullableUuid, items: { type: "array", maxItems: 100, items: object({ id: uuid, quantity: quantitySchema, serials: serialsSchema }, ["id", "quantity"]) } }, [], arrive);
  step<{ operationId: string; outcome: Outcome; note?: string }>("decision", "customer", "Entscheiden: Ersatz, Gutschrift, Reparatur oder ablehnen. Ersatz und Gutschrift buchen die Rücknahme zur Lieferung", { outcome: { type: "string", enum: OUTCOMES }, note: noteSchema }, ["outcome"], decide);
  step<{ operationId: string; shipping?: string }>("replacement", "customer", "Bereitliegenden Ersatz ausliefern; der Vorgang ist damit erledigt", { shipping: { type: "string", enum: ["own", "carrier", "pickup"] } }, [], deliverReplacement);
  step<{ operationId: string; carrier?: string; trackingNumber?: string }>("give-back", "customer", "Abgelehnte Ware an den Kunden zurückgeben", { carrier: line(100), trackingNumber: line(100) }, [], giveBack);
  step<Sending>("send", "supplier", "Ware an den Lieferanten zurücksenden. Verlangt zusätzlich stock.write", { partnerReference: line(100), carrier: line(100), trackingNumber: line(100), items: { type: "array", maxItems: 100, items: object({ id: uuid, locationId: uuid, state }, ["id", "locationId", "state"]) } }, [], send);
  step<Closing & { operationId: string }>("close", "supplier", "Gutschrift oder Ablehnung des Lieferanten festhalten", { outcome: { type: "string", enum: ["credit", "rejected", "none"] }, creditNumber: line(100), note: noteSchema, goodsBack: { type: "boolean" } }, ["outcome"], closeSupplier);
  step<{ operationId: string; reason: string }>("cancel", null, "Zurückziehen, solange keine Ware bewegt ist", { reason: { ...noteSchema, minLength: 1 } }, ["reason"], async (c, p, id, ifMatch, b) => {
    const k = await lockClaim(c, id, ifMatch);
    if (k.status !== "open") throw new AppError(409, "STATE_INVALID");
    if (!b.reason.trim()) throw invalid("reason", "REASON_REQUIRED");
    await c.query("UPDATE claim SET status = 'cancelled', closed_at = now() WHERE id = $1", [k.id]);
    await logEvent(c, p, k.id, "cancelled", b.reason.trim());
    return version(c, k.id);
  });
  app.get("/api/v1/claims/:id/pdf", { config: read, schema: meta("Retourenbegleitschein; ab der Rücksendung die festgeschriebene Fassung", { params: idParams }) }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM claim WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      const stored = await storedPaper(c, "claim", idOf(req));
      if (stored) return stored;
      const content = await paper(c, p, idOf(req));
      return { number: content.number, file: await renderPaper(content) };
    });
    return sendPdf(reply, file.number, file.file);
  });
}
