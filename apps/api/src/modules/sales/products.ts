import type { FastifyInstance } from "fastify";
import { isPrice, isQuantity, isWebUrl } from "@nexora/domain";
import type { Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { invalid, noteSchema, nullableDay, priceSchema, quantitySchema } from "../supply/core.ts";

interface OfferInput {
  supplierNumber?: string; supplierName?: string; price: string; minimumQuantity?: string; packSize?: string; leadDays?: number; validTo?: string | null; website?: string; note?: string; preferred?: boolean; blocked?: boolean;
  takePrice?: boolean; tiers?: { minQuantity: string; price: string }[];
}
interface BulkInput { items: { id: string; version: number }[]; groupId?: string | null; taxClass?: string; active?: boolean; usage?: "both" | "shop" | "service"; price?: { basis: "sales" | "purchase"; percent: string; rounding: string }; dryRun?: boolean }
const internalOnly = (p: Principal) => { if (p.partnerId) throw new AppError(403, "FORBIDDEN"); };

/** Pflege des Artikelstamms, soweit sie mehrere Tabellen oder Artikel zugleich betrifft. */
export async function productPlugin(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["products"], object = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties });

  app.get("/api/v1/products/:id/suppliers", { config: { permission: "purchase.read" }, schema: { tags, summary: "Lieferanten eines Artikels mit Konditionen, Staffelpreisen und letztem Einkauf", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    internalOnly(p);
    return { value: (await db.asPrincipal(p, (c) => c.query(
      `SELECT s.id, s.version, s.supplier_id AS "supplierId", b.name AS "supplier", s.supplier_number AS "supplierNumber", s.supplier_name AS "supplierName", s.price::text, s.minimum_quantity::text AS "minimumQuantity", s.pack_size::text AS "packSize", s.lead_days AS "leadDays",
              s.valid_to::text AS "validTo", coalesce(s.valid_to < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS expired, s.website, s.note, s.preferred, s.blocked,
              (SELECT coalesce(json_agg(json_build_object('minQuantity', t.min_quantity::text, 'price', t.price::text) ORDER BY t.min_quantity), '[]') FROM product_supplier_price t WHERE t.offer_id = s.id) AS tiers,
              x.id AS "lastOrderId", x.number AS "lastNumber", x.day::text AS "lastOn", x.price::text AS "lastPrice"
       FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id
       LEFT JOIN LATERAL (SELECT o.id, o.number, o.order_date AS day, round(i.unit_price * (100 - i.discount_percent) / 100, 4) AS price FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id
                          WHERE i.product_id = s.product_id AND o.supplier_id = s.supplier_id AND o.status IN ('ordered', 'completed') ORDER BY o.order_date DESC, o.number DESC LIMIT 1) x ON true
       WHERE s.product_id = $1 ORDER BY s.blocked, s.preferred DESC, s.price`, [idOf(req)]))).rows };
  });

  app.put("/api/v1/products/:id/suppliers/:supplierId", {
    config: { permission: "purchase.write" }, schema: {
      tags, summary: "Konditionen eines Lieferanten mit Staffelpreisen anlegen oder ersetzen; verlangt If-Match (W/\"0\" beim ersten Mal)", params: { type: "object", required: ["id", "supplierId"], properties: { id: uuid, supplierId: uuid } },
      body: object(["price"], {
        supplierNumber: { type: "string", maxLength: 100 }, supplierName: { type: "string", maxLength: 200 }, price: priceSchema, minimumQuantity: quantitySchema, packSize: quantitySchema, leadDays: { type: "integer", minimum: 0, maximum: 730 }, validTo: nullableDay,
        website: { type: "string", maxLength: 500 }, note: noteSchema, preferred: { type: "boolean" }, blocked: { type: "boolean" }, takePrice: { type: "boolean", description: "Grundpreis auch als Einkaufspreis des Artikels übernehmen; verlangt product.write" },
        tiers: { type: "array", maxItems: 20, items: object(["minQuantity", "price"], { minQuantity: quantitySchema, price: priceSchema }) },
      }),
    },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as OfferInput, { id, supplierId } = req.params as { id: string; supplierId: string }, tiers = b.tiers ?? [];
    internalOnly(p);
    if (b.takePrice && !p.permissions.has("product.write")) throw new AppError(403, "FORBIDDEN");
    if (!isPrice(b.price)) throw invalid("price");
    for (const f of ["minimumQuantity", "packSize"] as const) if (b[f] !== undefined && !isQuantity(b[f])) throw invalid(f);
    if (b.website && !isWebUrl(b.website)) throw invalid("website", "INVALID_URL");
    if (b.blocked && b.preferred) throw invalid("blocked");
    const seen = new Set<number>();
    for (const [i, t] of tiers.entries()) {
      if (!isQuantity(t.minQuantity)) throw invalid(`tiers/${i}/minQuantity`);
      if (!isPrice(t.price)) throw invalid(`tiers/${i}/price`);
      if (seen.has(Number(t.minQuantity))) throw invalid(`tiers/${i}/minQuantity`, "DUPLICATE");
      seen.add(Number(t.minQuantity));
    }
    return db.asPrincipal(p, async (c) => {
      const product = (await c.query("SELECT kind FROM product WHERE id = $1 FOR UPDATE", [id])).rows[0];
      if (!product) throw new AppError(404, "NOT_FOUND");
      const known = (await c.query("SELECT id, version FROM product_supplier WHERE product_id = $1 AND supplier_id = $2 FOR UPDATE", [id, supplierId])).rows[0];
      assertVersion(req.headers["if-match"], known?.version ?? 0);
      // Pakete werden nicht eingekauft, sondern ihre Bestandteile
      if (product.kind === "bundle") throw invalid("supplierId", "INVALID_VALUE");
      if (!known && !(await c.query("SELECT 1 FROM business_partner WHERE id = $1 AND is_supplier", [supplierId])).rowCount) throw invalid("supplierId", "REFERENCE_INVALID");
      if (b.preferred) await c.query("UPDATE product_supplier SET preferred = false WHERE product_id = $1 AND supplier_id <> $2 AND preferred", [id, supplierId]);
      const values = [p.tenantId, id, supplierId, b.supplierNumber?.trim() ?? "", b.supplierName?.trim() ?? "", b.price, b.minimumQuantity ?? "1", b.packSize ?? "1", b.leadDays ?? 0, b.validTo ?? null, b.website?.trim() ?? "", b.note?.trim() ?? "", b.preferred ?? false, b.blocked ?? false];
      const offer = (await c.query(known
        ? "UPDATE product_supplier SET supplier_number = $4, supplier_name = $5, price = $6, minimum_quantity = $7, pack_size = $8, lead_days = $9, valid_to = $10, website = $11, note = $12, preferred = $13, blocked = $14 WHERE tenant_id = $1 AND product_id = $2 AND supplier_id = $3 RETURNING id, version"
        : "INSERT INTO product_supplier (tenant_id, product_id, supplier_id, supplier_number, supplier_name, price, minimum_quantity, pack_size, lead_days, valid_to, website, note, preferred, blocked) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, version", values)).rows[0];
      await c.query("DELETE FROM product_supplier_price WHERE offer_id = $1 AND min_quantity <> ALL($2::numeric[])", [offer.id, tiers.map((t) => t.minQuantity)]);
      for (const t of tiers) await c.query(
        "INSERT INTO product_supplier_price AS t (tenant_id, offer_id, min_quantity, price) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, offer_id, min_quantity) DO UPDATE SET price = excluded.price WHERE t.price <> excluded.price", [p.tenantId, offer.id, t.minQuantity, t.price]);
      if (b.takePrice) await c.query("UPDATE product SET purchase_price = $2 WHERE id = $1 AND purchase_price IS DISTINCT FROM $2::numeric", [id, b.price]);
      return offer;
    });
  });

  app.post("/api/v1/products/:id/copy", {
    config: { permission: "product.write" }, schema: { tags, summary: "Artikel mit Stückliste und, bei Einkaufsrecht, Lieferantenkonditionen kopieren; GTIN und Sonderpreise nicht", params: idParams, body: object(["name"], { name: { type: "string", minLength: 1, maxLength: 200 } }) },
  }, async (req, reply) => {
    const p = requirePrincipal(req), name = (req.body as { name: string }).name.trim();
    internalOnly(p);
    if (!name) throw invalid("name", "REQUIRED");
    const copy = await db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM product WHERE id = $1", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
      const number = await nextNumber(c, "product"), columns = "kind, material_type, description, internal_note, group_id, unit, unit_code, tax_class, sales_price, purchase_price, manufacturer, manufacturer_number, stocked, tracking, construction, reverse_charge_goods, planned_minutes, warranty_months, purchase_text, website, net_weight, origin_country, customs_number, for_shop, for_service";
      const id = (await c.query(`INSERT INTO product (tenant_id, number, name, ${columns}) SELECT tenant_id, $2, $3, ${columns} FROM product WHERE id = $1 RETURNING id`, [idOf(req), number, name])).rows[0].id as string;
      await c.query("INSERT INTO product_component (tenant_id, bundle_id, product_id, position, quantity) SELECT tenant_id, $2, product_id, position, quantity FROM product_component WHERE bundle_id = $1", [idOf(req), id]);
      if (p.permissions.has("purchase.write")) {
        const terms = "supplier_id, supplier_number, supplier_name, price, minimum_quantity, pack_size, lead_days, valid_to, website, note, preferred, blocked";
        await c.query(`INSERT INTO product_supplier (tenant_id, product_id, ${terms}) SELECT tenant_id, $2, ${terms} FROM product_supplier WHERE product_id = $1`, [idOf(req), id]);
        await c.query(`INSERT INTO product_supplier_price (tenant_id, offer_id, min_quantity, price) SELECT t.tenant_id, n.id, t.min_quantity, t.price FROM product_supplier_price t JOIN product_supplier o ON o.id = t.offer_id JOIN product_supplier n ON n.product_id = $2 AND n.supplier_id = o.supplier_id
                       WHERE o.product_id = $1`, [idOf(req), id]);
      }
      return { id, number };
    });
    return reply.code(201).send(copy);
  });

  app.post("/api/v1/products/bulk", {
    config: { permission: "product.write" }, schema: {
      tags, summary: "Mehrere Artikel ändern: Gruppe, Steuerklasse, Verwendung, Aktiv-Kennzeichen oder Verkaufspreis in Prozent; dryRun rechnet nur vor. Ändert alle oder keinen",
      body: object(["items"], {
        items: { type: "array", minItems: 1, maxItems: 500, items: object(["id", "version"], { id: uuid, version: { type: "integer", minimum: 1 } }) }, groupId: { type: ["string", "null"], format: "uuid" }, taxClass: { type: "string", enum: ["standard", "reduced", "exempt"] }, active: { type: "boolean" }, usage: { type: "string", enum: ["both", "shop", "service"], description: "Verwendung: Kasse, Dienstleistung oder beides" },
        price: object(["basis", "percent", "rounding"], { basis: { type: "string", enum: ["sales", "purchase"], description: "bisheriger Verkaufspreis oder Einkaufspreis als Grundlage" }, percent: { type: "string", pattern: "^-?\\d{1,4}(\\.\\d{1,2})?$" }, rounding: { type: "string", enum: ["0.01", "0.1", "1"] } }),
        dryRun: { type: "boolean" },
      }),
    },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as BulkInput;
    internalOnly(p);
    if (!["groupId", "taxClass", "active", "usage", "price"].some((k) => k in b)) throw invalid("items", "REQUIRED");
    if (b.price && Number(b.price.percent) < -100) throw invalid("percent");
    if (b.price?.basis === "purchase" && !p.permissions.has("sales.internal") && !p.permissions.has("purchase.read")) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const ids = b.items.map((x) => x.id), versions = new Map(b.items.map((x) => [x.id, x.version]));
      const { rows } = await c.query(
        `SELECT id, number, name, version, sales_price::text AS before, CASE WHEN $2::numeric IS NULL THEN sales_price ELSE coalesce(round((CASE $3::text WHEN 'sales' THEN sales_price ELSE purchase_price END) * (100 + $2::numeric) / 100 / $4::numeric) * $4::numeric, sales_price) END::numeric(14,4)::text AS after,
                $3::text = 'purchase' AND purchase_price IS NULL AS "noBasis" FROM product WHERE id = ANY($1::uuid[]) ORDER BY name, number FOR UPDATE`, [ids, b.price?.percent ?? null, b.price?.basis ?? null, b.price?.rounding ?? null]);
      if (rows.length !== versions.size) throw new AppError(404, "NOT_FOUND");
      if (rows.some((r) => r.version !== versions.get(r.id))) throw new AppError(412, "CONFLICT_VERSION");
      if (!b.dryRun) await c.query(
        `UPDATE product p SET sales_price = n.price, group_id = CASE WHEN $3 THEN $4::uuid ELSE group_id END, tax_class = coalesce($5, tax_class), active = coalesce($6, active), for_shop = CASE WHEN $7::text IS NULL THEN for_shop ELSE $7 <> 'service' END, for_service = CASE WHEN $7::text IS NULL THEN for_service ELSE $7 <> 'shop' END FROM unnest($1::uuid[], $2::numeric[]) AS n(id, price) WHERE p.id = n.id`,
        [rows.map((r) => r.id), rows.map((r) => r.after), "groupId" in b, b.groupId ?? null, b.taxClass ?? null, b.active ?? null, b.usage ?? null]);
      return { value: rows.map(({ version: _, noBasis, ...r }) => ({ ...r, noBasis: noBasis === true })) };
    });
  });
}
