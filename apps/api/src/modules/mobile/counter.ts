import { createHash } from "node:crypto";
import { add, allocate, compare, divide, isQuantity, isZero, lineNet, isWhole, multiply, round, SMALL_AMOUNT, subtract, taxRateOn, type TaxClass } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, message, pickLang, toAppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { requirePrincipal } from "../auth.ts";
import { shopPrices } from "../cash/price.ts";
import { createDraft, issueInvoice, Preview, recalculate, smallBusinessOn, viewInvoice } from "../finance/invoices.ts";
import { create, createWalkIn, CUSTOMER_BODY, type NewCustomer } from "../repair/intake.ts";
import { uuid } from "../rest.ts";
import { complete, lockDocument, settleOrder, transferItems } from "../sales/documents.ts";
import { loadProduct, productLines } from "../sales/pricing.ts";
import { invalid, once, quantitySchema, requirePermission, serialsSchema, today } from "../supply/core.ts";
import { completeDelivery, openOrder, resolveLines } from "../supply/deliveries.ts";

// Verkauf im Laden: Auftrag, Lieferung und Rechnungsentwurf in einem Schritt mit der vorhandenen Preis-, Lager- und Steuerlogik.
// Über diese Routen kommt nie Bargeld. Bare Zahlungen erfasst nur die Registrierkasse mit TSE (modules/cash, § 146a AO); sie nutzt `sell` mit.

export interface Item {
  /** fehlt bei einer freien Position; dann sind Text, Preis und Steuersatz nötig */ productId?: string; quantity: string; serials?: string[]; /** Nachlass in Prozent, nur an der Registrierkasse */ discountPercent?: string; /** Nachlass als Betrag mit Steuer auf die ganze Position; nie zusammen mit Prozent */ discountGross?: string;
  /** Text auf Bon und Rechnung statt der Artikelbezeichnung */ name?: string; /** Preis je Einheit mit Steuer statt des Artikelpreises */ gross?: string; taxClass?: "standard" | "reduced"; unit?: string;
}
/** Nachlass auf den ganzen Verkauf, nach den Nachlässen der Positionen: entweder Prozent oder Betrag mit Steuer */
export interface SaleDiscount { percent?: string; gross?: string }
/** Coupon der Kasse: gilt nach allen anderen Nachlässen und nur für passende Ware */
export interface CouponTerms { percent: string | null; gross: string | null; /** Mindestwert der passenden Ware */ minimum: string; groupId: string | null; excludesReduced: boolean }
/** Warum der Coupon nicht wirkt, und was die übrigen Nachlässe zusammen ausmachen */
export interface CouponResult { problem: "CASH_COUPON_SCOPE" | "CASH_COUPON_MINIMUM" | null; others: string }
export interface Sale { partnerId?: string; customer?: NewCustomer; payment?: "transfer" | "card" | "cash"; items: Item[]; discount?: SaleDiscount; coupon?: CouponTerms }
export interface Drafted { coupon: CouponResult | null; invoiceId: string; /** verkaufte Position je Rechnungszeile */ origin: number[]; /** Betrag mit Steuer je Rechnungszeile vor dem Nachlass; null = keiner gewährt */ before: (string | null)[]; orderId: string; version: number; orderNumber: string; needs: "COUNTER_CUSTOMER" | "COUNTER_CUSTOMER_LIMIT" | null }

/** Zum Vergleich einer Wiederholung genügt die Prüfsumme; Name und Rufnummer stehen nur beim Kunden selbst. */
const masked = <T extends { customer?: NewCustomer }>(b: T) => b.customer ? { ...b, customer: createHash("sha256").update(JSON.stringify(Object.entries(b.customer).sort(([x], [y]) => x < y ? -1 : 1))).digest("hex") } : b;

/** Ein Kunde für alle Verkäufe ohne Namen; entsteht beim ersten Mal */
export async function counterCustomer(odata: ODataService, c: Client, p: Principal): Promise<string> {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('counter' || $1::uuid, 0))", [p.tenantId]);
  const known = (await c.query("SELECT id FROM business_partner WHERE counter_customer AND status <> 'archived'")).rows[0];
  if (known) return known.id as string;
  const own: Principal = { ...p, permissions: new Set([...p.permissions, "partner.read", "partner.write"]) };
  const id = await create(odata, c, own, "BusinessPartners", { Kind: "person", IsCustomer: true, LastName: "Laufkundschaft" }, "customer.");
  await c.query("UPDATE business_partner SET counter_customer = true WHERE id = $1", [id]);
  return id;
}

/** Nachlass auf den schon vereinbarten Rabatt */
const combined = (agreed: string, extra: string) => round(subtract("100", multiply([subtract("100", agreed), subtract("100", extra), "0.01"], 6)));

type Line = ReturnType<typeof complete>;
/**
 * Nachlässe der Kasse auf die fertigen Zeilen. Prozente bleiben als Rabatt der Zeile sichtbar; Beträge gehen in den Einzelpreis,
 * je Steuersatz auf den Cent verteilt. Weil Rechnungen von netto rechnen, kann die Summe um einen Cent abweichen; Rechnung und Bon zeigen immer dieselbe. Liefert je Zeile den Betrag davor.
 */
function reduce(lines: Line[], origin: number[], b: Pick<Sale, "items" | "discount" | "coupon">, rateOf: (tax: TaxClass) => string, fits: (item: number) => boolean): { before: (string | null)[]; coupon: CouponResult | null } {
  const factor = (l: Line) => add("1", divide(rateOf(l.taxClass), "100", 4)), grossOf = (l: Line) => multiply([lineNet(l), factor(l)]), given = (v?: string) => v !== undefined && !isZero(v);
  const before = lines.map((l) => grossOf(l)), touched = lines.map(() => false);
  const percent = (at: number[], value: string, field: string) => { if (compare(value, "100") > 0) throw invalid(field, "CASH_DISCOUNT_HIGH"); for (const i of at) { lines[i] = { ...lines[i]!, discountPercent: combined(lines[i]!.discountPercent, value) }; touched[i] = true; } };
  const amount = (at: number[], value: string, field: string) => {
    const worth = at.map((i) => grossOf(lines[i]!)), whole = add("0.00", ...worth);
    if (compare(value, whole) > 0) throw invalid(field, "CASH_DISCOUNT_HIGH");
    const left = allocate(subtract(whole, value), worth);
    for (const group of Map.groupBy(at.map((i, n) => ({ i, left: left[n]! })), ({ i }) => rateOf(lines[i]!.taxClass)).values()) {
      const rest = add("0.00", ...group.map((x) => x.left)), nets = isZero(rest) ? group.map(() => "0") : allocate(divide(rest, factor(lines[group[0]!.i]!), 2), group.map((x) => x.left));
      group.forEach(({ i }, n) => { const l = lines[i]!; lines[i] = { ...l, unitPrice: divide(nets[n]!, l.quantity, 4), discountPercent: "0", priceSource: "manual" }; touched[i] = true; });
    }
  };
  for (const [index, x] of b.items.entries()) {
    const at = origin.flatMap((o, i) => (o === index ? [i] : []));
    if (given(x.discountPercent) && given(x.discountGross)) throw invalid(`items/${index}/discountGross`);
    if (given(x.discountPercent)) percent(at, x.discountPercent!, `items/${index}/discountPercent`); else if (given(x.discountGross)) amount(at, x.discountGross!, `items/${index}/discountGross`);
  }
  const all = lines.map((_, i) => i), d = b.discount;
  if (given(d?.percent) && given(d?.gross)) throw invalid("discount/gross");
  if (given(d?.percent)) percent(all, d!.percent!, "discount/percent"); else if (given(d?.gross)) amount(all, d!.gross!, "discount/gross");
  let coupon: CouponResult | null = null;
  if (b.coupon) {
    const at = all.filter((i) => fits(origin[i]!)), worth = add("0.00", ...at.map((i) => grossOf(lines[i]!))), x = b.coupon;
    coupon = { problem: !at.length || isZero(worth) ? "CASH_COUPON_SCOPE" : compare(worth, x.minimum) < 0 ? "CASH_COUPON_MINIMUM" : null, others: round(subtract(add("0.00", ...before), add("0.00", ...lines.map((l) => grossOf(l))))) };
    if (!coupon.problem && x.percent !== null) percent(at, x.percent, "coupon"); else if (!coupon.problem) amount(at, x.gross!, "coupon");
  }
  return { before: before.map((v, i) => (touched[i] ? v : null)), coupon };
}

/** Ein Exemplar wird dort entnommen, wo es liegt; geraten wird es nie. */
async function serialSources(c: Client, productId: string, serials: string[], field: string): Promise<{ locationId: string; serials: string[] }[]> {
  const { rows } = await c.query(
    `SELECT n.number, s.location_id FROM unnest($2::text[]) AS n(number) LEFT JOIN stock_serial s ON s.product_id = $1 AND s.state = 'available' AND s.owner_id IS NULL AND s.location_id IS NOT NULL
       AND upper(regexp_replace(s.number, '\\s', '', 'g')) = upper(regexp_replace(n.number, '\\s', '', 'g'))`, [productId, serials]);
  if (rows.some((r) => !r.location_id)) throw invalid(field, "SERIAL_UNKNOWN");
  return [...Map.groupBy(rows, (r) => r.location_id as string)].map(([locationId, list]) => ({ locationId, serials: list.map((r) => r.number as string) }));
}

/** Positionen mit den Preisen des Kunden und den Nachlässen der Kasse; `origin` nennt je Zeile die verkaufte Position. */
export async function saleLines(c: Client, b: Pick<Sale, "items" | "discount" | "coupon">, partnerId: string | null, day: string) {
  const lines: ReturnType<typeof complete>[] = [], stocked: boolean[] = [], origin: number[] = [];
  const untaxed = await smallBusinessOn(c, day), rateOf = (tax: TaxClass) => (untaxed ? "0" : taxRateOn(tax, day)), known = b.items.flatMap((x) => x.productId ?? []);
  /** Eingegeben wird der Endpreis; Belege rechnen von netto */
  const netOf = (gross: string, tax: TaxClass) => divide(gross, add("1", divide(rateOf(tax), "100", 4)), 4);
  let anonymous: string | null | undefined;
  const counter = async () => (anonymous ??= ((await c.query("SELECT id FROM business_partner WHERE counter_customer AND status <> 'archived'")).rows[0]?.id as string | undefined) ?? null);
  if (new Set(known).size !== known.length) throw invalid("items", "DUPLICATE");
  const fixed = await shopPrices(c, known, day), factor = (tax: TaxClass) => add("1", divide(rateOf(tax), "100", 4));
  const closed = (await c.query("SELECT id FROM product WHERE id = ANY($1) AND NOT for_shop", [known])).rows.map((r) => r.id as string);
  for (const [index, x] of b.items.entries()) {
    const at = `items/${index}`;
    if (x.productId && closed.includes(x.productId)) throw invalid(`${at}/productId`, "PRODUCT_NOT_SHOP");
    if (!x.productId) {
      for (const field of ["name", "gross", "taxClass"] as const) if (!x[field]?.trim()) throw invalid(`${at}/${field}`, "REQUIRED");
      if (!isQuantity(x.quantity) || compare(x.quantity, "0") <= 0) throw invalid(`${at}/quantity`);
      lines.push(complete({ kind: "item", name: x.name!, quantity: x.quantity, unit: x.unit?.trim() || "Stück", unitPrice: netOf(x.gross!, x.taxClass!), taxClass: x.taxClass!, priceSource: "manual" }));
      stocked.push(false); origin.push(index);
      continue;
    }
    if (x.taxClass) throw invalid(`${at}/taxClass`);
    const product = await loadProduct(c, x.productId);
    if (!product.active) throw invalid(`${at}/productId`, "PRODUCT_INACTIVE");
    if (!isQuantity(x.quantity) || compare(x.quantity, "0") <= 0) throw invalid(`${at}/quantity`);
    const sold = await productLines(c, product.id, partnerId, x.quantity, day, false);
    // Ein Paket hat mehrere Zeilen mit eigenen Steuersätzen; Text und Preis gehören dann in die Bestandteile
    if (sold.lines.length > 1 && (x.name || x.gross !== undefined)) throw invalid(x.name ? `${at}/name` : `${at}/gross`, "CASH_BUNDLE_FIXED");
    const own = { ...(x.name?.trim() ? { name: x.name } : {}), ...(x.gross === undefined ? {} : { unitPrice: netOf(x.gross, product.tax_class), discountPercent: "0", priceSource: "manual" }) };
    // Ladenpreis oder Aktion; hat der Kunde einen besseren eigenen Preis, gilt der
    const shop = x.gross === undefined && sold.lines.length === 1 ? fixed.get(product.id) : undefined, whole = shop && multiply([shop.gross, x.quantity]), usual = complete({ ...sold.lines[0]!, kind: "item" });
    if (shop && (partnerId === null || (await counter()) === partnerId || compare(whole!, multiply([lineNet(usual), factor(product.tax_class)])) < 0)) Object.assign(own, { unitPrice: netOf(shop.gross, product.tax_class), discountPercent: "0", priceSource: "manual" });
    for (const line of sold.lines) { lines.push(complete({ ...line, kind: "item", ...own })); stocked.push(line.stocked); origin.push(index); }
  }
  const limit = b.coupon?.groupId, inside = new Set(limit ? (await c.query("SELECT p.id FROM product p JOIN product_group g ON g.id = p.group_id WHERE p.id = ANY($1) AND (g.id = $2 OR g.parent_id = $2)", [known, limit])).rows.map((r) => r.id as string) : []);
  const fits = (n: number) => { const x = b.items[n]!; return (!limit || (!!x.productId && inside.has(x.productId))) && !(b.coupon?.excludesReduced && x.productId && x.gross === undefined && fixed.get(x.productId)?.until); };
  const { before, coupon } = reduce(lines, origin, b, rateOf, fits);
  return { lines, stocked, origin, before, coupon };
}

/** `rehearsal`: nur durchrechnen, der Aufrufer nimmt alles wieder zurück */
export async function sell(odata: ODataService, c: Client, p: Principal, b: Sale, rehearsal = false): Promise<Drafted> {
  if (b.partnerId && b.customer) throw invalid("partnerId");
  const anonymous = !b.partnerId && !b.customer;
  const partnerId = b.partnerId ?? (b.customer ? (await createWalkIn(odata, c, p, b.customer)).partnerId : await counterCustomer(odata, c, p));
  const partner = (await c.query("SELECT payment_term_id FROM business_partner WHERE id = $1 AND is_customer AND status = 'active' AND merged_into_id IS NULL", [partnerId])).rows[0];
  if (!partner) throw invalid("partnerId", "REFERENCE_INVALID");

  const day = await today(c), { lines, stocked, origin, before, coupon } = await saleLines(c, b, partnerId, day);
  const order = await openOrder(c, p, { partnerId, title: "Verkauf im Laden", paymentTermId: partner.payment_term_id, day }, lines);

  // Leistungen gehen direkt in den Fakturavorrat, Lagerware über die Lieferung
  if (stocked.includes(false)) await transferItems(c, p, await lockDocument(c, order.id, "order"), "rest", day, day);
  const goods: { salesItemId: string; quantity: string; locationId?: string; serials?: string[] }[] = [], from: number[] = [];
  for (const [i, item] of order.items.entries()) {
    if (!stocked[i]) continue;
    const index = origin[i]!, field = `items/${index}/serials`, tracking = (await c.query("SELECT tracking FROM product WHERE id = $1", [lines[i]!.productId])).rows[0].tracking as string;
    if (tracking !== "serial") { goods.push({ salesItemId: item.id, quantity: item.quantity }); from.push(index); continue; }
    const serials = lines[i]!.productId === b.items[index]!.productId ? b.items[index]!.serials ?? [] : [];
    if (!isWhole(item.quantity) || compare(item.quantity, String(serials.length)) !== 0) throw invalid(field, serials.length ? "SERIAL_COUNT" : "SERIAL_REQUIRED");
    for (const s of await serialSources(c, lines[i]!.productId!, serials, field)) { goods.push({ salesItemId: item.id, quantity: String(s.serials.length), ...s }); from.push(index); }
  }
  if (goods.length) {
    requirePermission(p, "stock.write");
    const picked = await resolveLines(c, p, [order.id], goods).catch((e: unknown) => {
      // Die Meldung soll die verkaufte Position nennen, nicht die Zeile der Lieferung
      if (e instanceof AppError && e.issues.length) throw validationError(e.issues.map((x) => ({ ...x, field: x.field.replace(/^items\/(\d+)/, (_, n) => `items/${from[Number(n)]}`) })));
      throw e;
    });
    await completeDelivery(c, p, { partnerId, siteId: null, salesDocumentId: order.id, deliveredOn: day, shipping: "pickup", items: picked, rehearsal });
  } else await settleOrder(c, order.id);

  const billableItemIds = (await c.query("SELECT id FROM billable_item WHERE reference_type = 'order' AND reference_id = $1 AND status = 'open'", [order.id])).rows.map((r) => r.id as string);
  const id = await createDraft(c, p, { partnerId, title: "Verkauf im Laden", billableItemIds, reference: { type: "order", id: order.id, label: order.number } });
  // Rechnung und Bon in der Reihenfolge des Verkaufs; ein Paket hat mehrere Zeilen
  const places = (await c.query(
    `UPDATE invoice_item i SET position = x.n FROM (SELECT i.id, array_position($2::uuid[], coalesce(d.sales_item_id, b.source_id)) AS line, row_number() OVER (ORDER BY array_position($2::uuid[], coalesce(d.sales_item_id, b.source_id)), i.position)::int AS n
       FROM invoice_item i JOIN billable_item b ON b.id = i.billable_item_id LEFT JOIN delivery_item d ON d.id = b.source_id AND b.source_type = 'delivery_item' WHERE i.invoice_id = $1) x WHERE i.id = x.id RETURNING x.n, x.line, i.quantity::text`, [id, order.items.map((i) => i.id)])).rows as { n: number; line: number; quantity: string }[];
  const sold = places.sort((x, y) => x.n - y.n).map((x) => x.line - 1);
  // Kommt eine Position aus mehreren Lagerplätzen, teilen sich ihre Rechnungszeilen den Betrag vor dem Nachlass nach Menge
  const shares = places.map((x) => { const all = places.filter((y) => y.line === x.line), full = before[x.line - 1]!; return full ? allocate(full, all.map((y) => y.quantity))[all.indexOf(x)]! : null; });
  // Übergeben wird in Deutschland, auch wenn der Kunde anderswo wohnt
  await c.query("UPDATE invoice SET ship_to_country = 'DE' WHERE id = $1", [id]);
  if (b.payment === "card" || b.payment === "cash") await c.query("UPDATE invoice SET payment_method = $2, net_days = 0, discount_days = 0, terms_discount_percent = 0 WHERE id = $1", [id, b.payment]);
  await recalculate(c, p, id);
  const view = await viewInvoice(c, p, id), small = compare(view.totals.gross, SMALL_AMOUNT) <= 0;
  // Ohne Anschrift lässt sich keine E-Rechnung schreiben; bis 250 € genügt Privatkunden das PDF (§ 33 UStDV)
  if (small && !view.business && view.issues.some((i) => i.code === "INVOICE_BUYER_ADDRESS")) await c.query("UPDATE invoice SET format = 'pdf' WHERE id = $1", [id]);
  // Ohne Namen gibt es niemanden, der später überweist, und über 250 € fehlen der Rechnung Pflichtangaben
  const needs = !anonymous ? null : !small ? "COUNTER_CUSTOMER_LIMIT" as const : b.payment === "transfer" ? "COUNTER_CUSTOMER" as const : null;
  return { coupon, invoiceId: id, origin: sold.map((i) => origin[i]!), before: shares, orderId: order.id, version: (await c.query("SELECT version FROM invoice WHERE id = $1", [id])).rows[0].version, orderNumber: order.number, needs };
}

const summary = (v: Awaited<ReturnType<typeof viewInvoice>>) => ({
  partnerId: v.partnerId, partnerName: v.partnerName, payment: v.paymentMethod, totals: { net: v.totals.net, tax: v.totals.tax, gross: v.totals.gross },
  items: v.items.map((i) => ({ productId: i.productId, name: i.name, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, netAmount: i.netAmount, taxRate: i.rate })),
});

export function counterRoutes(app: FastifyInstance, { db, config, odata }: { db: Database; config: Config; odata: ODataService }) {
  const body = {
    partnerId: uuid, customer: CUSTOMER_BODY,
    items: { type: "array", minItems: 1, maxItems: 50, items: { type: "object", additionalProperties: false, required: ["productId", "quantity"], properties: { productId: uuid, quantity: quantitySchema, serials: { ...serialsSchema, description: "nötig bei Artikeln mit Seriennummer" } } } },
    payment: { type: "string", enum: ["transfer", "card", "cash"], description: "transfer = Rechnung mit Überweisung. card = Vermerk über eine Zahlung am eigenständigen Kartengerät. cash wird immer abgelehnt: Barverkäufe gehören in eine Kasse mit TSE (§ 146a AO)" },
  };
  const access = { permission: "invoice.write", feature: "mobile_app" } as const, tags = ["mobile"];
  const check = (p: Principal, b: Sale) => {
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    if (b.payment === "cash") throw new AppError(409, "CASH_NOT_SUPPORTED");
  };

  app.post("/api/v1/mobile/counter-sales/preview", {
    config: access, schema: { tags, summary: "Verkauf im Laden durchrechnen: Preise, Steuer und Bestand wie beim echten Verkauf, ohne zu speichern", body: { type: "object", additionalProperties: false, required: ["items"], properties: body } },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Sale;
    check(p, b);
    try {
      return await db.asPrincipal(p, async (c): Promise<object> => {
        const { invoiceId, needs } = await sell(odata, c, p, b, true);
        throw new Preview({ ...summary(await viewInvoice(c, p, invoiceId)), needsCustomer: needs !== null });
      });
    } catch (e) { if (e instanceof Preview) return e.view as object; throw e; }
  });

  app.post("/api/v1/mobile/counter-sales", {
    config: access, schema: {
      tags, summary: "Verkauf im Laden genau einmal buchen: Auftrag, Lagerabgang und Rechnung",
      description: "operationId macht die Übertragung wiederholbar. Verkauf und Rechnungsentwurf entstehen zusammen oder gar nicht. Danach schreibt der Server die Rechnung fest, wenn das Recht dazu (invoice.issue) vorliegt; sonst bleibt sie Entwurf und `reason` nennt den Grund.",
      body: { type: "object", additionalProperties: false, required: ["operationId", "payment", "items"], properties: { operationId: uuid, ...body } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as Sale & { operationId: string };
    check(p, b);
    const sale = await db.asPrincipal(p, (c) => once(c, p, operationId, "counter.sale", masked(b), async () => {
      const done = await sell(odata, c, p, b);
      if (done.needs) throw invalid("partnerId", done.needs);
      return done;
    }));
    // Eigene Transaktion: Ware ist übergeben. Scheitert das Festschreiben, bleibt der Verkauf mit seinem Entwurf bestehen
    let reason: { code: string; message: string; details: string[] } | null = null;
    const lang = pickLang(req.headers["accept-language"]);
    if (!p.permissions.has("invoice.issue")) reason = { code: "COUNTER_ISSUE_RIGHT", message: message("COUNTER_ISSUE_RIGHT", lang), details: [] };
    else {
      try {
        await db.asPrincipal(p, async (c) => {
          const inv = (await c.query("SELECT status, version FROM invoice WHERE id = $1 FOR UPDATE", [sale.invoiceId])).rows[0];
          // Eine Wiederholung schreibt nur fest, was seit dem Verkauf niemand angefasst hat
          if (inv?.status === "draft" && inv.version === sale.version) await issueInvoice(c, p, sale.invoiceId, config);
        });
      } catch (e) {
        const error = toAppError(e);
        if (error.status >= 500) req.log.error({ err: e, invoiceId: sale.invoiceId }, "Ladenverkauf: Rechnung nicht festgeschrieben");
        reason = { code: error.code, message: message(error.code, lang), details: error.issues.map((i) => message(i.code, lang)) };
      }
    }
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      // Der Entwurf kann nach einer verlorenen Antwort schon verworfen sein; der Verkauf selbst bleibt gebucht
      if (!(await c.query("SELECT 1 FROM invoice WHERE id = $1", [sale.invoiceId])).rowCount) throw new AppError(409, "COUNTER_DRAFT_GONE");
      const v = await viewInvoice(c, p, sale.invoiceId);
      return { invoiceId: v.id, number: v.number, status: v.status, orderNumber: sale.orderNumber, reason: v.status === "draft" ? reason : null, ...summary(v) };
    }));
  });

  // Bekannte Kunden laufen über ticket.create in der Warteschlange der App; hier entsteht der Kunde mit dem Ticket oder gar nicht.
  app.post("/api/v1/mobile/counter-tickets", {
    config: { permission: "ticket.create", feature: "mobile_app" }, schema: {
      tags, summary: "Anliegen eines neuen Kunden im Laden: Kunde und Ticket in einem Schritt, je operationId genau einmal",
      body: {
        type: "object", additionalProperties: false, required: ["operationId", "customer", "type", "title", "description"],
        properties: { operationId: uuid, customer: CUSTOMER_BODY, type: { type: "string", enum: ["incident", "request"] }, title: { type: "string", minLength: 1, maxLength: 200 }, description: { type: "string", minLength: 1, maxLength: 10_000 } },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), { operationId, ...b } = req.body as { operationId: string; customer: NewCustomer; type: string; title: string; description: string };
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return reply.code(201).send(await db.asPrincipal(p, (c) => once(c, p, operationId, "counter.ticket", masked(b), async () => {
      const made = await createWalkIn(odata, c, p, b.customer);
      const id = await create(odata, c, p, "Tickets", { Type: b.type, PartnerID: made.partnerId, SiteID: made.siteId, ...(p.permissions.has("ticket.internal") ? { ContactID: made.contactId } : {}), Title: b.title.trim(), Description: b.description.trim(), Impact: 3, Urgency: 3 }, "");
      return { ticketId: id, number: (await c.query("SELECT number FROM task WHERE id = $1", [id])).rows[0].number as string, partnerId: made.partnerId };
    })));
  });
}
