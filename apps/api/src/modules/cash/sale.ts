import { randomUUID } from "node:crypto";
import { add, allocate, CASH_LIMIT, CASH_MOVEMENTS, CASH_POSTING, cashTaxKey, compare, isZero, isQuantity, negate, reverseLine, round, spreadTax, subtract, type CashMovement } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { hash, today } from "../finance/base.ts";
import { createFollowUp, issueInvoice, lockInvoice, viewInvoice } from "../finance/invoices.ts";
import { chargeback, recordPayment } from "../finance/payments.ts";
import { sell, type CouponResult, type Item, type SaleDiscount } from "../mobile/counter.ts";
import type { NewCustomer } from "../repair/intake.ts";
import { settleOrder } from "../sales/documents.ts";
import { returnDelivery } from "../supply/deliveries.ts";
import { abortReceipt, assertCash, beginReceipt, finishReceipt, journal, lockRegister, requireShift, sign, viewReceipt, type LineInput, type Method, type ReceiptRow, type Register, type Shift } from "./core.ts";
import { printCoupons, takeCoupon, useCoupon, type Redeemable } from "./coupons.ts";
import { depositInvoice, orderInvoice, type OrderSale } from "./orders.ts";
import { createPickup, cancelPickup, lockSlip, sellsLive, settleSlip } from "./slips.ts";
import { bookVoucher, issueVoucher, planRedemption, postVoucherSale, redeemedLine, soldLine, type Redeemed } from "./vouchers.ts";

// Verkaufen, Rechnung kassieren, stornieren, Geld einlegen und entnehmen

export interface SaleInput {
  partnerId?: string; customer?: NewCustomer; items?: Item[]; discount?: SaleDiscount; payment: Method; tendered?: string; card?: string;
  /** Ware eines Kundenauftrags herausgeben und abrechnen */ order?: OrderSale; /** Anzahlung auf einen Kundenauftrag */ deposit?: { orderId: string; gross: string };
  /** einzulösende Gutscheine */ vouchers?: string[]; /** Beträge neuer Gutscheine */ voucherSales?: string[]; /** Code eines Coupons, höchstens einer je Einkauf */ coupon?: string;
  /** Kaufzettel vom Verkäuferplatz */ slipId?: string; /** Die Ware gibt die Warenausgabe gegen Abholschein heraus */ pickup?: boolean; pickupNote?: string;
}
interface Paid { payment: Method; tendered?: string; /** Teil, der bei Barzahlung am Kartengerät bezahlt wird */ card?: string }
interface Context { db: Database; config: Config; odata: ODataService }

/** Der Verkauf an der Kasse umfasst Lagerabgang und Rechnung; dafür braucht niemand zusätzliche Rechte in Lager und Finanzen. */
const elevated = (p: Principal): Principal => ({ ...p, permissions: new Set([...p.permissions, "stock.write", "invoice.write", "invoice.issue"]) });

/** Prüfsumme der Eingabe statt der Eingabe selbst: erkennt eine Wiederholung, ohne Kundendaten doppelt zu halten */
const digest = (action: string, body: object) => hash(JSON.stringify([action, body]));

/** Gewährter Nachlass: Betrag davor weniger Betrag jetzt */
const savedOn = (before: string | null | undefined, gross: string) => { const saved = before ? subtract(round(before), gross) : "0"; return compare(saved, "0") > 0 ? saved : "0.00"; };
const discountOf = (lines: LineInput[]) => add("0.00", ...lines.map((l) => l.discount ?? "0"));
/** Positionen mit Steuer aus der Rechnung: Bon und Rechnung stimmen dadurch immer überein. */
function linesOf(v: Awaited<ReturnType<typeof viewInvoice>>, before: (string | null)[] = []): LineInput[] {
  const key = (category: string | null, rate: string | null) => `${category ?? ""}|${round(rate ?? "0")}`;
  const parts = spreadTax(v.items.map((i) => ({ net: i.netAmount, group: key(i.category, i.rate) })), v.totals.groups.map((g) => ({ group: key(g.category, g.rate), base: g.base, tax: g.tax, rate: g.rate })));
  return v.items.map((i, n) => {
    let taxKey;
    if (!["standard", "reduced", "small_business", "exempt", "not_taxable"].includes(i.treatment ?? "")) throw new AppError(422, "CASH_TAX_RATE");
    try { taxKey = cashTaxKey(i.rate ?? "0", i.treatment ?? ""); } catch { throw new AppError(422, "CASH_TAX_RATE"); }
    return { businessCase: i.kind === "deduction" ? "Anzahlungsaufloesung" : v.kind === "advance" ? "Anzahlungseinstellung" : "Umsatz", productId: i.productId, article: i.article ?? "", name: i.name, quantity: i.quantity, unit: i.unit, ...parts[n]!, discount: savedOn(before[n], parts[n]!.gross), taxRate: i.rate ?? "0", taxKey };
  });
}

interface Goods { coupon: CouponResult | null; invoiceId: string | null; /** erfasste Position je Rechnungszeile */ origin: (number | null)[]; before: (string | null)[]; needs: string | null }
/** Was verkauft wird: Ware aus dem Laden, ein Kundenauftrag, eine Anzahlung oder allein Gutscheine */
async function goodsOf(odata: ODataService, c: Client, own: Principal, b: SaleInput, coupon: Redeemable | null, rehearsal = false): Promise<Goods> {
  if ([b.items?.length, b.order, b.deposit].filter(Boolean).length > 1) throw validationError([{ field: b.order ? "order" : "deposit", code: "CASH_ONE_KIND" }]);
  if (b.items?.length) return sell(odata, c, own, { ...b, items: b.items, coupon: coupon?.terms }, rehearsal);
  if (b.order || b.deposit) return { ...(b.order ? await orderInvoice(c, own, b.order, b.payment) : await depositInvoice(c, own, b.deposit!, b.payment)), origin: [], before: [], needs: null, coupon: null };
  if (!b.voucherSales?.length) throw validationError([{ field: "items", code: "REQUIRED" }]);
  return { invoiceId: null, origin: [], before: [], needs: null, coupon: null };
}
/** Der Coupon wirkt auf Ware aus dem Laden; Aufträge haben ihren vereinbarten Preis, Gutscheine ihren Wert. */
async function couponFor(c: Client, b: SaleInput, training: boolean): Promise<Redeemable | null> {
  if (b.coupon === undefined) return null;
  if (!b.items?.length) throw validationError([{ field: "coupon", code: "CASH_COUPON_GOODS" }]);
  return takeCoupon(c, b.coupon, training);
}
/** Anteil des Coupons am Nachlass; Cent aus der Rechnung von netto gehören ihm, damit alles zusammen aufgeht */
const couponAmount = (r: CouponResult | null, discount: string) => { const n = r && !r.problem ? subtract(discount, r.others) : "0.00"; return compare(n, "0") > 0 ? n : "0.00"; };
const soldTotal = (b: SaleInput) => {
  for (const [i, v] of (b.voucherSales ?? []).entries()) if (compare(v, "0") <= 0) throw validationError([{ field: `voucherSales/${i}`, code: "INVALID_VALUE" }]);
  return add("0.00", ...b.voucherSales ?? []);
};

/** Rechnet einen Verkauf vollständig durch und nimmt alles wieder zurück: für Vorschau und Übung */
async function rehearse(odata: ODataService, c: Client, p: Principal, b: SaleInput, coupon: Redeemable | null) {
  await c.query("SAVEPOINT rehearsal");
  const g = await goodsOf(odata, c, elevated(p), b, coupon, true), v = g.invoiceId ? await viewInvoice(c, p, g.invoiceId) : null, lines = v ? linesOf(v, g.before) : [];
  await c.query("ROLLBACK TO SAVEPOINT rehearsal");
  return { needs: g.needs, coupon: g.coupon, lines, origin: g.origin, gross: v?.totals.gross ?? "0.00", net: v?.totals.net ?? "0.00", tax: v?.totals.tax ?? "0.00", partnerName: v?.partnerName ?? "" };
}

export async function previewSale({ db, odata }: Context, p: Principal, b: SaleInput & { registerId?: string }) {
  return db.asPrincipal(p, async (c) => {
    const training = b.registerId ? ((await c.query("SELECT mode FROM cash_register WHERE id = $1", [b.registerId])).rows[0]?.mode ?? "training") === "training" : false;
    const coupon = await couponFor(c, b, training), x = await rehearse(odata, c, p, b, coupon), sold = soldTotal(b);
    const redeemed = await planRedemption(c, b.vouchers ?? [], x.gross, training);
    return {
      net: x.net, tax: x.tax, gross: x.gross, discount: discountOf(x.lines), needsCustomer: x.needs !== null, lines: x.lines.map(({ productId, name, quantity, unit, gross, discount, taxRate }, i) => ({ item: x.origin[i] ?? null, productId, name, quantity, unit, gross, discount, taxRate })),
      voucherSales: sold, redeemed: redeemed.map(({ code, balance, amount, left }) => ({ code, balance, amount, left })), due: subtract(add(x.gross, sold), sum(redeemed)),
      coupon: coupon && { title: coupon.title, hint: coupon.hint, amount: couponAmount(x.coupon, discountOf(x.lines)), problem: x.coupon?.problem ?? null },
    };
  });
}
const sum = (rows: readonly { amount: string }[]) => add("0.00", ...rows.map((r) => r.amount));

/** Eine Zahlart oder bar und Karte zusammen */
function split(b: Paid, gross: string): { method: Method; amount: string }[] {
  // Gutscheine decken alles: Es fließt kein Geld
  if (isZero(gross) && b.card === undefined) return [];
  if (b.card === undefined) return [{ method: b.payment, amount: gross }];
  const card = add(b.card, "0.00");
  if (b.payment !== "cash" || compare(card, "0") <= 0 || compare(card, gross) >= 0) throw validationError([{ field: "card", code: "CASH_SPLIT" }]);
  return [{ method: "cash", amount: subtract(gross, card) }, { method: "card", amount: card }];
}
function checkTendered(b: Paid, parts: { method: Method; amount: string }[]) {
  const gross = parts.find((x) => x.method === "cash")?.amount;
  if (b.payment !== "cash" || gross === undefined) return null;
  if (compare(gross.replace("-", ""), CASH_LIMIT) >= 0) throw new AppError(422, "CASH_LIMIT");
  if (b.tendered === undefined) return null;
  if (compare(b.tendered, gross) < 0) throw validationError([{ field: "tendered", code: "CASH_TENDERED" }]);
  return b.tendered;
}
/** Beginnt den Beleg oder findet den schon gebuchten; `null` heißt: Es ist nichts mehr zu tun. */
async function openReceipt(c: Client, p: Principal, registerId: string, id: string, kind: "sale" | "invoice_payment" | "void" | "return" | "deposit" | "withdrawal", hashed: string, reversesId: string | null = null): Promise<{ r: Register; s: Shift; receipt: ReceiptRow } | null> {
  const known = (await c.query("SELECT status, request_hash, register_id FROM cash_receipt WHERE id = $1", [id])).rows[0];
  if (known && known.status !== "open") {
    if (known.status !== "finished" || known.request_hash !== hashed || known.register_id !== registerId) throw new AppError(409, "OPERATION_REUSED");
    return null;
  }
  const r = await lockRegister(c, registerId), s = await requireShift(c, r.id), receipt = await beginReceipt(c, p, r, s, id, kind, reversesId);
  // Zwei gleichzeitige Übertragungen: Die zweite wartet an der Kasse und findet den Beleg dann abgeschlossen
  if (receipt.status !== "open") {
    if (receipt.request_hash !== hashed) throw new AppError(409, "OPERATION_REUSED");
    return null;
  }
  if (receipt.shift_id !== s.id || receipt.kind !== kind) throw new AppError(409, "OPERATION_REUSED");
  return { r, s, receipt };
}
async function done({ db, config }: Context, p: Principal, id: string) {
  await sign(db, config, p, id);
  return db.asPrincipal(p, (c) => viewReceipt(c, id));
}

type Parts = { method: Method; amount: string }[];
/** Teilt das Geld auf: Die Rechnung nimmt zuerst die Karte, was übrig bleibt, gehört zu verkauften Gutscheinen. */
function shareOut(parts: Parts, invoice: string): { invoice: Parts; rest: Parts } {
  let open = invoice;
  const take = new Map<Method, string>();
  for (const m of [...parts].sort((a, z) => (a.method === z.method ? 0 : a.method === "card" ? -1 : 1))) { const n = compare(m.amount, open) > 0 ? open : m.amount; take.set(m.method, n); open = subtract(open, n); }
  return { invoice: parts.map((m) => ({ ...m, amount: take.get(m.method)! })), rest: parts.map((m) => ({ ...m, amount: subtract(m.amount, take.get(m.method)!) })) };
}

export async function finishSale(x: Context, p: Principal, registerId: string, id: string, b: SaleInput) {
  const hashed = digest("sale", b);
  await x.db.asPrincipal(p, async (c) => {
    const o = await openReceipt(c, p, registerId, id, "sale", hashed);
    if (!o) return;
    const training = o.s.training, own = elevated(p), sold = soldTotal(b), slip = b.slipId ? await lockSlip(c, b.slipId) : null;
    const coupon = await couponFor(c, b, training);
    let goods: { coupon: CouponResult | null; lines: LineInput[]; gross: string; partnerName: string; needs: string | null }, v: Awaited<ReturnType<typeof viewInvoice>> | null = null;
    if (training) goods = await rehearse(x.odata, c, p, b, coupon);
    else {
      const g = await goodsOf(x.odata, c, own, b, coupon);
      if (g.invoiceId && !g.needs) await issueInvoice(c, own, g.invoiceId, x.config);
      v = g.invoiceId && !g.needs ? await viewInvoice(c, p, g.invoiceId) : null;
      goods = { coupon: g.coupon, lines: v ? linesOf(v, g.before) : [], gross: v?.totals.gross ?? "0.00", partnerName: v?.partnerName ?? "", needs: g.needs };
    }
    if (goods.needs) throw validationError([{ field: "partnerId", code: goods.needs }]);
    if (goods.coupon?.problem) throw validationError([{ field: "coupon", code: goods.coupon.problem }]);
    const redeemed = await planRedemption(c, b.vouchers ?? [], goods.gross, training), rest = subtract(goods.gross, sum(redeemed));
    const parts = split(b, add(rest, sold)), tendered = checkTendered(b, parts), share = shareOut(parts, rest);
    const payments = v?.openItem ? await receive(c, p, parts, { partnerId: v.partnerId, reference: v.number!, openItemId: v.openItem.id, receiptId: id, share: share.invoice, redeemed }) : parts;
    for (const r of redeemed) await bookVoucher(c, p, r.id, id, negate(r.amount));
    const issued: LineInput[] = [];
    for (const amount of b.voucherSales ?? []) issued.push(soldLine(await issueVoucher(c, p, { amount: add(amount, "0.00"), origin: "sale", receiptId: id, training }), add(amount, "0.00")));
    const named = b.partnerId || b.customer || b.order || b.deposit ? goods.partnerName : "";
    const number = await finishReceipt(c, p, o.r, o.receipt, {
      kind: "sale", hash: hashed, lines: [...goods.lines, ...issued, ...redeemed.map(redeemedLine)], payments, tendered, partnerName: named, ...(v ? { partnerId: v.partnerId, invoiceId: v.id, invoiceNumber: v.number! } : {}),
    });
    if (!training) await postVoucherSale(c, p, o.r, id, number, share.rest);
    if (coupon) await useCoupon(c, p, coupon, id, couponAmount(goods.coupon, discountOf(goods.lines)));
    await printCoupons(c, p, id, goods.gross, training);
    // Eine Übung verbraucht keinen echten Zettel
    if (slip && (!training || !(await sellsLive(c)))) await settleSlip(c, b.slipId!, id);
    if ((b.pickup ?? slip?.pickup) && !b.deposit && goods.lines.length) await createPickup(c, p, id, named || slip?.customer_name || "", b.pickupNote ?? "");
  });
  return done(x, p, id);
}

/** Je Zahlart eine Zahlung zur Rechnung; eingelöste Gutscheine zahlen ohne Geldfluss */
async function receive(c: Client, p: Principal, parts: Parts, x: { partnerId: string; reference: string; openItemId: string; receiptId: string; share?: Parts; redeemed?: Redeemed[] }) {
  const pay = (money: Method | "voucher", amount: string) => (isZero(amount) ? null : recordPayment(c, p, { kind: "payment", partnerId: x.partnerId, paidOn: today(), amount, reference: x.reference, money, cashReceiptId: x.receiptId, allocations: [{ openItemId: x.openItemId, amount }] })), out = [];
  for (const [i, m] of parts.entries()) out.push({ ...m, paymentId: await pay(m.method, (x.share ?? parts)[i]!.amount) });
  await pay("voucher", sum(x.redeemed ?? []));
  return out;
}

/** Offene Ausgangsrechnung an der Kasse bezahlen */
export async function payInvoice(x: Context, p: Principal, registerId: string, id: string, b: Paid & { invoiceId: string; amount: string; vouchers?: string[] }) {
  const hashed = digest("invoice", b);
  await x.db.asPrincipal(p, async (c) => {
    const o = await openReceipt(c, p, registerId, id, "invoice_payment", hashed);
    if (!o) return;
    const item = (await c.query("SELECT o.id, o.open_amount::text AS open, i.number, i.partner_id, b.name FROM invoice i JOIN open_item o ON o.invoice_id = i.id JOIN business_partner b ON b.id = i.partner_id WHERE i.id = $1 AND i.status = 'issued' FOR UPDATE OF o", [b.invoiceId])).rows[0];
    if (!item || compare(b.amount, "0") <= 0 || compare(b.amount, item.open) > 0) throw new AppError(409, "CASH_INVOICE_PAID");
    const amount = add(b.amount, "0.00"), redeemed = await planRedemption(c, b.vouchers ?? [], amount, o.s.training), parts = split(b, subtract(amount, sum(redeemed))), tendered = checkTendered(b, parts);
    const payments = o.s.training ? parts : await receive(c, p, parts, { partnerId: item.partner_id, reference: item.number, openItemId: item.id, receiptId: id, redeemed });
    for (const r of redeemed) await bookVoucher(c, p, r.id, id, negate(r.amount));
    await finishReceipt(c, p, o.r, o.receipt, {
      kind: "invoice_payment", hash: hashed, payments, tendered, partnerId: item.partner_id, partnerName: item.name, ...(o.s.training ? {} : { invoiceId: b.invoiceId }), invoiceNumber: item.number,
      lines: [{ businessCase: "Forderungsaufloesung", name: `Rechnung ${item.number}`, quantity: "1", net: amount, tax: "0.00", gross: amount, taxRate: "0", taxKey: 5 }, ...redeemed.map(redeemedLine)],
    });
  });
  return done(x, p, id);
}

export async function moveCash(x: Context, p: Principal, registerId: string, id: string, b: { type: CashMovement; amount: string; note: string }) {
  const hashed = digest("movement", b), m = CASH_MOVEMENTS[b.type];
  await x.db.asPrincipal(p, async (c) => {
    if (compare(b.amount, "0") <= 0) throw validationError([{ field: "amount", code: "INVALID_VALUE" }]);
    const o = await openReceipt(c, p, registerId, id, m.kind, hashed);
    if (!o) return;
    if (b.type === "expense" && !b.note.trim()) throw validationError([{ field: "note", code: "REASON_REQUIRED" }]);
    if (m.kind === "withdrawal") await assertCash(c, o.s.id, b.amount);
    const amount = add(b.amount, "0.00"), signed = m.kind === "withdrawal" ? negate(amount) : amount;
    const number = await finishReceipt(c, p, o.r, o.receipt, { kind: m.kind, hash: hashed, note: b.note, payments: [{ method: "cash", amount: signed }], lines: [{ businessCase: m.businessCase, name: m.name, quantity: "1", net: signed, tax: "0.00", gross: signed, taxRate: "0", taxKey: 5 }] });
    if (!o.s.training) await journal(c, p, o.r, id, number, `${m.name}${b.note.trim() ? `: ${b.note.trim()}` : ""}`, CASH_POSTING[b.type], amount);
  });
  return done(x, p, id);
}

export async function abortSale(x: Context, p: Principal, registerId: string, id: string) {
  await x.db.asPrincipal(p, async (c) => {
    const r = await lockRegister(c, registerId, false), found = (await c.query("SELECT status FROM cash_receipt WHERE id = $1 AND register_id = $2", [id, r.id])).rows[0];
    if (!found) throw new AppError(404, "NOT_FOUND");
    if (found.status === "finished") throw new AppError(409, "CASH_FINAL");
    if (found.status === "open") await abortReceipt(c, r, id);
  });
  return done(x, p, id);
}

/** Storno als Gegenbeleg: Rechnung stornieren, Geld zurück, Ware zurück ins Lager. Der ursprüngliche Beleg bleibt unverändert. */
export async function voidReceipt(x: Context, p: Principal, registerId: string, id: string, b: { receiptId: string; reason: string; goods: "available" | "defective" }) {
  const hashed = digest("void", b);
  await x.db.asPrincipal(p, async (c) => {
    if (!b.reason.trim()) throw validationError([{ field: "reason", code: "REASON_REQUIRED" }]);
    const known = (await c.query("SELECT 1 FROM cash_receipt WHERE id = $1", [id])).rowCount;
    await lockRegister(c, registerId);
    const v = await viewReceipt(c, b.receiptId);
    if (v.registerId !== registerId) throw new AppError(404, "NOT_FOUND");
    if (!known && v.voidedBy !== null) throw new AppError(409, "CASH_VOIDED");
    if (!known && !v.voidable) throw new AppError(409, "CASH_VOID_KIND");
    const o = await openReceipt(c, p, registerId, id, "void", hashed, b.receiptId);
    if (!o) return;
    // Eine Übung hat nichts gebucht und lässt sich nur im Übungsbetrieb zurücknehmen
    if (v.training !== o.s.training) throw new AppError(409, "CASH_VOID_KIND");
    const inCash = v.payments.find((m) => m.method === "cash")?.amount ?? "0", payments: { method: Method; amount: string; paymentId: string | null }[] = v.payments.map((m) => ({ method: m.method, amount: negate(m.amount), paymentId: null }));
    if (compare(inCash, "0") > 0) await assertCash(c, o.s.id, inCash);
    let invoice = { id: v.invoiceId, number: v.invoiceNumber };
    // Zahlungen zur Rechnung, eingelöste Gutscheine eingeschlossen; der Rest des Geldes gehörte zu verkauften Gutscheinen
    const booked = (await c.query("SELECT id, money, amount::text FROM payment WHERE cash_receipt_id = $1 AND kind = 'payment' ORDER BY money", [v.id])).rows as { id: string; money: Method | "voucher"; amount: string }[];
    const noted = (money: string, paymentId: string) => { const m = payments.find((y) => y.method === money); if (m) m.paymentId = paymentId; };
    if (!v.training && v.kind === "invoice_payment")
      for (const m of booked) noted(m.money, await chargeback(c, p, m.id, { returnedOn: today(), fee: "0", reason: `Storno Kassenbeleg ${v.registerCode}-${v.number}`, cashReceiptId: id }));
    if (!v.training && v.kind === "sale" && v.invoiceId) {
      const own = elevated(p), cancelled = await createFollowUp(c, own, await lockInvoice(c, v.invoiceId, "issued"), "cancellation", b.reason);
      invoice = { id: cancelled, number: (await issueInvoice(c, own, cancelled, x.config)).number };
      const credit = (await c.query("SELECT id, open_amount::text AS open FROM open_item WHERE invoice_id = $1", [cancelled])).rows[0];
      // Ist die Rechnung inzwischen anders erstattet, darf die Kasse nicht noch einmal auszahlen
      if (credit && compare(credit.open, negate(sum(booked))) !== 0) throw new AppError(409, "CASH_VOID_KIND");
      if (credit) for (const m of booked) noted(m.money, await recordPayment(c, p, { kind: "refund", partnerId: v.partnerId, paidOn: today(), amount: negate(m.amount), reference: `Storno ${v.invoiceNumber}`, money: m.money, cashReceiptId: id, allocations: [{ openItemId: credit.id, amount: negate(m.amount) }] }));
      await takeBack(c, own, v.invoiceId, b);
    }
    for (const g of v.vouchers) {
      // Ein schon benutzter Gutschein lässt sich nicht mehr zurücknehmen
      if (g.sold && compare(g.balance, g.amount) !== 0) throw new AppError(409, "CASH_VOUCHER_USED");
      await bookVoucher(c, p, g.id, id, negate(g.amount));
    }
    await cancelPickup(c, v.id);
    const number = await finishReceipt(c, p, o.r, o.receipt, {
      kind: "void", hash: hashed, note: b.reason, partnerId: v.partnerId, partnerName: v.partnerName, invoiceId: invoice.id, invoiceNumber: invoice.number, payments,
      lines: v.lines.map((l) => reverseLine({ ...l, taxKey: l.taxKey as LineInput["taxKey"], voucherId: v.vouchers.find((g) => g.position === l.position)?.id ?? null })),
    });
    if (!v.training && v.vouchers.some((g) => g.sold)) await postVoucherSale(c, p, o.r, id, number, v.payments.map((m) => ({ ...m, amount: subtract(m.amount, booked.find((y) => y.money === m.method)?.amount ?? "0") })), true);
  });
  return done(x, p, id);
}

export interface ReturnInput { receiptId: string; reason: string; goods: "available" | "defective"; /** voucher = statt Geld ein Gutschein über den Betrag */ payment: Method | "voucher"; items: { position: number; quantity: string; serials?: string[] }[] }
/** Rückgabe einzelner Positionen: Rechnungskorrektur über die Teilmenge, Geld zurück, Ware zurück ins Lager. Der übrige Verkauf bleibt bestehen. */
export async function returnItems(x: Context, p: Principal, registerId: string, id: string, b: ReturnInput) {
  const hashed = digest("return", b);
  await x.db.asPrincipal(p, async (c) => {
    if (!b.reason.trim()) throw validationError([{ field: "reason", code: "REASON_REQUIRED" }]);
    const known = (await c.query("SELECT 1 FROM cash_receipt WHERE id = $1", [id])).rowCount;
    await lockRegister(c, registerId);
    const v = await viewReceipt(c, b.receiptId);
    if (v.registerId !== registerId) throw new AppError(404, "NOT_FOUND");
    if (!known && !v.returnable) throw new AppError(409, "CASH_RETURN_KIND");
    const o = await openReceipt(c, p, registerId, id, "return", hashed, b.receiptId);
    if (!o) return;
    if (v.training !== o.s.training) throw new AppError(409, "CASH_RETURN_KIND");
    const picked = b.items.map((i, n) => {
      const line = v.lines.find((l) => l.position === i.position), at = `items/${n}`;
      if (!line || b.items.findIndex((y) => y.position === i.position) !== n) throw validationError([{ field: `${at}/position`, code: "REFERENCE_INVALID" }]);
      if (!isQuantity(i.quantity) || compare(i.quantity, "0") <= 0 || compare(i.quantity, line.left) > 0) throw validationError([{ field: `${at}/quantity`, code: "QUANTITY_EXCEEDED" }]);
      if (line.serials.length && (new Set(i.serials).size !== i.serials?.length || compare(i.quantity, String(i.serials.length)) !== 0 || i.serials.some((s) => !line.serials.includes(s)))) throw validationError([{ field: `${at}/serials`, code: "SERIAL_REQUIRED" }]);
      return { ...i, line, last: compare(i.quantity, line.left) === 0 };
    }).sort((a, z) => a.position - z.position);
    // Der letzte Rest einer Position nimmt den ganzen offenen Betrag, damit am Ende kein Cent übrig bleibt
    const before = new Map((await c.query("SELECT l.returns_position AS position, sum(l.net)::text AS net, sum(l.tax)::text AS tax FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id WHERE r.returns_id = $1 GROUP BY 1", [v.id])).rows.map((r) => [r.position as number, r as { net: string; tax: string }]));
    const numbers = (lines: LineInput[]) => lines.map((l, n) => ({ ...l, returns: picked[n]!.position }));
    let lines: LineInput[], invoice = { id: v.invoiceId, number: v.invoiceNumber }, paymentId: string | null = null, gross: string;
    if (v.training) {
      lines = numbers(picked.map(({ line, quantity, last, position }) => {
        const done = before.get(position), part = (total: string, back: string) => (last ? add(total, back) : allocate(total, [quantity, subtract(line.quantity, quantity)])[0]!), net = part(line.net, done?.net ?? "0"), tax = part(line.tax, done?.tax ?? "0");
        return reverseLine({ ...line, taxKey: line.taxKey as LineInput["taxKey"], quantity, net, tax, gross: add(net, tax) });
      }));
      gross = add("0.00", ...lines.map((l) => l.gross));
    } else {
      const own = elevated(p), item = (position: number) => picked.find((i) => i.position === position);
      const corrected = await createFollowUp(c, own, await lockInvoice(c, v.invoiceId!, "issued"), "correction", b.reason, (i) => {
        const x = item(i.position);
        return x ? { quantity: x.quantity, ...(x.last ? { net: add(x.line.net, before.get(x.position)?.net ?? "0") } : {}) } : null;
      });
      invoice = { id: corrected, number: (await issueInvoice(c, own, corrected, x.config)).number };
      const w = await viewInvoice(c, p, corrected);
      gross = w.totals.gross;
      // Ist die Rechnung inzwischen anders erstattet, darf die Kasse nicht noch einmal auszahlen
      if (!isZero(gross) && (!w.openItem || compare(w.openItem.open, gross) !== 0)) throw new AppError(409, "CASH_RETURN_KIND");
      if (!isZero(gross)) paymentId = await recordPayment(c, p, { kind: "refund", partnerId: v.partnerId, paidOn: today(), amount: gross, reference: `Rückgabe ${v.invoiceNumber}`, money: b.payment, cashReceiptId: id, allocations: [{ openItemId: w.openItem.id, amount: gross }] });
      lines = numbers(linesOf(w));
      await takeBack(c, own, v.invoiceId!, b, picked);
    }
    if (b.payment === "cash" && !isZero(gross)) await assertCash(c, o.s.id, negate(gross));
    const instead = b.payment !== "voucher" || isZero(gross) ? [] : [soldLine(await issueVoucher(c, p, { amount: negate(gross), origin: "refund", receiptId: id, training: v.training }), negate(gross))];
    await finishReceipt(c, p, o.r, o.receipt, { kind: "return", hash: hashed, note: b.reason, partnerId: v.partnerId, partnerName: v.partnerName, invoiceId: invoice.id, invoiceNumber: invoice.number, ...(b.payment === "voucher" ? { payments: [], lines: [...lines, ...instead] } : { payments: [{ method: b.payment, amount: gross, paymentId }], lines }) });
  });
  return done(x, p, id);
}

/** Ware der stornierten Rechnung zurücknehmen; wieder geöffnete Leistungen des Verkaufs entfallen */
async function takeBack(c: Client, p: Principal, invoiceId: string, b: { reason: string; goods: "available" | "defective" }, only?: { position: number; quantity: string; serials?: string[] }[]) {
  const orderId = (await c.query("SELECT reference_id FROM invoice WHERE id = $1 AND reference_type = 'order' AND kind <> 'advance'", [invoiceId])).rows[0]?.reference_id as string | undefined;
  if (!orderId) return;
  // Rechnungszeile → gelieferte Position; Leistungen haben keine
  const own = new Map((await c.query("SELECT i.position, b.source_id AS id FROM invoice_item i JOIN billable_item b ON b.id = i.billable_item_id AND b.source_type = 'delivery_item' WHERE i.invoice_id = $1", [invoiceId])).rows
    .map((r) => [r.id as string, only?.find((o) => o.position === r.position)] as const));
  for (const d of (await c.query("SELECT id FROM delivery WHERE sales_document_id = $1 AND kind = 'delivery' AND status = 'posted' ORDER BY number", [orderId])).rows) {
    const items = (await c.query(
      `SELECT i.id, i.location_id AS "locationId", (i.quantity - coalesce((SELECT sum(r.quantity) FROM delivery_item r JOIN delivery h ON h.id = r.delivery_id WHERE r.returns_item_id = i.id AND h.status = 'posted'), 0))::text AS quantity,
         ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id AND s.status IN ('delivered', 'installed') ORDER BY s.number) AS serials
       FROM delivery_item i WHERE i.delivery_id = $1 ORDER BY i.position`, [d.id])).rows.filter((i) => !isZero(i.quantity));
    // Andere Lieferungen desselben Kundenauftrags gehören zu anderen Rechnungen
    const back = items.flatMap((i) => { if (!own.has(i.id)) return []; const x = own.get(i.id); return only ? (x ? [{ ...i, quantity: x.quantity, serials: x.serials ?? [] }] : []) : [i]; });
    if (back.length) await returnDelivery(c, p, d.id, { operationId: randomUUID(), credit: true, reason: b.reason, items: back.map((i) => ({ itemId: i.id, quantity: i.quantity, locationId: i.locationId, state: b.goods, ...(i.serials.length ? { serials: i.serials } : {}) })) });
  }
  // Es entfallen die Zeilen dieser Rechnung und die eben entstandenen Gutschriften, nicht was am Auftrag sonst noch offen ist
  await c.query("UPDATE billable_item SET status = 'cancelled' WHERE reference_type = 'order' AND reference_id = $1 AND status = 'open' AND (created_at >= now() OR id IN (SELECT billable_item_id FROM invoice_item WHERE invoice_id = $2))", [orderId, invoiceId]);
  await settleOrder(c, orderId);
}
