import { add, CASH_MOVEMENTS, changePieces, compare, divide, isZero, negate, tenderSuggestions } from "@nexora/domain";
import { dialog, Line, type App, type View } from "../app.ts";
import { ServerError } from "../api.ts";
import { loadConfig, saveConfig } from "../config.ts";
import { amount, day, money, stamp, str, typed, word } from "../format.ts";
import type { Shown } from "../display.ts";
import type { Paper } from "../forms.ts";
import type { Key } from "../keys.ts";
import { openList } from "../list.ts";
import { notes, openRecord, type Fact, type RecordView } from "../record.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import { bonTarget, openDrawer, printReceipt, setupBonPrinter } from "./bonprint.ts";
import { ifMatch, positions } from "./common.ts";
import { autoDisplay, chooseDisplay } from "../display.ts";
import { intake, repairList } from "./repairs.ts";
import { newPartner } from "./partners.ts";
import { couponInfo, isCoupon, PROBLEM } from "./coupon.ts";
import { articleInfo, byGroup, CountView, lookup, orderCard, pickupCard, pickups, printOrder, printPickup, printShift, printSlip, printVoucher, purchases, shopOrders, shopPrices, slipCard, slips, voucherCard, vouchers, type Order, type Slip, type SlipItem, type Till } from "./shop.ts";

const C = "/api/v1/cash";
interface Register { id: string; code: string; name: string; mode: string; active: boolean; shift: { id: string; number: number; training: boolean; openedBy: string } | null }
interface Product { id: string; plu?: string | null; number: string; name: string; unit: string; serial: boolean; available: string | null; gross: string; regular?: string | null; until?: string | null }
interface Customer { id: string; number: string; name: string; street: string; city: string }
interface Preview { net: string; tax: string; /** nur die Ware */ gross: string; needsCustomer: boolean; /** gewährter Rabatt insgesamt */ discount: string; lines: { item: number | null; name: string; quantity?: string; unit: string; gross: string; discount: string }[]; /** verkaufte Gutscheine */ voucherSales: string; redeemed: { code: string; amount: string; left: string }[]; /** zu zahlen */ due: string; coupon?: { title: string; hint: string; amount: string; problem: string | null } | null }
interface Receipt { /** eingelöst */ coupon: { title: string; hint: string; amount: string } | null; /** mit diesem Bon ausgegeben */ coupons: number; id: string; number: number; kind: string; training: boolean; finishedAt: string; operator: string; gross: string; tendered: string | null; change: string | null; partnerName: string; invoiceNumber: string; note: string; voidable: boolean; returnable: boolean; email: string; voidedBy: number | null; reversesNumber: number | null; registerCode: string; registerSerial: string; discount: string; tse: { state: string; number: string | null; startedAt: string | null; finishedAt: string | null; counter: string | null; signature: string; serial: string }; lines: { position: number; article: string; unitGross: string; net: string; tax: string; discount: string; taxRate: string; taxKey: number; name: string; quantity: string; unit: string; gross: string; left: string; serials: string[] }[]; payments: { method: string; amount: string }[]; total: string; vouchers: { id: string; position: number; sold: boolean; hint: string; amount: string; balance: string; expiresOn: string }[]; pickup: { id: string; number: string; status: string } | null; slip: { number: string; seller: string } | null; orderNumber: string | null }
interface Shift { number: number; opening: string; expected: string; counts: { sales: number; voids: number; aborted: number; unsigned: number }; summary: { revenue: string; cash: string; card: string } }
/** `name` und `gross` ersetzen Text und Preis des Artikels; eine freie Position hat statt eines Artikels einen Steuersatz */
/** Prozent oder Euro, nie beides */
export type Discount = { percent: string } | { gross: string } | null;
/** „10“ und „10%“ sind Prozent, „5€“, „5,00E“ und „5 EUR“ Euro; ohne Zeichen gilt die gewählte Einheit. `undefined`: nicht lesbar */
export const discountEntry = (input: string, euro = false): Discount | undefined => {
  const m = /^(\d[\d.,]*)?\s*(%|€|e|eur|euro)?$/i.exec(input.trim()), value = m && cents(m[1] ?? "0"), money_ = m?.[2] ? m[2] !== "%" : euro;
  return !value || (!money_ && compare(value, "100") > 0) ? undefined : isZero(value) ? null : money_ ? { gross: value } : { percent: typed(value) };
};
/** Betrag der Position vor Rabatten: Die Spalte ergibt so die Zwischensumme, darunter steht der Rabatt in einer Zeile */
const before = (t: Preview, item: number) => t.lines.filter((l) => l.item === item).reduce((sum, l) => add(sum, l.gross, l.discount), "0.00");
/** Ein Rabatt muss auch neben einem langen Text zu sehen sein */
const tail = (text: string, end: string, width: number) => (end ? fit(text, Math.max(0, Math.min([...text].length, width - end.length))) + end : text);
const reduction = (d: Discount) => (!d ? "" : "percent" in d ? ` -${amount(d.percent)} %` : ` -${money(d.gross)} EUR`);
interface Item { product: Product; quantity: string; serials: string[]; discount: Discount; name?: string; gross?: string; taxClass?: string }
const label = (i: Item) => i.name ?? i.product.name, price = (i: Item) => i.gross ?? i.product.gross;
const TAX = [{ id: "standard", name: "Voller Steuersatz" }, { id: "reduced", name: "Ermäßigter Steuersatz" }];
const free = (name: string, gross: string, taxClass: string, quantity = "1", unit = "Stück", discount: Discount = null): Item => ({ product: { id: "", number: "", name, unit, serial: false, available: null, gross }, quantity, serials: [], discount, taxClass });
/** „12,50 Kleinteile“ oder „3*12,50 Kabel“: Preis mit Komma, dann der Text */
export const freeEntry = (input: string): { quantity: string; gross: string; name: string } | null => { const { quantity, text } = entry(input), m = /^(\d{1,6},\d{1,2})\s+(\S.*)$/.exec(text), gross = m && cents(m[1]!); return gross && compare(gross, "0") > 0 ? { quantity, gross, name: m[2]!.trim().slice(0, 200) } : null; };
interface Cart {
  receiptId: string; shiftId: string; items: Item[]; partner: Customer | null; /** auf den ganzen Bon, zusätzlich zu den Positionen */ discount: Discount;
  /** Beträge neuer Gutscheine */ sold: string[]; /** Codes, mit denen bezahlt wird */ vouchers: string[]; /** Coupon auf die Ware, höchstens einer */ coupon: string; slip: { id: string; number: string; version: number; gross: string; note: string } | null; /** Ausgabe im Lager gegen Abholschein */ pickup: boolean;
  /** Ware eines Kundenauftrags */ order: { id: string; number: string; items?: { salesItemId: string; quantity: string; serials?: string[] }[] } | null; /** Anzahlung auf einen Kundenauftrag */ deposit: { id: string; number: string; gross: string } | null;
}
interface Row { item?: Item; sold?: number; quantity: string; unit: string; number: string; text: string; serials: string; reduction: string; price: string; gross: string }

const METHOD: Record<string, string> = { cash: "Bar", card: "Karte", split: "Bar und Karte" }, KIND: Record<string, string> = { sale: "Verkauf", invoice: "Rechnung bezahlt", deposit: "Einlage", withdrawal: "Entnahme", opening: "Anfangsbestand", difference: "Kassendifferenz", void: "Storno", return: "Rückgabe" };
const minus = (a: string, b: string) => add(a, negate(b));
/** Getippter Betrag: 50 oder 49,90 oder 1.234,56 */
export const cents = (input: string): string | null => { const t = input.trim().replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."); return /^\d{1,8}(\.\d{0,2})?$/.test(t) ? add(t.replace(/\.$/, ""), "0.00") : null; };
/** „3*412001“ heißt drei Stück; auch „3x“ und „3 x“ */
export const entry = (input: string): { quantity: string; text: string } => { const m = /^(\d{1,5}(?:[.,]\d{1,3})?)\s*[*x]\s*(.*)$/i.exec(input.trim()); return m ? { quantity: m[1]!.replace(",", "."), text: m[2]! } : { quantity: "1", text: input.trim() }; };

/** Ein Feld, zwei Einheiten: F2 schaltet zwischen Prozent und Euro */
class DiscountView implements View<{ discount: Discount }> {
  title: string; overlay = true; line: Line; euro: boolean; done?: (r: { discount: Discount } | undefined) => void;
  constructor(title: string, now: Discount) { this.title = title; this.euro = Boolean(now && "gross" in now); this.line = new Line(!now ? "" : ("percent" in now ? now.percent : now.gross).replace(".", ",")); this.line.fresh = true; }
  keys() { return [{ key: "enter", label: "Übernehmen" }, { key: "f2", label: this.euro ? "in Prozent" : "in Euro" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const d = dialog(s, this.title, 56, 8);
    s.put(d.x, d.y + 1, "Rabatt:", S.dialogStrong); this.line.draw(s, d.x + 9, d.y + 1, 12, S.dialogSelect, true); s.put(d.x + 23, d.y + 1, this.euro ? "EUR" : "%", S.dialogStrong);
    s.put(d.x, d.y + 3, fit(this.euro ? "Betrag mit MwSt., um den es günstiger wird." : "10 = zehn Prozent, 5€ oder 5E = fünf Euro.", d.width), S.dialog); s.put(d.x, d.y + 4, fit("Leer oder 0: kein Rabatt.", d.width), S.dialog);
  }
  key(k: Key, app: App) {
    if (k.name === "esc") return app.close(this);
    if (k.name === "f2") { this.euro = !this.euro; this.line.set(this.line.value.replace(/[^\d.,]/g, "")); return; }
    if (k.name !== "enter" && k.name !== "f10") { this.line.key(k, /^[\d.,%€eEuUrR ]$/); return; }
    const discount = discountEntry(this.line.value, this.euro);
    if (discount === undefined) return app.say("Bitte einen Rabatt eingeben, etwa 10 oder 5€. Prozent bis 100.", "bad");
    app.close(this, { discount });
  }
}

/** Am Verkäuferplatz: erfassen, drucken, bestellen; kassiert wird woanders */
const DESK: Register = { id: "", code: "", name: "Verkäuferplatz", mode: "live", active: true, shift: null };
/** „2 x 20 EUR, 1 x 5 EUR“ */
const coins = (change: string) => changePieces(change).map((p) => `${p.count} x ${p.value >= 100 ? `${p.value / 100} EUR` : `${p.value} Ct`}`);
/** Barverkauf: Eingabe unten, Bon links, Summen rechts. Ohne Kasse ist es der Verkäuferplatz: dieselbe Erfassung, am Ende steht ein Kaufzettel. */
export class SaleView implements View, Till {
  title: string; line = new Line(); register: Register; cart: Cart; total: Preview | null = null; at = 0; done?: (r: unknown) => void;
  parked: Cart[] = [];
  private mode: "scan" | "tender" | "paid" = "scan";
  private tender = new Line();
  private paid: Receipt | null = null;
  private last: Receipt | null = null;
  constructor(register: Register = DESK) { this.register = register; this.title = register.id ? "Kasse" : "Verkäuferplatz"; this.cart = this.empty(); }
  /** ohne Kasse */
  get seller() { return !this.register.id; }
  private empty(): Cart { return { receiptId: crypto.randomUUID(), shiftId: this.register.shift?.id ?? "", items: [], partner: null, discount: null, sold: [], vouchers: [], coupon: "", slip: null, pickup: false, order: null, deposit: null }; }
  private get training() { return this.register.mode !== "live"; }
  private filled(c = this.cart) { return Boolean(c.items.length || c.sold.length || c.order || c.deposit); }
  private goods() { return { items: this.cart.items.map((i) => ({ ...(i.product.id ? { productId: i.product.id, ...(i.name ? { name: i.name } : {}), ...(i.gross ? { gross: i.gross } : {}) } : { name: i.product.name, gross: i.product.gross, unit: i.product.unit, taxClass: i.taxClass }), quantity: i.quantity, ...(i.serials.length ? { serials: i.serials } : {}), ...(!i.discount ? {} : "percent" in i.discount ? { discountPercent: i.discount.percent } : { discountGross: i.discount.gross }) })), ...(this.cart.discount ? { discount: this.cart.discount } : {}), ...(this.cart.partner ? { partnerId: this.cart.partner.id } : {}) }; }
  /** `ask`: auch ein Coupon, der gerade nicht wirkt; gebucht wird er so nicht */
  private body(ask = false) {
    const c = this.cart;
    return {
      ...(c.order ? { order: { orderId: c.order.id, ...(c.order.items ? { items: c.order.items } : {}) } } : c.deposit ? { deposit: { orderId: c.deposit.id, gross: c.deposit.gross } } : c.items.length ? this.goods() : {}),
      ...(c.sold.length ? { voucherSales: c.sold } : {}), ...(c.vouchers.length ? { vouchers: c.vouchers } : {}), ...(c.coupon && c.items.length && (ask || !this.total?.coupon?.problem) ? { coupon: c.coupon } : {}), ...(c.slip ? { slipId: c.slip.id } : {}), ...(c.pickup && !c.deposit ? { pickup: true, ...(c.slip?.note ? { pickupNote: c.slip.note } : {}) } : {}),
    };
  }
  /** Was auf dem Bon steht: Ware, Auftrag oder Anzahlung, dann neue Gutscheine */
  private get rows(): Row[] {
    const t = this.total, c = this.cart;
    return [
      ...c.items.map((i, n): Row => ({ item: i, quantity: i.quantity, unit: i.product.unit, number: i.product.number, text: label(i), serials: i.serials.join(", "), reduction: reduction(i.discount), price: money(price(i)), gross: t ? money(before(t, n)) : "…" })),
      ...(c.order || c.deposit ? t?.lines ?? [] : []).map((l): Row => ({ quantity: l.quantity ?? "1", unit: l.unit, number: "", text: l.name, serials: "", reduction: "", price: money(divide(l.gross, l.quantity && !isZero(l.quantity) ? l.quantity : "1", 2)), gross: money(l.gross) })),
      ...c.sold.map((v, n): Row => ({ sold: n, quantity: "1", unit: "Stück", number: "", text: "Gutschein", serials: "", reduction: "", price: money(v), gross: money(v) })),
    ];
  }
  /** Ware und neue Gutscheine, vor eingelösten */
  private get sum() { return this.total ? add(this.total.gross, this.total.voucherSales) : "0.00"; }
  idle() { return this.mode === "scan" && !this.line.value; }
  help() { return this.seller ? SELLER_HELP : TILL_HELP; }
  keys() {
    if (this.mode === "paid") return [{ key: "j", label: "Bon drucken" }, { key: "g", label: "Geschenkbon" }, { key: "e", label: "Per E-Mail" }, { key: "enter", label: "Nächster Kunde" }];
    if (this.mode === "tender") return [{ key: "enter", label: "Buchen" }, { key: "↑↓", label: "Vorschlag" }, { key: "f8", label: "Gutschein" }, { key: "f9", label: "Rest mit Karte" }, { key: "esc", label: "Zurück" }];
    const own = [{ key: "f2", label: "PosRabatt" }, { key: "f8", label: "GesRabatt" }, { key: "f3", label: "Raus" }, { key: "f4", label: "Kunde" }, { key: "f5", label: "Frei" }];
    if (this.seller) return [{ key: "f10", label: "Kaufzettel" }, { key: "f9", label: "Bestellen" }, ...own, { key: "f6", label: "Auskunft" }, { key: "f7", label: "Zettel" }, { key: "enter", label: "Ändern", minor: true }, { key: "f12", label: "Mehr" }];
    return [{ key: "f10", label: "Bar" }, { key: "f9", label: "Karte" }, ...own, { key: "f6", label: this.filled() ? "Parken" : "Geparkt" }, { key: "enter", label: "Ändern", minor: true }, { key: "f7", label: "Belege", minor: true }, { key: "f11", label: "Sperren", minor: true }, { key: "f12", label: "Mehr" }];
  }
  draw(s: Screen) {
    const side = s.width < 90 ? 26 : 28, w = s.width - side, grid = s.height - 7, wide = s.width >= 110, c = this.cart, rows = this.rows, scan = this.mode === "scan";
    // Bon
    s.box(0, 1, w, grid, S.frame);
    const cols = [{ t: "Pos", w: 3 }, { t: "Menge", w: s.width < 90 ? 5 : 7 }, ...(wide ? [{ t: "Artikel", w: 8 }] : []), { t: "Bezeichnung", w: 0 }, { t: "Preis", w: s.width < 90 ? 9 : 10 }, { t: "Betrag", w: s.width < 90 ? 9 : 11 }];
    const text = cols.length - 3, right = (i: number) => i < 2 || i > text;
    cols[text]!.w = w - 2 - cols.reduce((n, c) => n + c.w, 0) - (cols.length - 1);
    let x = 1;
    cols.forEach((c, i) => { s.put(x, 2, fit(c.t, c.w, right(i) ? "right" : "left"), S.head); x += c.w + 1; });
    s.rule(0, 3, w, S.frame);
    const room = grid - 4, from = Math.max(0, Math.min(this.at - room + 1, rows.length - room));
    rows.slice(from, from + room).forEach((r, n) => {
      const index = from + n, focus = index === this.at && scan, y = 4 + n, style = focus ? S.select : S.text;
      if (focus) s.fill(1, y, w - 2, 1, S.select);
      const texts = [String(index + 1), amount(r.quantity), ...(wide ? [r.number] : []), tail(`${r.text}${r.serials ? ` SN ${r.serials}` : ""}`, r.reduction, cols[text]!.w), r.price, r.gross];
      let cx = 1;
      texts.forEach((t, c) => { s.put(cx, y, fit(t, cols[c]!.w, right(c) ? "right" : "left"), style); cx += cols[c]!.w + 1; });
    });
    x = 0;
    for (const c of cols.slice(0, -1)) { x += c.w + 1; s.put(x, 1, "╤", S.frame); s.put(x, 2, "│", S.frame); s.put(x, 3, "┼", S.frame); for (let y = 4; y < grid; y++) s.put(x, y, "│", y === 4 + this.at - from && rows.length && scan ? S.select : S.frame); s.put(x, grid, "╧", S.frame); }
    const head = ` ${[c.order ? `AUFTRAG ${c.order.number}` : c.deposit ? `ANZAHLUNG ZU ${c.deposit.number}` : c.slip ? `KAUFZETTEL ${c.slip.number}` : this.seller ? "KAUFZETTEL" : "BARVERKAUF", c.partner?.name].filter(Boolean).join(": ")} `;
    s.put(6, 1, fit(head, Math.min(w - 10, [...head].length)), S.strong);
    // Rechts: oben der Stand der Kasse, unten die Beträge
    const p = w, inner = side - 4, paid = this.mode === "paid" ? this.paid : null, t = this.total;
    const put = (y: number, label: string, value: string, tone: Style = S.text) => { s.put(p + 2, y, label, S.label); s.put(p + 2 + label.length, y, fit(value, inner - label.length, "right"), tone); };
    /** Hervorgehobene Zeile: gefüllter Balken, gesperrte Schrift, solange der Betrag Platz lässt */
    const bar = (y: number, word: string, value: string) => { const wide = `${[...word].join(" ")}  EUR`, label = wide.length + value.length + 1 <= inner ? wide : `${word} EUR`; s.fill(p + 1, y, side - 2, 1, S.bar); s.put(p + 2, y, label, S.bar); s.put(p + 2 + inner - value.length, y, value, S.bar); };
    const rule = (y: number) => { s.put(p, y, `╠${"═".repeat(side - 2)}╣`, S.frame); };
    s.box(p, 1, side, grid, S.frame, this.seller ? "Verkäuferplatz" : `Kasse ${this.register.code}`);
    if (this.seller) { put(2, "Positionen", String(rows.length)); put(3, "Ausgabe", c.pickup ? "im Lager" : "am Platz"); }
    else { put(2, "Kassentag", this.register.shift ? String(this.register.shift.number) : "zu"); put(3, "Positionen", String(rows.length)); put(4, "Geparkt", String(this.parked.length)); if (c.pickup) put(5, "Ausgabe", "im Lager"); }
    if (this.training) s.put(p + 2, 6, fit("** ÜBUNGSBETRIEB **", inner), S.strong);
    const off = t?.discount ?? "0.00", y = grid - 9, redeemed = add("0.00", ...(t?.redeemed ?? []).map((r) => r.amount));
    s.rule(p, y, side, S.frame);
    put(y + 1, "Zwischensumme", money(add(this.sum, off))); put(y + 2, `Rabatt${c.discount && "percent" in c.discount ? reduction(c.discount) : ""}`, money(negate(off)));
    if (t?.coupon) { const k = t.coupon; if (k.problem) s.put(p + 2, y - 1, fit(`Coupon: ${PROBLEM[k.problem] ?? "gilt nicht"}`, inner), S.bad); else put(y - 1, "davon Coupon", money(negate(k.amount)), S.strong); } put(y + 3, this.seller ? "einschließlich MwSt." : "darin MwSt.", this.seller ? "" : money(t?.tax ?? "0"));
    rule(y + 4); bar(y + 5, "SUMME", money(this.sum)); rule(y + 6);
    if (this.seller) { if (c.slip) put(y + 7, "Bisher", money(c.slip.gross)); }
    else if (!isZero(redeemed)) { put(y + 7, "Gutschein", money(negate(redeemed))); bar(y + 8, "ZU ZAHLEN", money(t!.due)); }
    else { put(y + 7, "Gegeben", money(paid?.tendered)); if (paid?.change) bar(y + 8, "RÜCKGELD", money(paid.change)); else put(y + 8, "Rückgeld", ""); }
    // Unten die Eingabezeile
    const row = grid + 3, marked = scan ? rows[this.at] : undefined;
    s.box(0, grid + 1, s.width, 4, S.frame, "ARTIKEL");
    // Die markierte Position ungekürzt, soweit eine Zeile reicht
    if (marked) { const stock = marked.item?.product.available, offer = marked.item && !marked.item.gross && marked.item.product.until ? `Aktion bis ${day(marked.item.product.until).slice(0, 6)}  ` : "", end = `${offer}${stock === null || stock === undefined ? "" : `frei ${amount(stock)}  `}${amount(marked.quantity)} ${marked.unit} à ${marked.price}${marked.reduction}`; s.put(2, row - 1, fit(`${marked.number || (marked.item ? "Frei" : "")}  ${marked.text}`.trim(), s.width - end.length - 6), S.strong); s.put(s.width - 2 - end.length, row - 1, end, S.text); }
    // Zwischen zwei Kunden: der letzte Bon, falls jemand nach dem Rückgeld fragt
    else if (scan && this.last && !rows.length) { const l = this.last; s.put(2, row - 1, fit(`Letzter Bon ${this.register.code}-${l.number}   Summe ${money(l.total)}${l.tendered ? `   Gegeben ${money(l.tendered)}` : ""}${l.change && !isZero(l.change) ? `   Rückgeld ${money(l.change)}` : ""}`, s.width - 4), S.text); }
    { const width = Math.min(40, s.width - 48); this.line.draw(s, 2, row, width, S.field, scan); s.put(4 + width, row, fit(rows.length ? "+ - *5 Menge, 10% Rabatt, 50 F10 gegeben" : "Nummer, 3*Nummer, 12,50 Text, # Gruppe", s.width - width - 6), S.dim); }
    if (this.mode === "tender") this.drawTender(s); else if (paid) this.drawPaid(s, paid);
  }
  /** Zahlfenster: oben die Rechnung, in der Mitte die Eingabe, unten Rückgeld und wie es sich zusammensetzt */
  private drawTender(s: Screen) {
    const t = this.total!, n = t.redeemed.length, d = dialog(s, "BARZAHLUNG", 60, 14 + n), line = (y: number, label: string, value: string, strong = false) => { s.put(d.x, y, label, strong ? S.dialogStrong : S.dialog); s.put(d.x + d.width - 14, y, fit(value, 14, "right"), strong ? S.dialogStrong : S.dialog); };
    let y = d.y + 1;
    line(y++, "Summe EUR", money(this.sum));
    for (const r of t.redeemed) line(y++, `Gutschein … ${r.code.slice(-4)}${isZero(r.left) ? "" : `, Rest ${money(r.left)}`}`, money(negate(r.amount)));
    s.put(d.x, y++, "═".repeat(d.width), S.dialogFrame);
    line(y++, "Z U   Z A H L E N", money(t.due), true);
    s.put(d.x, y++, "═".repeat(d.width), S.dialogFrame);
    y++;
    const given = cents(this.tender.value), gap = given ? minus(given, t.due) : null;
    s.put(d.x, y, "Gegeben EUR", S.dialogStrong); this.tender.draw(s, d.x + d.width - 15, y, 15, S.focus, true); y += 1;
    s.put(d.x, y, fit(`Vorschlag: ${tenderSuggestions(t.due).map((v) => money(v)).join("  ")}`, d.width), S.dialog); y += 2;
    if (!gap || compare(gap, "0") >= 0) { line(y++, "R Ü C K G E L D", money(gap ?? "0"), true); s.put(d.x, y, fit(gap ? coins(gap).join(", ") || "Passend" : "Enter ohne Betrag bucht passend", d.width), S.dialog); } else { line(y++, "N O C H   O F F E N", money(negate(gap)), true); s.put(d.x, y, fit("F9 bucht den Rest als Kartenzahlung", d.width), S.dialog); }
  }
  /** Nach dem Buchen: das Rückgeld groß, darunter jeder Schein und jede Münze */
  private drawPaid(s: Screen, r: Receipt) {
    const back = r.change && !isZero(r.change) ? r.change : null, pieces = back ? coins(back) : [], per = 3, rows = Math.ceil(pieces.length / per), extra = [...(r.coupon ? [`Coupon ${r.coupon.title}: ${money(r.coupon.amount)} EUR Nachlass`] : []), ...(r.coupons ? [r.coupons === 1 ? "Ein Coupon wird mit dem Bon gedruckt" : `${r.coupons} Coupons werden mit dem Bon gedruckt`] : []), ...r.vouchers.filter((v) => v.sold).map((v) => `Gutschein über ${money(v.amount)} EUR wird gedruckt`), ...(r.pickup ? [`Abholschein ${r.pickup.number} wird gedruckt`] : []), ...r.vouchers.filter((v) => !v.sold).map((v) => `Gutschein ${v.hint}: Restguthaben ${money(v.balance)} EUR`)];
    const d = dialog(s, back ? "RÜCKGELD" : "BEZAHLT", 60, 10 + rows + (back ? 1 : 0) + extra.length + (extra.length ? 1 : 0)), line = (y: number, label: string, value: string) => { s.put(d.x, y, label, S.dialog); s.put(d.x + d.width - 14, y, fit(value, 14, "right"), S.dialog); };
    let y = d.y + 1;
    line(y++, r.payments.length ? r.payments.map((p) => word(METHOD, p.method)).join(" und ") : "Mit Gutschein bezahlt", money(add("0.00", ...r.payments.map((p) => p.amount))));
    line(y++, "Gegeben EUR", money(r.tendered));
    s.put(d.x, y++, "═".repeat(d.width), S.dialogFrame);
    const wide = back ? "R Ü C K G E L D   EUR" : "B E Z A H L T", value = [...money(back ?? r.total)].join(" ");
    s.put(d.x, y, wide, S.dialogStrong); s.put(d.x + d.width - value.length, y, value, S.dialogStrong); y++;
    s.put(d.x, y++, "═".repeat(d.width), S.dialogFrame);
    if (back) { for (let i = 0; i < pieces.length; i += per) s.put(d.x, y++, pieces.slice(i, i + per).map((p) => fit(p, Math.floor(d.width / per))).join(""), S.dialog); y++; }
    for (const e of extra) s.put(d.x, y++, fit(e, d.width), S.dialog);
    if (extra.length) y++;
    const ask = `${this.register.code}-${r.number} gebucht. BON DRUCKEN (J/N) ?`;
    s.put(d.x, y, ask, S.dialogStrong); s.cursor = { x: d.x + ask.length + 1, y };
  }
  /** Rechnet beim Server; lehnt er ab, etwa ohne Bestand, gilt wieder der vorige Bon */
  private async calculate(app: App, undo?: () => void): Promise<boolean> {
    if (!this.filled()) { this.total = null; return true; }
    const r = await app.run(async (): Promise<Preview> => {
      if (!this.seller) return app.api.call<Preview>("POST", `${C}/preview`, { ...this.body(true), registerId: this.register.id });
      const q = await app.api.call<{ lines: Preview["lines"]; gross: string; discount: string }>("POST", `${C}/quote`, this.goods());
      return { ...q, net: "0.00", tax: "0.00", needsCustomer: false, voucherSales: "0.00", redeemed: [], due: q.gross };
    });
    if (r) { this.total = r; return true; }
    undo?.(); this.at = Math.max(0, Math.min(this.at, this.rows.length - 1)); if (!this.filled()) this.total = null;
    return false;
  }
  /** Ware eines Auftrags und Anzahlungen stehen allein auf dem Bon */
  private alone(app: App) { const c = this.cart; if (!c.order && !c.deposit) return false; app.say(`${c.order ? "Die Ware des Auftrags" : "Die Anzahlung"} wird allein kassiert. Erst abschließen oder mit Esc abbrechen.`, "bad"); return true; }
  free(app: App) { if (this.mode === "scan" && !this.filled()) return true; app.say("Erst den laufenden Bon abschließen oder parken.", "bad"); return false; }
  private async add(app: App, input: string) {
    if (input.trim().startsWith("?")) { this.line.set(""); return articleInfo(app, input.trim().slice(1).trim()); }
    // Zettel, Schein, Auftrag, Beleg und Gutschein haben eigene Nummern; erst danach gilt die Eingabe als Artikel
    if (/^(\d{7}|9[78]\d{2}[\d\s-]{12,16}|[A-Za-z0-9]{1,12}-\d{1,9})$/.test(input.trim())) { const r = await this.scanned(app, input.trim()); if (r !== null) return; }
    if (input.trim() === "#") { this.line.set(""); return this.group(app); }
    if (this.alone(app)) return;
    const marked = this.rows[this.at]?.item, many = /^[*x]\s*(\d{1,5}(?:[.,]\d{1,3})?)$/i.exec(input.trim()), less = /^-?(\d{1,3}(?:[.,]\d{1,2})?)\s*%$/.exec(input.trim());
    if (many) { this.line.set(""); return this.amount(app, marked, many[1]!.replace(",", ".")); }
    if (less) {
      if (!marked) return app.say("Es ist noch kein Artikel erfasst.", "bad");
      const before = marked.discount, next = discountEntry(`${less[1]!}%`);
      if (next === undefined) return app.say("Höchstens 100 Prozent.", "bad");
      this.line.set(""); marked.discount = next; await this.calculate(app, () => { marked.discount = before; }); return;
    }
    const loose = freeEntry(input);
    if (loose) {
      const tax = await app.choose(`Freie Position: ${amount(loose.quantity)} x ${money(loose.gross)} EUR ${loose.name}`, TAX.map((x) => ({ label: x.name, value: x.id })));
      return tax ? this.push(app, free(loose.name, loose.gross, tax, loose.quantity)) : undefined;
    }
    const { quantity, text } = entry(input);
    if (!text) return;
    const found = await app.run(() => app.api.get<{ value: Product[] }>(`${C}/products?q=${encodeURIComponent(text)}`));
    if (!found) return;
    if (!found.value.length) {
      // Gemeinsame Coupon-Codes wie SOMMER10 sehen aus wie ein Suchwort
      if (/^[A-Za-z][A-Za-z0-9]{3,15}$/.test(text)) { const r = await this.scanned(app, text); if (r !== null) return; }
      return app.say(`Kein Artikel zu „${text}“.`, "bad");
    }
    const exact = found.value.find((p) => p.plu === text) ?? found.value.find((p) => p.number === text), product = exact ?? (found.value.length === 1 ? found.value[0] : await app.choose(`Artikel: ${text}`, found.value.map((p) => ({ label: `${p.number}  ${p.name}`, hint: `${p.available === null ? "" : `frei ${amount(p.available)}`}  ${money(p.gross).padStart(9)}`, value: p }))));
    if (product) await this.take(app, product, quantity);
  }
  /** Menge der markierten Position; Exemplare mit Seriennummer zählen einzeln */
  private async amount(app: App, item: Item | undefined, quantity: string) {
    if (!item) return app.say("Keine Position markiert.", "bad");
    if (item.serials.length) return app.say("Jedes Exemplar mit Seriennummer ist eine eigene Position.", "bad");
    if (compare(quantity, "0") <= 0) return app.say("F3 nimmt die Position heraus.");
    const before = item.quantity; item.quantity = quantity;
    await this.calculate(app, () => { item.quantity = before; });
  }
  private async group(app: App) { if (this.alone(app)) return; const p = await byGroup(app); if (p) await this.take(app, p as Product, "1"); }
  private async take(app: App, product: Product, quantity: string) {
    let serials: string[] = [];
    if (product.serial && !this.seller) { const got = await this.pick(app, product.id, product.name, 1); if (!got) return; serials = got; }
    const before = this.cart.items.map((i) => ({ ...i })), first = !this.filled(), same = serials.length ? undefined : this.cart.items.find((i) => i.product.id === product.id && !i.discount && !i.name && !i.gross);
    if (same) { same.quantity = add(same.quantity, quantity); this.at = this.cart.items.indexOf(same); } else { this.cart.items.push({ product, quantity: serials.length ? "1" : quantity, serials, discount: null }); this.at = this.cart.items.length - 1; }
    await this.taken(app, first, () => { this.cart.items = before; });
  }
  /** Was der Code bedeutet; `null`: nichts Besonderes, also ein Artikel */
  private async scanned(app: App, code: string): Promise<true | null> {
    const hit = await lookup(app, code);
    if (hit === undefined) return true;
    if (!hit || hit.type === "product") return null;
    this.line.set("");
    if (hit.type === "pickup") await pickupCard(app, hit.id);
    else if (hit.type === "order") await orderCard(app, hit.id, this.seller ? undefined : this);
    else if (hit.type === "receipt") { const r = await registerOf(app, hit.id); if (r) await receipt(app, r, hit.id); }
    else if (hit.type === "coupon") { if (this.seller || !this.filled()) await couponInfo(app, code); else await this.redeem(app, code); }
    else if (hit.type === "voucher") { if (this.seller || !this.filled()) await voucherCard(app, hit.id); else await this.redeem(app, code); }
    else if (this.seller) await slipCard(app, hit.id, undefined, (a, s) => this.revise(a, s));
    else { const s = await app.run(() => app.api.get<Slip>(`${C}/slips/${hit.id}`)); if (s?.status === "open") { if (this.free(app)) await this.slip(app, s); } else if (s) { await app.message(`Kaufzettel ${s.number}`, s.status === "paid" ? `Schon abgegolten${s.receipt ? ` mit Beleg ${s.receipt}` : ""}. Er lässt sich nicht noch einmal kassieren.` : "Verworfen. Er lässt sich nicht mehr kassieren."); } }
    return true;
  }
  /** Seriennummern am Lager wählen; `undefined` heißt abgebrochen */
  private async pick(app: App, productId: string, name: string, count: number): Promise<string[] | undefined> {
    const list = await app.run(() => app.api.get<{ value: { number: string; location: string }[] }>(`${C}/products/${productId}/serials`)), used = this.cart.items.flatMap((i) => (i.product.id === productId ? i.serials : [])), got: string[] = [];
    if (!list) return undefined;
    while (got.length < count) {
      const open = list.value.filter((x) => !used.includes(x.number) && !got.includes(x.number));
      if (!open.length) { app.say(`Von ${name} ist kein weiteres Exemplar am Lager.`, "bad"); return undefined; }
      const number = open.length === 1 && count === 1 ? open[0]!.number : await app.choose(`Seriennummer${count > 1 ? ` ${got.length + 1} von ${count}` : ""}: ${name}`.slice(0, 60), open.map((x) => ({ label: x.number, hint: x.location, value: x.number })));
      if (!number) return undefined;
      got.push(number);
    }
    return got;
  }
  private async push(app: App, item: Item) { const before = [...this.cart.items], first = !this.filled(); this.cart.items.push(item); this.at = this.cart.items.length - 1; await this.taken(app, first, () => { this.cart.items = before; }); }
  /** Text, Menge und Preis; Steuersatz und Einheit nur bei freien Positionen */
  private async edit(app: App, item?: Item) {
    if (!item && this.alone(app)) return;
    const loose = !item?.product.id, r = await app.form(item ? "Position ändern" : "Freie Position", [
      { key: "name", label: "Text auf dem Bon", required: true, max: 200, value: item ? label(item) : "" },
      ...(item?.serials.length ? [] : [{ key: "quantity", label: "Menge", kind: "number" as const, required: true, value: typed(item?.quantity ?? "1") }]),
      { key: "gross", label: "Einzelpreis mit MwSt.", kind: "number", required: true, value: item ? money(price(item)).replaceAll(".", "") : "" },
      ...(loose ? [{ key: "taxClass", label: "Steuersatz", kind: "select" as const, required: true, options: TAX, value: item?.taxClass ?? "standard" }, { key: "unit", label: "Einheit", required: true, max: 20, value: item?.product.unit ?? "Stück" }] : []),
    ], async (v) => { const gross = cents(str(v.gross).replace(".", ",")); if (!gross || compare(gross, "0") <= 0) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "gross", code: "PRICE", message: "Bitte einen Preis über 0 mit höchstens zwei Nachkommastellen eingeben." }]); return { ...v, gross }; }, "Übernehmen");
    if (!r) return;
    const v = r as Record<string, unknown> & { gross: string }, name = str(v.name), quantity = str(v.quantity) || "1";
    if (!item) return this.push(app, free(name, v.gross, str(v.taxClass), quantity, str(v.unit)));
    const before = this.cart.items.map((i) => ({ ...i }));
    if (loose) Object.assign(item, free(name, v.gross, str(v.taxClass), quantity, str(v.unit), item.discount));
    else { item.quantity = item.serials.length ? item.quantity : quantity; if (name === item.product.name) delete item.name; else item.name = name; if (compare(v.gross, item.product.gross) === 0) delete item.gross; else item.gross = v.gross; }
    await this.calculate(app, () => { this.cart.items = before; });
  }
  /** Rabatt auf eine Position oder den ganzen Bon; der Server prüft die Grenzen */
  private async reduce(app: App, item?: Item) {
    if (this.alone(app)) return;
    if (!this.cart.items.length) return app.say("Es ist noch kein Artikel erfasst.", "bad");
    const target = item ?? this.cart, r = await app.open(new DiscountView(item ? `Rabatt: ${label(item)}` : "Rabatt auf den ganzen Bon", target.discount));
    if (!r) return;
    const before = target.discount; target.discount = r.discount;
    await this.calculate(app, () => { target.discount = before; });
  }
  /** Was der Kunde sehen darf: nie seinen Namen */
  get customerView(): Shown {
    if (!this.filled()) return { state: "idle" };
    const paid = this.mode === "paid" ? this.paid : null, given = this.mode === "tender" ? cents(this.tender.value) : null, due = this.total?.due ?? "0.00", rest = given && compare(given, due) >= 0 ? minus(given, due) : null, off = this.total?.discount ?? "0.00", redeemed = add("0.00", ...(this.total?.redeemed ?? []).map((r) => r.amount));
    return { state: paid ? "paid" : "sale", lines: this.rows.map((r) => ({ quantity: `${amount(r.quantity)} ${r.unit}`, text: `${r.text}${r.reduction}`, gross: this.total ? r.gross : "" })), discount: isZero(off) ? "" : money(negate(off)), gross: money(this.sum), ...(isZero(redeemed) ? {} : { voucher: money(negate(redeemed)), due: money(due) }), ...(this.mode === "scan" ? {} : { paying: true }), given: money(paid ? paid.tendered : given), change: money(paid ? paid.change : rest) };
  }
  /** Nach jeder Aufnahme rechnen. Mit der ersten Position beginnt der Vorgang (§ 2 KassenSichV). */
  private async taken(app: App, first: boolean, undo: () => void): Promise<boolean> {
    this.line.set("");
    if (first && !this.seller) { this.cart.shiftId = this.register.shift!.id; await app.run(() => app.api.call("POST", `${C}/registers/${this.register.id}/receipts/${this.cart.receiptId}/start`)); }
    const ok = await this.calculate(app, undo);
    if (first && !this.filled()) await this.abort(app, true);
    return ok;
  }

  // ── Vorgänge aus dem Laden ──
  /** Kaufzettel in den leeren Bon übernehmen */
  async slip(app: App, s: Slip): Promise<void> {
    const c = this.cart, pct = (x: { discountPercent: string | null; discountGross: string | null }): Discount => (x.discountPercent ? { percent: x.discountPercent } : x.discountGross ? { gross: x.discountGross } : null), items: Item[] = [];
    for (const i of s.items) {
      const item = await this.fromSlip(app, i, items);
      if (!item) return;
      items.push({ ...item, discount: pct(i) });
    }
    c.items = items; c.discount = pct(s); c.slip = { id: s.id, number: s.number, version: s.version, gross: s.gross, note: s.note }; c.pickup = s.pickup; this.at = 0;
    c.partner = s.partnerId ? { id: s.partnerId, number: s.customerNumber ?? "", name: s.customerName, street: "", city: "" } : null;
    if (!(await this.taken(app, true, () => { Object.assign(this.cart, { ...this.empty(), receiptId: this.cart.receiptId }); }))) return;
    const now = this.total!.gross;
    if (compare(now, s.gross) !== 0) app.say(`Achtung: Auf dem Zettel stehen ${money(s.gross)} EUR, heute sind es ${money(now)} EUR.`, "bad"); else if (!this.seller) app.say(`Kaufzettel ${s.number} von ${s.seller} übernommen.`, "good");
  }
  private async fromSlip(app: App, i: SlipItem, before: Item[]): Promise<Item | undefined> {
    if (!i.productId) return free(i.name, i.unitGross, i.taxClass ?? "standard", i.quantity, i.unit);
    let serials = i.serials;
    if (!this.seller && i.serial && !serials.length) { this.cart.items = before; const got = await this.pick(app, i.productId, i.name, Number(i.quantity)); this.cart.items = []; if (!got) return undefined; serials = got; }
    return { product: { id: i.productId, number: i.number, name: i.name, unit: i.unit, serial: i.serial, available: i.available, gross: i.unitGross }, quantity: i.quantity, serials, discount: null, ...(i.ownName ? { name: i.name } : {}), ...(i.ownPrice ? { gross: i.unitGross } : {}) };
  }
  /** Zettel am Verkäuferplatz zum Ändern holen */
  private async revise(app: App, s: Slip) { if (this.free(app)) { while (app.top !== this && app.stack.includes(this)) app.close(app.top!); await this.slip(app, s); } }
  /** Kaufzettel schreiben und drucken */
  private async write(app: App) {
    const c = this.cart;
    if (!c.items.length) return app.say("Es ist noch kein Artikel erfasst.", "bad");
    const r = await app.form(c.slip ? `Kaufzettel ${c.slip.number} speichern` : "Kaufzettel", [...(c.partner ? [] : [{ key: "customerName", label: "Name des Kunden", max: 200, help: "Freiwillig; hilft beim Wiederfinden" }]), { key: "pickup", label: "Ausgabe im Lager", kind: "check", value: c.pickup, help: "Der Kunde bekommt an der Kasse einen Abholschein" }, { key: "note", label: "Bemerkung", max: 500, value: c.slip?.note ?? "" }],
      (v) => app.api.call<Slip>(c.slip ? "PUT" : "POST", `${C}/slips${c.slip ? `/${c.slip.id}` : ""}`, { ...this.goods(), customerName: str(v.customerName), pickup: v.pickup === true, note: str(v.note) }, c.slip ? ifMatch(c.slip.version) : undefined), "Drucken");
    if (!r) return;
    this.next(); await printSlip(app, r.id);
    if (app.status.tone !== "bad") app.say(`Kaufzettel ${r.number} über ${money(r.gross)} EUR. Bezahlt wird an der Kasse.`, "good");
  }
  /** Ware für den Kunden bestellen: Auftrag, Reservierung und Bestellvorschlag in einem Schritt */
  private async order(app: App) {
    const c = this.cart;
    if (this.alone(app)) return;
    if (!c.items.length) return app.say("Erst die gewünschte Ware erfassen.", "bad");
    const known = c.partner, person = (v: Record<string, unknown>) => v.kind !== "company";
    const r = await app.form("Ware für den Kunden bestellen", [
      ...(known ? [] : [{ key: "kind", label: "Neuer Kunde", kind: "select" as const, required: true, options: [{ id: "person", name: "Privatperson" }, { id: "company", name: "Firma" }], help: "Ist der Kunde schon angelegt: Esc, dann F4" }, { key: "name", label: "Firma", required: true, max: 200, when: (v: Record<string, unknown>) => !person(v) }, { key: "firstName", label: "Vorname", max: 100, when: person }, { key: "lastName", label: "Nachname", required: true, max: 100, when: person }, { key: "phone", label: "Telefon", max: 50, help: "Telefon oder E-Mail ist nötig, damit wir melden können, dass die Ware da ist" }, { key: "email", label: "E-Mail", max: 254 }, { key: "street", label: "Straße", max: 200 }, { key: "postalCode", label: "PLZ", max: 20 }, { key: "city", label: "Ort", max: 100 }]),
      { key: "deliveryDate", label: "Zugesagt zum", kind: "date", help: "Leer lassen, wenn der Termin offen ist" }, { key: "note", label: "Bemerkung", max: 500 },
    ], (v) => {
      const send = (separate: boolean) => app.api.call<Order>("POST", `${C}/orders`, { ...this.goods(), ...(known ? {} : { customer: { kind: v.kind, ...Object.fromEntries(["name", "firstName", "lastName", "phone", "email", "street", "postalCode", "city"].filter((k) => str(v[k])).map((k) => [k, str(v[k])])), ...(separate ? { separate: true } : {}) } }), deliveryDate: v.deliveryDate ?? null, note: str(v.note) });
      return send(false).catch(async (e: unknown) => { if (e instanceof ServerError && /SIMILAR|DUPLICATE/.test(`${e.code} ${e.issues.map((i) => i.code).join(" ")}`) && (await app.confirm(`${e.message} Trotzdem als neuen Kunden anlegen?`, "Neu anlegen"))) return send(true); throw e; });
    }, "Bestellen");
    if (!r) return;
    if (!this.seller) await this.abort(app, true);
    this.next(); await printOrder(app, r.id);
    if (!this.seller && (await app.confirm(`Auftrag ${r.number} über ${money(r.gross)} EUR angelegt. Jetzt eine Anzahlung kassieren?`, "Anzahlung"))) return this.deposit(app, r);
    app.say(`Auftrag ${r.number} für ${r.partnerName} angelegt.`, "good");
  }
  async deposit(app: App, o: Order): Promise<void> {
    const taken = add("0.00", ...o.advances.map((a) => a.gross)), most = minus(o.gross, taken);
    const v = await app.form(`Anzahlung zum Auftrag ${o.number}`, [{ key: "gross", label: "Betrag mit MwSt.", kind: "number", required: true, help: `Höchstens ${money(most)} EUR` }], async (x) => { const gross = cents(str(x.gross).replace(".", ",")); if (!gross || compare(gross, "0") <= 0 || compare(gross, most) > 0) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "gross", code: "PRICE", message: `Bitte einen Betrag bis ${money(most)} EUR eingeben.` }]); return gross; }, "Weiter");
    if (!v) return;
    this.cart.deposit = { id: o.id, number: o.number, gross: v }; this.at = 0;
    await this.taken(app, true, () => { this.cart.deposit = null; });
  }
  /** Was vom Auftrag da ist, wird ausgegeben und abgerechnet */
  async collect(app: App, o: Order): Promise<void> {
    const ready = o.items.filter((i) => compare(i.ready, "0") > 0), items: { salesItemId: string; quantity: string; serials?: string[] }[] = [];
    for (const i of ready) {
      if (!i.serial) { items.push({ salesItemId: i.id, quantity: i.ready }); continue; }
      const serials = await this.pick(app, i.productId!, i.name, Number(i.ready));
      if (!serials) return;
      items.push({ salesItemId: i.id, quantity: i.ready, serials });
    }
    this.cart.order = { id: o.id, number: o.number, ...(ready.some((i) => i.serial) ? { items } : {}) }; this.at = 0;
    await this.taken(app, true, () => { this.cart.order = null; });
  }
  private async sellVoucher(app: App) {
    const v = await app.form("Gutschein verkaufen", [{ key: "amount", label: "Betrag", kind: "number", required: true, help: "Gilt für jede Ware; die Umsatzsteuer fällt erst beim Einlösen an" }], async (x) => { const a = cents(str(x.amount).replace(".", ",")); if (!a || compare(a, "0") <= 0) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "amount", code: "PRICE", message: "Bitte einen Betrag über 0 eingeben." }]); return a; }, "Auf den Bon");
    if (!v) return;
    const first = !this.filled(), before = [...this.cart.sold];
    this.cart.sold.push(v); await this.taken(app, first, () => { this.cart.sold = before; }); this.at = this.rows.length - 1;
  }
  private async redeem(app: App, code: string) {
    // Ein Coupon senkt den Preis der Ware, ein Gutschein bezahlt ihn
    const shared = isCoupon(code) || (/^[A-Za-z]/.test(code.trim()) && (await lookup(app, code.trim()))?.type === "coupon");
    if (shared) {
      const last = this.cart.coupon;
      if (!this.cart.items.length) return app.say("Coupons gelten nur für Ware aus dem Laden.", "bad");
      this.cart.coupon = code.replace(/[\s-]/g, "");
      if (!(await this.calculate(app, () => { this.cart.coupon = last; }))) return;
      const k = this.total!.coupon;
      if (k) app.say(k.problem ? `Coupon ${k.title}: ${PROBLEM[k.problem] ?? "gilt nicht"}. Er zählt, sobald es passt.` : `Coupon ${k.title}: ${money(k.amount)} EUR Nachlass.`, k.problem ? "bad" : "good");
      return;
    }
    const before = [...this.cart.vouchers];
    this.cart.vouchers.push(code.replace(/[\s-]/g, ""));
    if (await this.calculate(app, () => { this.cart.vouchers = before; })) { const r = this.total!.redeemed.at(-1); if (r) app.say(`Gutschein: ${money(r.amount)} EUR angerechnet${isZero(r.left) ? ", damit eingelöst" : `, Restguthaben ${money(r.left)} EUR`}.`, "good"); }
  }
  private async askVoucher(app: App) {
    const r = await app.form("Gutschein oder Coupon einlösen", [{ key: "code", label: "Code", required: true, max: 40, help: "Strichcode scannen oder den Code darunter eingeben" }], async (v) => str(v.code), "Anrechnen");
    if (r) await this.redeem(app, r);
  }

  private async pay(app: App, method: "cash" | "card", card = "") {
    const due = this.total?.due;
    if (due === undefined) return;
    const nothing = isZero(due), given = method === "cash" && !nothing ? cents(this.tender.value || due) : null;
    if (method === "cash" && !nothing && !given) return app.say("Bitte einen Betrag eingeben, etwa 50 oder 49,90.", "bad");
    if (given && !card && compare(given, due) < 0) return app.say("Der gegebene Betrag reicht nicht. F9 bucht den Rest als Kartenzahlung.", "bad");
    const r = await app.run(() => app.api.call<Receipt>("PUT", `${C}/registers/${this.register.id}/receipts/${this.cart.receiptId}/sale`, { ...this.body(), payment: method, ...(given ? { tendered: given } : {}), ...(card ? { card } : {}) }));
    // Ohne Antwort bleibt dieselbe Belegkennung: ein zweiter Versuch bucht nichts doppelt
    if (!r) return;
    this.paid = r; this.last = r; this.mode = "paid"; this.tender.set("");
  }
  private next() { this.cart = this.empty(); this.total = null; this.paid = null; this.mode = "scan"; this.at = 0; this.line.set(""); }
  /** Gutschein und Abholschein gehen immer mit, auch ohne Bon: Ohne sie kann der Kunde nichts anfangen */
  private async finish(app: App, r: Receipt) {
    this.next();
    for (const v of r.vouchers) if (v.sold) await printVoucher(app, v.id);
    if (r.pickup) await printPickup(app, r.pickup.id);
  }

  async key(k: Key, app: App) {
    if (this.mode === "paid") {
      const r = this.paid!;
      if (k.name === "j" || k.name === "y") { await printReceipt(app, r.id, false, r.payments.some((p) => p.method === "cash")); if (app.status.tone !== "bad") await this.finish(app, r); return; }
      if (k.name === "g") return printReceipt(app, r.id, false, false, undefined, true);
      if (k.name === "e") return mailReceipt(app, r);
      if (["enter", "n", "esc"].includes(k.name)) await this.finish(app, r);
      return;
    }
    if (this.mode === "tender") {
      const due = this.total!.due;
      if (k.name === "esc") { this.mode = "scan"; this.tender.set(""); return; }
      if (k.name === "enter" || k.name === "f10") return this.pay(app, "cash");
      if (k.name === "f8") return this.askVoucher(app);
      if (k.name === "down" || k.name === "up") { const all = tenderSuggestions(due), i = all.indexOf(cents(this.tender.value) ?? ""), to = i < 0 ? (k.name === "down" ? 0 : all.length - 1) : (i + (k.name === "down" ? 1 : all.length - 1)) % all.length; if (all.length) { this.tender.set(all[to]!.replace(".", ",")); this.tender.fresh = true; } return; }
      if (k.name === "f9") {
        const given = cents(this.tender.value);
        if (!given || compare(given, "0") <= 0) return this.card(app);
        if (compare(given, due) >= 0) return app.say("Der Betrag deckt die Summe schon; Enter bucht bar.", "bad");
        if (await app.confirm(`${money(given)} bar und ${money(minus(due, given))} mit Karte buchen? Die Kartenzahlung muss am Kartengerät bestätigt sein.`, "Buchen")) return this.pay(app, "cash", minus(due, given));
        return;
      }
      this.tender.key(k, /^[\d.,]$/);
      return;
    }
    const row = this.rows[this.at], item = row?.item;
    // Plus und Minus ändern die Menge, solange in der Eingabezeile nichts steht
    if (item && !this.line.value && (k.text === "+" || k.text === "-")) return this.amount(app, item, add(item.quantity, k.text === "+" ? "1" : "-1"));
    switch (k.name) {
      case "enter": return this.line.value.trim() ? this.add(app, this.line.value) : item ? this.edit(app, item) : undefined;
      case "f5": return this.edit(app);
      case "f10":
        if (this.seller) return this.write(app);
        if (!this.total) return app.say("Es ist noch kein Artikel erfasst.", "bad");
        if (this.total.needsCustomer && !this.cart.partner) return app.say("Für diesen Betrag muss ein Kunde gewählt sein (F4).", "bad");
        { // Erst der Betrag, dann F10: 50 steht schon als gegeben da
          const typed_ = this.line.value.trim(), given = typed_ ? cents(typed_) : null;
          if (typed_ && !given) return app.say("Die Eingabezeile ist noch gefüllt. Enter nimmt den Artikel auf, Esc leert sie.", "bad");
          this.line.set(""); this.mode = "tender"; this.tender.set(given ? money(given).replaceAll(".", "") : ""); return;
        }
      case "f9": return this.seller ? this.order(app) : this.total ? this.card(app) : app.say("Es ist noch kein Artikel erfasst.", "bad");
      case "down": this.at = Math.max(0, Math.min(this.rows.length - 1, this.at + 1)); return;
      case "up": this.at = Math.max(0, this.at - 1); return;
      case "f2": return this.reduce(app, item);
      case "f3": case "delete":
        if (k.name === "delete" && this.line.value) break;
        if (!row || (row.item === undefined && row.sold === undefined)) { if (row) this.alone(app); return; }
        if (row.sold !== undefined) this.cart.sold.splice(row.sold, 1); else this.cart.items.splice(this.at, 1);
        this.at = Math.max(0, this.at - 1);
        // Der Gutschein zählt nur, solange es Ware zu bezahlen gibt
        if (!this.cart.items.length) { this.cart.vouchers = []; this.cart.coupon = ""; }
        if (!this.filled()) { if (!this.seller) await this.abort(app); this.cart = { ...this.empty(), receiptId: this.cart.receiptId, partner: this.cart.partner, slip: this.seller ? this.cart.slip : null }; }
        await this.calculate(app); return;
      case "f4": return this.customer(app);
      case "f6": return this.seller ? articleInfo(app) : this.park(app);
      case "f7": return this.seller ? slips(app, "", undefined, (a, s) => (s ? this.revise(a, s) : Promise.resolve(this.free(a) && a.close(a.top!)))) : void (await receipts(app, this.register));
      case "f8": return this.reduce(app);
      case "f12": return this.seller ? this.moreSeller(app) : this.more(app);
      case "esc":
        if (this.line.value) return this.line.set("");
        if (this.filled()) {
          if (this.seller) { if (await app.confirm(this.cart.slip ? "Die Änderung verwerfen? Der Kaufzettel bleibt, wie er war." : "Die Eingabe verwerfen?", "Verwerfen", true)) this.next(); return; }
          if (await app.confirm("Den Bon abbrechen? Der Abbruch bleibt als Beleg ohne Umsatz erhalten.", "Abbrechen", true)) { await this.abort(app); this.next(); } return;
        }
        if (this.parked.length) { app.say(`${this.parked.length} geparkte Bons sind noch offen (F6).`, "bad"); return; }
        return app.close(this);
    }
    this.line.key(k);
  }
  private async abort(app: App, quiet = false) { const status = app.status; await app.run(() => app.api.call("POST", `${C}/registers/${this.register.id}/receipts/${this.cart.receiptId}/abort`)); if (quiet) app.say(status.text, status.tone); this.cart.receiptId = crypto.randomUUID(); }
  private async card(app: App) { if (this.total?.needsCustomer && !this.cart.partner) return app.say("Für diesen Betrag muss ein Kunde gewählt sein (F4).", "bad"); if (isZero(this.total!.due)) return this.pay(app, "card"); if (await app.confirm(`${money(this.total!.due)} EUR am Kartengerät bezahlt?`, "Buchen")) await this.pay(app, "card"); }
  private async customer(app: App) {
    if (this.alone(app)) return;
    const r = await app.form("Kunde", [{ key: "q", label: "Name oder Nummer", help: "Leer lassen: Verkauf ohne Kunde" }], async (v) => (v.q ? (await app.api.get<{ value: Customer[] }>(`${C}/customers?q=${encodeURIComponent(str(v.q))}`)).value : []), "Suchen");
    if (!r) return;
    if (!r.length) { this.cart.partner = null; app.say("Verkauf ohne Kunde."); await this.calculate(app); return; }
    const c = r.length === 1 ? r[0] : await app.choose("Kunde", r.map((x) => ({ label: `${x.number}  ${x.name}`, hint: [x.street, x.city].filter(Boolean).join(", "), value: x })));
    if (c) { this.cart.partner = c; await this.calculate(app); }
  }
  private async park(app: App) {
    if (this.filled()) { this.parked.push(this.cart); this.next(); app.say("Bon geparkt. F6 holt ihn zurück."); return; }
    if (!this.parked.length) return app.say("Kein Bon geparkt.");
    const c = await app.choose("Geparkte Bons", this.parked.map((p, i) => ({ label: `${i + 1}. ${p.partner?.name ?? (p.order ? `Auftrag ${p.order.number}` : p.deposit ? `Anzahlung ${p.deposit.number}` : p.items[0] ? label(p.items[0]) : "Gutschein")}`, hint: `${p.items.length + p.sold.length || 1} Positionen`, value: p })));
    if (!c) return;
    this.parked = this.parked.filter((p) => p !== c); this.cart = c; this.at = 0;
    // An einem neuen Kassentag braucht der Bon eine neue Kennung
    if (c.shiftId !== this.register.shift!.id) { c.receiptId = crypto.randomUUID(); c.shiftId = this.register.shift!.id; await app.run(() => app.api.call("POST", `${C}/registers/${this.register.id}/receipts/${c.receiptId}/start`)); }
    await this.calculate(app);
  }
  /** Was Kasse und Verkäuferplatz gleich anbieten */
  private async common(app: App, what?: string): Promise<boolean> {
    if (what === "info") await articleInfo(app); else if (what === "group") await this.group(app); else if (what === "prices") await shopPrices(app); else if (what === "purchases") await purchases(app, openReceipt);
    else if (what === "intake") await intake(app); else if (what === "repairs") await repairList(app, "", "Status eq 'ready'"); else if (what === "partner") await newPartner(app); else return false;
    return true;
  }
  private async moreSeller(app: App) {
    const what = await app.choose("Verkäuferplatz", [{ label: "Artikelauskunft", hint: "F6", value: "info" }, { label: "Kaufzettel", hint: "F7", value: "slips" }, { label: "Kundenbestellungen", value: "orders" }, { label: "Warenausgabe", value: "pickups" }, { label: "Gutscheine", value: "vouchers" }, { label: "Artikel nach Warengruppe", hint: "#", value: "group" }, { label: "Ladenpreise und Aktionen", value: "prices" }, { label: "Kaufnachweis und Garantie suchen", value: "purchases" }, ...repairs(app).map(({ key: _key, ...x }) => x), { label: "Bondrucker", hint: bonTarget() || "nicht eingerichtet", value: "printer" }]);
    if (await this.common(app, what)) return;
    if (what === "slips") return slips(app, "", undefined, (a, s) => (s ? this.revise(a, s) : Promise.resolve(this.free(a) && a.close(a.top!))));
    if (what === "orders") return shopOrders(app);
    if (what === "pickups") return pickups(app);
    if (what === "vouchers") return vouchers(app);
    if (what === "printer") return setupBonPrinter(app);
  }
  private async more(app: App) {
    const c = this.cart, what = await app.choose("Kasse", [
      { label: "Gutschein verkaufen", key: "g", value: "sell" }, { label: "Gutschein oder Coupon einlösen", key: "e", value: "redeem", ...(c.items.length || c.order || c.deposit ? {} : { disabled: "Erst die Ware erfassen." }) }, { label: "Gutscheine, Guthaben prüfen", key: "h", value: "vouchers" }, ...(c.coupon ? [{ label: "Coupon wieder entfernen", key: "j", value: "uncoupon" }] : []),
      { label: "Kaufzettel kassieren", key: "k", value: "slips" }, { label: "Kundenbestellung: Anzahlung, Abholung", key: "a", value: "orders" }, { label: "Ware für den Kunden bestellen", key: "b", value: "order", ...(c.items.length ? {} : { disabled: "Erst die gewünschte Ware erfassen." }) },
      { label: c.pickup ? "Ware gleich mitgeben" : "Ausgabe im Lager mit Abholschein", key: "l", value: "later", ...(c.items.length || c.order ? {} : { disabled: "Erst die Ware erfassen." }) }, { label: "Warenausgabe", key: "w", value: "pickups" }, { label: "Artikelauskunft", hint: "?", key: "i", value: "info" }, { label: "Artikel nach Warengruppe", hint: "#", key: "q", value: "group" },
      { label: "Ladenpreise und Aktionen", key: "p", value: "prices" }, { label: "Kaufnachweis und Garantie suchen", key: "v", value: "purchases" }, ...repairs(app),
      { label: "Letzter Bon noch einmal", key: "n", value: "again", ...(this.last ? {} : { disabled: "In dieser Sitzung wurde noch kein Bon gebucht." }) }, { label: "Offene Rechnung kassieren", key: "r", value: "invoice" }, { label: "Belege, Rückgabe, Storno", hint: "F7", key: "s", value: "receipts" },
      { label: "Geld einlegen oder entnehmen", key: "m", value: "move" }, { label: "Zwischenstand", key: "z", value: "state" }, { label: "Kasse zählen und abschließen", key: "x", value: "close" }, { label: "Schublade öffnen", key: "o", value: "drawer" }, { label: "Bondrucker", hint: bonTarget() || "nicht eingerichtet", key: "d", value: "printer" }, { label: "Kundenanzeige", key: "c", value: "display" },
    ]);
    if (what === "sell") return this.sellVoucher(app);
    if (what === "redeem") return this.askVoucher(app);
    if (what === "uncoupon") { c.coupon = ""; await this.calculate(app); return; }
    if (what === "vouchers") return vouchers(app);
    if (what === "slips") return slips(app, "", this);
    if (what === "orders") return shopOrders(app, "", this);
    if (what === "order") return this.order(app);
    if (what === "later") { c.pickup = !c.pickup; return app.say(c.pickup ? "Der Kunde bekommt einen Abholschein für das Lager." : "Die Ware geht gleich mit."); }
    if (what === "pickups") return pickups(app);
    if (await this.common(app, what)) return;
    if (what === "again") return printReceipt(app, this.last!.id, true);
    if (what === "display") return chooseDisplay(app);
    if (what === "invoice") return payInvoice(app, this.register);
    if (what === "receipts") return void (await receipts(app, this.register));
    if (what === "move") {
      const r = await app.form("Einlage oder Entnahme", [{ key: "type", label: "Art", kind: "select", required: true, options: Object.entries(CASH_MOVEMENTS).map(([id, m]) => ({ id, name: m.name })) }, { key: "amount", label: "Betrag", kind: "number", required: true }, { key: "note", label: "Bemerkung", max: 500 }], (v) => app.api.call<Receipt>("PUT", `${C}/registers/${this.register.id}/receipts/${crypto.randomUUID()}/movement`, { type: v.type, amount: cents(str(v.amount).replace(".", ",")), note: v.note }), "Buchen");
      if (r) app.say(`Beleg ${r.number} gebucht.`, "good");
    }
    if (what === "state" || what === "close") {
      const s = await app.run(() => app.api.get<Shift>(`${C}/shifts/${this.register.shift!.id}`));
      if (!s) return;
      const text = `Kassentag ${s.number}\n\nUmsatz        ${money(s.summary.revenue).padStart(12)}\n  bar         ${money(s.summary.cash).padStart(12)}\n  Karte       ${money(s.summary.card).padStart(12)}\nAnfangsbestand${money(s.opening).padStart(12)}\nSoll in Kasse ${money(s.expected).padStart(12)}\n\nVerkäufe ${s.counts.sales}, Stornos ${s.counts.voids}, Abbrüche ${s.counts.aborted}${s.counts.unsigned ? `\n${s.counts.unsigned} Belege ohne TSE-Signatur` : ""}`;
      if (what === "state") return void (await app.message("Zwischenstand", text));
      if (this.filled() || this.parked.length) return app.say("Erst den laufenden und die geparkten Bons beenden.", "bad");
      const count = await app.open(new CountView(s.expected));
      if (!count) return;
      const gap = minus(count.counted, s.expected), r = await app.form("Kasse abschließen", [{ key: "note", label: "Bemerkung", max: 500, required: !isZero(gap), help: `Gezählt ${money(count.counted)} EUR, Soll ${money(s.expected)} EUR, Differenz ${money(gap)} EUR` }], (v) => app.api.call<{ id: string; difference: string | null }>("POST", `${C}/registers/${this.register.id}/close`, { ...count, note: str(v.note) }), "Abschließen");
      if (r) { const id = r.id; app.close(this); app.say(`Kasse abgeschlossen. Differenz ${money(r.difference ?? "0")} EUR.`, "good"); if (await app.confirm("Abschluss drucken?", "Drucken")) await printShift(app, id); }
    }
    if (what === "printer") return setupBonPrinter(app);
    if (what === "drawer") {
      const c = loadConfig();
      if (!bonTarget()) return app.say("Die Schublade hängt am Bondrucker; es ist keiner eingerichtet.", "bad");
      if (c.bonPrinter && c.drawer === "none") return app.say("Die Schublade öffnet hier der Druckertreiber beim Drucken.");
      await app.run(() => openDrawer().catch(() => { throw new ServerError(0, "PRINTER", "Der Bondrucker antwortet nicht."); }), "Schublade geöffnet.");
    }
  }
}
const repairs = (app: App) => [
  ...(app.api.may("repair.write") ? [{ label: "Gerät zur Reparatur annehmen", key: "t", value: "intake" }] : []), ...(app.api.may("repair.read") ? [{ label: "Abholbereite Reparaturen", key: "u", value: "repairs" }] : []), ...(app.api.may("partner.write") ? [{ label: "Kunde anlegen", key: "y", value: "partner" }] : []),
];
const ENTRY = "Eingabezeile: Artikelnummer, GTIN oder Name. 3*412001 nimmt drei Stück, 12,50 Text legt eine freie Position an, ?Name zeigt Preis und Bestand. Strichcodes von Kaufzettel, Abholschein, Auftrag, Gutschein und Kassenbeleg öffnen den Vorgang; ein Coupon nach der Ware gescannt zieht seinen Nachlass ab.\n\nFür die markierte Position: + und - ändern die Menge, *5 setzt fünf Stück, 10% gibt Rabatt. # zeigt die Warengruppen.";
const TILL_HELP = `KASSE\n\n${ENTRY}\n\nF10 öffnet die Barzahlung, 50 F10 gleich mit 50 EUR gegeben: Betrag tippen oder mit Pfeil hoch und runter einen Vorschlag wählen. F8 rechnet dort einen Gutschein oder Coupon an, F9 bucht den Rest mit Karte.\n\nF12 bietet alles Weitere: Gutscheine, Kaufzettel, Bestellungen mit Anzahlung, Warenausgabe, Ladenpreise, Kaufnachweis ohne Bon, Reparaturannahme, Abschluss mit Zählprotokoll und Kundenanzeige.`;
const SELLER_HELP = `VERKÄUFERPLATZ\n\n${ENTRY}\n\nF10 druckt den Kaufzettel; der Kunde bezahlt damit an der Kasse. F9 bestellt die erfasste Ware für den Kunden. F6 gibt Auskunft zu Preis, Lagerplatz und erwarteter Lieferung, F7 zeigt geschriebene Zettel.`;
/** Verkäuferplatz: ohne Kasse, darum auch ohne offenen Kassentag */
export async function openSeller(app: App, s?: Slip) { const view = new SaleView(), closed = app.open(view); if (s) await view.slip(app, s); await closed; }
export const slipList = (app: App, q = "") => slips(app, q, undefined, (a, s) => openSeller(a, s));
/** Kasse, zu der ein Beleg gehört */
async function registerOf(app: App, receiptId: string): Promise<Register | undefined> { return app.run(async () => { const r = await app.api.get<{ registerId: string }>(`${C}/receipts/${receiptId}`); return app.api.get<Register>(`${C}/registers/${r.registerId}`); }); }
export async function openReceipt(app: App, id: string) { const r = await registerOf(app, id); if (r) await receipt(app, r, id); }

export async function openCash(app: App) {
  const list = await app.run(() => app.api.get<{ value: Register[] }>(`${C}/registers`));
  if (!list) return;
  const active = list.value.filter((r) => r.active);
  if (!active.length) return app.say("Es ist keine Kasse eingerichtet. Das geht in der Weboberfläche.", "bad");
  let r = active.length === 1 ? active[0] : active.find((x) => x.id === loadConfig().register) ?? (await app.choose("Kasse", active.map((x) => ({ label: `${x.code}  ${x.name}`, hint: x.shift ? "offen" : "geschlossen", value: x }))));
  if (!r) return;
  saveConfig({ register: r.id });
  if (!r.shift) {
    if (!(await app.confirm(`Kasse ${r.code} für heute öffnen?`, "Öffnen"))) return;
    const id = r.id;
    r = await app.run(async () => { await app.api.call("POST", `${C}/registers/${id}/open`); return app.api.get<Register>(`${C}/registers/${id}`); }, "Kasse geöffnet.");
    if (!r) return;
  }
  void autoDisplay();
  await app.open(new SaleView(r));
}

async function mailReceipt(app: App, r: Receipt) {
  const operationId = crypto.randomUUID(), done = await app.form("Bon per E-Mail", [{ key: "recipient", label: "E-Mail-Adresse", required: true, value: r.email, max: 254 }], (v) => app.api.call<{ status: string; recipient: string }>("POST", `${C}/receipts/${r.id}/mail`, { operationId, recipient: v.recipient }), "Senden");
  if (done) app.say(["queued", "sent"].includes(done.status) ? `Bon geht an ${done.recipient}.` : "Der Versand ist im Testbetrieb: Die E-Mail wurde nur aufgezeichnet.", "good");
}
async function payInvoice(app: App, register: Register) {
  type Open = { id: string; number: string; partnerName: string; dueOn: string | null; open: string };
  const pick = await openList<Open>(app, { title: "Offene Rechnungen", load: async (q) => { const r = await app.api.get<{ value: Open[] }>(`${C}/invoices?q=${encodeURIComponent(q)}`); return { rows: r.value, count: r.value.length }; }, columns: [{ title: "Rechnung", width: 10, get: (r) => r.number }, { title: "Kunde", width: 3, grow: true, get: (r) => r.partnerName }, { title: "Fällig", width: 10, get: (r) => day(r.dueOn) }, { title: "Offen", width: 12, right: true, get: (r) => money(r.open) }] });
  if (!pick) return;
  const receiptId = crypto.randomUUID();
  const r = await app.form(`Rechnung ${pick.number} bezahlen`, [{ key: "amount", label: "Betrag", kind: "number", required: true, value: pick.open }, { key: "payment", label: "Zahlart", kind: "select", required: true, options: [{ id: "cash", name: "Bar" }, { id: "card", name: "Karte" }] }, { key: "voucher", label: "Gutscheincode", max: 40, help: "Freiwillig; rechnet das Guthaben an" }, { key: "tendered", label: "Gegeben", kind: "number", when: (v) => v.payment === "cash" && !v.voucher }], (v) => app.api.call<Receipt>("PUT", `${C}/registers/${register.id}/receipts/${receiptId}/invoice`, { invoiceId: pick.id, amount: cents(str(v.amount).replace(".", ",")), payment: v.payment, ...(v.voucher ? { vouchers: [str(v.voucher).replace(/[\s-]/g, "")] } : {}), ...(v.payment === "cash" && !v.voucher ? { tendered: cents(str(v.tendered ?? v.amount).replace(".", ",")) } : {}) }), "Kassieren");
  if (!r) return;
  app.say(`Beleg ${r.number} gebucht.${r.change && !isZero(r.change) ? ` Rückgeld ${money(r.change)} EUR.` : ""}`, "good");
  await receipt(app, register, r.id);
}
async function receipts(app: App, register: Register) {
  type R = { id: string; number: number; kind: string; finishedAt: string; gross: string; partnerName: string; operator: string; method: string | null; voided: boolean; training: boolean; status: string };
  await openList<R>(app, {
    title: "Belege", load: async (q, skip) => { const r = await app.api.get<{ value: R[]; more: boolean }>(`${C}/registers/${register.id}/receipts?q=${encodeURIComponent(q)}&skip=${skip}`); return { rows: r.value, count: skip + r.value.length + (r.more ? 1 : 0) }; },
    columns: [{ title: "Beleg", width: 7, right: true, get: (r) => String(r.number) }, { title: "Zeit", width: 12, get: (r) => stamp(r.finishedAt) }, { title: "Vorgang", width: 18, get: (r) => (r.status === "aborted" ? "Abgebrochen" : `${word(KIND, r.kind)}${r.voided ? " (storniert)" : ""}`), tone: (r) => (r.voided || r.kind === "void" ? S.bad : undefined) }, { title: "Kunde", width: 3, grow: true, get: (r) => r.partnerName }, { title: "Zahlart", width: 13, get: (r) => word(METHOD, r.method) }, { title: "Bediener", width: 14, get: (r) => r.operator }, { title: "Betrag", width: 11, right: true, get: (r) => money(r.gross) }],
    open: (r) => receipt(app, register, r.id),
  });
}
/** Barverkauf auf A4. Der Kassenbeleg bleibt der Bon; dieser Ausdruck nennt dessen Nummer und Prüfwert. */
const EXACT = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "medium" }), exact = (t: string | null) => (t ? EXACT.format(new Date(t)).replace(",", "") : "");
export const saleSheet = (r: Receipt, footer = ""): Paper => {
  const code = `${r.registerCode}-${r.number}`, rates = new Map<string, { rate: string; net: string; tax: string }>(), t = r.tse, off = !isZero(r.discount);
  for (const l of r.lines) { const k = rates.get(l.taxRate); rates.set(l.taxRate, { rate: l.taxRate, net: add(k?.net ?? "0.00", l.net), tax: add(k?.tax ?? "0.00", l.tax) }); }
  const one = rates.size === 1 ? [...rates.values()][0] : undefined;
  return {
    title: "Barverkauf", number: code, mark: r.training ? "ÜBUNG - KEIN GÜLTIGER BELEG" : "Kassenquittung", refs: [["Beleg", code], ["Datum", exact(r.finishedAt)], ["Bediener", r.operator], ["Kunde", r.partnerName], ["Rechnung", r.invoiceNumber], ["Zahlung", r.payments.map((p) => word(METHOD, p.method)).join(", ")]],
    blocks: [
      positions(r.lines.map((l) => ({ position: l.position, productNumber: l.article, name: l.name, quantity: l.quantity, unit: l.unit, unitPrice: isZero(l.discount) ? l.unitGross : divide(add(l.gross, l.discount), l.quantity, 2), netAmount: l.gross, ...(isZero(l.discount) ? {} : { description: `Rabatt ${money(l.discount)} EUR` }), ...(l.serials.length ? { serials: l.serials } : {}) }))),
      { sums: [...(one ? [] : [...rates.values()]).flatMap((x) => [{ label: `Netto ${amount(x.rate)} %`, value: money(x.net) }, { label: `MwSt. ${amount(x.rate)} %`, value: money(x.tax) }]), { label: "GESAMT EUR", value: money(r.total), strong: true }, ...r.vouchers.filter((g) => !g.sold).map((g) => ({ label: `Gutschein ${g.hint}`, value: money(g.amount) }))] },
      // Ein Steuersatz passt in einen Satz, mehrere stehen im Summenblock
      ...(one ? [{ text: `Im Rechnungsbetrag sind ${amount(one.rate)} % MwSt = EUR ${money(one.tax)} enthalten, Netto EUR ${money(one.net)}.` }] : []), { text: `Preise einschließlich MwSt.${off ? ` Im Preis berücksichtigter Rabatt: ${money(r.discount)} EUR.` : ""}` }, ...(r.tendered && r.change && !isZero(r.change) ? [{ due: [["Gegeben", money(r.tendered)], ["Rückgeld", money(r.change)]] as [string, string][] }] : []),
      ...(r.training || r.voidedBy ? [] : [{ note: "BETRAG DANKEND ERHALTEN" }]), { blank: 1 },
      { text: [`Zweitausdruck zum Kassenbeleg ${code}. Seriennr. Kasse ${r.registerSerial}.`, t.state === "signed" ? `TSE ${t.serial}, Transaktion ${t.number}, Signaturzähler ${t.counter}, Beginn ${exact(t.startedAt)}, Ende ${exact(t.finishedAt)}. Prüfwert ${t.signature}` : r.training ? "Übungsbetrieb ohne TSE." : "TSE ausgefallen."].join("\n") },
    ], footer,
  };
};
async function receipt(app: App, register: Register, id: string) {
  await openRecord(app, async () => {
    const r = await app.api.get<Receipt>(`${C}/receipts/${id}`), goods = { key: "goods", label: "Ware", kind: "select" as const, required: true, options: [{ id: "available", name: "Zurück ins Lager" }, { id: "defective", name: "Defekt" }] }, reason = { key: "reason", label: "Grund", required: true, max: 500 };
    return {
      // Steuerfreie Zeilen brauchen den Grund, und den kennt nur der Bon
      ...(r.kind === "sale" && app.api.may("tenant.read") && r.lines.every((l) => l.taxKey <= 2) ? { forms: [{ name: "Barverkauf A4", paper: async () => { /* Die Steuernummer des Verkaufstags steht nur im Bon */ const bon = await app.api.get<{ lines: { text?: string }[] }>(`${C}/receipts/${id}/print?format=json`); return saleSheet(r, bon.lines.find((l) => /^(USt-IdNr\.|Steuernummer) /.test(l.text ?? ""))?.text ?? ""); } }] } : {}),
      title: `Beleg ${register.code}-${r.number}`, status: { text: `${word(KIND, r.kind)}${r.training ? " · Übung" : ""}`, ...(r.voidedBy ? { tone: S.bad } : {}) },
      tabs: [{ name: "Beleg", blocks: [
        { panels: [
          { title: "Beleg", facts: [["Zeit", stamp(r.finishedAt)], ["Bediener", r.operator], ["Kunde", r.partnerName], ["Rechnung", r.invoiceNumber], ["Auftrag", r.orderNumber ?? ""], ["Kaufzettel", r.slip ? `${r.slip.number}, ${r.slip.seller}` : ""], ["Abholschein", r.pickup?.number ?? ""], ["TSE", r.tse.state === "signed" ? "Signiert" : r.training ? "Übungsbetrieb" : "Ohne Signatur"]] },
          { title: "Zahlung", facts: [["Zahlart", r.payments.map((p) => `${word(METHOD, p.method)} ${money(p.amount)}`).join(", ")], ["Gegeben", money(r.tendered)], ["Rückgeld", money(r.change)], ...r.vouchers.map((g): Fact => [g.sold ? "Gutschein neu" : "Gutschein", `${g.hint}  ${money(g.amount)}`]), r.voidedBy ? ["Storniert mit", String(r.voidedBy), S.bad] : null, r.reversesNumber ? ["Zu Beleg", String(r.reversesNumber)] : null] },
        ] },
        { head: "Positionen" }, { table: [{ title: "Pos", width: 3 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Menge", width: 10, right: true }, { title: "Betrag", width: 12, right: true }], rows: r.lines.map((l) => [String(l.position), `${l.name}${l.serials.length ? ` SN ${l.serials.join(", ")}` : ""}`, `${amount(l.quantity)} ${l.unit}`, money(l.gross)]) },
        { sum: [...(isZero(r.discount) ? [] : [["Rabatt enthalten", money(r.discount)] as [string, string]]), ["Gesamt EUR", money(r.total), S.strong]] }, ...notes(["Bemerkung", r.note]),
      ] }],
      actions: [
        { key: "f2", label: "Drucken", run: () => printReceipt(app, id, true) }, { key: "f3", label: "E-Mail", run: () => mailReceipt(app, r) }, ...(r.kind === "sale" && r.lines.some((l) => l.taxKey !== 5) ? [{ key: "f4", label: "Geschenkbon", run: () => printReceipt(app, id, false, false, undefined, true) }] : []),
        ...(r.vouchers.some((g) => g.sold) ? [{ key: "f5", label: "Gutschein", run: async () => { const own = r.vouchers.filter((g) => g.sold), g = own.length === 1 ? own[0] : await app.choose("Gutschein", own.map((x) => ({ label: `${x.hint}  ${money(x.amount)} EUR`, value: x }))); if (g) await voucherCard(app, g.id); } }] : []), ...(r.pickup ? [{ key: "f9", label: "Abholschein", run: () => pickupCard(app, r.pickup!.id) }] : []),
        ...(r.returnable ? [{ key: "f6", label: "Rückgabe", run: async (v: RecordView) => {
          const left = r.lines.filter((l) => l.left && compare(l.left, "0") > 0), line = left.length === 1 ? left[0] : await app.choose("Was kommt zurück?", left.map((l) => ({ label: l.name, hint: `${amount(l.left)} ${l.unit}`, value: l })));
          if (!line) return;
          const serial = line.serials.length > 1 ? await app.choose("Seriennummer", line.serials.map((n) => ({ label: n, value: n }))) : line.serials[0], newId = crypto.randomUUID();
          if (line.serials.length && !serial) return;
          const done = await app.form(`Rückgabe: ${line.name}`, [...(serial ? [] : [{ key: "quantity", label: "Menge", kind: "number" as const, required: true, value: line.left }]), reason, goods, { key: "payment", label: "Erstattung", kind: "select", required: true, options: [{ id: "cash", name: "Bar" }, { id: "card", name: "Karte" }, { id: "voucher", name: "Gutschein" }] }], (x) => app.api.call<Receipt>("PUT", `${C}/registers/${register.id}/receipts/${newId}/return`, { receiptId: id, reason: x.reason, goods: x.goods, payment: x.payment, items: [{ position: line.position, quantity: serial ? "1" : x.quantity, ...(serial ? { serials: [serial] } : {}) }] }), "Zurücknehmen");
          if (done) { for (const g of done.vouchers) if (g.sold) await printVoucher(app, g.id); await v.refresh(app); app.say(`Rückgabe gebucht, Beleg ${done.number}: ${money(done.total)} EUR.`, "good"); }
        } }] : []),
        ...(r.voidable ? [{ key: "f8", label: "Storno", run: async (v: RecordView) => { const newId = crypto.randomUUID(), done = await app.form("Beleg stornieren", [reason, goods], (x) => app.api.call<Receipt>("PUT", `${C}/registers/${register.id}/receipts/${newId}/void`, { receiptId: id, ...x }), "Stornieren"); if (done) { app.say(`Storniert mit Beleg ${done.number}.`, "good"); await v.refresh(app); } } }] : []),
      ],
    };
  });
}
