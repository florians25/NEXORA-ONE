import { Line, type App, type View } from "./app.ts";
import type { Key } from "./keys.ts";
import { chars, fit, S, type Screen } from "./screen.ts";
import { scan } from "./modules/scan.ts";
import { SEARCH, str, word } from "./format.ts";
import { canOpen, open } from "./modules/open.ts";
import { calculator } from "./modules/calc.ts";
import { openCash } from "./modules/cash.ts";
import { dispatch } from "./modules/dispatch.ts";
import { incomingList, invoiceList, openItems } from "./modules/finance.ts";
import { assetList, cashReport, changeList, contractList, dayView, knowledge, projectList } from "./modules/more.ts";
import { newServiceOrder, serviceOrders } from "./modules/orders.ts";
import { newPartner, partnerList } from "./modules/partners.ts";
import { intake, repairList } from "./modules/repairs.ts";
import { newOrder, newQuote, orderList, quoteList } from "./modules/sales.ts";
import { countList, posting, productList, serialList } from "./modules/stock.ts";
import { claimList, deliveryList, newPurchase, purchaseList, receivable } from "./modules/supply.ts";
import { newTicket, ticketList } from "./modules/tickets.ts";
import { callList, followUps, noteCall, startTimer, times } from "./modules/time.ts";
import { loadConfig, saveConfig } from "./config.ts";
import { setupPrinter } from "./output.ts";
import { recents } from "./record.ts";
import { choosePin } from "./start.ts";

interface Item { no: string; label: string; need: string; run: (app: App) => Promise<unknown>; count?: { set: string; filter: string } }
export interface Group { title: string; items: Item[] }
const live = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected' and Status ne 'resolved'";
const today = (app: App) => dayView(app, { tickets: () => ticketList(app), orders: () => serviceOrders(app), repairs: () => repairList(app), items: () => openItems(app), dispatch: () => dispatch(app), follow: () => followUps(app), stock: () => productList(app), purchase: () => purchaseList(app) });
export const MENU: Group[] = [
  { title: "SERVICE", items: [
    { no: "1", label: "Tickets", need: "ticket.read", run: (a) => ticketList(a), count: { set: "Tickets", filter: live } }, { no: "2", label: "Ticket erfassen", need: "ticket.create", run: (a) => newTicket(a) },
    { no: "3", label: "Serviceaufträge", need: "order.read", run: (a) => serviceOrders(a), count: { set: "ServiceOrders", filter: "Status ne 'completed' and Status ne 'closed' and Status ne 'cancelled'" } }, { no: "4", label: "Auftrag erfassen", need: "order.write", run: (a) => newServiceOrder(a) },
    { no: "5", label: "Einsatzplan", need: "order.internal", run: dispatch }, { no: "6", label: "Anrufe", need: "ticket.internal", run: callList }, { no: "7", label: "Rückrufe", need: "ticket.internal", run: followUps }, { no: "8", label: "Tagesübersicht", need: "ticket.read", run: today },
  ] },
  { title: "KUNDEN", items: [
    { no: "11", label: "Geschäftspartner", need: "partner.read", run: (a) => partnerList(a) }, { no: "12", label: "Partner anlegen", need: "partner.write", run: newPartner }, { no: "13", label: "Verträge", need: "contract.internal", run: (a) => contractList(a) },
    { no: "14", label: "Projekte", need: "project.internal", run: (a) => projectList(a) }, { no: "15", label: "Wissen", need: "knowledge.read", run: (a) => knowledge(a) }, { no: "16", label: "Änderungen", need: "change.read", run: changeList },
  ] },
  { title: "WERKSTATT", items: [
    { no: "21", label: "Reparaturen", need: "repair.read", run: (a) => repairList(a), count: { set: "Repairs", filter: "Status ne 'closed' and Status ne 'cancelled' and Status ne 'handed_over'" } }, { no: "22", label: "Geräteannahme", need: "repair.write", run: (a) => intake(a) },
    { no: "23", label: "Geräte", need: "ci.read", run: (a) => assetList(a) }, { no: "24", label: "Reklamationen", need: "stock.read", run: (a) => claimList(a), count: { set: "Claims", filter: "Open eq true" } },
  ] },
  { title: "VERKAUF", items: [
    { no: "31", label: "Angebote", need: "sales.read", run: (a) => quoteList(a) }, { no: "32", label: "Angebot erfassen", need: "sales.write", run: (a) => newQuote(a) }, { no: "33", label: "Kundenaufträge", need: "sales.read", run: (a) => orderList(a) }, { no: "34", label: "Auftrag erfassen", need: "sales.write", run: (a) => newOrder(a) }, { no: "35", label: "Lieferungen", need: "stock.read", run: (a) => deliveryList(a) },
  ] },
  { title: "KASSE", items: [{ no: "41", label: "Barverkauf", need: "cash.sell", run: openCash }, { no: "42", label: "Kassenbericht", need: "cash.sell", run: cashReport }] },
  { title: "LAGER", items: [
    { no: "51", label: "Artikel & Bestand", need: "stock.read", run: (a) => productList(a) }, { no: "52", label: "Wareneingang", need: "stock.write", run: receivable }, { no: "53", label: "Umlagern", need: "stock.write", run: (a) => posting(a, "transfer") }, { no: "54", label: "Seriennummern", need: "stock.read", run: (a) => serialList(a) }, { no: "55", label: "Inventur", need: "stock.read", run: countList },
  ] },
  { title: "EINKAUF", items: [{ no: "61", label: "Bestellungen", need: "purchase.read", run: (a) => purchaseList(a) }, { no: "62", label: "Bestellung erfassen", need: "purchase.write", run: newPurchase }] },
  { title: "FINANZEN", items: [
    { no: "71", label: "Rechnungen", need: "invoice.internal", run: (a) => invoiceList(a) }, { no: "72", label: "Offene Posten", need: "finance.read", run: openItems }, { no: "73", label: "Eingangsrechnungen", need: "purchase.read", run: (a) => incomingList(a), count: { set: "SupplierInvoices", filter: "Status eq 'received' or Status eq 'review'" } },
  ] },
  { title: "ZEITEN", items: [{ no: "81", label: "Meine Woche", need: "time.read", run: times }, { no: "82", label: "Uhr starten", need: "time.track", run: (a) => startTimer(a) }] },
  { title: "PERSÖNLICH", items: [{ no: "91", label: "PIN zum Entsperren", need: "cash.sell", run: choosePin }, { no: "92", label: "Formulardrucker", need: "", run: setupPrinter }, { no: "93", label: "Rechner", need: "", run: calculator }] },
];
const allowed = (app: App, i: Item) => !i.need || app.api.may(i.need);
/** Favoriten gehören zur Person im Mandanten, nicht zum Rechner */
const mine = (app: App) => `${app.api.session?.tenant.id ?? ""}/${app.api.session?.displayName ?? ""}`;

/** Umschalt+F-Taste: von überall, das offene Fenster bleibt darunter liegen */
const JUMP: { key: string; no?: string; label: string; need: string; run: (app: App) => unknown }[] = [
  { key: "f2", label: "Ticket erfassen", need: "ticket.create", run: (a) => newTicket(a) }, { key: "f3", label: "Suchen", need: "", run: async (a) => { const q = await a.form("Suchen", [{ key: "q", label: "Suchwort, Nummer", required: true, max: 100 }], async (v) => str(v.q), "Suchen"); if (q) await search(a, q); } },
  { key: "f4", label: "Geschäftspartner", need: "partner.read", run: (a) => partnerList(a) }, { key: "f5", label: "Tickets", need: "ticket.read", run: (a) => ticketList(a) },
  { key: "f6", label: "Barverkauf", need: "cash.sell", run: (a) => (a.stack.some((v) => v.title.startsWith("Kasse")) ? a.say("Die Kasse ist schon offen. Esc führt zurück.") : openCash(a)) },
  { key: "f7", label: "Anruf notieren", need: "ticket.create", run: noteCall }, { key: "f8", label: "Rechner", need: "", run: calculator }, { key: "f9", label: "Artikel & Bestand", need: "stock.read", run: (a) => productList(a) },
];
export async function hotkey(app: App, name: string): Promise<void> {
  if (name !== "f1" && name !== "k") { const j = JUMP.find((x) => x.key === name); if (j && (!j.need || app.api.may(j.need))) await j.run(app); else app.say("Diese Taste ist nicht belegt. Umschalt+F1 zeigt alle."); return; }
  const last = recents(app).slice(0, 12), run = await app.choose<() => unknown>("Springen", [...JUMP.filter((j) => !j.need || app.api.may(j.need)).map((j) => ({ label: j.label, hint: `Umschalt+${j.key.toUpperCase()}`, value: () => j.run(app) })), ...last.map((r) => ({ label: r.title, hint: "zuletzt", value: r.again }))]);
  await run?.();
}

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
  keys() { return [{ key: "enter", label: "Ausführen" }, { key: "f1", label: "Hilfe" }, { key: "f2", label: "Favorit" }, { key: "f3", label: "Suchen" }, { key: "f5", label: "Zahlen neu", minor: true }, ...(this.pages > 1 ? [{ key: "f8", label: "Seite" }] : []), { key: "f11", label: "Sperren" }, { key: "f12", label: "Abmelden" }]; }
  draw(s: Screen) {
    const height = s.height - 3, cols = 3, w = Math.floor((s.width - 3) / cols), room = height - 4;
    s.box(0, 1, s.width, height, S.frame, "Hauptmenü");
    let col = 0, y = 0; this.places.clear();
    const cells: { page: number; x: number; y: number; g?: Group; i?: Item }[] = [];
    for (const g of this.groups) {
      if (y && y + g.items.length + 1 > room) { col++; y = 0; }
      cells.push({ page: Math.floor(col / cols), x: 2 + (col % cols) * w, y: y++, g });
      for (const i of g.items) { const page = Math.floor(col / cols); this.places.set(i, page); cells.push({ page, x: 2 + (col % cols) * w, y: y++, i }); }
      y++;
    }
    this.pages = Math.floor(col / cols) + 1; this.page = Math.min(this.page, this.pages - 1);
    for (const c of cells.filter((x) => x.page === this.page)) {
      const at = 2 + c.y;
      if (c.g) { s.put(c.x, at, `── ${c.g.title} `.padEnd(w - 2, "─"), S.label); continue; }
      const i = c.i!, focus = this.flat[this.at] === i, n = this.counts.get(i.no), t = n ? String(n) : "";
      if (focus) s.fill(c.x, at, w - 2, 1, S.select);
      s.put(c.x, at, i.no.padStart(2), focus ? S.select : S.strong); s.put(c.x + 3, at, fit(i.label, w - 6 - t.length), focus ? S.select : S.text);
      if (t) s.put(c.x + w - 2 - t.length, at, t, focus ? S.select : S.good);
    }
    s.rule(0, height - 2, s.width, S.frame);
    const label = "Auswahl, Nummer oder Suche: ", page = this.pages > 1 ? `Seite ${this.page + 1} von ${this.pages}` : "";
    s.put(2, height - 1, label, S.strong);
    this.line.draw(s, 2 + chars(label).length, height - 1, Math.min(44, s.width - chars(label).length - 20), S.field, true);
    s.put(s.width - page.length - 2, height - 1, page, S.label);
  }
  private focus(n: number) { this.at = n; const i = this.flat[n]; if (i) this.page = this.places.get(i) ?? 0; }
  async key(k: Key, app: App) {
    const n = this.flat.length, turn = (d: number) => { this.page = (this.page + d + this.pages) % this.pages; this.at = -1; };
    if (k.name === "f12") { if (await app.confirm("Abmelden?", "Abmelden")) app.close(this, "logout"); return; }
    if (k.name === "f5") return this.start(app);
    if (k.name === "f1") { await app.message("Hilfe", HELP); return; }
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
      if (q) return search(app, q);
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
const HELP = `Alles geht mit der Tastatur.

Im Hauptmenü die Nummer tippen und Enter drücken. Eine Belegnummer (Ticket, Auftrag, Rechnung …) öffnet den Vorgang direkt, ebenso ein gescannter Strichcode; jedes andere Wort sucht überall. F2 legt einen Menüpunkt zu den Favoriten.

In Listen: tippen und Enter sucht, Pfeiltasten wählen, Enter öffnet, F9 filtert. Ein gescannter Beleg öffnet sich auch hier.
In Akten: 1 bis 9 oder Pfeil rechts und links wechseln die Reiter, F9 zeigt weitere Schritte.
In Masken: Enter oder Pfeil runter geht weiter, F4 zeigt die Auswahl, F10 speichert.
F12 druckt jede Liste und jeden Vorgang: auf dem Formulardrucker, als PDF oder am Bildschirm.
Bei Datumsfeldern: H = heute, M = morgen, +7 = in einer Woche.
Esc geht immer einen Schritt zurück. Strg+C beendet das Programm.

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
