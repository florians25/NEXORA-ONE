import { add, allocate, compare, divide, findPrice, germanNumber, isZero, lineAmount, localDay, multiply, type PriceEntry, type PriceResult, type TaxClass } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";

/** Fachlicher Tag für Belege und Fristen. */
export const today = () => localDay(Date.now(), "Europe/Berlin");

export interface ProductRow {
  id: string; number: string; kind: string; name: string; description: string; unit: string; unit_code: string; tax_class: TaxClass; sales_price: string; purchase_price: string | null; stocked: boolean; active: boolean;
}
const PRODUCT = "id, number, kind, name, description, unit, unit_code, tax_class, sales_price, purchase_price, stocked, active";

export async function loadProduct(c: Client, id: string): Promise<ProductRow> {
  const row = (await c.query(`SELECT ${PRODUCT} FROM product WHERE id = $1`, [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  return row;
}

/** Preis eines Artikels für einen Kunden am Stichtag, mit allen geprüften Quellen. Ohne Kunde zählen nur Standardliste und Grundpreis. */
export async function priceFor(c: Client, product: Pick<ProductRow, "id" | "sales_price">, partnerId: string | null, quantity: string, day: string): Promise<PriceResult> {
  const profile = partnerId ? (await c.query("SELECT price_list_id, discount_percent FROM partner_sales WHERE partner_id = $1", [partnerId])).rows[0] : undefined;
  // Die Gültigkeit der Liste begrenzt die ihrer Einträge
  const { rows } = await c.query(
    `SELECT x.id, CASE WHEN x.partner_id IS NOT NULL THEN 'customer' WHEN l.id = $3 THEN 'list' ELSE 'default_list' END AS source, coalesce(l.name, '') AS label,
            x.min_quantity::text AS "minQuantity", x.unit_price::text AS "unitPrice", x.discount_percent::text AS "discountPercent",
            greatest(x.valid_from, l.valid_from)::text AS "validFrom", least(x.valid_to, l.valid_to)::text AS "validTo"
     FROM product_price x LEFT JOIN price_list l ON l.id = x.price_list_id
     WHERE x.product_id = $1 AND (x.partner_id = $2 OR (l.active AND (l.id = $3 OR l.is_default)))`,
    [product.id, partnerId, profile?.price_list_id ?? null]);
  return findPrice({ basePrice: product.sales_price, quantity, day, entries: rows as PriceEntry[], customerDiscount: profile?.discount_percent ?? "0" });
}

/** Kosten je Einheit; bei Bundles die Summe der Bestandteile, sofern alle bekannt sind. */
export async function unitCost(c: Client, product: Pick<ProductRow, "id" | "kind" | "purchase_price">): Promise<string | null> {
  if (product.kind !== "bundle" || product.purchase_price !== null) return product.purchase_price;
  const { rows } = await c.query("SELECT x.quantity, p.purchase_price FROM product_component x JOIN product p ON p.id = x.product_id WHERE x.bundle_id = $1", [product.id]);
  return rows.length && rows.every((r) => r.purchase_price !== null) ? add("0", ...rows.map((r) => multiply([r.quantity, r.purchase_price], 4))) : null;
}

export interface DraftLine {
  kind: "item" | "text"; productId: string | null; productNumber: string | null; stocked: boolean; name: string; description: string; quantity: string; unit: string; unitCode: string; unitPrice: string; discountPercent: string;
  taxClass: TaxClass; unitCost: string | null; optional: boolean; priceSource: string; bundleName: string;
}
const sourceOf = (r: PriceResult) => `${r.source}${r.label ? `:${r.label}` : ""}${r.customerDiscount ? "+discount" : ""}`.slice(0, 200);

/**
 * Fertige Belegzeilen für einen Artikel. Ein Bundle erscheint als eine Zeile oder aufgelöst: Sein Preis verteilt sich dann nach den
 * regulären Preisen auf die Bestandteile, sodass die Summe gleich bleibt. Ohne eigenen Preis gelten die Preise der Bestandteile.
 */
export async function productLines(c: Client, productId: string, partnerId: string | null, quantity: string, day: string, resolve: boolean) {
  const product = await loadProduct(c, productId);
  const price = await priceFor(c, product, partnerId, quantity, day);
  const parts = product.kind !== "bundle" ? [] : (await c.query(
    `SELECT x.quantity AS part, ${PRODUCT.split(", ").map((n) => `p.${n}`).join(", ")} FROM product_component x JOIN product p ON p.id = x.product_id WHERE x.bundle_id = $1 ORDER BY x.position, p.name`, [product.id])).rows as (ProductRow & { part: string })[];
  const mustResolve = parts.some((x) => x.stocked);
  const line = (x: ProductRow, more: Partial<DraftLine>): DraftLine => ({
    kind: "item", productId: x.id, productNumber: x.number, stocked: x.stocked, name: x.name, description: x.description, quantity, unit: x.unit, unitCode: x.unit_code, unitPrice: "0", discountPercent: "0.00", taxClass: x.tax_class,
    unitCost: x.purchase_price, optional: false, priceSource: "", bundleName: "", ...more,
  });
  if (!parts.length || !(resolve || mustResolve)) {
    const contents = parts.map((x) => `${germanNumber(x.part)} × ${x.name}`).join("\n");
    return { price, mustResolve, lines: [line(product, {
      description: [product.description, contents].filter(Boolean).join("\n"), unitPrice: price.unitPrice, discountPercent: price.discountPercent, unitCost: await unitCost(c, product), priceSource: sourceOf(price),
    })] };
  }
  const detailed = [];
  for (const part of parts) {
    const amount = multiply([part.part, quantity], 3);
    const own = await priceFor(c, part, partnerId, amount, day);
    detailed.push({ part, amount, own });
  }
  const regular = detailed.map((x) => lineAmount(x.amount, x.own.unitPrice, x.own.discountPercent));
  const split = !isZero(price.net) && regular.some((n) => compare(n, "0") > 0);
  const shares = split ? allocate(price.net, regular) : regular;
  return { price, mustResolve, lines: detailed.map(({ part, amount, own }, i) => line(part, {
    quantity: amount, bundleName: product.name, priceSource: split ? `bundle:${product.name}`.slice(0, 200) : sourceOf(own),
    ...(split ? { unitPrice: divide(shares[i]!, amount, 4) } : { unitPrice: own.unitPrice, discountPercent: own.discountPercent }),
  })) };
}
