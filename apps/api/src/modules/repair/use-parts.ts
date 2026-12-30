import { add, compare, isQuantity, isWhole, subtract } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { book, findSerials, invalid, loadProduct, openReservations, releaseReservation, type Booking } from "../supply/core.ts";
import { documentOf, logEvent, type RepairRow } from "./core.ts";
import { coverPart, issuePart, type Part } from "./parts.ts";

// Jedes geplante Teil endet auf einem von zwei Wegen: verwendet, oder mit Begründung nicht verwendet und dann im Ersatzteillager.

const least = (a: string, b: string) => (compare(a, b) < 0 ? a : b);
const plain = (quantity: string) => quantity.replace(/\.?0+$/, "") || "0";

interface Ready { part: string; location_id: string; batch: string | null; quantity: string; serials: string[] }
/** Was für die Reparatur bereitliegt, je Teil, Ort und Charge */
const readyParts = async (c: Client, orderId: string, partId: string | null): Promise<Ready[]> => (await c.query(
  `SELECT s.id AS part, r.location_id, b.number AS batch, sum(r.open_quantity)::text AS quantity, array_remove(array_agg(n.number ORDER BY n.number), NULL) AS serials FROM repair_part_state s JOIN stock_reservation r ON r.repair_order_id = s.order_id AND r.product_id = s.product_id AND r.open_quantity > 0
   LEFT JOIN stock_serial n ON n.id = r.serial_id LEFT JOIN stock_batch b ON b.id = r.batch_id WHERE s.order_id = $1 AND ($2::uuid IS NULL OR s.id = $2) GROUP BY s.id, s.name, r.location_id, b.number ORDER BY s.name, s.id, r.location_id, b.number`, [orderId, partId])).rows;
export const loadPart = async (c: Client, partId: string): Promise<Part> => (await c.query("SELECT id, version, order_id, product_id, name, quantity::text, reserved::text, issued::text, requested::text, unused::text FROM repair_part_state WHERE id = $1", [partId])).rows[0];

/**
 * Setzt Teile auf „verwendet“, ohne nach dem Lagerort zu fragen: Entnommen wird das Zurückgelegte, für ein einzelnes Teil vorher auch freier Bestand.
 * Liefert, was gebucht wurde, samt Seriennummern.
 */
export async function useParts(c: Client, p: Principal, order: RepairRow, operationId: string, only?: { partId: string; quantity?: string | undefined }) {
  let rest: string | null = null;
  if (only) {
    const part = await loadPart(c, only.partId), open = subtract(part.quantity, part.issued);
    rest = only.quantity ?? open;
    if (compare(open, "0") <= 0) throw new AppError(409, "PART_DONE");
    if (!isQuantity(rest) || compare(rest, open) > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
    if (compare(part.reserved, rest) < 0) await coverPart(c, p, order, part.id);
  }
  const ready = await readyParts(c, order.id, only?.partId ?? null), done: { id: string; quantity: string; serials: string[] }[] = [];
  // Ohne Mengenangabe zählt, was da ist; eine genannte Menge muss vollständig da sein
  if (!ready.length || (only?.quantity && compare(ready.reduce((n, r) => add(n, r.quantity), "0"), only.quantity) < 0)) throw new AppError(409, "PARTS_NOT_READY");
  for (const [i, r] of ready.entries()) {
    const quantity: string = rest === null ? r.quantity : least(rest, r.quantity);
    if (compare(quantity, "0") <= 0) break;
    if (rest !== null) rest = subtract(rest, quantity);
    const serials = r.serials.slice(0, Number.parseInt(quantity, 10));
    await issuePart(c, p, order, await loadPart(c, r.part), { operationId: `${operationId}:${i}`, quantity, locationId: r.location_id, ...(serials.length ? { serials } : {}), ...(r.batch ? { batch: { number: r.batch } } : {}) });
    done.push({ id: r.part, quantity, serials });
  }
  return done;
}

/** Das Ersatzteillager: aus den Einstellungen der Werkstatt, sonst ein Lagerort dieses Namens. Fehlt beides, legt Nexora ihn an und merkt ihn sich. */
export async function spareLocation(c: Client, p: Principal): Promise<{ id: string; name: string }> {
  const LOCATION = "SELECT l.id, l.code || ' · ' || l.name AS name FROM stock_location l";
  const chosen = (await c.query(`${LOCATION} JOIN repair_settings s ON s.spare_location_id = l.id WHERE l.active FOR UPDATE OF s`)).rows[0];
  if (chosen) return chosen;
  await c.query("SELECT 1 FROM repair_settings FOR UPDATE");
  const found = (await c.query(`${LOCATION} WHERE l.active AND l.kind IN ('warehouse', 'bin', 'workshop') AND l.name ~* '^ersatzteil' ORDER BY l.code LIMIT 1`)).rows[0]
    ?? (await c.query("INSERT INTO stock_location (tenant_id, code, name, kind) SELECT $1, CASE WHEN EXISTS (SELECT 1 FROM stock_location WHERE lower(code) = 'ersatzteile') THEN 'ERSATZTEILE-' || left(gen_random_uuid()::text, 4) ELSE 'ERSATZTEILE' END, 'Ersatzteillager', 'warehouse' RETURNING id, code || ' · ' || name AS name", [p.tenantId])).rows[0];
  await c.query("UPDATE repair_settings SET spare_location_id = $1", [found.id]);
  return found;
}

export interface Unused { operationId: string; reason: string; quantity?: string; serials?: string[] }
/**
 * Setzt ein Teil auf „nicht verwendet“. Zurückgelegte und schon entnommene Ware geht ins Ersatzteillager, offener Bedarf an den Einkauf entfällt, berechnet wird sie nicht.
 * Was schon bestellt ist, bleibt bestellt und kommt nach dem Wareneingang frei ins Lager.
 */
export async function partUnused(c: Client, p: Principal, order: RepairRow, part: Part, b: Unused) {
  const reason = b.reason.trim();
  if (reason.length < 10) throw invalid("reason", "REASON_TOO_SHORT");
  const product = await loadProduct(c, part.product_id), open = subtract(part.quantity, part.issued), quantity = b.quantity ?? (compare(open, "0") > 0 ? open : part.issued);
  if (!isQuantity(quantity) || compare(quantity, "0") <= 0 || (product.tracking === "serial" && !isWhole(quantity))) throw invalid("quantity");
  if (compare(quantity, part.quantity) > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
  const fromOpen = least(quantity, open), fromIssued = subtract(quantity, fromOpen), short = subtract(open, part.reserved), missing = compare(short, "0") > 0 ? short : "0", target = await spareLocation(c, p);
  const document = documentOf(order, part.id), note = `Reparatur ${order.number}, nicht verwendet: ${reason}`.slice(0, 500), bookings: Booking[] = [];

  // Zuerst entfällt, was noch gar nicht da ist, dann das Zurückgelegte
  const kept = subtract(fromOpen, least(fromOpen, missing)), stored = add(kept, fromIssued);
  let move = kept;
  for (const r of (await openReservations(c, { repairOrderId: order.id }, part.product_id)).reverse()) {
    if (compare(move, "0") <= 0) break;
    const share = least(move, r.open);
    move = subtract(move, share);
    await releaseReservation(c, p, r, share);
    if (r.location_id !== target.id) bookings.push({ kind: "transfer", productId: product.id, quantity: share, from: { locationId: r.location_id, state: "available" }, to: { locationId: target.id, state: "available" }, serialId: r.serial_id, batchId: r.batch_id, document, reason: note, key: `repair:${b.operationId}:${r.id}` });
  }
  if (compare(fromIssued, "0") > 0) {
    const rows = (await c.query(
      `SELECT * FROM (SELECT m.id, m.serial_id, m.batch_id, m.unit_cost::text AS unit_cost, m.seq, (m.quantity - (SELECT coalesce(sum(quantity), 0) FROM stock_movement x WHERE x.origin_id = m.id AND x.kind = 'issue_return'))::text AS open FROM stock_movement m
         WHERE m.document_type = 'repair' AND m.document_id = $1 AND m.document_item_id = $2 AND m.kind IN ('issue_service', 'issue_warranty')
           AND NOT EXISTS (SELECT 1 FROM repair_exchange e JOIN stock_serial s ON s.number = e.new_serial WHERE e.order_id = $1 AND s.id = m.serial_id)) x WHERE open::numeric > 0 ORDER BY seq DESC`, [order.id, part.id])).rows as { id: string; serial_id: string | null; batch_id: string | null; unit_cost: string | null; open: string }[];
    // Welches von mehreren eingebauten Exemplaren zurückkommt, muss jemand sagen
    const wanted = product.tracking === "serial" && rows.length > Number(fromIssued) ? await findSerials(c, product.id, b.serials ?? [], fromIssued) : null;
    let back = fromIssued;
    for (const m of rows.filter((x) => !wanted || wanted.includes(x.serial_id!))) {
      if (compare(back, "0") <= 0) break;
      const share = least(back, m.open);
      back = subtract(back, share);
      bookings.push({ kind: "issue_return", productId: product.id, quantity: share, to: { locationId: target.id, state: "available" }, serialId: m.serial_id, batchId: m.batch_id, partnerId: order.partner_id, unitCost: m.unit_cost, originId: m.id, document, reason: note, key: `repair:${b.operationId}:${m.id}` });
    }
    if (compare(back, "0") > 0) throw invalid("quantity", "QUANTITY_EXCEEDED");
  }
  await book(c, p, bookings);
  await c.query("UPDATE purchase_request SET status = 'cancelled' WHERE repair_order_id = $1 AND product_id = $2 AND status = 'open'", [order.id, part.product_id]);
  await c.query("UPDATE repair_part SET quantity = quantity - $2, unused = unused + $2, unused_reason = $3, unused_at = now() WHERE id = $1", [part.id, quantity, reason.slice(0, 2000)]);
  // Bleibt ein Rest offen, wird er wieder angefordert
  await coverPart(c, p, order, part.id);
  const onOrder = compare((await loadPart(c, part.id)).requested, "0") > 0 && compare(missing, "0") > 0;
  await logEvent(c, p, order.id, "part", `Nicht verwendet: ${plain(quantity)} ${product.unit} ${product.name}. ${reason}${compare(stored, "0") > 0 ? `. Gebucht auf ${target.name}` : ""}${onOrder ? ". Bestellte Ware kommt nach dem Eingang ins Lager" : ""}`.slice(0, 2000));
  return { quantity, stored, location: compare(stored, "0") > 0 ? target.name : null, onOrder };
}
