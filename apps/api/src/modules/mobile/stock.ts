import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { requirePrincipal } from "../auth.ts";
import { sendState } from "./snapshot.ts";

const MAX_PRODUCTS = 3000, MAX_SERIALS = 10_000;

/** Lagerbestand zum Nachschlagen ohne Verbindung: Artikel, Bestände je Ort, Exemplare am Lager. Ohne Preise und Kosten. */
async function stock(c: Client) {
  const q = async (sql: string, ...values: unknown[]) => (await c.query(sql, values)).rows as Record<string, unknown>[];
  // Artikel mit Bestand zuerst: Sie braucht man im Lager, falls die Obergrenze greift
  const products = await q(
    `SELECT id, number, name, unit, tracking, manufacturer, manufacturer_number AS "manufacturerNumber", gtin, available::text, reserved::text, on_order::text AS "onOrder", minimum_stock::text AS "minimumStock", shortage
     FROM stock_product_list WHERE active OR available + reserved + blocked + defective > 0 ORDER BY available + reserved + blocked + defective > 0 DESC, lower(name), id LIMIT $1`, MAX_PRODUCTS + 1);
  const truncated = products.length > MAX_PRODUCTS;
  if (truncated) products.length = MAX_PRODUCTS;
  const balances = Map.groupBy(await q(
    `SELECT b.product_id AS "productId", b.location_id AS "locationId", l.code, l.name, l.kind, b.state, b.owner_id AS "ownerId", o.name AS "ownerName", x.number AS batch, b.quantity::text
     FROM stock_balance b JOIN stock_location l ON l.id = b.location_id LEFT JOIN business_partner o ON o.id = b.owner_id LEFT JOIN stock_batch x ON x.id = b.batch_id WHERE b.product_id = ANY($1) AND b.quantity > 0 ORDER BY l.code, b.state, x.number, b.id`, products.map((p) => p.id)), (b) => b.productId);
  const serials = await q(
    `SELECT id, number, product_id AS "productId", location_id AS "locationId", state, owner_id AS "ownerId" FROM stock_serial WHERE status = 'in_stock' ORDER BY number, id LIMIT $1`, MAX_SERIALS);
  return { truncated, products: products.map((p) => ({ ...p, balances: (balances.get(p.id) ?? []).map(({ productId: _, ...b }) => b), reservations: [] })), serials };
}

export function stockRoutes(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/mobile/stock", {
    config: { permission: "stock.read", feature: "mobile_app" },
    schema: { tags: ["mobile"], summary: "Lagerbestand zum Nachschlagen ohne Verbindung", description: `Höchstens ${MAX_PRODUCTS} Artikel und ${MAX_SERIALS} Exemplare am Lager, ohne Preise. Mit If-None-Match antwortet der Server 304, wenn sich nichts geändert hat.` },
  }, async (req, reply) => sendState(req, reply, await db.asPrincipal(requirePrincipal(req), stock)));
}
