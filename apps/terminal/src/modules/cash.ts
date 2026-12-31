import { add, CASH_MOVEMENTS, compare, divide, isZero, negate } from "@nexora/domain";
import { dialog, Line, type App, type View } from "../app.ts";
import { ServerError } from "../api.ts";
import { bonDrawing, drawerOf, pulse, type Bon, type Drawer } from "../bon.ts";
import { loadConfig, saveConfig } from "../config.ts";
import { drawsBon, printBon, printers, printRaw } from "../direct.ts";
import { amount, day, money, stamp, str, typed, word } from "../format.ts";
import type { Shown } from "../display.ts";
import type { Paper } from "../forms.ts";
import type { Key } from "../keys.ts";
import { openList } from "../list.ts";
import { printerAddress, sendToPrinter } from "../print.ts";
import { notes, openRecord, type RecordView } from "../record.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import { positions } from "./common.ts";

const C = "/api/v1/cash";
interface Register { id: string; code: string; name: string; mode: string; active: boolean; shift: { id: string; number: number; training: boolean; openedBy: string } | null }
interface Product { id: string; number: string; name: string; unit: string; serial: boolean; available: string | null; gross: string }
interface Customer { id: string; number: string; name: string; street: string; city: string }
interface Preview { net: string; tax: string; gross: string; needsCustomer: boolean; /** gewährter Rabatt insgesamt */ discount: string; lines: { item: number; gross: string; discount: string }[] }
interface Receipt { id: string; number: number; kind: string; training: boolean; finishedAt: string; operator: string; gross: string; tendered: string | null; change: string | null; partnerName: string; invoiceNumber: string; note: string; voidable: boolean; returnable: boolean; email: string; voidedBy: number | null; reversesNumber: number | null; registerCode: string; registerSerial: string; discount: string; tse: { state: string; number: string | null; startedAt: string | null; finishedAt: string | null; counter: string | null; signature: string; serial: string }; lines: { position: number; article: string; unitGross: string; net: string; tax: string; discount: string; taxRate: string; taxKey: number; name: string; quantity: string; unit: string; gross: string; left: string; serials: string[] }[]; payments: { method: string; amount: string }[] }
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
interface Cart { receiptId: string; shiftId: string; items: Item[]; partner: Customer | null; /** auf den ganzen Bon, zusätzlich zu den Positionen */ discount: Discount }

const METHOD: Record<string, string> = { cash: "Bar", card: "Karte", split: "Bar und Karte" }, KIND: Record<string, string> = { sale: "Verkauf", invoice: "Rechnung bezahlt", deposit: "Einlage", withdrawal: "Entnahme", opening: "Anfangsbestand", difference: "Kassendifferenz", void: "Storno", return: "Rückgabe" };
const minus = (a: string, b: string) => add(a, negate(b));
/** Getippter Betrag: 50 oder 49,90 oder 1.234,56 */
export const cents = (input: string): string | null => { const t = input.trim().replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."); return /^\d{1,8}(\.\d{0,2})?$/.test(t) ? add(t.replace(/\.$/, ""), "0.00") : null; };
/** „3*412001“ heißt drei Stück; auch „3x“ und „3 x“ */
export const entry = (input: string): { quantity: string; text: string } => { const m = /^(\d{1,5}(?:[.,]\d{1,3})?)\s*[*x]\s*(.*)$/i.exec(input.trim()); return m ? { quantity: m[1]!.replace(",", "."), text: m[2]! } : { quantity: "1", text: input.trim() }; };

const NONE = "Es ist kein Bondrucker eingerichtet (Kasse, F12, Bondrucker).";
const bonTarget = () => { const c = loadConfig(); return c.bonPrinter ?? c.printer ?? ""; };
/** Ein Drucker am Rechner (USB) geht vor, sonst der im Netz */
async function send(data: Uint8Array): Promise<void> {
  const { bonPrinter, printer } = loadConfig();
  if (!bonPrinter) return sendToPrinter(printer!, data);
  if ((await printRaw(bonPrinter, data)) !== "ok") throw new Error("PRINTER");
}
/** Die Schublade ist Beiwerk: Klemmt sie, ist der Bon trotzdem gedruckt */
const openDrawer = () => { const c = loadConfig(), kind = c.bonPrinter ? c.drawer ?? drawerOf(c.bonPrinter) : "epson"; return kind === "none" ? Promise.resolve() : send(pulse(kind)); };
export async function printReceipt(app: App, id: string, copy = false, drawer = false, base = `${C}/receipts`): Promise<void> {
  const { bonPrinter, bonWidth: width = 80 } = loadConfig(), url = `${base}/${id}/print?${copy ? "copy=1&" : ""}`;
  if (!bonTarget()) { app.say(NONE, "bad"); return; }
  await app.run(async () => {
    if (bonPrinter && drawsBon) {
      const bon = await app.api.get<Bon>(url);
      if (drawer) await openDrawer().catch(() => undefined);
      const done = await printBon(bonDrawing(bon, width), bon.title, bonPrinter);
      if (done !== "ok") throw new ServerError(0, "PRINTER", done === "fehlt" ? `Den Drucker „${bonPrinter}“ gibt es an diesem Rechner nicht mehr. Der Beleg ist gespeichert.` : "Der Bondrucker druckt nicht. Der Beleg ist gespeichert und lässt sich erneut drucken.");
      return;
    }
    const data = await app.api.file(`${url}format=escpos&width=${bonPrinter ? width : 80}${drawer && (!bonPrinter || (loadConfig().drawer ?? drawerOf(bonPrinter)) === "epson") ? "&drawer=1" : ""}`);
    try { await send(data); } catch { throw new ServerError(0, "PRINTER", "Der Bondrucker antwortet nicht. Der Beleg ist gespeichert und lässt sich erneut drucken."); }
  }, "Bon gedruckt.");
}
const TEST: Bon = { title: "Probedruck", lines: [{ text: "Probedruck", bold: true, big: true, center: true }, { text: "Nexora One", center: true }, { rule: true }, { text: "Umlaute: ÄÖÜ äöü ß €", right: "1,00" }, { text: "Rand links", right: "Rand rechts" }, { rule: true, double: true }, { text: "Summe EUR", right: "1,00", bold: true, big: true }, { rule: true, double: true }, { text: "Kein Beleg", center: true }] };
const NET = Symbol("Bondrucker im Netz");
/** Bondrucker wählen: jeder am Rechner eingerichtete (USB), dazu einer im Netz; danach ein Probedruck */
export async function setupBonPrinter(app: App) {
  const found = await app.run(() => printers()), c = loadConfig();
  if (!found) return;
  const to = await app.choose<string | typeof NET>("Bondrucker", [...found.names.map((name) => ({ label: name, value: name })), { label: "Bondrucker im Netz (ESC/POS)", hint: c.printer ?? "", value: NET }], `Jetzt: ${bonTarget() || "nicht eingerichtet"}`);
  if (to === undefined) return;
  if (typeof to !== "string") {
    const r = await app.form("Bondrucker im Netz", [{ key: "printer", label: "Adresse im Netz", value: c.printer ?? "", max: 200, help: "Etwa 192.168.0.50 – Bondrucker mit ESC/POS und Netzwerkanschluss" }], async (v) => { if (v.printer && !printerAddress(str(v.printer))) throw new ServerError(0, "PRINTER", "Diese Adresse passt nicht."); saveConfig({ printer: str(v.printer), bonPrinter: undefined }); return true; });
    if (r) app.say("Gespeichert.", "good");
    return;
  }
  const r = await app.form(to.slice(0, 50), [
    { key: "width", label: "Papier", kind: "select", required: true, value: String(c.bonWidth ?? 80), options: [{ id: "80", name: "80 mm" }, { id: "58", name: "58 mm" }] },
    { key: "drawer", label: "Schublade", kind: "select", required: true, value: (c.bonPrinter === to && c.drawer) || drawerOf(to), options: [{ id: "epson", name: "Am Epson-Drucker (ESC/POS)" }, { id: "star", name: "Am Star-Drucker" }, { id: "none", name: "Keine oder über den Druckertreiber" }] },
  ], async (v) => { saveConfig({ bonPrinter: to, bonWidth: v.width === "58" ? 58 : 80, drawer: v.drawer as Drawer }); return true; });
  if (!r) return;
  if (!drawsBon || !(await app.confirm("Gespeichert. Probedruck?", "Drucken"))) return app.say("Gespeichert.", "good");
  await app.run(async () => { if ((await printBon(bonDrawing(TEST, loadConfig().bonWidth ?? 80), TEST.title, to)) !== "ok") throw new ServerError(0, "PRINTER", "Der Drucker nimmt den Probedruck nicht an. Ist er eingeschaltet und verbunden?"); }, "Probedruck gesendet.");
}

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

/** Barverkauf: Eingabe unten, Bon links, Summen rechts */
export class SaleView implements View {
  title = "Kasse"; line = new Line(); register: Register; cart: Cart; total: Preview | null = null; at = 0; done?: (r: unknown) => void;
  parked: Cart[] = [];
  private mode: "scan" | "tender" | "paid" = "scan";
  private tender = new Line();
  private paid: Receipt | null = null;
  constructor(register: Register) { this.register = register; this.cart = this.empty(); }
  private empty(): Cart { return { receiptId: crypto.randomUUID(), shiftId: this.register.shift?.id ?? "", items: [], partner: null, discount: null }; }
  private get training() { return this.register.mode !== "live"; }
  private body() { return { items: this.cart.items.map((i) => ({ ...(i.product.id ? { productId: i.product.id, ...(i.name ? { name: i.name } : {}), ...(i.gross ? { gross: i.gross } : {}) } : { name: i.product.name, gross: i.product.gross, unit: i.product.unit, taxClass: i.taxClass }), quantity: i.quantity, ...(i.serials.length ? { serials: i.serials } : {}), ...(!i.discount ? {} : "percent" in i.discount ? { discountPercent: i.discount.percent } : { discountGross: i.discount.gross }) })), ...(this.cart.discount ? { discount: this.cart.discount } : {}), ...(this.cart.partner ? { partnerId: this.cart.partner.id } : {}) }; }
  idle() { return this.mode === "scan" && !this.line.value; }
  keys() {
    if (this.mode === "paid") return [{ key: "j", label: "Bon drucken" }, { key: "e", label: "Per E-Mail" }, { key: "enter", label: "Nächster Kunde" }];
    if (this.mode === "tender") return [{ key: "enter", label: "Buchen" }, { key: "f9", label: "Rest mit Karte" }, { key: "esc", label: "Zurück" }];
    return [{ key: "f10", label: "Bar" }, { key: "f9", label: "Karte" }, { key: "f2", label: "PosRabatt" }, { key: "f8", label: "GesRabatt" }, { key: "f3", label: "Raus" }, { key: "f4", label: "Kunde" }, { key: "f5", label: "Frei" }, { key: "f6", label: this.cart.items.length ? "Parken" : "Geparkt" }, { key: "enter", label: "Ändern", minor: true }, { key: "f7", label: "Belege", minor: true }, { key: "f11", label: "Sperren", minor: true }, { key: "f12", label: "Mehr" }];
  }
  draw(s: Screen) {
    const side = s.width < 90 ? 26 : 28, w = s.width - side, grid = s.height - 7, wide = s.width >= 110;
    // Bon
    s.box(0, 1, w, grid, S.frame);
    const cols = [{ t: "Pos", w: 3 }, { t: "Menge", w: s.width < 90 ? 5 : 7 }, ...(wide ? [{ t: "Artikel", w: 8 }] : []), { t: "Bezeichnung", w: 0 }, { t: "Preis", w: s.width < 90 ? 9 : 10 }, { t: "Betrag", w: s.width < 90 ? 9 : 11 }];
    const text = cols.length - 3, right = (i: number) => i < 2 || i > text;
    cols[text]!.w = w - 2 - cols.reduce((n, c) => n + c.w, 0) - (cols.length - 1);
    let x = 1;
    cols.forEach((c, i) => { s.put(x, 2, fit(c.t, c.w, right(i) ? "right" : "left"), S.head); x += c.w + 1; });
    s.rule(0, 3, w, S.frame);
    const room = grid - 4, from = Math.max(0, Math.min(this.at - room + 1, this.cart.items.length - room));
    this.cart.items.slice(from, from + room).forEach((i, n) => {
      const index = from + n, focus = index === this.at && this.mode === "scan", y = 4 + n, style = focus ? S.select : S.text;
      if (focus) s.fill(1, y, w - 2, 1, S.select);
      const gross = this.total ? money(before(this.total, index)) : "…", texts = [String(index + 1), amount(i.quantity), ...(wide ? [i.product.number] : []), tail(`${label(i)}${i.serials.length ? ` SN ${i.serials.join(", ")}` : ""}`, reduction(i.discount), cols[text]!.w), money(price(i)), gross];
      let cx = 1;
      texts.forEach((t, c) => { s.put(cx, y, fit(t, cols[c]!.w, right(c) ? "right" : "left"), style); cx += cols[c]!.w + 1; });
    });
    x = 0;
    for (const c of cols.slice(0, -1)) { x += c.w + 1; s.put(x, 1, "╤", S.frame); s.put(x, 2, "│", S.frame); s.put(x, 3, "┼", S.frame); for (let y = 4; y < grid; y++) s.put(x, y, "│", y === 4 + this.at - from && this.cart.items.length && this.mode === "scan" ? S.select : S.frame); s.put(x, grid, "╧", S.frame); }
    s.put(6, 1, fit(this.cart.partner ? ` ${this.cart.partner.name} ` : " BARVERKAUF ", this.cart.partner ? Math.min(w - 10, this.cart.partner.name.length + 2) : 12), S.strong);
    // Rechts: oben der Stand der Kasse, unten die Beträge
    const p = w, inner = side - 4, tender = this.mode === "tender", paid = this.mode === "paid" ? this.paid : null, gross = this.total?.gross ?? "0.00";
    const put = (y: number, label: string, value: string, tone: Style = S.text) => { s.put(p + 2, y, label, S.label); s.put(p + 2 + label.length, y, fit(value, inner - label.length, "right"), tone); };
    /** Hervorgehobene Zeile: gefüllter Balken, gesperrte Schrift, solange der Betrag Platz lässt */
    const bar = (y: number, word: string, value: string) => { const wide = `${[...word].join(" ")}  EUR`, label = wide.length + value.length + 1 <= inner ? wide : `${word} EUR`; s.fill(p + 1, y, side - 2, 1, S.bar); s.put(p + 2, y, label, S.bar); s.put(p + 2 + inner - value.length, y, value, S.bar); };
    const rule = (y: number) => { s.put(p, y, `╠${"═".repeat(side - 2)}╣`, S.frame); };
    s.box(p, 1, side, grid, S.frame, `Kasse ${this.register.code}`);
    put(2, "Kassentag", this.register.shift ? String(this.register.shift.number) : "zu"); put(3, "Positionen", String(this.cart.items.length)); put(4, "Geparkt", String(this.parked.length));
    if (this.training) s.put(p + 2, 6, fit("** ÜBUNGSBETRIEB **", inner), S.strong);
    const given = tender ? cents(this.tender.value) : null, rest = given ? minus(given, gross) : null, change = paid ? paid.change : rest && compare(rest, "0") >= 0 ? rest : null;
    const off = this.total?.discount ?? "0.00", y = grid - 9;
    s.rule(p, y, side, S.frame);
    put(y + 1, "Zwischensumme", money(add(gross, off))); put(y + 2, `Rabatt${this.cart.discount && "percent" in this.cart.discount ? reduction(this.cart.discount) : ""}`, money(negate(off))); put(y + 3, "darin MwSt.", money(this.total?.tax ?? "0"));
    rule(y + 4); bar(y + 5, "SUMME", money(gross)); rule(y + 6);
    put(y + 7, "Gegeben", money(paid ? paid.tendered : given));
    if (change) bar(y + 8, "RÜCKGELD", money(change)); else put(y + 8, "Rückgeld", "");
    // Unten die Eingabezeile
    const row = grid + 3, marked = this.mode === "scan" ? this.cart.items[this.at] : undefined;
    s.box(0, grid + 1, s.width, 4, S.frame, tender ? "BARZAHLUNG" : paid ? "BELEG" : "ARTIKEL");
    // Die markierte Position ungekürzt, soweit eine Zeile reicht
    if (marked) { const end = `${amount(marked.quantity)} ${marked.product.unit} à ${money(price(marked))}${reduction(marked.discount)}`; s.put(2, row - 1, fit(`${marked.product.number || "Frei"}  ${label(marked)}`, s.width - end.length - 6), S.strong); s.put(s.width - 2 - end.length, row - 1, end, S.text); }
    if (paid) { const text = `${this.register.code}-${paid.number} gebucht. BON DRUCKEN (J/N) ?`; s.put(2, row, text, S.good); s.cursor = { x: 3 + text.length, y: row }; }
    else if (tender) { s.put(2, row, "Gegeben:", S.strong); this.tender.draw(s, 11, row, 14, S.focus, true); s.put(28, row, fit("Enter bucht, ohne Betrag gilt passend", s.width - 30), S.dim); }
    else { const width = Math.min(40, s.width - 48); this.line.draw(s, 2, row, width, S.field, true); s.put(4 + width, row, fit("Nummer, Name, 3*412001, 12,50 Text = frei", s.width - width - 6), S.dim); }
  }
  /** Rechnet beim Server; lehnt er ab, etwa ohne Bestand, gilt wieder der vorige Bon */
  private async calculate(app: App, undo?: () => void) {
    if (!this.cart.items.length) { this.total = null; return; }
    const r = await app.run(() => app.api.call<Preview>("POST", `${C}/preview`, this.body()));
    if (r) this.total = r; else { undo?.(); this.at = Math.max(0, Math.min(this.at, this.cart.items.length - 1)); if (!this.cart.items.length) this.total = null; }
  }
  private async add(app: App, input: string) {
    const loose = freeEntry(input);
    if (loose) {
      const tax = await app.choose(`Freie Position: ${amount(loose.quantity)} x ${money(loose.gross)} EUR ${loose.name}`, TAX.map((x) => ({ label: x.name, value: x.id })));
      return tax ? this.push(app, free(loose.name, loose.gross, tax, loose.quantity)) : undefined;
    }
    const { quantity, text } = entry(input);
    if (!text) return;
    const found = await app.run(() => app.api.get<{ value: Product[] }>(`${C}/products?q=${encodeURIComponent(text)}`));
    if (!found) return;
    // Der Bon-Barcode öffnet den Beleg, etwa für eine Rückgabe
    if (!found.value.length && /^[A-Za-z0-9]{1,12}-\d{1,9}$/.test(text)) { const r = await app.run(() => app.api.get<{ value: { id: string }[] }>(`${C}/registers/${this.register.id}/receipts?q=${encodeURIComponent(text)}`)); if (r?.value.length === 1) { this.line.set(""); return void (await receipt(app, this.register, r.value[0]!.id)); } }
    if (!found.value.length) return app.say(`Kein Artikel zu „${text}“.`, "bad");
    const exact = found.value.find((p) => p.number === text), product = exact ?? (found.value.length === 1 ? found.value[0] : await app.choose(`Artikel: ${text}`, found.value.map((p) => ({ label: `${p.number}  ${p.name}`, hint: `${money(p.gross)}`, value: p }))));
    if (!product) return;
    let serials: string[] = [];
    if (product.serial) {
      const list = await app.run(() => app.api.get<{ value: { number: string; location: string }[] }>(`${C}/products/${product.id}/serials`)), used = this.cart.items.flatMap((i) => (i.product.id === product.id ? i.serials : []));
      if (!list) return;
      const free = list.value.filter((x) => !used.includes(x.number));
      if (!free.length) return app.say(`Von ${product.name} ist kein Exemplar am Lager.`, "bad");
      const number = free.length === 1 ? free[0]!.number : await app.choose("Seriennummer", free.map((x) => ({ label: x.number, hint: x.location, value: x.number })));
      if (!number) return;
      serials = [number];
    }
    const first = !this.cart.items.length, before = this.cart.items.map((i) => ({ ...i })), same = serials.length ? undefined : this.cart.items.find((i) => i.product.id === product.id && !i.discount && !i.name && !i.gross);
    if (same) { same.quantity = add(same.quantity, quantity); this.at = this.cart.items.indexOf(same); } else { this.cart.items.push({ product, quantity: serials.length ? "1" : quantity, serials, discount: null }); this.at = this.cart.items.length - 1; }
    await this.taken(app, first, before);
  }
  private async push(app: App, item: Item) { const before = [...this.cart.items]; this.cart.items.push(item); this.at = this.cart.items.length - 1; await this.taken(app, !before.length, before); }
  /** Text, Menge und Preis; Steuersatz und Einheit nur bei freien Positionen */
  private async edit(app: App, item?: Item) {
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
    return this.calculate(app, () => { this.cart.items = before; });
  }
  /** Rabatt auf eine Position oder den ganzen Bon; der Server prüft die Grenzen */
  private async reduce(app: App, item?: Item) {
    if (!this.cart.items.length) return app.say("Es ist noch kein Artikel erfasst.", "bad");
    const target = item ?? this.cart, r = await app.open(new DiscountView(item ? `Rabatt: ${label(item)}` : "Rabatt auf den ganzen Bon", target.discount));
    if (!r) return;
    const before = target.discount; target.discount = r.discount;
    await this.calculate(app, () => { target.discount = before; });
  }
  /** Was der Kunde sehen darf: nie seinen Namen */
  get customerView(): Shown {
    if (!this.cart.items.length) return { state: "idle" };
    const paid = this.mode === "paid" ? this.paid : null, given = this.mode === "tender" ? cents(this.tender.value) : null, gross = paid?.gross ?? this.total?.gross ?? "0.00", rest = given && compare(given, gross) >= 0 ? minus(given, gross) : null, off = this.total?.discount ?? "0.00";
    return { state: paid ? "paid" : "sale", lines: this.cart.items.map((i, n) => ({ quantity: `${amount(i.quantity)} ${i.product.unit}`, text: `${label(i)}${reduction(i.discount)}`, gross: this.total ? money(before(this.total, n)) : "" })), discount: isZero(off) ? "" : money(negate(off)), gross: money(gross), given: money(paid ? paid.tendered : given), change: money(paid ? paid.change : rest) };
  }
  private async taken(app: App, first: boolean, before: Item[]) {
    this.line.set("");
    // Mit der ersten Position beginnt der Vorgang (§ 2 KassenSichV)
    if (first) { this.cart.shiftId = this.register.shift!.id; await app.run(() => app.api.call("POST", `${C}/registers/${this.register.id}/receipts/${this.cart.receiptId}/start`)); }
    await this.calculate(app, () => { this.cart.items = before; });
    if (first && !this.cart.items.length) await this.abort(app, true);
  }
  private async pay(app: App, method: "cash" | "card", card = "") {
    const gross = this.total?.gross;
    if (!gross) return;
    const given = method === "cash" ? cents(this.tender.value || gross) : null;
    if (method === "cash" && !given) return app.say("Bitte einen Betrag eingeben, etwa 50 oder 49,90.", "bad");
    if (method === "cash" && !card && compare(given!, gross) < 0) return app.say("Der gegebene Betrag reicht nicht. F9 bucht den Rest als Kartenzahlung.", "bad");
    const r = await app.run(() => app.api.call<Receipt>("PUT", `${C}/registers/${this.register.id}/receipts/${this.cart.receiptId}/sale`, { ...this.body(), payment: method, ...(given ? { tendered: given } : {}), ...(card ? { card } : {}) }));
    // Ohne Antwort bleibt dieselbe Belegkennung: ein zweiter Versuch bucht nichts doppelt
    if (!r) return;
    this.paid = r; this.mode = "paid"; this.tender.set("");
  }
  private next() { this.cart = this.empty(); this.total = null; this.paid = null; this.mode = "scan"; this.at = 0; this.line.set(""); }

  async key(k: Key, app: App) {
    if (this.mode === "paid") {
      if (k.name === "j" || k.name === "y") { const id = this.paid!.id, cash = this.paid!.payments.some((p) => p.method === "cash"); await printReceipt(app, id, false, cash); if (app.status.tone !== "bad") this.next(); return; }
      if (k.name === "e") return mailReceipt(app, this.paid!);
      if (["enter", "n", "esc"].includes(k.name)) this.next();
      return;
    }
    if (this.mode === "tender") {
      if (k.name === "esc") { this.mode = "scan"; this.tender.set(""); return; }
      if (k.name === "enter" || k.name === "f10") return this.pay(app, "cash");
      if (k.name === "f9") {
        const given = cents(this.tender.value), gross = this.total!.gross;
        if (!given || compare(given, "0") <= 0) return this.card(app);
        if (compare(given, gross) >= 0) return app.say("Der Betrag deckt die Summe schon; Enter bucht bar.", "bad");
        if (await app.confirm(`${money(given)} bar und ${money(minus(gross, given))} mit Karte buchen? Die Kartenzahlung muss am Kartengerät bestätigt sein.`, "Buchen")) return this.pay(app, "cash", minus(gross, given));
        return;
      }
      this.tender.key(k, /^[\d.,]$/);
      return;
    }
    const item = this.cart.items[this.at];
    switch (k.name) {
      case "enter": return this.line.value.trim() ? this.add(app, this.line.value) : item ? this.edit(app, item) : undefined;
      case "f5": return this.edit(app);
      case "f10": if (!this.total) return app.say("Es ist noch kein Artikel erfasst.", "bad"); if (this.total.needsCustomer && !this.cart.partner) return app.say("Für diesen Betrag muss ein Kunde gewählt sein (F4).", "bad"); this.mode = "tender"; this.tender.set(""); return;
      case "f9": return this.total ? this.card(app) : app.say("Es ist noch kein Artikel erfasst.", "bad");
      case "down": this.at = Math.min(this.cart.items.length - 1, this.at + 1); return;
      case "up": this.at = Math.max(0, this.at - 1); return;
      case "f2": return this.reduce(app, item);
      case "f3": case "delete": if (k.name === "delete" && this.line.value) break; if (item) { this.cart.items.splice(this.at, 1); this.at = Math.max(0, this.at - 1); if (!this.cart.items.length) await this.abort(app); await this.calculate(app); } return;
      case "f4": return this.customer(app);
      case "f6": return this.park(app);
      case "f7": return void (await receipts(app, this.register));
      case "f8": return this.reduce(app);
      case "f12": return this.more(app);
      case "esc":
        if (this.line.value) return this.line.set("");
        if (this.cart.items.length) { if (await app.confirm("Den Bon abbrechen? Der Abbruch bleibt als Beleg ohne Umsatz erhalten.", "Abbrechen", true)) { await this.abort(app); this.next(); } return; }
        if (this.parked.length) { app.say(`${this.parked.length} geparkte Bons sind noch offen (F6).`, "bad"); return; }
        return app.close(this);
    }
    this.line.key(k);
  }
  private async abort(app: App, quiet = false) { const status = app.status; await app.run(() => app.api.call("POST", `${C}/registers/${this.register.id}/receipts/${this.cart.receiptId}/abort`)); if (quiet) app.say(status.text, status.tone); this.cart.receiptId = crypto.randomUUID(); }
  private async card(app: App) { if (this.total?.needsCustomer && !this.cart.partner) return app.say("Für diesen Betrag muss ein Kunde gewählt sein (F4).", "bad"); if (await app.confirm(`${money(this.total!.gross)} EUR am Kartengerät bezahlt?`, "Buchen")) await this.pay(app, "card"); }
  private async customer(app: App) {
    const r = await app.form("Kunde", [{ key: "q", label: "Name oder Nummer", help: "Leer lassen: Verkauf ohne Kunde" }], async (v) => (v.q ? (await app.api.get<{ value: Customer[] }>(`${C}/customers?q=${encodeURIComponent(str(v.q))}`)).value : []), "Suchen");
    if (!r) return;
    if (!r.length) { this.cart.partner = null; app.say("Verkauf ohne Kunde."); return this.calculate(app); }
    const c = r.length === 1 ? r[0] : await app.choose("Kunde", r.map((x) => ({ label: `${x.number}  ${x.name}`, hint: [x.street, x.city].filter(Boolean).join(", "), value: x })));
    if (c) { this.cart.partner = c; await this.calculate(app); }
  }
  private async park(app: App) {
    if (this.cart.items.length) { this.parked.push(this.cart); this.next(); app.say("Bon geparkt. F6 holt ihn zurück."); return; }
    if (!this.parked.length) return app.say("Kein Bon geparkt.");
    const c = await app.choose("Geparkte Bons", this.parked.map((p, i) => ({ label: `${i + 1}. ${p.partner?.name ?? label(p.items[0]!)}`, hint: `${p.items.length} Positionen`, value: p })));
    if (!c) return;
    this.parked = this.parked.filter((p) => p !== c); this.cart = c; this.at = 0;
    // An einem neuen Kassentag braucht der Bon eine neue Kennung
    if (c.shiftId !== this.register.shift!.id) { c.receiptId = crypto.randomUUID(); c.shiftId = this.register.shift!.id; await app.run(() => app.api.call("POST", `${C}/registers/${this.register.id}/receipts/${c.receiptId}/start`)); }
    await this.calculate(app);
  }
  private async more(app: App) {
    const what = await app.choose("Kasse", [{ label: "Offene Rechnung kassieren", value: "invoice" }, { label: "Belege", value: "receipts" }, { label: "Geld einlegen oder entnehmen", value: "move" }, { label: "Zwischenstand", value: "state" }, { label: "Kasse abschließen", value: "close" }, { label: "Bondrucker", hint: bonTarget() || "nicht eingerichtet", value: "printer" }, { label: "Schublade öffnen", value: "drawer" }]);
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
      if (this.cart.items.length || this.parked.length) return app.say("Erst den laufenden und die geparkten Bons beenden.", "bad");
      const r = await app.form("Kasse abschließen", [{ key: "counted", label: "Gezählter Bestand", kind: "number", required: true, help: `Soll ${money(s.expected)} EUR` }, { key: "note", label: "Bemerkung", max: 500, help: "Bei einer Differenz erforderlich" }], (v) => app.api.call<{ id: string; difference: string | null }>("POST", `${C}/registers/${this.register.id}/close`, { counted: cents(str(v.counted).replace(".", ",")), note: v.note }), "Abschließen");
      if (r) { const id = r.id; app.close(this); app.say(`Kasse abgeschlossen. Differenz ${money(r.difference ?? "0")} EUR.`, "good"); if (bonTarget() && (await app.confirm("Abschluss drucken?", "Drucken"))) await printReceipt(app, id, false, false, `${C}/shifts`); }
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
  const r = await app.form(`Rechnung ${pick.number} bezahlen`, [{ key: "amount", label: "Betrag", kind: "number", required: true, value: pick.open }, { key: "payment", label: "Zahlart", kind: "select", required: true, options: [{ id: "cash", name: "Bar" }, { id: "card", name: "Karte" }] }, { key: "tendered", label: "Gegeben", kind: "number", when: (v) => v.payment === "cash" }], (v) => app.api.call<Receipt>("PUT", `${C}/registers/${register.id}/receipts/${receiptId}/invoice`, { invoiceId: pick.id, amount: cents(str(v.amount).replace(".", ",")), payment: v.payment, ...(v.payment === "cash" ? { tendered: cents(str(v.tendered ?? v.amount).replace(".", ",")) } : {}) }), "Kassieren");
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
      { sums: [...(one ? [] : [...rates.values()]).flatMap((x) => [{ label: `Netto ${amount(x.rate)} %`, value: money(x.net) }, { label: `MwSt. ${amount(x.rate)} %`, value: money(x.tax) }]), { label: "GESAMT EUR", value: money(r.gross), strong: true }] },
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
          { title: "Beleg", facts: [["Zeit", stamp(r.finishedAt)], ["Bediener", r.operator], ["Kunde", r.partnerName], ["Rechnung", r.invoiceNumber], ["TSE", r.tse.state === "signed" ? "Signiert" : r.training ? "Übungsbetrieb" : "Ohne Signatur"]] },
          { title: "Zahlung", facts: [["Zahlart", r.payments.map((p) => `${word(METHOD, p.method)} ${money(p.amount)}`).join(", ")], ["Gegeben", money(r.tendered)], ["Rückgeld", money(r.change)], r.voidedBy ? ["Storniert mit", String(r.voidedBy), S.bad] : null, r.reversesNumber ? ["Zu Beleg", String(r.reversesNumber)] : null] },
        ] },
        { head: "Positionen" }, { table: [{ title: "Pos", width: 3 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Menge", width: 10, right: true }, { title: "Betrag", width: 12, right: true }], rows: r.lines.map((l) => [String(l.position), `${l.name}${l.serials.length ? ` SN ${l.serials.join(", ")}` : ""}`, `${amount(l.quantity)} ${l.unit}`, money(l.gross)]) },
        { sum: [...(isZero(r.discount) ? [] : [["Rabatt enthalten", money(r.discount)] as [string, string]]), ["Gesamt EUR", money(r.gross), S.strong]] }, ...notes(["Bemerkung", r.note]),
      ] }],
      actions: [
        { key: "f2", label: "Drucken", run: () => printReceipt(app, id, true) }, { key: "f3", label: "E-Mail", run: () => mailReceipt(app, r) },
        ...(r.returnable ? [{ key: "f6", label: "Rückgabe", run: async (v: RecordView) => {
          const left = r.lines.filter((l) => l.left && compare(l.left, "0") > 0), line = left.length === 1 ? left[0] : await app.choose("Was kommt zurück?", left.map((l) => ({ label: l.name, hint: `${amount(l.left)} ${l.unit}`, value: l })));
          if (!line) return;
          const serial = line.serials.length > 1 ? await app.choose("Seriennummer", line.serials.map((n) => ({ label: n, value: n }))) : line.serials[0], newId = crypto.randomUUID();
          if (line.serials.length && !serial) return;
          const done = await app.form(`Rückgabe: ${line.name}`, [...(serial ? [] : [{ key: "quantity", label: "Menge", kind: "number" as const, required: true, value: line.left }]), reason, goods, { key: "payment", label: "Geld zurück", kind: "select", required: true, options: [{ id: "cash", name: "Bar" }, { id: "card", name: "Karte" }] }], (x) => app.api.call<Receipt>("PUT", `${C}/registers/${register.id}/receipts/${newId}/return`, { receiptId: id, reason: x.reason, goods: x.goods, payment: x.payment, items: [{ position: line.position, quantity: serial ? "1" : x.quantity, ...(serial ? { serials: [serial] } : {}) }] }), "Zurücknehmen");
          if (done) { app.say(`Rückgabe gebucht, Beleg ${done.number}: ${money(done.gross)} EUR.`, "good"); await v.refresh(app); }
        } }] : []),
        ...(r.voidable ? [{ key: "f8", label: "Storno", run: async (v: RecordView) => { const newId = crypto.randomUUID(), done = await app.form("Beleg stornieren", [reason, goods], (x) => app.api.call<Receipt>("PUT", `${C}/registers/${register.id}/receipts/${newId}/void`, { receiptId: id, ...x }), "Stornieren"); if (done) { app.say(`Storniert mit Beleg ${done.number}.`, "good"); await v.refresh(app); } } }] : []),
      ],
    };
  });
}
