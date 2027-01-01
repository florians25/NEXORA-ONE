import { dialog, Line, type App, type View } from "./app.ts";
import { blanks } from "./modules/blanks.ts";
import type { Key } from "./keys.ts";
import { chars, fit, S, type Screen } from "./screen.ts";
import { scan } from "./modules/scan.ts";
import { SEARCH, str, word } from "./format.ts";
import { newArticle } from "./modules/article.ts";
import { canOpen, open } from "./modules/open.ts";
import { calculator } from "./modules/calc.ts";
import { openCash, openReceipt, openSeller, slipList } from "./modules/cash.ts";
import { coupons } from "./modules/coupon.ts";
import { promotions, scanList } from "./modules/promotion.ts";
import { articleInfo, pickups, purchases, shopOrders, shopPrices, vouchers } from "./modules/shop.ts";
import { demandList } from "./modules/demand.ts";
import { documentList, dunningList } from "./modules/archive.ts";
import { dispatch } from "./modules/dispatch.ts";
import { incomingList, invoiceList, openItems } from "./modules/finance.ts";
import { materialList, newMaterial } from "./modules/materials.ts";
import { assetList, cashReport, changeList, contractList, dayView, knowledge, projectList } from "./modules/more.ts";
import { newServiceOrder, serviceOrders } from "./modules/orders.ts";
import { newPartner, partnerList } from "./modules/partners.ts";
import { intake, repairList } from "./modules/repairs.ts";
import { newOrder, newQuote, orderList, quoteList } from "./modules/sales.ts";
import { countList, posting, productList, serialList } from "./modules/stock.ts";
import { claimList, deliveryList, newClaim, newPurchase, purchaseList, receivable } from "./modules/supply.ts";
import { newTicket, ticketList } from "./modules/tickets.ts";
import { callList, followUps, noteCall, startTimer, times } from "./modules/time.ts";
import { agreementList, inquiryList } from "./modules/sourcing.ts";
import { chooseFont } from "./window.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { setupPrinter } from "./output.ts";
import { recents } from "./record.ts";
import { choosePin } from "./start.ts";

export interface Item { no: string; /** Kürzel, von überall mit / */ code: string; label: string; need: string; /** Listen nehmen ein Suchwort an */ run: (app: App, q?: string) => Promise<unknown>; count?: { set: string; filter: string } }
export interface Group { title: string; items: Item[] }
const live = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected' and Status ne 'resolved'";
const today = (app: App) => dayView(app, { tickets: () => ticketList(app), orders: () => serviceOrders(app), repairs: () => repairList(app), items: () => openItems(app), dispatch: () => dispatch(app), follow: () => followUps(app), stock: () => productList(app), purchase: () => purchaseList(app) });
const cash = async (a: App) => { if (a.stack.some((v) => v.title.startsWith("Kasse"))) a.say("Die Kasse ist schon offen. Esc führt zurück."); else await openCash(a); };
export const MENU: Group[] = [
  { title: "SERVICE", items: [
    { no: "1", code: "TI", label: "Tickets", need: "ticket.read", run: (a, q) => ticketList(a, q), count: { set: "Tickets", filter: live } }, { no: "2", code: "TN", label: "Ticket erfassen", need: "ticket.create", run: (a) => newTicket(a) },
    { no: "3", code: "SA", label: "Serviceaufträge", need: "order.read", run: (a, q) => serviceOrders(a, q), count: { set: "ServiceOrders", filter: "Status ne 'completed' and Status ne 'closed' and Status ne 'cancelled'" } }, { no: "4", code: "SN", label: "Auftrag erfassen", need: "order.write", run: (a) => newServiceOrder(a) },
    { no: "5", code: "EP", label: "Einsatzplan", need: "order.internal", run: dispatch }, { no: "6", code: "TE", label: "Anrufe", need: "ticket.internal", run: callList }, { no: "7", code: "WV", label: "Rückrufe", need: "ticket.internal", run: followUps }, { no: "8", code: "HT", label: "Tagesübersicht", need: "ticket.read", run: today },
    { no: "9", code: "MF", label: "Materialbedarf", need: "ticket.read", run: (a, q) => materialList(a, q), count: { set: "Tickets", filter: `Type eq 'material' and ${live}` } }, { no: "10", code: "MN", label: "Material anfordern", need: "ticket.create", run: (a) => newMaterial(a) },
  ] },
  { title: "KUNDEN", items: [
    { no: "11", code: "GP", label: "Geschäftspartner", need: "partner.read", run: (a, q) => partnerList(a, q) }, { no: "12", code: "GN", label: "Partner anlegen", need: "partner.write", run: newPartner }, { no: "13", code: "VT", label: "Verträge", need: "contract.internal", run: (a, q) => contractList(a, q) },
    { no: "14", code: "PJ", label: "Projekte", need: "project.internal", run: (a, q) => projectList(a, q) }, { no: "15", code: "WI", label: "Wissen", need: "knowledge.read", run: (a, q) => knowledge(a, q) }, { no: "16", code: "AE", label: "Änderungen", need: "change.read", run: (a) => changeList(a) }, { no: "17", code: "DO", label: "Dokumente", need: "document.read", run: (a, q) => documentList(a, q) }, { no: "18", code: "VD", label: "Vordrucke", need: "", run: blanks },
  ] },
  { title: "WERKSTATT", items: [
    { no: "21", code: "RP", label: "Reparaturen", need: "repair.read", run: (a, q) => repairList(a, q), count: { set: "Repairs", filter: "Status ne 'closed' and Status ne 'cancelled' and Status ne 'handed_over'" } }, { no: "22", code: "GA", label: "Geräteannahme", need: "repair.write", run: (a) => intake(a) },
    { no: "23", code: "GE", label: "Geräte", need: "ci.read", run: (a, q) => assetList(a, q) }, { no: "24", code: "RK", label: "Reklamationen", need: "stock.read", run: (a, q) => claimList(a, q), count: { set: "Claims", filter: "Open eq true" } }, { no: "25", code: "RA", label: "Reklamation anlegen", need: "stock.read", run: (a) => newClaim(a) },
  ] },
  { title: "VERKAUF", items: [
    { no: "31", code: "AG", label: "Angebote", need: "sales.read", run: (a, q) => quoteList(a, q) }, { no: "32", code: "NA", label: "Angebot erfassen", need: "sales.write", run: (a) => newQuote(a) }, { no: "33", code: "AU", label: "Kundenaufträge", need: "sales.read", run: (a, q) => orderList(a, q) }, { no: "34", code: "KN", label: "Auftrag erfassen", need: "sales.write", run: (a) => newOrder(a) }, { no: "35", code: "LF", label: "Lieferungen", need: "stock.read", run: (a, q) => deliveryList(a, q) },
    { no: "36", code: "AN", label: "Aktionen im Laden", need: "cash.sell", run: (a, q) => promotions(a, q) }, { no: "37", code: "SL", label: "Scanliste mit PLU", need: "cash.sell", run: (a) => scanList(a) }, { no: "38", code: "CP", label: "Coupons, Werbetexte", need: "cash.sell", run: (a, q) => coupons(a, q) },
  ] },
  { title: "KASSE", items: [
    { no: "41", code: "KA", label: "Barverkauf", need: "cash.sell", run: cash }, { no: "42", code: "KB", label: "Kassenbericht", need: "cash.sell", run: cashReport }, { no: "43", code: "VK", label: "Verkäuferplatz", need: "cash.sell", run: (a) => openSeller(a) }, { no: "44", code: "AK", label: "Artikelauskunft", need: "cash.sell", run: (a, q) => articleInfo(a, q) },
    { no: "45", code: "KZ", label: "Kaufzettel", need: "cash.sell", run: (a, q) => slipList(a, q) }, { no: "46", code: "KD", label: "Kundenbestellungen", need: "cash.sell", run: (a, q) => shopOrders(a, q) }, { no: "47", code: "WA", label: "Warenausgabe", need: "cash.sell", run: (a, q) => pickups(a, q) }, { no: "48", code: "GU", label: "Gutscheine", need: "cash.sell", run: (a, q) => vouchers(a, q) },
    { no: "49", code: "LP", label: "Ladenpreise", need: "cash.sell", run: (a, q) => shopPrices(a, q) }, { no: "40", code: "NW", label: "Kaufnachweis suchen", need: "cash.sell", run: (a, q) => purchases(a, openReceipt, q) },
  ] },
  { title: "LAGER", items: [
    { no: "51", code: "AR", label: "Artikel & Bestand", need: "stock.read", run: (a, q) => productList(a, q) }, { no: "52", code: "WE", label: "Wareneingang", need: "stock.write", run: receivable }, { no: "53", code: "UM", label: "Umlagern", need: "stock.write", run: (a) => posting(a, "transfer") }, { no: "54", code: "SR", label: "Seriennummern", need: "stock.read", run: (a, q) => serialList(a, q) }, { no: "55", code: "IV", label: "Inventur", need: "stock.read", run: countList }, { no: "56", code: "AA", label: "Artikel anlegen", need: "product.write", run: async (a) => { const id = await newArticle(a); if (id) await open(a, "product", id); } },
  ] },
  { title: "EINKAUF", items: [{ no: "61", code: "BE", label: "Bestellungen", need: "purchase.read", run: (a, q) => purchaseList(a, q) }, { no: "62", code: "BN", label: "Bestellung erfassen", need: "purchase.write", run: newPurchase }, { no: "63", code: "BV", label: "Bestellvorschläge", need: "stock.read", run: (a, q) => demandList(a, q), count: { set: "PurchaseRequests", filter: "Status eq 'open'" } }, { no: "64", code: "LA", label: "Lieferantenanfragen", need: "purchase.read", run: (a, q) => inquiryList(a, q) }, { no: "65", code: "RV", label: "Rahmenverträge", need: "purchase.read", run: (a, q) => agreementList(a, q) }] },
  { title: "FINANZEN", items: [
    { no: "71", code: "RG", label: "Rechnungen", need: "invoice.internal", run: (a, q) => invoiceList(a, q) }, { no: "72", code: "OP", label: "Offene Posten", need: "finance.read", run: openItems }, { no: "73", code: "ER", label: "Eingangsrechnungen", need: "purchase.read", run: (a, q) => incomingList(a, q), count: { set: "SupplierInvoices", filter: "Status eq 'received' or Status eq 'review'" } }, { no: "74", code: "MA", label: "Mahnungen", need: "finance.read", run: (a) => dunningList(a) },
  ] },
  { title: "ZEITEN", items: [{ no: "81", code: "ZE", label: "Meine Woche", need: "time.read", run: times }, { no: "82", code: "UH", label: "Zeit starten, beenden", need: "time.track", run: (a) => startTimer(a) }] },
  { title: "PERSÖNLICH", items: [{ no: "91", code: "PC", label: "PIN zum Entsperren", need: "cash.sell", run: choosePin }, { no: "92", code: "DR", label: "Drucker", need: "", run: setupPrinter }, { no: "93", code: "RN", label: "Rechner", need: "", run: calculator }, { no: "94", code: "SG", label: "Schriftgröße", need: "", run: chooseFont }] },
];
const allowed = (app: App, i: Item) => !i.need || app.api.may(i.need);
/** Favoriten gehören zur Person im Mandanten, nicht zum Rechner */
const mine = (app: App) => `${app.api.session?.tenant.id ?? ""}/${app.api.session?.displayName ?? ""}`;

/** Umschalt+F-Taste: von überall, das offene Fenster bleibt darunter liegen */
const JUMP: { key: string; no?: string; label: string; need: string; run: (app: App) => unknown }[] = [
  { key: "f2", label: "Ticket erfassen", need: "ticket.create", run: (a) => newTicket(a) }, { key: "f3", label: "Suchen", need: "", run: async (a) => { const q = await a.form("Suchen", [{ key: "q", label: "Suchwort, Nummer", required: true, max: 100 }], async (v) => str(v.q), "Suchen"); if (q) await search(a, q); } },
  { key: "f4", label: "Geschäftspartner", need: "partner.read", run: (a) => partnerList(a) }, { key: "f5", label: "Tickets", need: "ticket.read", run: (a) => ticketList(a) },
  { key: "f6", label: "Barverkauf", need: "cash.sell", run: cash },
  { key: "f7", label: "Anruf notieren", need: "ticket.create", run: noteCall }, { key: "f8", label: "Rechner", need: "", run: calculator }, { key: "f9", label: "Artikel & Bestand", need: "stock.read", run: (a) => productList(a) },
];
export async function hotkey(app: App, name: string): Promise<void> {
  if (!["f1", "k", "/"].includes(name)) { const j = JUMP.find((x) => x.key === name); if (j && (!j.need || app.api.may(j.need))) await j.run(app); else app.say("Diese Taste ist nicht belegt. Umschalt+F1 zeigt alle."); return; }
  const go = await app.open(new JumpView(app));
  await go?.();
}
/** Kürzel, Kürzel mit Nummer oder Suchwort, Menünummer, Belegnummer, Suchwort: überall dieselbe Eingabe */
export async function command(app: App, text: string): Promise<void> {
  const q = text.trim().replace(/^\/+\s*/, ""), items = MENU.flatMap((g) => g.items).filter((i) => allowed(app, i));
  if (!q) return;
  if (q === "?") { await codes(app); return; }
  const m = /^([a-zäöü]{2})(?:\s+(.+)|(\d.*))?$/i.exec(q), item = items.find((i) => i.no === q) ?? (m ? items.find((i) => i.code === m[1]!.toUpperCase()) : undefined), rest = item?.no === q ? "" : (m?.[2] ?? m?.[3] ?? "").trim();
  if (!item || (rest && !item.run.length)) return search(app, q);
  if (!rest) { await item.run(app); return; }
  // „TI 1000123“ öffnet das Ticket, „TI Drucker“ die Liste mit diesem Suchwort
  if (/^\d{4,}/.test(rest) && (await scan(app, rest))) return;
  if (item.run.length > 1) await item.run(app, rest); else await search(app, q);
}
const codes = async (app: App) => {
  const run = await app.choose("Kürzel", MENU.flatMap((g) => g.items).filter((i) => allowed(app, i)).map((i) => ({ label: `${i.code}  ${i.label}`, hint: i.no, key: "", value: i })), "In jeder Maske: / und das Kürzel. Mit Nummer öffnet es den Vorgang.");
  await run?.run(app);
};
/** Sprungzeile über jeder Maske: zeigt beim Tippen, was passt; ohne Eingabe das zuletzt Geöffnete */
class JumpView implements View<() => unknown> {
  title = "Springen"; overlay = true; line = new Line(); at = -1; done?: (r: (() => unknown) | undefined) => void; private all: { label: string; hint: string; find: string; run: () => unknown }[]; private last: { label: string; hint: string; run: () => unknown }[];
  constructor(app: App) {
    this.all = MENU.flatMap((g) => g.items).filter((i) => allowed(app, i)).map((i) => { const key = JUMP.find((j) => j.label === i.label)?.key; return { label: `${i.code}  ${i.label}`, hint: key ? `Umschalt+${key.toUpperCase()}` : i.no, find: `${i.code} ${i.label}`.toLowerCase(), run: () => i.run(app) }; });
    this.last = recents(app).slice(0, 12).map((r) => ({ label: r.title, hint: "zuletzt", run: r.again }));
  }
  idle() { return false; }
  private get hits() { const q = this.line.value.trim().toLowerCase(); return (q ? [...this.all.filter((x) => x.find.startsWith(q)), ...this.all.filter((x) => !x.find.startsWith(q) && x.find.includes(q)), ...this.last.filter((x) => x.label.toLowerCase().includes(q))] : this.last.length ? this.last : this.all).slice(0, 12); }
  keys() { return [{ key: "enter", label: "Los" }, { key: "↓", label: "Auswählen" }, { key: "?", label: "Alle Kürzel" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const hits = this.hits, w = Math.min(s.width - 6, 70), d = dialog(s, "Springen", w, 18);
    s.put(d.x, d.y + 1, "/", S.dialogStrong); this.line.draw(s, d.x + 2, d.y + 1, d.width - 2, S.dialogSelect, true);
    hits.forEach((h, i) => { const style = i === this.at ? S.dialogSelect : S.dialog, y = d.y + 3 + i; if (i === this.at) s.fill(d.x - 1, y, d.width + 2, 1, style); s.put(d.x, y, fit(h.label, d.width - h.hint.length - 2), style); s.put(d.x + d.width - h.hint.length, y, h.hint, style); });
    if (!hits.length) s.put(d.x, d.y + 3, "Enter sucht überall danach.", S.dialog);
  }
  key(k: Key, app: App) {
    const hits = this.hits, q = this.line.value;
    if (k.name === "esc") return app.close(this);
    if (k.name === "down") { this.at = Math.min(hits.length - 1, this.at + 1); return; }
    if (k.name === "up") { this.at = Math.max(-1, this.at - 1); return; }
    if (k.name === "enter") { const hit = this.at >= 0 ? hits[this.at]?.run : undefined; if (hit || q.trim()) app.close(this, hit ?? (() => command(app, q))); return; }
    if (this.line.key(k)) this.at = -1;
  }
}

/** Ab dieser Spaltenbreite stehen die Kürzel mit im Menü */
const CODED = 33;
/** Hauptmenü mit einer Eingabezeile: Menünummer, Belegnummer oder Suchwort */
export class MenuView implements View<"logout"> {
  title = "Hauptmenü"; line = new Line(); counts = new Map<string, number>(); at = -1; page = 0; done?: (r: "logout" | undefined) => void; groups: Group[] = [];
  private flat: Item[] = []; private pages = 1; private places = new Map<Item, number>();
  private arrange(app: App) {
    const all = MENU.map((g) => ({ ...g, items: g.items.filter((i) => allowed(app, i)) })).filter((g) => g.items.length), known = all.flatMap((g) => g.items);
    // Kopien, damit derselbe Punkt oben und in seiner Gruppe einzeln wählbar bleibt
    const liked = (loadConfig().favorites?.[mine(app)] ?? []).flatMap((no) => known.filter((i) => i.no === no)).map((i) => ({ ...i }));
    this.groups = [...(liked.length ? [{ title: "FAVORITEN", items: liked }] : []), ...all]; this.flat = this.groups.flatMap((g) => g.items);
  }
  async start(app: App) {
    this.arrange(app); app.draw();
    const ask = MENU.flatMap((g) => g.items).filter((i) => i.count && allowed(app, i));
    await Promise.all(ask.map(async (i) => { const r = await app.api.list(i.count!.set, { filter: i.count!.filter, top: 1, count: true, select: "ID" }).catch(() => null); if (r) this.counts.set(i.no, r.count); }));
    app.draw();
  }
  idle() { return !this.line.value; }
  keys() { return [{ key: "enter", label: "Ausführen" }, { key: "/", label: "Springen" }, { key: "f1", label: "Hilfe" }, { key: "f2", label: "Favorit" }, { key: "f3", label: "Suchen" }, { key: "f5", label: "Zahlen neu", minor: true }, ...(this.pages > 1 ? [{ key: "f8", label: "Seite" }] : []), { key: "f11", label: "Sperren" }, { key: "f12", label: "Abmelden" }]; }
  draw(s: Screen) {
    const height = s.height - 3, full = height - 4, wide = (n: number) => Math.floor((s.width - 3) / n);
    const used = (max: number, space: number) => { let col = 0, y = 0; for (const g of this.groups) { if (y && y + g.items.length + 1 > max) { col++; y = 0; } y += g.items.length + 1 + space; } return col + 1; };
    // Alles auf eine Seite: am liebsten mit Kürzeln und Leerzeilen, sonst dichter, dann mit mehr Spalten. Nur kleine Fenster blättern.
    const ways = [3, 4, 5].flatMap((cols) => [1, 0].map((space) => ({ cols, space }))).filter((x) => wide(x.cols) >= 26 && used(full, x.space) <= x.cols);
    const { cols, space } = ways.find((x) => wide(x.cols) >= CODED) ?? ways[0] ?? { cols: 3, space: 1 }, w = wide(cols);
    // Auf hohen Fenstern gleichmäßig auf die Spalten verteilt statt links gestapelt
    let room = full; while (room > 12 && used(room - 1, space) <= cols) room--;
    s.box(0, 1, s.width, height, S.frame, "Hauptmenü");
    let col = 0, y = 0; this.places.clear();
    const cells: { page: number; x: number; y: number; g?: Group; i?: Item }[] = [];
    for (const g of this.groups) {
      if (y && y + g.items.length + 1 > room) { col++; y = 0; }
      cells.push({ page: Math.floor(col / cols), x: 2 + (col % cols) * w, y: y++, g });
      for (const i of g.items) { const page = Math.floor(col / cols); this.places.set(i, page); cells.push({ page, x: 2 + (col % cols) * w, y: y++, i }); }
      y += space;
    }
    this.pages = Math.floor(col / cols) + 1; this.page = Math.min(this.page, this.pages - 1);
    for (const c of cells.filter((x) => x.page === this.page)) {
      const at = 2 + c.y;
      if (c.g) { s.put(c.x, at, `── ${c.g.title} `.padEnd(w - 2, "─"), S.label); continue; }
      const i = c.i!, focus = this.flat[this.at] === i, n = this.counts.get(i.no), t = n ? String(n) : "";
      if (focus) s.fill(c.x, at, w - 2, 1, S.select);
      const coded = w >= CODED ? 3 : 0;
      s.put(c.x, at, i.no.padStart(2), focus ? S.select : S.strong); if (coded) s.put(c.x + 3, at, i.code, focus ? S.select : S.dim); s.put(c.x + 3 + coded, at, fit(i.label, w - 6 - coded - t.length), focus ? S.select : S.text);
      if (t) s.put(c.x + w - 2 - t.length, at, t, focus ? S.select : S.good);
    }
    s.rule(0, height - 2, s.width, S.frame);
    const label = "Kürzel, Nummer oder Suche: ", page = this.pages > 1 ? `Seite ${this.page + 1} von ${this.pages}` : "";
    s.put(2, height - 1, label, S.strong);
    this.line.draw(s, 2 + chars(label).length, height - 1, Math.min(44, s.width - chars(label).length - 20), S.field, true);
    s.put(s.width - page.length - 2, height - 1, page, S.label);
  }
  private focus(n: number) { this.at = n; const i = this.flat[n]; if (i) this.page = this.places.get(i) ?? 0; }
  async key(k: Key, app: App) {
    const n = this.flat.length, turn = (d: number) => { this.page = (this.page + d + this.pages) % this.pages; this.at = -1; };
    if (k.name === "f12") { if (await app.confirm("Abmelden?", "Abmelden")) app.close(this, "logout"); return; }
    if (k.name === "f5") return this.start(app);
    if (k.name === "f8" || k.name === "pagedown") return turn(1);
    if (k.name === "pageup") return turn(-1);
    if (k.name === "down") return this.focus(this.at < 0 ? Math.max(0, this.flat.findIndex((i) => this.places.get(i) === this.page)) : (this.at + 1) % n);
    if (k.name === "up") return this.focus((this.at <= 0 ? n : this.at) - 1);
    if (k.name === "esc") { this.line.set(""); this.at = -1; return; }
    if (k.name === "f2") {
      const item = this.line.value.trim() ? this.flat.find((i) => i.no === this.line.value.trim()) : this.flat[this.at];
      if (!item) return app.say("Erst einen Menüpunkt mit den Pfeiltasten wählen oder seine Nummer tippen, dann F2.", "bad");
      const all = loadConfig().favorites ?? {}, own = all[mine(app)] ?? [], had = own.includes(item.no);
      saveConfig({ favorites: { ...all, [mine(app)]: had ? own.filter((x) => x !== item.no) : [...own, item.no] } });
      this.line.set(""); this.at = -1; this.page = 0; this.arrange(app); app.say(had ? `${item.label} ist kein Favorit mehr.` : `${item.label} steht jetzt bei den Favoriten.`, "good"); return;
    }
    if (k.name === "enter" || k.name === "f3") {
      const q = this.line.value.trim(), item = q ? this.flat.find((i) => i.no === q) : this.flat[this.at];
      this.line.set("");
      if (item && k.name === "enter") { await item.run(app); void this.start(app); return; }
      if (q) { if (k.name === "f3") return search(app, q); await command(app, q); void this.start(app); return; }
      app.say("Bitte eine Menünummer, eine Belegnummer oder ein Suchwort eingeben.");
      return;
    }
    if (this.line.key(k)) this.at = -1;
  }
}
interface Hit { type: string; id: string; ticketId: string | null; number: string; title: string; subtitle: string; exact: boolean }
export async function search(app: App, q: string) {
  if (await scan(app, q)) return;
  const r = await app.run(() => app.api.get<{ value: Hit[] }>(`/api/v1/search?q=${encodeURIComponent(q)}`));
  if (!r) return;
  const hits = r.value.filter((h) => canOpen(h.type)), exact = hits.filter((h) => h.exact || h.number === q);
  // Nicht jede Belegart hat hier eine Maske: verschweigen wäre falsch
  const other = r.value.length - hits.length, web = other ? `${other} Treffer gibt es nur in der Weboberfläche.` : "";
  if (!hits.length) return app.say(web || `Nichts gefunden zu „${q}“.`, "bad");
  const hit = exact.length === 1 ? exact[0] : await app.choose(`Suche: ${q}`, hits.slice(0, 35).map((h) => ({ label: `${word(SEARCH, h.type)}  ${str(h.number)}  ${h.title}`, value: h })), web);
  if (hit) await open(app, hit.type, hit.id);
}
export const HELP = `Alles geht mit der Tastatur.

Im Hauptmenü die Nummer oder das Kürzel tippen und Enter drücken. TI öffnet die Tickets, TI 1000123 dieses Ticket, TI Drucker die Tickets mit diesem Wort; ? zeigt alle Kürzel. Eine Belegnummer (Ticket, Auftrag, Rechnung …) öffnet den Vorgang direkt, ebenso ein gescannter Strichcode; jedes andere Wort sucht überall. F2 legt einen Menüpunkt zu den Favoriten.

In jeder Maske: / in einem leeren Feld (oder Strg+K) öffnet die Sprungzeile. Was offen ist, bleibt darunter liegen, Esc führt zurück.

In Listen: tippen und Enter sucht, Pfeiltasten wählen, Enter öffnet, F9 filtert, F7 sortiert. Die Leertaste markiert, F4 bearbeitet alles Markierte in einem Zug. Ab 120 Zeichen Breite zeigt die Liste rechts eine Vorschau, Tab schaltet sie um.
In Akten: 1 bis 9 oder Pfeil rechts und links wechseln die Reiter, B zeigt den Belegfluss, F9 weitere Schritte.
In Masken: Enter oder Pfeil runter geht weiter, F4 zeigt die Auswahl, F3 wiederholt die letzte Eingabe, F1 erklärt das Feld, F10 speichert. Zahlenfelder rechnen: 3*12,50 oder 100+19%.
Bei Positionen: Artikel, Enter, Menge, Enter, Preis, Enter, fertig. 3*Nummer nimmt gleich drei, 10% beim Preis gibt Rabatt, + und - ändern die Menge, F9 kopiert, F7 und F8 verschieben.
F12 druckt jede Liste und jeden Vorgang: gleich auf den Drucker, am Bildschirm oder als PDF. Menü 92 wählt den Drucker.
Bei Datumsfeldern: H = heute, M = morgen, Mo bis So = nächster solcher Tag, +7 = in sieben Tagen, +2W = in zwei Wochen, U = Monatsende.
Größere Schrift: Alt und Plus, kleiner Alt und Minus, passend Alt und 0. Die Größe bleibt gemerkt (Menüpunkt 94).
Esc geht immer einen Schritt zurück. Das Programm endet, wenn man sein Fenster schließt.

Von überall, ohne das offene Fenster zu verlieren:
Umschalt+F1  Springen, zuletzt Geöffnetes (auch Strg+K)
Umschalt+F2  Ticket erfassen     Umschalt+F3  Suchen
Umschalt+F4  Geschäftspartner    Umschalt+F5  Tickets
Umschalt+F6  Barverkauf          Umschalt+F7  Anruf notieren
Umschalt+F8  Rechner             Umschalt+F9  Artikel & Bestand
F11          Sperren, Person wechseln

Kasse: scannen oder tippen, 3*Nummer für drei Stück, „12,50 Text“ für eine freie Position. F2 Rabatt auf die Position, F8 auf den ganzen Bon, Enter ohne Eingabe ändert die Position, F10 bar, F9 Karte, F6 parkt, F12 zeigt den Rest.
Kundenanzeige: das Programm am zweiten Bildschirm mit --anzeige starten. Mit --kasse öffnet sich nach der Anmeldung gleich die Kasse.

Es gelten dieselben Rechte wie in der Weboberfläche.`;
