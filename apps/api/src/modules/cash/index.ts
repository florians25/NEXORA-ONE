import { randomBytes } from "node:crypto";
import { CASH_MOVEMENTS, DENOMINATIONS, type CashMovement } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { actorName, oneOf, percent, sendBlob, string, today } from "../finance/base.ts";
import { assertTaxPeriod, smallBusinessOn } from "../finance/invoices.ts";
import { loadIssuer } from "../letterhead.ts";
import { CUSTOMER_BODY } from "../repair/intake.ts";
import { assertVersion, day as dayType, idOf, idParams, paged, pageQuery, pageSql, uuid } from "../rest.ts";
import { shopOffer } from "./price.ts";
import { quantitySchema, serialsSchema } from "../supply/core.ts";
import { announce, beginReceipt, lockRegister, openShift, requireShift, targetOf, viewReceipt } from "./core.ts";
import { deskRoutes } from "./desk.ts";
import { couponRoutes } from "./coupon-routes.ts";
import { promotionRoutes } from "./promotion-routes.ts";
import { cashExport } from "./export.ts";
import { cashReport, checkPin, hasPin, mailReceipt, setPin } from "./extras.ts";
import { bonPdf, bonView, escPos, receiptBon, shiftBon, type Bon } from "./print.ts";
import { receiptLinkRoutes } from "./link.ts";
import { abortSale, finishSale, moveCash, payInvoice, previewSale, returnItems, voidReceipt, type ReturnInput, type SaleInput } from "./sale.ts";
import { closeRegister, openRegister, viewShift } from "./shift.ts";
import { openTse, sealTse, setUpTse, startTseExport, tseExportFile, tseExportState, TseError, type TseSetup, type TseTarget } from "./tse.ts";

const REGISTER = `SELECT r.id, r.code, r.name, r.serial_number AS "serialNumber", r.mode, r.active, r.receipt_footer AS "receiptFooter", r.receipt_link AS "receiptLink", r.receipt_link_text AS "receiptLinkText", r.receipt_download AS "receiptDownload", r.coupon_cut AS "couponCut", r.live_since AS "liveSince", r.reported_on::text AS "reportedOn", r.version,
  json_build_object('provider', r.tse_provider, 'environment', r.tse_environment, 'ready', r.tse_ready, 'serial', coalesce(r.tse_info ->> 'serial', ''), 'started', r.tse_id IS NOT NULL) AS tse,
  (SELECT json_build_object('id', s.id, 'number', s.number, 'training', s.training, 'openedAt', s.opened_at, 'openedBy', s.opened_by_name) FROM cash_shift s WHERE s.register_id = r.id AND s.closed_at IS NULL) AS shift FROM cash_register r`;
const view = async (c: Client, id: string) => { const r = (await c.query(`${REGISTER} WHERE r.id = $1`, [id])).rows[0]; if (!r) throw new AppError(404, "NOT_FOUND"); return r; };

/** Registrierkasse: Kassen, Kassentag, Verkauf, Bon, Prüfdaten. Bedienoberflächen sind die Web-Kasse und der Laden in der iPad-App. */
export async function cashPlugin(app: FastifyInstance, { db, config, odata }: { db: Database; config: Config; odata: ODataService }) {
  const x = { db, config, odata }, sellRight = { permission: "cash.sell" } as const, manage = { permission: "cash.manage" } as const, tags = ["cash"];
  const staff = (req: Parameters<typeof requirePrincipal>[0]): Principal => { const p = requirePrincipal(req); if (p.partnerId) throw new AppError(403, "FORBIDDEN"); return p; };
  const both = { type: "object", required: ["id", "receiptId"], properties: { id: uuid, receiptId: uuid } } as const, ids = (req: { params: unknown }) => req.params as { id: string; receiptId: string };

  receiptLinkRoutes(app, { db, config });

  // ── Kassen ──
  app.get("/api/v1/cash/registers", { config: sellRight, schema: { tags, summary: "Kassen mit Zustand" } }, async (req) => ({ value: await db.asPrincipal(staff(req), async (c) => (await c.query(`${REGISTER} ORDER BY r.active DESC, r.code`)).rows) }));
  app.get("/api/v1/cash/registers/:id", { config: sellRight, schema: { tags, summary: "Eine Kasse", params: idParams } }, async (req, reply) => {
    const r = await db.asPrincipal(staff(req), (c) => view(c, idOf(req)));
    return reply.header("etag", `W/"${r.version}"`).send(r);
  });
  app.post("/api/v1/cash/registers", {
    config: manage, schema: { tags, summary: "Kasse anlegen; sie beginnt im Übungsbetrieb", body: { type: "object", additionalProperties: false, required: ["code", "name"], properties: { code: { type: "string", pattern: "^[A-Z0-9-]{1,10}$" }, name: { type: "string", minLength: 1, maxLength: 60 } } } },
  }, async (req, reply) => {
    const p = staff(req), b = req.body as { code: string; name: string };
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const id = (await c.query("INSERT INTO cash_register (tenant_id, code, name, serial_number) VALUES ($1,$2,$3,$4) RETURNING id", [p.tenantId, b.code, b.name.trim(), `NX-${b.code}-${randomBytes(6).toString("hex").toUpperCase()}`])).rows[0].id;
      return view(c, id);
    }));
  });
  app.patch("/api/v1/cash/registers/:id", {
    config: manage, schema: {
      tags, summary: "Name, Bontext, Meldung ans Finanzamt oder Stilllegung", params: idParams,
      body: { type: "object", additionalProperties: false, minProperties: 1, properties: { name: { type: "string", minLength: 1, maxLength: 60 }, receiptFooter: string(500), receiptLink: { type: "string", maxLength: 300, pattern: "^(https?://[^\\s]+)?$", description: "Adresse als QR-Code auf dem Bon; leer = keiner" }, receiptLinkText: string(80), receiptDownload: { type: "boolean", description: "Kunden laden ihren Bon über einen QR-Code auf der Kundenanzeige" }, couponCut: { type: "boolean", description: "true = Papier nach dem Bon schneiden und jeden Coupon als eigenen Zettel drucken; false = Coupons unter dem Bon" }, reportedOn: { type: ["string", "null"], format: "date" }, active: { type: "boolean" } } },
    },
  }, async (req, reply) => {
    const p = staff(req), id = idOf(req), b = req.body as { name?: string; receiptFooter?: string; receiptLink?: string; receiptLinkText?: string; receiptDownload?: boolean; couponCut?: boolean; reportedOn?: string | null; active?: boolean };
    const r = await db.asPrincipal(p, async (c) => {
      const old = await lockRegister(c, id, false);
      assertVersion(req.headers["if-match"], old.version);
      if (b.active === false && await openShift(c, id)) throw new AppError(409, "CASH_SHIFT_OPEN");
      await c.query("UPDATE cash_register SET name = coalesce($2, name), receipt_footer = coalesce($3, receipt_footer), reported_on = CASE WHEN $4 THEN $5::date ELSE reported_on END, active = coalesce($6, active), receipt_link = coalesce($7, receipt_link), receipt_link_text = coalesce($8, receipt_link_text), receipt_download = coalesce($9, receipt_download), coupon_cut = coalesce($10, coupon_cut) WHERE id = $1", [id, b.name?.trim() ?? null, b.receiptFooter ?? null, b.reportedOn !== undefined, b.reportedOn ?? null, b.active ?? null, b.receiptLink ?? null, b.receiptLinkText?.trim() ?? null, b.receiptDownload ?? null, b.couponCut ?? null]);
      return view(c, id);
    });
    return reply.header("etag", `W/"${r.version}"`).send(r);
  });

  app.post("/api/v1/cash/registers/:id/tse", {
    config: { ...manage, rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: {
      tags, summary: "TSE anbinden (fiskaly SIGN DE)", description: "Richtet mit dem Zugang des Betriebs eine TSE ein und meldet die Kasse dort an. Eine unterbrochene Einrichtung setzt ein erneuter Aufruf fort. Mit tseId und adminPin wird eine vorhandene TSE benutzt. Zugang und PIN liegen verschlüsselt und werden nie ausgegeben.", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["key", "secret"], properties: { key: { type: "string", minLength: 5, maxLength: 200 }, secret: { type: "string", minLength: 5, maxLength: 200 }, tseId: uuid, adminPin: { type: "string", minLength: 6, maxLength: 10 } } },
    },
  }, async (req) => {
    const p = staff(req), id = idOf(req), b = req.body as { key: string; secret: string; tseId?: string; adminPin?: string }, seal = (v: string) => sealTse(v, p.tenantId, config);
    const access = { key: b.key.trim(), secret: b.secret.trim() };
    const r = await db.asPrincipal(p, async (c) => {
      const r = await lockRegister(c, id);
      if (r.mode === "live") throw new AppError(409, "CASH_LIVE_FIXED");
      if (await openShift(c, id)) throw new AppError(409, "CASH_SHIFT_OPEN");
      return r;
    });
    const before = r.tse_admin ? JSON.parse(openTse(r.tse_admin, p.tenantId, config)) as { puk: string; pin: string; key?: string } : null;
    // Fortsetzen nur mit demselben Zugang; ein anderer beginnt neu
    const resume = !b.tseId && before && r.tse_id && r.tse_key && openTse(r.tse_key, p.tenantId, config) === access.key;
    const start: TseSetup = resume ? { tseId: r.tse_id, clientId: r.tse_client_id, puk: before.puk, pin: before.pin } : { tseId: b.tseId ?? null, clientId: null, puk: "", pin: b.adminPin ?? "" };
    if (b.tseId && !b.adminPin) throw new AppError(422, "TSE_PIN_REQUIRED");
    const keep = (s: TseSetup, more: { environment: string; info: object } | null) => db.asPrincipal(p, async (c) => {
      await c.query(
        `UPDATE cash_register SET tse_provider = 'fiskaly', tse_id = $2, tse_client_id = $3, tse_key = $4, tse_secret = $5, tse_admin = $6, tse_ready = $7, tse_environment = coalesce($8, tse_environment), tse_info = coalesce($9::jsonb, tse_info) WHERE id = $1`,
        [id, s.tseId, s.clientId, seal(access.key), seal(access.secret), seal(JSON.stringify({ puk: s.puk, pin: s.pin })), more !== null, more?.environment ?? null, more ? JSON.stringify(more.info) : null]);
      return view(c, id);
    });
    try {
      const done = await setUpTse(config, access, r.serial_number, start, async (s) => { await keep(s, null); });
      return await keep(done.setup, done);
    } catch (e) {
      if (!(e instanceof TseError)) throw e;
      req.log.warn({ registerId: id, reason: e.message }, "TSE nicht eingerichtet");
      throw new AppError(e.refused ? 422 : 503, e.refused ? "TSE_REFUSED" : "TSE_UNAVAILABLE");
    }
  });

  app.post("/api/v1/cash/registers/:id/live", {
    config: manage, schema: { tags, summary: "Echtbetrieb aufnehmen; lässt sich nicht zurücknehmen", params: idParams },
  }, async (req) => {
    const p = staff(req), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const r = await lockRegister(c, id);
      if (r.mode === "live") return view(c, id);
      if (await openShift(c, id)) throw new AppError(409, "CASH_SHIFT_OPEN");
      if (!r.tse_ready || r.tse_environment !== "LIVE") throw new AppError(409, "CASH_LIVE_TSE");
      await assertTaxPeriod(c, today());
      const i = await loadIssuer(c, p);
      if (!i.name || !i.street || !i.postalCode || !i.city || !(i.taxNumber || i.vatId)) throw new AppError(409, "CASH_LIVE_COMPANY");
      await c.query("UPDATE cash_register SET mode = 'live', live_since = now(), live_by_name = $2 WHERE id = $1", [id, await actorName(c, p)]);
      return view(c, id);
    });
  });

  // ── Kassentag ──
  app.post("/api/v1/cash/registers/:id/open", { config: sellRight, schema: { tags, summary: "Kasse öffnen; der gezählte Bestand des letzten Abschlusses wird übernommen", params: idParams } }, async (req) => {
    const p = staff(req), id = idOf(req);
    await openRegister(db, config, p, id);
    return db.asPrincipal(p, (c) => view(c, id));
  });
  app.post("/api/v1/cash/registers/:id/close", {
    config: sellRight, schema: { tags, summary: "Bargeld zählen und Kassentag abschließen (Z-Bon)", params: idParams, body: { type: "object", additionalProperties: false, required: ["counted"], properties: { counted: { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" }, note: string(500), denominations: { type: "object", description: "Zählprotokoll: Stück je Münze und Schein, Schlüssel ist der Wert in Cent", additionalProperties: false, properties: Object.fromEntries(DENOMINATIONS.map((v) => [v, { type: "integer", minimum: 0, maximum: 100_000 }])) } } } },
  }, async (req) => {
    const p = staff(req), b = req.body as { counted: string; note?: string; denominations?: Record<string, number> }, shiftId = await closeRegister(db, config, p, idOf(req), { counted: b.counted, note: b.note ?? "", ...(b.denominations ? { denominations: b.denominations } : {}) });
    return db.asPrincipal(p, (c) => viewShift(c, shiftId));
  });
  app.get("/api/v1/cash/registers/:id/shifts", { config: sellRight, schema: { tags, summary: "Kassentage, neueste zuerst", params: idParams, querystring: pageQuery } }, async (req) => db.asPrincipal(staff(req), async (c) => paged((await c.query(
    `SELECT id, number, training, opened_at AS "openedAt", closed_at AS "closedAt", closed_by_name AS "closedBy", expected_amount::text AS expected, counted_amount::text AS counted, (SELECT coalesce(sum(l.gross), 0)::text FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id WHERE r.shift_id = s.id AND l.business_case = 'Umsatz') AS revenue
     FROM cash_shift s WHERE register_id = $1 ORDER BY number DESC ${pageSql(req)}`, [idOf(req)])).rows)));
  app.get("/api/v1/cash/shifts/:id", { config: sellRight, schema: { tags, summary: "Kassentag mit Summen, auch vor dem Abschluss", params: idParams } }, async (req) => db.asPrincipal(staff(req), (c) => viewShift(c, idOf(req))));

  // ── Suche an der Kasse ──
  const query = { type: "object", additionalProperties: false, properties: { q: string(100) } } as const, textOf = (req: { query: unknown }) => ((req.query as { q?: string }).q ?? "").trim();
  const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  app.get("/api/v1/cash/products", { config: sellRight, schema: { tags, summary: "Artikel für die Kasse mit Bruttopreis; ohne Suchtext die meistverkauften", description: "Der Bruttopreis gilt für Kunden ohne eigene Preise. Verbindlich ist der Betrag der Vorschau.", querystring: { type: "object", additionalProperties: false, properties: { q: string(100), groupId: { anyOf: [uuid, { type: "string", const: "none" }], description: "nur diese Warengruppe, nach Namen; none = Artikel ohne Warengruppe" } } } } }, async (req) => db.asPrincipal(staff(req), async (c) => {
    const q = textOf(req), group = (req.query as { groupId?: string }).groupId ?? null, on = today(), small = await smallBusinessOn(c, on);
    const rows = (await c.query(
      `SELECT p.id, p.number, p.name, p.unit, p.tax_class, p.sales_price::text, p.tracking, p.stocked, p.gtin, p.plu, p.manufacturer_number, p.group_id, CASE WHEN p.stocked THEN (SELECT available::text FROM stock_product_list s WHERE s.id = p.id) END AS available FROM product p
       WHERE p.active AND p.for_shop AND ($1 = '' OR p.gtin = $1 OR p.plu = $1 OR p.number ILIKE $2 OR lower(p.previous_number) = lower($1) OR p.name ILIKE $2 OR p.manufacturer_number ILIKE $2 OR (length($4) > 2 AND p.manufacturer_key LIKE '%' || $4 || '%') OR ($4 ~ '^[0-9]{8,14}$' AND ltrim(p.gtin, '0') = ltrim($4, '0')))
         AND ($3::text IS NULL OR coalesce(p.group_id::text, 'none') = $3 OR p.group_id IN (SELECT id FROM product_group WHERE parent_id::text = $3))
       ORDER BY CASE WHEN $3::text IS NOT NULL THEN lower(p.name) END, p.plu IS NOT DISTINCT FROM $1 DESC, p.gtin IS NOT DISTINCT FROM $1 DESC, lower($1) IN (lower(p.number), nullif(lower(p.previous_number), '')) DESC, ($4 <> '' AND p.manufacturer_key = $4) DESC, (SELECT count(*) FROM cash_receipt_line l WHERE l.product_id = p.id AND l.created_at > now() - interval '180 days') DESC, coalesce((SELECT s.available > 0 FROM stock_product_list s WHERE s.id = p.id AND p.stocked), false) DESC, p.stocked, lower(p.name), p.id LIMIT CASE WHEN $3::text IS NULL THEN 40 ELSE 120 END`, [q, like(q), group, q.toLowerCase().replace(/[^a-z0-9]/g, "")])).rows;
    const value = [];
    for (const r of rows) {
      value.push({ id: r.id, number: r.number, name: r.name, unit: r.unit, gtin: r.gtin, plu: r.plu, manufacturerNumber: r.manufacturer_number, groupId: r.group_id, serial: r.tracking === "serial", available: r.available, ...await shopOffer(c, r, on, small) });
    }
    return { value };
  }));
  app.get("/api/v1/cash/product-groups", { config: sellRight, schema: { tags, summary: "Warengruppen mit aktiven Artikeln, für die Artikeltasten", description: "children: Untergruppen; die Warengruppe selbst umfasst sie. ungrouped: Es gibt aktive Artikel ohne Warengruppe." } }, async (req) => db.asPrincipal(staff(req), async (c) => ({
    value: (await c.query(
      `WITH used AS (SELECT DISTINCT group_id AS id FROM product WHERE active AND for_shop AND group_id IS NOT NULL)
       SELECT g.id, g.name, coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY lower(u.name), u.id) FROM product_group u WHERE u.parent_id = g.id AND u.active AND u.id IN (SELECT id FROM used)), '[]') AS children
       FROM product_group g WHERE g.active AND g.parent_id IS NULL AND (g.id IN (SELECT id FROM used) OR EXISTS (SELECT 1 FROM product_group u WHERE u.parent_id = g.id AND u.active AND u.id IN (SELECT id FROM used))) ORDER BY lower(g.name), g.id`)).rows,
    ungrouped: (await c.query("SELECT EXISTS (SELECT 1 FROM product WHERE active AND for_shop AND group_id IS NULL) AS some")).rows[0].some as boolean,
  })));
  app.get("/api/v1/cash/products/:id/serials", { config: sellRight, schema: { tags, summary: "Verfügbare Exemplare eines Artikels", params: idParams } }, async (req) => ({ value: await db.asPrincipal(staff(req), async (c) =>
    (await c.query("SELECT s.number, l.code AS location FROM stock_serial s JOIN stock_location l ON l.id = s.location_id WHERE s.product_id = $1 AND s.state = 'available' AND s.owner_id IS NULL AND s.status = 'in_stock' ORDER BY s.number LIMIT 200", [idOf(req)])).rows) }));
  app.get("/api/v1/cash/customers", { config: sellRight, schema: { tags, summary: "Kunden für die Kasse", querystring: query } }, async (req) => ({ value: await db.asPrincipal(staff(req), async (c) => {
    const q = textOf(req);
    if (q.length < 2) return [];
    return (await c.query(
      `SELECT b.id, b.customer_number AS number, b.name, coalesce(s.street, '') AS street, coalesce(s.postal_code, '') AS "postalCode", coalesce(s.city, '') AS city FROM business_partner b
       LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id ORDER BY s.is_billing DESC, s.is_primary DESC, s.created_at LIMIT 1) s ON true
       WHERE b.is_customer AND b.status = 'active' AND b.merged_into_id IS NULL AND NOT b.counter_customer AND (b.name ILIKE $1 OR b.customer_number ILIKE $1 OR b.phone ILIKE $1 OR b.email ILIKE $1) ORDER BY lower(b.name), b.id LIMIT 20`, [like(q)])).rows;
  }) }));
  app.get("/api/v1/cash/invoices", { config: sellRight, schema: { tags, summary: "Offene Ausgangsrechnungen nach Rechnungs-, Auftrags- oder Reparaturnummer und Kunde; ohne Suchtext die neuesten", querystring: query } }, async (req) => ({ value: await db.asPrincipal(staff(req), async (c) => {
    const q = textOf(req);
    if (q.length === 1) return [];
    return (await c.query(
      `SELECT i.id, i.number, b.name AS "partnerName", i.invoice_date::text AS date, o.due_on::text AS "dueOn", o.open_amount::text AS open FROM open_item o JOIN invoice i ON i.id = o.invoice_id JOIN business_partner b ON b.id = o.partner_id
       WHERE o.side = 'receivable' AND o.open_amount > 0 AND i.status = 'issued' AND (i.number ILIKE $1 OR b.name ILIKE $1 OR i.reference_label ILIKE $1 OR EXISTS (SELECT 1 FROM invoice_item x JOIN billable_item v ON v.id = x.billable_item_id WHERE x.invoice_id = i.id AND v.reference_label ILIKE $1)) ORDER BY i.number DESC LIMIT 20`, [like(q)])).rows;
  }) }));

  // ── Belege ──
  const method = oneOf(["cash", "card"]), positive = { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" } as const;
  const cart = {
    partnerId: uuid, customer: CUSTOMER_BODY, payment: { ...method, description: "card = Vermerk über eine Zahlung am eigenständigen Kartengerät; Kartendaten werden nie erfasst" }, tendered: { ...positive, description: "bar gegeben" }, card: { ...positive, description: "geteilte Zahlung: Teil, der bei payment = cash am Kartengerät bezahlt wird" },
    items: { type: "array", minItems: 1, maxItems: 50, items: { type: "object", additionalProperties: false, required: ["quantity"], properties: {
      productId: { ...uuid, description: "fehlt bei einer freien Position; dann sind name, gross und taxClass nötig" }, quantity: quantitySchema, serials: serialsSchema, discountPercent: percent, discountGross: { ...positive, description: "Nachlass als Betrag mit Steuer auf die ganze Position; nicht zusammen mit discountPercent" },
      name: { type: "string", minLength: 1, maxLength: 200, description: "Text auf Bon und Rechnung, bei Artikeln statt der Bezeichnung" }, gross: { ...positive, description: "Preis je Einheit mit Steuer, bei Artikeln statt des Artikelpreises. Belege rechnen von netto; die Vorschau nennt den genauen Betrag." }, taxClass: oneOf(["standard", "reduced"]), unit: string(20) } } },
    discount: { type: "object", additionalProperties: false, properties: { percent, gross: positive }, description: "Nachlass auf den ganzen Verkauf nach den Nachlässen der Positionen: entweder percent oder gross (Betrag mit Steuer)" },
  };
  const code = { type: "string", minLength: 1, maxLength: 40 } as const, vouchers = { type: "array", maxItems: 10, items: code, description: "einzulösende Gutscheine; ihr Guthaben geht vom Betrag ab" };
  const shop = {
    ...cart, vouchers, voucherSales: { type: "array", maxItems: 20, items: positive, description: "neue Gutscheine mit diesen Beträgen; Mehrzweckgutscheine, beim Verkauf ohne Umsatzsteuer" },
    order: { type: "object", additionalProperties: false, required: ["orderId"], description: "Ware eines Kundenauftrags herausgeben und abrechnen; ohne items alles, was da ist", properties: { orderId: uuid, items: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["salesItemId", "quantity"], properties: { salesItemId: uuid, quantity: quantitySchema, serials: serialsSchema } } } } },
    deposit: { type: "object", additionalProperties: false, required: ["orderId", "gross"], properties: { orderId: uuid, gross: positive }, description: "Anzahlung auf einen Kundenauftrag" },
    coupon: { ...code, description: "Code eines Coupons; mindert den Preis der passenden Ware, höchstens einer je Einkauf" },
    slipId: { ...uuid, description: "Kaufzettel, der damit bezahlt ist" }, pickup: { type: "boolean", description: "Abholschein ausstellen; ohne Angabe wie auf dem Kaufzettel" }, pickupNote: string(500),
  };
  app.post("/api/v1/cash/registers/:id/receipts/:receiptId/start", {
    config: { ...sellRight, rateLimit: false as const }, schema: { tags, summary: "Vorgang beginnen, sobald die erste Position erfasst ist", description: "Die Kennung vergibt das Gerät (UUID Version 4). Meldet der TSE den Beginn (§ 2 KassenSichV).", params: both },
  }, async (req, reply) => {
    const p = staff(req), { id, receiptId } = ids(req);
    await db.asPrincipal(p, async (c) => { const r = await lockRegister(c, id), s = await requireShift(c, id); await beginReceipt(c, p, r, s, receiptId, "sale"); });
    await announce(db, config, p, receiptId);
    return reply.code(204).send();
  });
  app.post("/api/v1/cash/preview", { config: sellRight, schema: { tags, summary: "Verkauf durchrechnen, ohne zu buchen", body: { type: "object", additionalProperties: false, properties: { ...shop, registerId: { ...uuid, description: "bestimmt, ob Übungsgutscheine gelten" } } } } }, async (req) => previewSale(x, staff(req), { payment: "cash", ...(req.body as Omit<SaleInput, "payment">) }));
  app.put("/api/v1/cash/registers/:id/receipts/:receiptId/sale", {
    config: sellRight, schema: { tags, summary: "Verkauf abschließen: Lagerabgang, Rechnung, Zahlung und signierter Beleg", description: "Dieselbe Kennung bucht genau einmal. Im Übungsbetrieb entsteht nur der gekennzeichnete Bon.", params: both, body: { type: "object", additionalProperties: false, required: ["payment"], properties: shop } },
  }, async (req) => finishSale(x, staff(req), ids(req).id, ids(req).receiptId, req.body as SaleInput));
  app.put("/api/v1/cash/registers/:id/receipts/:receiptId/invoice", {
    config: sellRight, schema: { tags, summary: "Offene Rechnung an der Kasse bezahlen", params: both, body: { type: "object", additionalProperties: false, required: ["invoiceId", "amount", "payment"], properties: { invoiceId: uuid, amount: positive, payment: method, tendered: positive, card: positive, vouchers } } },
  }, async (req) => payInvoice(x, staff(req), ids(req).id, ids(req).receiptId, req.body as { invoiceId: string; amount: string; payment: "cash" | "card"; tendered?: string; card?: string; vouchers?: string[] }));
  app.put("/api/v1/cash/registers/:id/receipts/:receiptId/movement", {
    config: sellRight, schema: { tags, summary: "Geld einlegen oder entnehmen", params: both, body: { type: "object", additionalProperties: false, required: ["type", "amount"], properties: { type: oneOf(Object.keys(CASH_MOVEMENTS)), amount: positive, note: string(500) } } },
  }, async (req) => { const b = req.body as { type: CashMovement; amount: string; note?: string }; return moveCash(x, staff(req), ids(req).id, ids(req).receiptId, { ...b, note: b.note ?? "" }); });
  app.put("/api/v1/cash/registers/:id/receipts/:receiptId/void", {
    config: sellRight, schema: { tags, summary: "Beleg stornieren: Gegenbeleg mit Stornorechnung, Geld und Ware zurück", params: both, body: { type: "object", additionalProperties: false, required: ["receiptId", "reason"], properties: { receiptId: uuid, reason: { type: "string", minLength: 1, maxLength: 500 }, goods: oneOf(["available", "defective"]) } } },
  }, async (req) => { const b = req.body as { receiptId: string; reason: string; goods?: "available" | "defective" }; return voidReceipt(x, staff(req), ids(req).id, ids(req).receiptId, { ...b, goods: b.goods ?? "available" }); });
  app.put("/api/v1/cash/registers/:id/receipts/:receiptId/return", {
    config: sellRight, schema: {
      tags, summary: "Einzelne Positionen zurücknehmen: Rechnungskorrektur, Geld und Ware zurück", description: "Der Verkauf bleibt bestehen; mehrere Rückgaben sind möglich, zusammen nie mehr als verkauft.", params: both,
      body: { type: "object", additionalProperties: false, required: ["receiptId", "reason", "payment", "items"], properties: { receiptId: uuid, reason: { type: "string", minLength: 1, maxLength: 500 }, goods: oneOf(["available", "defective"]), payment: { ...oneOf(["cash", "card", "voucher"]), description: "wie das Geld zurückgeht; voucher = als Gutschein" },
        items: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", additionalProperties: false, required: ["position", "quantity"], properties: { position: { type: "integer", minimum: 1 }, quantity: quantitySchema, serials: serialsSchema } } } } },
    },
  }, async (req) => { const b = req.body as Omit<ReturnInput, "goods"> & { goods?: "available" | "defective" }; return returnItems(x, staff(req), ids(req).id, ids(req).receiptId, { ...b, goods: b.goods ?? "available" }); });
  app.post("/api/v1/cash/receipts/:id/mail", {
    config: { ...sellRight, rateLimit: { max: 30, timeWindow: "1 minute" } }, schema: { tags, summary: "Bon als PDF per E-Mail senden; derselbe Vorgang sendet nur einmal", params: idParams, body: { type: "object", additionalProperties: false, required: ["operationId", "recipient"], properties: { operationId: uuid, recipient: { type: "string", minLength: 3, maxLength: 254 }, confirmUndeliverable: { type: "boolean" } } } },
  }, async (req) => mailReceipt(db, config, staff(req), idOf(req), req.body as { operationId: string; recipient: string; confirmUndeliverable?: boolean }));
  app.get("/api/v1/cash/registers/:id/report", {
    config: sellRight, schema: { tags, summary: "Umsatz eines Zeitraums nach Stunde, Tag, Warengruppe, Artikel und Bedienung", params: idParams, querystring: { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: dayType, to: dayType } } },
  }, async (req) => {
    const { from, to } = req.query as { from: string; to: string };
    if (from > to) throw new AppError(422, "RANGE_INVALID");
    return db.asPrincipal(staff(req), (c) => cashReport(c, idOf(req), from, to));
  });

  // ── Sperre: Die PIN entsperrt nur ein schon angemeldetes Gerät und ersetzt keine Anmeldung ──
  const pinBody = { type: "object", additionalProperties: false, required: ["pin"], properties: { pin: { type: "string", pattern: "^\\d{4,8}$" } } } as const;
  app.get("/api/v1/cash/pin", { config: sellRight, schema: { tags, summary: "Ist für den eigenen Zugang eine PIN festgelegt?" } }, async (req) => ({ set: await hasPin(db, staff(req)) }));
  app.put("/api/v1/cash/pin", { config: { ...sellRight, rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags, summary: "Eigene PIN festlegen; verlangt eine frische Anmeldung", body: pinBody } }, async (req, reply) => {
    const p = staff(req);
    if (!req.auth!.fresh) throw new AppError(403, "STEP_UP_REQUIRED");
    await setPin(db, p, (req.body as { pin: string }).pin);
    return reply.code(204).send();
  });
  app.delete("/api/v1/cash/pin", { config: sellRight, schema: { tags, summary: "Eigene PIN löschen" } }, async (req, reply) => { await setPin(db, staff(req), null); return reply.code(204).send(); });
  app.post("/api/v1/cash/unlock", { config: { ...sellRight, rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: { tags, summary: "PIN prüfen; nach fünf falschen Eingaben endet die Anmeldung dieses Geräts", body: pinBody } }, async (req, reply) => {
    const p = staff(req), result = await checkPin(db, p, (req.body as { pin: string }).pin);
    if (result === "blocked") {
      await db.asAuth((c) => (req.auth!.grantId ? c.query("DELETE FROM app_grant WHERE id = $1", [req.auth!.grantId]) : c.query("DELETE FROM app_session WHERE id = $1", [req.sessionId])));
      throw new AppError(401, "CASH_PIN_BLOCKED");
    }
    if (result === "wrong") throw new AppError(422, "CASH_PIN_WRONG");
    return reply.code(204).send();
  });
  app.post("/api/v1/cash/registers/:id/receipts/:receiptId/abort", { config: sellRight, schema: { tags, summary: "Begonnenen Vorgang abbrechen; bleibt als Beleg ohne Umsatz erhalten", params: both } }, async (req) => abortSale(x, staff(req), ids(req).id, ids(req).receiptId));

  app.get("/api/v1/cash/registers/:id/receipts", {
    config: sellRight, schema: { tags, summary: "Belege, neueste zuerst", params: idParams, querystring: { ...pageQuery, properties: { ...pageQuery.properties, q: string(100), shiftId: uuid } } },
  }, async (req) => db.asPrincipal(staff(req), async (c) => {
    const q = textOf(req), { shiftId } = req.query as { shiftId?: string };
    return paged((await c.query(
      `SELECT x.id, x.number, x.kind, x.status, x.training, x.finished_at AS "finishedAt", x.gross::text, x.partner_name AS "partnerName", x.invoice_number AS "invoiceNumber", x.operator_name AS operator, x.tse_state AS "tseState", (SELECT CASE WHEN count(*) > 1 THEN 'split' ELSE min(m.method) END FROM cash_receipt_payment m WHERE m.receipt_id = x.id) AS method,
         EXISTS (SELECT 1 FROM cash_receipt v WHERE v.reverses_id = x.id) AS voided
       FROM cash_receipt x WHERE x.register_id = $1 AND x.status <> 'open' AND ($2::uuid IS NULL OR x.shift_id = $2) AND ($3 = '' OR x.number::text = $3 OR (SELECT code FROM cash_register g WHERE g.id = x.register_id) || '-' || x.number = upper($3) OR x.invoice_number ILIKE $4 OR x.partner_name ILIKE $4) ORDER BY x.number DESC ${pageSql(req)}`, [idOf(req), shiftId ?? null, q, like(q)])).rows);
  }));
  app.get("/api/v1/cash/receipts/:id", { config: sellRight, schema: { tags, summary: "Beleg", params: idParams } }, async (req) => db.asPrincipal(staff(req), (c) => viewReceipt(c, idOf(req))));

  // ── Ausgabe ──
  const format = { type: "object", additionalProperties: false, properties: { format: { ...oneOf(["json", "pdf", "escpos"]), description: "json = Zeilen für die Anzeige, pdf = 80 mm breit, escpos = Rohdaten für Bondrucker" }, width: { ...oneOf(["80", "58"]), description: "Papierbreite in mm für escpos" }, drawer: oneOf(["0", "1"]), copy: oneOf(["0", "1"]), gift: { ...oneOf(["0", "1"]), description: "Geschenkbon ohne Preise" } } } as const;
  type Format = { format?: "json" | "pdf" | "escpos"; width?: "80" | "58"; drawer?: string; copy?: string; gift?: string };
  const output = async (reply: Parameters<typeof sendBlob>[0], b: Bon, f: Format) => f.format === "pdf" ? sendBlob(reply, { name: `${b.title}.pdf`, mime: "application/pdf", content: await bonPdf(b) })
    : f.format === "escpos" ? sendBlob(reply, { name: `${b.title}.bin`, mime: "application/octet-stream", content: escPos(b, f.width === "58" ? 32 : 48, f.drawer === "1") }) : reply.send(bonView(b));
  app.get("/api/v1/cash/receipts/:id/print", { config: sellRight, schema: { tags, summary: "Bon anzeigen, als PDF oder für den Bondrucker", params: idParams, querystring: format } }, async (req, reply) => {
    const p = staff(req), f = req.query as Format;
    return output(reply, await db.asPrincipal(p, async (c) => { const r = await viewReceipt(c, idOf(req)); if (r.status === "open") throw new AppError(409, "CASH_RECEIPT_OPEN"); return receiptBon(c, p, r, f.copy === "1", f.gift === "1"); }), f);
  });
  app.get("/api/v1/cash/shifts/:id/print", { config: sellRight, schema: { tags, summary: "Kassenabschluss oder Zwischenstand drucken", params: idParams, querystring: format } }, async (req, reply) => {
    const p = staff(req);
    return output(reply, await db.asPrincipal(p, async (c) => shiftBon(c, p, await viewShift(c, idOf(req)))), req.query as Format);
  });

  promotionRoutes(app, { db, staff });
  couponRoutes(app, { db, staff, format, output });
  deskRoutes(app, { db, odata, staff, cart, format, output });

  // ── Prüfdaten ──
  const range = { type: "object", additionalProperties: false, required: ["from", "to"], properties: { from: dayType, to: dayType } } as const;
  app.get("/api/v1/cash/registers/:id/export", { config: manage, schema: { tags, summary: "Kassendaten nach DSFinV-K 2.4 als ZIP, nur abgeschlossene Kassentage", params: idParams, querystring: range } }, async (req, reply) => {
    const p = staff(req), { from, to } = req.query as { from: string; to: string };
    if (from > to) throw new AppError(422, "RANGE_INVALID");
    const file = await db.asPrincipal(p, async (c) => { const f = await cashExport(c, idOf(req), from, to); await audit(c, p.tenantId, p.userId, "export", "cash_register", idOf(req), { from, to }); return f; });
    return sendBlob(reply, { ...file, mime: "application/zip" });
  });
  const withTse = async <T>(p: Principal, id: string, run: (t: TseTarget) => Promise<T>): Promise<T> => {
    const target = await db.asPrincipal(p, async (c) => targetOf(config, await lockRegister(c, id, false)));
    if (!target) throw new AppError(409, "CASH_LIVE_TSE");
    try { return await run(target); } catch (e) { if (e instanceof TseError) throw new AppError(e.refused ? 422 : 503, e.refused ? "TSE_REFUSED" : "TSE_UNAVAILABLE"); throw e; }
  };
  const exported = { type: "object", required: ["id", "exportId"], properties: { id: uuid, exportId: uuid } } as const;
  app.post("/api/v1/cash/registers/:id/tse-exports", { config: manage, schema: { tags, summary: "Prüfdaten der TSE (TAR) beim Anbieter anfordern", params: idParams, body: range } }, async (req, reply) => {
    const p = staff(req), b = req.body as { from: string; to: string };
    if (b.from > b.to) throw new AppError(422, "RANGE_INVALID");
    const span = await db.asPrincipal(p, async (c) => (await c.query("SELECT $1::date::timestamp AT TIME ZONE 'Europe/Berlin' AS a, ($2::date + 1)::timestamp AT TIME ZONE 'Europe/Berlin' - interval '1 second' AS b", [b.from, b.to])).rows[0] as { a: Date; b: Date });
    return reply.code(202).send({ id: await withTse(p, idOf(req), (t) => startTseExport(config, t, span.a, span.b)) });
  });
  app.get("/api/v1/cash/registers/:id/tse-exports/:exportId", { config: manage, schema: { tags, summary: "Stand der angeforderten Prüfdaten", params: exported } }, async (req) => { const q = req.params as { id: string; exportId: string }; return withTse(staff(req), q.id, (t) => tseExportState(config, t, q.exportId)); });
  app.get("/api/v1/cash/registers/:id/tse-exports/:exportId/file", { config: manage, schema: { tags, summary: "Prüfdaten der TSE laden", params: exported } }, async (req, reply) => {
    const q = req.params as { id: string; exportId: string };
    return sendBlob(reply, { name: `TSE_${q.exportId}.tar`, mime: "application/x-tar", content: await withTse(staff(req), q.id, (t) => tseExportFile(config, t, q.exportId)) });
  });
}
