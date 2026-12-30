import type { Client, Principal } from "../../db.ts";
import { loadProduct } from "./pricing.ts";

/** Bestand, Lieferanten und letzte Verkäufe eines Artikels für die Position eines Belegs; Einkaufspreise nur mit purchase.read */
export async function productFacts(c: Client, p: Principal, productId: string, partnerId: string | null, quantity: string) {
  const product = await loadProduct(c, productId);
  const stock = product.stocked ? (await c.query('SELECT available::text, reserved::text, on_order::text AS "onOrder" FROM stock_product_list WHERE id = $1', [product.id])).rows[0] ?? null : null;
  const suppliers = p.permissions.has("purchase.read") ? (await c.query(
    `SELECT s.supplier_id AS "supplierId", b.name, s.supplier_number AS "supplierNumber", supplier_price(s.id, $2)::text AS price, s.minimum_quantity::text AS "minimumQuantity", s.lead_days AS "leadDays", s.preferred, s.blocked,
        coalesce(s.valid_to < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS expired
     FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = $1 AND b.status = 'active' ORDER BY s.blocked, s.preferred DESC, supplier_price(s.id, $2), b.name`, [product.id, quantity])).rows : [];
  const sold = partnerId ? (await c.query(
    `SELECT d.id, d.number, d.document_date::text AS "on", i.quantity::text, i.unit, i.unit_price::text AS "unitPrice", i.discount_percent::text AS "discountPercent" FROM sales_item i JOIN sales_document d ON d.id = i.document_id
     WHERE i.product_id = $1 AND d.partner_id = $2 AND d.kind = 'order' AND d.status <> 'cancelled' ORDER BY d.document_date DESC, d.number DESC LIMIT 5`, [product.id, partnerId])).rows : [];
  return { id: product.id, number: product.number, name: product.name, unit: product.unit, stocked: product.stocked, active: product.active, stock, suppliers, sold };
}
