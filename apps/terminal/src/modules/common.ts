import type { App, Field, View } from "../app.ts";
import { Line, today } from "../app.ts";
import type { Row } from "../api.ts";
import type { PaperBlock, PaperColumn } from "../forms.ts";
import { amount, money, price, str } from "../format.ts";
import type { Key } from "../keys.ts";
import type { RecordView } from "../record.ts";
import { fit, S, type Screen } from "../screen.ts";
import { map } from "./lookups.ts";

/** Schreiben verlangt den gelesenen Stand */
export const ifMatch = (version: unknown) => ({ "if-match": `W/"${str(version)}"` });
export const etagOf = (row: Row) => ({ "if-match": str(row["@odata.etag"]) });
/** Ein Arbeitsschritt an der offenen Akte: ausführen, melden, neu laden */
export async function step(app: App, view: RecordView | null, done: string, work: () => Promise<unknown>): Promise<boolean> {
  const ok = await app.run(async () => { await work(); return true; }, done);
  if (ok) await view?.refresh(app);
  return ok === true;
}
/** Maske, dann Schritt */
export async function ask(app: App, view: RecordView | null, title: string, fields: Field[], done: string, work: (v: Record<string, unknown>) => Promise<unknown>, action = "Speichern"): Promise<boolean> {
  const ok = await app.form(title, fields, async (v) => { await work(v); return true; }, action);
  if (ok) { app.say(done, "good"); await view?.refresh(app); }
  return ok === true;
}
export const reason = (label = "Grund"): Field => ({ key: "reason", label, kind: "long", required: true });
/** Der Versand kann im Testbetrieb stehen: dann ist die Nachricht nur aufgezeichnet */
export const mailed = (r: { status?: string; recipient?: string } | undefined, what: string) => (["queued", "sent"].includes(r?.status ?? "") ? `${what} geht an ${r?.recipient ?? "den Kunden"}.` : `Der Versand ist im Testbetrieb: ${what} wurde nur aufgezeichnet.`);

export const locations = (app: App, filter = "Active eq true") => async (q: string) =>
  (await app.api.list("StockLocations", { search: q, filter, orderby: "Code", top: 60 })).rows.map((r) => ({ id: str(r.ID), name: str(r.Name), hint: str(r.Code) }));
export const stockProducts = (app: App) => async (q: string) => {
  const r = await app.api.list("StockProducts", { search: q, filter: "Active eq true", orderby: "Number", top: 60 }), hit = r.rows.find((p) => str(p.Number) === q);
  return (hit ? [hit] : r.rows).map((p) => ({ id: str(p.ID), name: str(p.Name), hint: `${str(p.Number)}  frei ${amount(p.Available)}` }));
};
export const STATE = { available: "Frei verfügbar", blocked: "Gesperrt", defective: "Defekt" };
export const stateField = (key: string, label: string, value = "available"): Field => ({ key, label, kind: "select", required: true, value, options: map(STATE) });

/** Seriennummern scannen oder tippen, bis die Menge erreicht ist */
class SerialView implements View<string[]> {
  title = "Seriennummern"; line = new Line(); got: string[] = []; what: string; count: number; known: string[]; done?: (r: string[] | undefined) => void;
  constructor(what: string, count: number, known: string[]) { this.what = what; this.count = count; this.known = known; }
  idle() { return !this.line.value; }
  keys() { return [{ key: "enter", label: "Übernehmen" }, ...(this.known.length ? [{ key: "f4", label: "Auswahl" }] : []), { key: "f3", label: "Letzte entfernen" }, { key: "esc", label: "Abbrechen" }]; }
  draw(s: Screen) {
    const h = s.height - 3, room = h - 7, from = Math.max(0, this.got.length - room);
    s.box(0, 1, s.width, h, S.frame, "Seriennummern"); s.put(2, 2, fit(this.what, s.width - 20), S.strong); s.put(s.width - 16, 2, fit(`${this.got.length} von ${this.count}`, 14, "right"), S.strong); s.rule(0, 3, s.width, S.frame);
    this.got.slice(from).forEach((n, i) => { s.put(2, 4 + i, String(from + i + 1).padStart(3), S.dim); s.put(7, 4 + i, fit(n, s.width - 10), S.text); });
    s.rule(0, h - 2, s.width, S.frame); s.put(2, h - 1, "Seriennummer:", S.strong); this.line.draw(s, 16, h - 1, 40, S.field, true);
  }
  private take(app: App, n: string) {
    if (this.got.includes(n)) return app.say(`${n} ist schon erfasst.`, "bad");
    if (this.known.length && !this.known.includes(n)) return app.say(`${n} liegt hier nicht.`, "bad");
    this.got.push(n); this.line.set("");
    if (this.got.length >= this.count) app.close(this, this.got);
  }
  async key(k: Key, app: App) {
    if (k.name === "esc") return app.close(this);
    if (k.name === "f3") { this.got.pop(); return; }
    if (k.name === "enter") { const n = this.line.value.trim(); if (n) this.take(app, n); return; }
    if (k.name === "f4" && this.known.length) { const n = await app.choose("Seriennummer", this.known.filter((x) => !this.got.includes(x)).map((x) => ({ label: x, value: x }))); if (n) this.take(app, n); return; }
    this.line.key(k);
  }
}
/** `undefined` heißt abgebrochen. Ohne Serienführung ist die Liste leer. */
export async function serials(app: App, tracking: string, what: string, quantity: string, known: string[] = []): Promise<string[] | undefined> {
  if (tracking !== "serial") return [];
  const n = Number(quantity);
  if (!Number.isInteger(n) || n < 1) { app.say("Ware mit Seriennummern gibt es nur in ganzen Stück.", "bad"); return undefined; }
  return app.open(new SerialView(what, n, known));
}
/** Was am Lagerort liegt und gebucht werden kann */
export const serialsAt = async (app: App, productId: string, locationId?: string | null, state = "available") =>
  (await app.api.list("StockSerials", { filter: [`ProductID eq ${productId}`, "Status eq 'in_stock'", `State eq '${state}'`, ...(locationId ? [`LocationID eq ${locationId}`] : [])].join(" and "), orderby: "Number", top: 200 })).rows.map((r) => str(r.Number));

// ── Formulare ──
export interface Position { position: number; productNumber?: string | null; name: string; description?: string; quantity: string; unit: string; unitPrice?: string; netAmount?: string; discountPercent?: string; kind?: string; optional?: boolean; serials?: string[]; period?: string }
const priced: PaperColumn[] = [{ title: "Pos", width: 3, right: true }, { title: "Art-Nr", width: 10 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 8, right: true }, { title: "Einh.", width: 5, unit: true }, { title: "Preis", width: 10, right: true }, { title: "Betrag", width: 11, right: true }];
/** Kürzel wie früher auf Formularen, damit die Bezeichnung mehr Platz bekommt */
const SHORT: Record<string, string> = { Stück: "Stk", Stunde: "Std", Stunden: "Std", Monat: "Mon", Monate: "Mon", Pauschale: "Psch", pauschal: "Psch", Meter: "m", Packung: "Pkg", Karton: "Ktn", Lizenz: "Liz", Kilometer: "km" };
export const short = (unit: string) => SHORT[unit] ?? unit;
/** Positionstabelle mit Übertrag; `prices` false für Lieferschein und Arbeitszettel */
export function positions(items: Position[], prices = true): PaperBlock {
  const more = (i: Position) => [i.description, i.period, i.discountPercent && Number(i.discountPercent) ? `Rabatt ${amount(i.discountPercent)} %` : "", i.optional ? "Wahlposition, nicht in der Summe" : "", i.serials?.length ? `S/N ${i.serials.join(", ")}` : ""].filter(Boolean).join("\n");
  return { table: prices ? priced : priced.slice(0, 5), carry: prices, empty: "Keine Positionen", rows: items.map((i) => {
    const text = i.kind === "text", cells = [String(i.position), str(i.productNumber), i.name, text ? "" : amount(i.quantity), text ? "" : short(i.unit), ...(prices ? [text ? "" : price(i.unitPrice), text ? "" : i.optional ? `(${money(i.netAmount)})` : money(i.netAmount)] : [])];
    return { cells, ...(more(i) ? { more: more(i) } : {}), ...(!text && !i.optional && i.netAmount ? { amount: i.netAmount } : {}) };
  }) };
}
export const address = (...parts: unknown[]) => parts.map(str).filter(Boolean);
/** Anschrift des Hauptsitzes für Formulare, die der Server nicht selbst mit Anschrift liefert */
export async function partnerAddress(app: App, partnerId: string, siteId?: string | null): Promise<string[]> {
  if (!app.api.may("partner.read")) return [];
  const p = await app.api.one("BusinessPartners", partnerId, "Sites"), sites = (p.Sites ?? []) as Row[], s = sites.find((x) => x.ID === siteId) ?? sites.find((x) => x.IsPrimary) ?? sites[0];
  return address(p.Name, s?.Street, s && `${str(s.PostalCode)} ${str(s.City)}`.trim());
}
export const todayField = (key: string, label: string): Field => ({ key, label, kind: "date", required: true, value: today() });
