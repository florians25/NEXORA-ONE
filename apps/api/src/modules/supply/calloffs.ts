import { add, compare } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { invalid } from "./core.ts";

/** Abruf aus einer Rahmenvereinbarung: Eine Bestellposition verbraucht vereinbarte Menge. */
export interface AgreementLink { id: string; price: string }
interface Line {
  productId: string | null; quantity: string;
  /** undefined: Bezug bleibt, wie er war · null: lösen */
  wanted: string | null | undefined;
  /** gespeicherter Stand derselben Position mit demselben Artikel */
  old: { itemId: string | null; quantity: string } | null;
}
const CALLABLE = "a.status = 'active' AND (now() AT TIME ZONE 'Europe/Berlin')::date BETWEEN a.valid_from AND coalesce(a.valid_to, 'infinity')";

/** Prüft die Bezüge der Positionen und sperrt die Rahmenpositionen, damit zwei Abrufe nicht dieselbe Restmenge nehmen. */
export async function agreementItems(c: Client, supplierId: string, lines: Line[]): Promise<(AgreementLink | null)[]> {
  const ids = lines.map((x) => (x.wanted === undefined ? x.old?.itemId ?? null : x.wanted)), used = [...new Set(ids.filter(Boolean))];
  if (!used.length) return lines.map(() => null);
  await c.query("SELECT 1 FROM purchase_agreement_item WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [used]);
  const items = new Map((await c.query(
    `SELECT i.id, i.product_id, i.unit_price::text AS price, a.supplier_id, ${CALLABLE} AS callable FROM purchase_agreement_item i JOIN purchase_agreement a ON a.id = i.agreement_id WHERE i.id = ANY($1::uuid[])`, [used])).rows.map((r) => [r.id as string, r]));
  return lines.map((x, index) => {
    const id = ids[index];
    if (!id) return null;
    const item = items.get(id);
    if (!item || item.supplier_id !== supplierId || item.product_id !== x.productId) {
      // Wechselt der Lieferant der Bestellung, ist sie kein Abruf mehr
      if (x.wanted === undefined) return null;
      throw invalid(`items/${index}/agreementItemId`, "REFERENCE_INVALID");
    }
    // Schon Abgerufenes bleibt nach Ende der Laufzeit änderbar, aber nicht mehr zu erhöhen
    if (!item.callable && !(x.old?.itemId === id && compare(x.quantity, x.old.quantity) <= 0)) throw invalid(`items/${index}/quantity`, "AGREEMENT_NOT_ACTIVE");
    return { id, price: item.price };
  });
}
/** Nach dem Schreiben: Alle Abrufe zusammen dürfen die vereinbarte Menge nicht überschreiten. */
export async function checkCalled(c: Client, links: (AgreementLink | null)[]): Promise<void> {
  const ids = links.map((l) => l?.id);
  const { rows } = await c.query(
    `SELECT i.id FROM purchase_agreement_item i JOIN purchase_order_item k ON k.agreement_item_id = i.id JOIN purchase_order o ON o.id = k.order_id
     WHERE i.id = ANY($1::uuid[]) AND o.status <> 'cancelled' GROUP BY i.id, i.quantity HAVING sum(k.quantity - k.closed_quantity) > i.quantity`, [ids.filter(Boolean)]);
  if (rows.length) throw invalid(`items/${ids.lastIndexOf(rows[0].id)}/quantity`, "AGREEMENT_EXCEEDED");
}
/** Bestellt aus gemeldetem Bedarf zuerst aus einer laufenden Rahmenvereinbarung, wenn dort noch genug offen ist. */
export async function useAgreements(c: Client, supplierId: string, items: { productId?: string | null; quantity: string; agreementItemId?: string | null }[]): Promise<void> {
  const taken = new Map<string, string>();
  for (const x of items) {
    if (!x.productId) continue;
    const { rows } = await c.query(
      `SELECT g.id, g.open::text FROM purchase_agreement_progress g JOIN purchase_agreement a ON a.id = g.agreement_id JOIN purchase_agreement_item i ON i.id = g.id
       WHERE a.supplier_id = $1 AND i.product_id = $2 AND ${CALLABLE} AND g.open >= $3 ORDER BY a.valid_to NULLS LAST, a.number, i.position`, [supplierId, x.productId, x.quantity]);
    const fit = rows.find((r) => compare(add(taken.get(r.id) ?? "0", x.quantity), r.open) <= 0);
    if (!fit) continue;
    x.agreementItemId = fit.id;
    taken.set(fit.id, add(taken.get(fit.id) ?? "0", x.quantity));
  }
}
