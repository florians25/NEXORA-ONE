import { randomUUID } from "node:crypto";
import { add, CASH_LIMIT, CASH_MOVEMENTS, CASH_POSTING, cashTaxKey, compare, isZero, negate, reverseLine, round, spreadTax, type CashMovement } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { hash, today } from "../finance/base.ts";
import { createFollowUp, issueInvoice, lockInvoice, viewInvoice } from "../finance/invoices.ts";
import { chargeback, recordPayment } from "../finance/payments.ts";
import { sell, type Item } from "../mobile/counter.ts";
import type { NewCustomer } from "../repair/intake.ts";
import { settleOrder } from "../sales/documents.ts";
import { returnDelivery } from "../supply/deliveries.ts";
import { abortReceipt, assertCash, beginReceipt, finishReceipt, journal, lockRegister, requireShift, sign, viewReceipt, type LineInput, type Method, type ReceiptRow, type Register, type Shift } from "./core.ts";

// Verkaufen, Rechnung kassieren, stornieren, Geld einlegen und entnehmen

export interface SaleInput { partnerId?: string; customer?: NewCustomer; items: Item[]; payment: Method; tendered?: string }
interface Context { db: Database; config: Config; odata: ODataService }

/** Der Verkauf an der Kasse umfasst Lagerabgang und Rechnung; dafür braucht niemand zusätzliche Rechte in Lager und Finanzen. */
const elevated = (p: Principal): Principal => ({ ...p, permissions: new Set([...p.permissions, "stock.write", "invoice.write", "invoice.issue"]) });

/** Prüfsumme der Eingabe statt der Eingabe selbst: erkennt eine Wiederholung, ohne Kundendaten doppelt zu halten */
const digest = (action: string, body: object) => hash(JSON.stringify([action, body]));

/** Positionen mit Steuer aus der Rechnung: Bon und Rechnung stimmen dadurch immer überein. */
function linesOf(v: Awaited<ReturnType<typeof viewInvoice>>): LineInput[] {
  const key = (category: string | null, rate: string | null) => `${category ?? ""}|${round(rate ?? "0")}`;
  const parts = spreadTax(v.items.map((i) => ({ net: i.netAmount, group: key(i.category, i.rate) })), v.totals.groups.map((g) => ({ group: key(g.category, g.rate), base: g.base, tax: g.tax })));
  return v.items.map((i, n) => {
    let taxKey;
    if (!["standard", "reduced", "small_business", "exempt", "not_taxable"].includes(i.treatment ?? "")) throw new AppError(422, "CASH_TAX_RATE");
    try { taxKey = cashTaxKey(i.rate ?? "0", i.treatment ?? ""); } catch { throw new AppError(422, "CASH_TAX_RATE"); }
    return { businessCase: "Umsatz", productId: i.productId, article: i.article ?? "", name: i.name, quantity: i.quantity, unit: i.unit, ...parts[n]!, taxRate: i.rate ?? "0", taxKey };
  });
}

/** Rechnet einen Verkauf vollständig durch und nimmt alles wieder zurück: für Vorschau und Übung */
async function rehearse(odata: ODataService, c: Client, p: Principal, b: SaleInput) {
  await c.query("SAVEPOINT rehearsal");
  const { needs, invoiceId, origin } = await sell(odata, c, elevated(p), b), v = await viewInvoice(c, p, invoiceId), lines = linesOf(v);
  await c.query("ROLLBACK TO SAVEPOINT rehearsal");
  return { needs, lines, origin, gross: v.totals.gross, net: v.totals.net, tax: v.totals.tax, partnerName: v.partnerName };
}

export async function previewSale({ db, odata }: Context, p: Principal, b: SaleInput) {
  return db.asPrincipal(p, async (c) => {
    const x = await rehearse(odata, c, p, b);
    return { net: x.net, tax: x.tax, gross: x.gross, needsCustomer: x.needs !== null, lines: x.lines.map(({ productId, name, quantity, unit, gross, taxRate }, i) => ({ item: x.origin[i]!, productId, name, quantity, unit, gross, taxRate })) };
  });
}

function checkTendered(b: { payment: Method; tendered?: string }, gross: string) {
  if (b.payment !== "cash") return null;
  if (compare(gross.replace("-", ""), CASH_LIMIT) >= 0) throw new AppError(422, "CASH_LIMIT");
  if (b.tendered === undefined) return null;
  if (compare(b.tendered, gross) < 0) throw validationError([{ field: "tendered", code: "CASH_TENDERED" }]);
  return b.tendered;
}
/** Beginnt den Beleg oder findet den schon gebuchten; `null` heißt: Es ist nichts mehr zu tun. */
async function openReceipt(c: Client, p: Principal, registerId: string, id: string, kind: "sale" | "invoice_payment" | "void" | "deposit" | "withdrawal", hashed: string, reversesId: string | null = null): Promise<{ r: Register; s: Shift; receipt: ReceiptRow } | null> {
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

export async function finishSale(x: Context, p: Principal, registerId: string, id: string, b: SaleInput) {
  const hashed = digest("sale", b);
  await x.db.asPrincipal(p, async (c) => {
    const o = await openReceipt(c, p, registerId, id, "sale", hashed);
    if (!o) return;
    const need = (n: string | null) => { if (n) throw validationError([{ field: "partnerId", code: n }]); };
    if (o.s.training) {
      const t = await rehearse(x.odata, c, p, b);
      need(t.needs);
      const tendered = checkTendered(b, t.gross);
      return void await finishReceipt(c, p, o.r, o.receipt, { kind: "sale", hash: hashed, lines: t.lines, payments: [{ method: b.payment, amount: t.gross }], tendered, partnerName: b.partnerId || b.customer ? t.partnerName : "" });
    }
    const own = elevated(p), sale = await sell(x.odata, c, own, b);
    need(sale.needs);
    await issueInvoice(c, own, sale.invoiceId, x.config);
    const v = await viewInvoice(c, p, sale.invoiceId), gross = v.totals.gross, tendered = checkTendered(b, gross);
    const paymentId = isZero(gross) ? null : await recordPayment(c, p, { kind: "payment", partnerId: v.partnerId, paidOn: today(), amount: gross, reference: v.number!, money: b.payment, cashReceiptId: id, allocations: [{ openItemId: v.openItem.id, amount: gross }] });
    await finishReceipt(c, p, o.r, o.receipt, {
      kind: "sale", hash: hashed, lines: linesOf(v), payments: [{ method: b.payment, amount: gross, paymentId }], tendered, partnerId: v.partnerId, partnerName: b.partnerId || b.customer ? v.partnerName : "", invoiceId: v.id, invoiceNumber: v.number!,
    });
  });
  return done(x, p, id);
}

/** Offene Ausgangsrechnung an der Kasse bezahlen */
export async function payInvoice(x: Context, p: Principal, registerId: string, id: string, b: { invoiceId: string; amount: string; payment: Method; tendered?: string }) {
  const hashed = digest("invoice", b);
  await x.db.asPrincipal(p, async (c) => {
    const o = await openReceipt(c, p, registerId, id, "invoice_payment", hashed);
    if (!o) return;
    const item = (await c.query("SELECT o.id, o.open_amount::text AS open, i.number, i.partner_id, b.name FROM invoice i JOIN open_item o ON o.invoice_id = i.id JOIN business_partner b ON b.id = i.partner_id WHERE i.id = $1 AND i.status = 'issued' FOR UPDATE OF o", [b.invoiceId])).rows[0];
    if (!item || compare(b.amount, "0") <= 0 || compare(b.amount, item.open) > 0) throw new AppError(409, "CASH_INVOICE_PAID");
    const amount = add(b.amount, "0.00"), tendered = checkTendered(b, amount);
    const paymentId = o.s.training ? null : await recordPayment(c, p, { kind: "payment", partnerId: item.partner_id, paidOn: today(), amount, reference: item.number, money: b.payment, cashReceiptId: id, allocations: [{ openItemId: item.id, amount }] });
    await finishReceipt(c, p, o.r, o.receipt, {
      kind: "invoice_payment", hash: hashed, payments: [{ method: b.payment, amount, paymentId }], tendered, partnerId: item.partner_id, partnerName: item.name, ...(o.s.training ? {} : { invoiceId: b.invoiceId }), invoiceNumber: item.number,
      lines: [{ businessCase: "Forderungsaufloesung", name: `Rechnung ${item.number}`, quantity: "1", net: amount, tax: "0.00", gross: amount, taxRate: "0", taxKey: 5 }],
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
    const paid = v.payments[0], method = paid?.method ?? "cash";
    if (method === "cash" && compare(v.gross, "0") > 0) await assertCash(c, o.s.id, v.gross);
    let paymentId: string | null = null, invoice = { id: v.invoiceId, number: v.invoiceNumber };
    if (!v.training && v.kind === "invoice_payment") {
      const original = (await c.query("SELECT payment_id FROM cash_receipt_payment WHERE receipt_id = $1", [v.id])).rows[0].payment_id as string;
      paymentId = await chargeback(c, p, original, { returnedOn: today(), fee: "0", reason: `Storno Kassenbeleg ${v.registerCode}-${v.number}`, cashReceiptId: id });
    }
    if (!v.training && v.kind === "sale") {
      const own = elevated(p), cancelled = await createFollowUp(c, own, await lockInvoice(c, v.invoiceId!, "issued"), "cancellation", b.reason);
      invoice = { id: cancelled, number: (await issueInvoice(c, own, cancelled, x.config)).number };
      const credit = (await c.query("SELECT id, open_amount::text AS open FROM open_item WHERE invoice_id = $1", [cancelled])).rows[0];
      // Ist die Rechnung inzwischen anders erstattet, darf die Kasse nicht noch einmal auszahlen
      if (credit && compare(credit.open, negate(v.gross)) !== 0) throw new AppError(409, "CASH_VOID_KIND");
      if (credit) paymentId = await recordPayment(c, p, { kind: "refund", partnerId: v.partnerId, paidOn: today(), amount: credit.open, reference: `Storno ${v.invoiceNumber}`, money: method, cashReceiptId: id, allocations: [{ openItemId: credit.id, amount: credit.open }] });
      await takeBack(c, own, v.invoiceId!, b);
    }
    await finishReceipt(c, p, o.r, o.receipt, {
      kind: "void", hash: hashed, note: b.reason, partnerId: v.partnerId, partnerName: v.partnerName, invoiceId: invoice.id, invoiceNumber: invoice.number, payments: paid ? [{ method, amount: negate(paid.amount), paymentId }] : [],
      lines: v.lines.map((l) => reverseLine({ ...l, taxKey: l.taxKey as LineInput["taxKey"] })),
    });
  });
  return done(x, p, id);
}

/** Ware der stornierten Rechnung zurücknehmen; wieder geöffnete Leistungen des Verkaufs entfallen */
async function takeBack(c: Client, p: Principal, invoiceId: string, b: { reason: string; goods: "available" | "defective" }) {
  const orderId = (await c.query("SELECT reference_id FROM invoice WHERE id = $1 AND reference_type = 'order'", [invoiceId])).rows[0]?.reference_id as string | undefined;
  if (!orderId) return;
  for (const d of (await c.query("SELECT id FROM delivery WHERE sales_document_id = $1 AND kind = 'delivery' AND status = 'posted' ORDER BY number", [orderId])).rows) {
    const items = (await c.query(
      `SELECT i.id, i.location_id AS "locationId", (i.quantity - coalesce((SELECT sum(r.quantity) FROM delivery_item r JOIN delivery h ON h.id = r.delivery_id WHERE r.returns_item_id = i.id AND h.status = 'posted'), 0))::text AS quantity,
         ARRAY(SELECT s.number FROM delivery_item_serial x JOIN stock_serial s ON s.id = x.serial_id WHERE x.item_id = i.id AND s.status IN ('delivered', 'installed') ORDER BY s.number) AS serials
       FROM delivery_item i WHERE i.delivery_id = $1 ORDER BY i.position`, [d.id])).rows.filter((i) => !isZero(i.quantity));
    if (items.length) await returnDelivery(c, p, d.id, { operationId: randomUUID(), credit: true, reason: b.reason, items: items.map((i) => ({ itemId: i.id, quantity: i.quantity, locationId: i.locationId, state: b.goods, ...(i.serials.length ? { serials: i.serials } : {}) })) });
  }
  await c.query("UPDATE billable_item SET status = 'cancelled' WHERE reference_type = 'order' AND reference_id = $1 AND status = 'open'", [orderId]);
  await settleOrder(c, orderId);
}
