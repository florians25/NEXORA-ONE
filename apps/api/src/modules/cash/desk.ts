import { add, divide, lineNet, multiply, round, spreadTax, subtract, taxRateOn } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { oneOf, string, today } from "../finance/base.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { saleLines, type Item, type SaleDiscount } from "../mobile/counter.ts";
import { CUSTOMER_BODY } from "../repair/intake.ts";
import { assertVersion, idOf, idParams, paged, pageQuery, pageSql } from "../rest.ts";
import { couponCode } from "./coupons.ts";
import { createShopOrder, listShopOrders, viewShopOrder, type ShopOrderInput } from "./orders.ts";
import { addShopPrice, endShopPrice, findPurchases, listShopPrices, shopOffer } from "./price.ts";
import { orderBon, pickupBon, slipBon, voucherBon, type Bon } from "./print.ts";
import { cancelSlip, handOutPickup, listPickups, listSlips, saveSlip, viewPickup, viewSlip, type Priced, type SlipInput } from "./slips.ts";
import { listVouchers, viewVoucher, voucherCode } from "./vouchers.ts";

// Verkäuferplatz und Warenausgabe: Artikelauskunft, Kaufzettel, Kundenbestellung, Abholschein, Gutscheinverwaltung und die Suche nach einem gescannten Code

/** Preise eines Warenkorbs ohne Lager und Buchung: dieselbe Rechnung wie beim Verkauf, aber auch für Ware, die gerade nicht da ist */
export async function priceCart(c: Client, b: { items: Item[]; discount?: SaleDiscount; partnerId?: string }): Promise<Priced & { discount: string; unitGross: string[]; stock: { item: number; available: string; enough: boolean }[] }> {
  const day = today(), small = await smallBusinessOn(c, day), { lines, origin, before } = await saleLines(c, b, b.partnerId ?? null, day), rateOf = (n: number) => (small ? "0" : taxRateOn(lines[n]!.taxClass, day)), nets = lines.map((l) => lineNet(l));
  const groups = [...Map.groupBy(lines.map((_, n) => n), rateOf)].map(([rate, at]) => { const base = add("0.00", ...at.map((n) => nets[n]!)); return { group: rate, rate, base, tax: round(divide(multiply([base, rate], 6), "100", 6)) }; });
  const parts = spreadTax(nets.map((net, n) => ({ net, group: rateOf(n) })), groups), saved = (n: number) => (before[n] ? subtract(round(before[n]!), parts[n]!.gross) : "0.00"), total = (own: number[], of: (n: number) => string) => add("0.00", ...own.map(of));
  const at = (item: number) => origin.flatMap((o, n) => (o === item ? [n] : []));
  const stock = (await c.query("SELECT p.id, s.available::text FROM product p JOIN stock_product_list s ON s.id = p.id WHERE p.id = ANY($1) AND p.stocked", [b.items.flatMap((i) => i.productId ?? [])])).rows as { id: string; available: string }[];
  return {
    lines: lines.map((l, n) => ({ item: origin[n]!, name: l.name, unit: l.unit, gross: parts[n]!.gross, discount: saved(n) })), gross: total(lines.map((_, n) => n), (n) => parts[n]!.gross), discount: total(lines.map((_, n) => n), saved),
    unitGross: b.items.map((x, i) => x.gross ?? divide(add(total(at(i), (n) => parts[n]!.gross), total(at(i), saved)), x.quantity, 2)),
    stock: b.items.flatMap((x, item) => { const s = stock.find((r) => r.id === x.productId); return s ? [{ item, available: s.available, enough: Number(s.available) >= Number(x.quantity) }] : []; }),
  };
}

/** Alles, was ein Verkäufer im Kundengespräch braucht; keine Einkaufspreise, keine internen Notizen */
async function productInfo(c: Client, id: string) {
  const r = (await c.query(
    `SELECT p.id, p.number, p.name, p.description, p.unit, p.kind, p.manufacturer, p.manufacturer_number AS "manufacturerNumber", coalesce(p.gtin, '') AS gtin, coalesce(p.plu, '') AS plu, coalesce(g.name, '') AS "group", p.stocked, p.tracking = 'serial' AS serial, p.active, p.for_shop AS "forShop", p.warranty_months AS "warrantyMonths", p.group_id, p.sales_price::text, p.tax_class,
       s.available::text, s.reserved::text, s.on_order::text AS "onOrder" FROM product p LEFT JOIN product_group g ON g.id = p.group_id LEFT JOIN stock_product_list s ON s.id = p.id WHERE p.id = $1`, [id])).rows[0];
  if (!r) throw new AppError(404, "NOT_FOUND");
  const { sales_price, tax_class, group_id, ...view } = r, day = today(), list = async (sql: string) => (await c.query(sql, [id])).rows;
  return {
    ...view, ...await shopOffer(c, { id, sales_price, tax_class }, day),
    // Ersatz aus derselben Warengruppe, was da ist und preislich am nächsten liegt
    alternatives: !group_id ? [] : await Promise.all((await c.query(`SELECT p.id, p.number, p.name, p.unit, p.sales_price::text, p.tax_class, s.available::text FROM product p JOIN stock_product_list s ON s.id = p.id
      WHERE p.group_id = $2 AND p.id <> $1 AND p.active AND p.for_shop AND s.available > 0 ORDER BY abs(p.sales_price - $3::numeric), p.name LIMIT 8`, [id, group_id, sales_price])).rows.map(async ({ sales_price: price, tax_class: tax, ...x }) => ({ ...x, gross: (await shopOffer(c, { id: x.id, sales_price: price, tax_class: tax }, day)).gross }))),
    locations: await list("SELECT l.code, l.name, sum(b.quantity)::text AS quantity FROM stock_balance b JOIN stock_location l ON l.id = b.location_id WHERE b.product_id = $1 AND b.state = 'available' AND b.owner_id IS NULL AND b.quantity > 0 GROUP BY l.id ORDER BY sum(b.quantity) DESC, l.code LIMIT 20"),
    incoming: await list(`SELECT coalesce(i.expected_on, h.expected_on)::text AS "expectedOn", sum(g.open)::text AS quantity FROM purchase_order_item i JOIN purchase_order h ON h.id = i.order_id JOIN purchase_order_item_progress g ON g.id = i.id
      WHERE i.product_id = $1 AND i.sales_item_id IS NULL AND h.ship_partner_id IS NULL AND h.status NOT IN ('completed', 'cancelled') AND g.open > 0 GROUP BY 1 ORDER BY 1 NULLS LAST LIMIT 10`),
    components: await list(`SELECT p.number, p.name, x.quantity::text, p.unit FROM product_component x JOIN product p ON p.id = x.product_id WHERE x.bundle_id = $1 ORDER BY x.position`),
  };
}

interface Options { db: Database; odata: ODataService; staff: (req: never) => Principal; cart: Record<string, object>; format: object; output: (reply: never, bon: Bon, f: never) => unknown }
export function deskRoutes(app: FastifyInstance, { db, odata, staff: who, cart, format, output: send }: Options) {
  const sell = { permission: "cash.sell" } as const, tags = ["cash"], staff = who as (req: unknown) => Principal, output = send as (reply: unknown, bon: Bon, f: unknown) => unknown;
  const body = (required: string[], properties: object) => ({ type: "object", additionalProperties: false, required, properties }), match = (req: { headers: Record<string, unknown> }) => req.headers["if-match"] as string | undefined;
  const tagged = <T extends { version: number }>(reply: { header: (k: string, v: string) => { send: (x: T) => unknown } }, v: T) => reply.header("etag", `W/"${v.version}"`).send(v);
  const listing = (statuses: string[]) => ({ ...pageQuery, properties: { ...pageQuery.properties, q: string(100), ...(statuses.length ? { status: oneOf(statuses) } : {}) } }), ask = (req: { query: unknown }) => { const q = req.query as { q?: string; status?: string }; return { q: (q.q ?? "").trim(), status: q.status ?? null }; };
  const print = (path: string, summary: string, bon: (c: Client, p: Principal, id: string) => Promise<Bon>) => app.get(`/api/v1/cash/${path}/:id/print`, { config: sell, schema: { tags, summary, params: idParams, querystring: format } }, async (req, reply) => {
    const p = staff(req);
    return output(reply, await db.asPrincipal(p, (c) => bon(c, p, idOf(req))), req.query);
  });

  app.get("/api/v1/cash/products/:id", { config: sell, schema: { tags, summary: "Artikelauskunft: Preis, Bestand je Lagerplatz und erwarteter Zulauf", params: idParams } }, async (req) => db.asPrincipal(staff(req), (c) => productInfo(c, idOf(req))));

  /** Ein Scan, ein Ergebnis: Der Strichcode sagt selbst, was er ist. */
  app.get("/api/v1/cash/scan", { config: sell, schema: { tags, summary: "Gescannten Code zuordnen: Kaufzettel, Abholschein, Gutschein, Coupon, Kassenbeleg, Kundenauftrag oder Artikel", querystring: { type: "object", additionalProperties: false, required: ["code"], properties: { code: { type: "string", minLength: 1, maxLength: 60 } } } } }, async (req) => {
    const code = (req.query as { code: string }).code.trim();
    return db.asPrincipal(staff(req), async (c) => {
      const voucher = voucherCode(code), coupon = couponCode(code);
      const hit = (await c.query(
        `SELECT * FROM (SELECT 1 AS n, 'slip' AS type, id FROM cash_slip WHERE number = upper($1) UNION ALL SELECT 2, 'pickup', id FROM cash_pickup WHERE number = upper($1) UNION ALL SELECT 3, 'voucher', id FROM cash_voucher WHERE code = $2
           UNION ALL SELECT 3, 'coupon', id FROM cash_coupon WHERE code = $3 UNION ALL SELECT 3, 'coupon', coupon_id FROM cash_coupon_print WHERE code = $3 AND code LIKE '97%'
           UNION ALL SELECT 4, 'receipt', r.id FROM cash_receipt r JOIN cash_register g ON g.id = r.register_id WHERE g.code || '-' || r.number = upper($1)
           UNION ALL SELECT 5, 'order', id FROM sales_document WHERE kind = 'order' AND status = 'open' AND number = upper($1) UNION ALL SELECT CASE WHEN plu = $1 THEN 0 ELSE 6 END, 'product', id FROM product WHERE active AND (gtin = $1 OR plu = $1 OR number = upper($1) OR (previous_number <> '' AND lower(previous_number) = lower($1)))) x ORDER BY n LIMIT 1`, [code, voucher, coupon])).rows[0];
      if (!hit) throw new AppError(404, voucher ? "CASH_VOUCHER_UNKNOWN" : coupon?.startsWith("97") ? "CASH_COUPON_UNKNOWN" : "NOT_FOUND");
      return { type: hit.type as string, id: hit.id as string };
    });
  });

  // ── Kaufzettel ──
  const { partnerId, items, discount } = cart as { partnerId: object; items: object; discount: object };
  app.post("/api/v1/cash/quote", { config: sell, schema: { tags, summary: "Preise eines Warenkorbs samt Bestand, auch für Ware, die nicht da ist", body: body(["items"], { partnerId, items, discount }) } }, async (req) => db.asPrincipal(staff(req), (c) => priceCart(c, req.body as Parameters<typeof priceCart>[1])));
  const slip = body(["items"], { partnerId, items, discount, customerName: string(200), pickup: { type: "boolean", description: "Ausgabe im Lager gegen Abholschein" }, note: string(500) });
  const save = async (req: { body: unknown; headers: Record<string, unknown> }, id?: string) => {
    const p = staff(req), b = req.body as SlipInput;
    return db.asPrincipal(p, async (c) => { const priced = await priceCart(c, b); return viewSlip(c, await saveSlip(c, p, b, priced, priced.unitGross, id ? { id, ifMatch: match(req) } : undefined)); });
  };
  app.get("/api/v1/cash/slips", { config: sell, schema: { tags, summary: "Kaufzettel, neueste zuerst", querystring: listing(["open", "paid", "cancelled"]) } }, async (req) => db.asPrincipal(staff(req), async (c) => { const { q, status } = ask(req); return paged(await listSlips(c, q, status, pageSql(req))); }));
  app.get("/api/v1/cash/slips/:id", { config: sell, schema: { tags, summary: "Ein Kaufzettel", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => viewSlip(c, idOf(req)))));
  app.post("/api/v1/cash/slips", { config: sell, schema: { tags, summary: "Kaufzettel am Verkäuferplatz schreiben; bezahlt wird er an der Kasse", body: slip } }, async (req, reply) => tagged(reply.code(201), await save(req)));
  app.put("/api/v1/cash/slips/:id", { config: sell, schema: { tags, summary: "Offenen Kaufzettel ändern. Verlangt If-Match", params: idParams, body: slip } }, async (req, reply) => tagged(reply, await save(req, idOf(req))));
  app.post("/api/v1/cash/slips/:id/cancel", { config: sell, schema: { tags, summary: "Offenen Kaufzettel verwerfen. Verlangt If-Match", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), async (c) => { await cancelSlip(c, idOf(req), match(req)); return viewSlip(c, idOf(req)); })));
  print("slips", "Kaufzettel drucken", async (c, p, id) => slipBon(c, p, await viewSlip(c, id)));

  // ── Warenausgabe ──
  app.get("/api/v1/cash/pickups", { config: sell, schema: { tags, summary: "Abholscheine, neueste zuerst", querystring: listing(["open", "done", "cancelled"]) } }, async (req) => db.asPrincipal(staff(req), async (c) => { const { q, status } = ask(req); return paged(await listPickups(c, q, status, pageSql(req))); }));
  app.get("/api/v1/cash/pickups/:id", { config: sell, schema: { tags, summary: "Ein Abholschein mit Ware und Lagerplatz", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => viewPickup(c, idOf(req)))));
  app.post("/api/v1/cash/pickups/:id/hand-out", { config: sell, schema: { tags, summary: "Ware herausgeben. Verlangt If-Match", params: idParams, body: body(["collectedBy"], { collectedBy: { type: "string", minLength: 1, maxLength: 200 }, note: string(500) }) } }, async (req, reply) => {
    const p = staff(req);
    return tagged(reply, await db.asPrincipal(p, async (c) => { await handOutPickup(c, p, idOf(req), match(req), req.body as { collectedBy: string; note?: string }); return viewPickup(c, idOf(req)); }));
  });
  print("pickups", "Abholschein drucken", async (c, p, id) => pickupBon(c, p, await viewPickup(c, id)));

  // ── Kundenbestellung ──
  app.get("/api/v1/cash/orders", { config: sell, schema: { tags, summary: "Offene Kundenaufträge, abholbereite zuerst", querystring: listing([]) } }, async (req) => db.asPrincipal(staff(req), async (c) => paged(await listShopOrders(c, ask(req).q, pageSql(req)))));
  app.get("/api/v1/cash/orders/:id", { config: sell, schema: { tags, summary: "Kundenauftrag mit Anzahlungen und dem, was jetzt ausgegeben werden kann", params: idParams } }, async (req) => db.asPrincipal(staff(req), (c) => viewShopOrder(c, idOf(req))));
  app.post("/api/v1/cash/orders", { config: sell, schema: { tags, summary: "Ware für einen Kunden bestellen: Auftrag, Reservierung und Bestellvorschlag in einem Schritt", body: body(["items"], { partnerId, customer: CUSTOMER_BODY, items, discount, deliveryDate: { type: ["string", "null"], format: "date", description: "dem Kunden genannter Termin" }, note: string(500) }) } }, async (req, reply) => {
    const p = staff(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => viewShopOrder(c, await createShopOrder(odata, c, p, req.body as ShopOrderInput))));
  });
  print("orders", "Bestellschein für den Kunden drucken", async (c, p, id) => orderBon(c, p, await viewShopOrder(c, id)));

  // ── Kaufnachweis und Ladenpreise ──
  app.get("/api/v1/cash/purchases", { config: sell, schema: { tags, summary: "Kaufnachweis suchen: Seriennummer, Artikel, Kunde, Beleg, Datum oder Betrag; jedes Wort muss passen", querystring: { ...listing([]), required: ["q"], properties: { ...listing([]).properties, q: { type: "string", minLength: 2, maxLength: 100 } } } } }, async (req) => db.asPrincipal(staff(req), async (c) => paged(await findPurchases(c, ask(req).q, pageSql(req)))));
  app.get("/api/v1/cash/prices", { config: sell, schema: { tags, summary: "Ladenpreise und Aktionen", querystring: { ...listing(["active", "planned", "ended"]), properties: { ...listing(["active", "planned", "ended"]).properties, productId: { type: "string", format: "uuid" } } } } }, async (req) => db.asPrincipal(staff(req), async (c) => paged(await listShopPrices(c, { ...ask(req), ...(req.query as { productId?: string }), ...ask(req) }, pageSql(req)))));
  app.post("/api/v1/cash/prices", { config: { permission: "sales.write" }, schema: { tags, summary: "Ladenpreis mit Steuer setzen; mit Enddatum ist es eine Aktion", body: body(["productId", "gross", "validFrom"], { productId: { type: "string", format: "uuid" }, gross: { type: "string", pattern: "^\\d{1,8}(\\.\\d{1,2})?$" }, validFrom: { type: "string", format: "date" }, validTo: { anyOf: [{ type: "string", format: "date" }, { type: "null" }] }, note: string(200) }) } }, async (req, reply) => {
    const p = staff(req);
    return reply.code(201).send(await db.asPrincipal(p, (c) => addShopPrice(c, p, req.body as Parameters<typeof addShopPrice>[2])));
  });
  app.post("/api/v1/cash/prices/:id/end", { config: { permission: "sales.write" }, schema: { tags, summary: "Ladenpreis beenden: ein laufender gilt noch heute, ein geplanter entfällt. Verlangt If-Match", params: idParams } }, async (req, reply) => { await db.asPrincipal(staff(req), (c) => endShopPrice(c, idOf(req), match(req))); return reply.code(204).send(); });

  // ── Gutscheine ──
  app.get("/api/v1/cash/vouchers", { config: sell, schema: { tags, summary: "Ausgegebene Gutscheine, neueste zuerst", description: "Der Code ist bis auf die letzten vier Ziffern verdeckt. Gesucht wird nach diesen vier Ziffern, dem ganzen Code, dem Kassenbeleg oder der Notiz.", querystring: listing([]) } }, async (req) => db.asPrincipal(staff(req), async (c) => paged(await listVouchers(c, ask(req).q, pageSql(req)))));
  app.get("/api/v1/cash/vouchers/:id", { config: sell, schema: { tags, summary: "Ein Gutschein mit Guthaben und Verlauf", params: idParams } }, async (req, reply) => tagged(reply, await db.asPrincipal(staff(req), (c) => viewVoucher(c, { id: idOf(req) }))));
  app.post("/api/v1/cash/vouchers/lookup", { config: { ...sell, rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { tags, summary: "Guthaben zu einem Code", body: body(["code"], { code: { type: "string", minLength: 1, maxLength: 40 } }) } }, async (req) => db.asPrincipal(staff(req), (c) => viewVoucher(c, req.body as { code: string })));
  app.patch("/api/v1/cash/vouchers/:id", { config: { permission: "cash.manage" }, schema: { tags, summary: "Gutschein sperren oder freigeben, etwa nach Verlust. Verlangt If-Match", params: idParams, body: { ...body([], { blocked: { type: "boolean" }, note: string(500) }), minProperties: 1 } } }, async (req, reply) => {
    const b = req.body as { blocked?: boolean; note?: string };
    return tagged(reply, await db.asPrincipal(staff(req), async (c) => {
      assertVersion(match(req), (await viewVoucher(c, { id: idOf(req) })).version);
      await c.query("UPDATE cash_voucher SET blocked = coalesce($2, blocked), note = coalesce($3, note) WHERE id = $1", [idOf(req), b.blocked ?? null, b.note?.trim() ?? null]);
      return viewVoucher(c, { id: idOf(req) });
    }));
  });
  print("vouchers", "Gutschein drucken; jeder Druck steht im Protokoll", async (c, p, id) => { const bon = await voucherBon(c, p, id); await audit(c, p.tenantId, p.userId, "print", "cash_voucher", id); return bon; });
}
