import { compare, isWhole } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { loadProduct } from "../supply/core.ts";
import { logEvent, type RepairRow } from "./core.ts";
import { coverPart } from "./parts.ts";

// Voranschlag und Teile gehören zusammen: Was der Voranschlag an lagergeführter Ware nennt, wird zum Teil der Reparatur.

interface Wanted { product_id: string; quantity: string; unit_price: string; tracking: string }
const WANTED = "x.product_id, sum(x.quantity)::text AS quantity, min(x.unit_price)::text AS unit_price, p.tracking";

/** Lagergeführte Artikel der maßgeblichen Fassung: offene oder angenommene, sonst der Arbeitsstand */
async function wanted(c: Client, orderId: string): Promise<Wanted[]> {
  const latest = (await c.query("SELECT id FROM repair_estimate WHERE order_id = $1 AND status IN ('sent', 'accepted') ORDER BY revision DESC LIMIT 1", [orderId])).rows[0]?.id as string | undefined;
  const from = latest ? "repair_estimate_item x JOIN product p ON p.id = x.product_id WHERE x.estimate_id = $1" : "repair_estimate_draft_item x JOIN repair_estimate_draft d ON d.id = x.draft_id JOIN product p ON p.id = x.product_id WHERE d.order_id = $1";
  return (await c.query(`SELECT ${WANTED} FROM ${from} AND p.stocked AND p.active AND x.quantity > 0 GROUP BY x.product_id, p.tracking, p.name ORDER BY p.name`, [latest ?? orderId])).rows;
}

/**
 * Plant die Teile des Voranschlags ein: Neue kommen dazu, zu kleine Mengen steigen, mehr Geplantes bleibt. Vorhandenes wird reserviert, der Rest als Bedarf gemeldet.
 * Mit `agreed` gilt außerdem der vereinbarte Preis. Wiederholen ist unschädlich.
 */
export async function planEstimateParts(c: Client, p: Principal, o: RepairRow, agreed: boolean): Promise<number> {
  let changed = 0;
  for (const x of await wanted(c, o.id)) {
    // Von Einzelstücken gibt es nur ganze; eine alte Fassung soll daran nicht scheitern
    if (x.tracking === "serial" && !isWhole(x.quantity)) continue;
    const old = (await c.query("SELECT id, quantity::text, unit_price::text FROM repair_part WHERE order_id = $1 AND product_id = $2", [o.id, x.product_id])).rows[0] as { id: string; quantity: string; unit_price: string } | undefined;
    const more = !old || compare(x.quantity, old.quantity) > 0;
    if (!more && (!agreed || compare(x.unit_price, old.unit_price) === 0)) continue;
    const product = await loadProduct(c, x.product_id);
    const id = old
      ? (await c.query("UPDATE repair_part SET quantity = greatest(quantity, $2), unit_price = CASE WHEN $4 THEN $3 ELSE unit_price END WHERE id = $1 RETURNING id", [old.id, x.quantity, x.unit_price, agreed])).rows[0].id as string
      : (await c.query("INSERT INTO repair_part (tenant_id, order_id, product_id, name, unit, quantity, unit_price) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, o.id, product.id, product.name, product.unit, x.quantity, x.unit_price])).rows[0].id as string;
    if (!more) continue;
    await coverPart(c, p, o, id);
    await logEvent(c, p, o.id, "part", `Aus dem Voranschlag eingeplant: ${x.quantity.replace(/\.?0+$/, "")} ${product.unit} ${product.name}`);
    changed++;
  }
  return changed;
}
