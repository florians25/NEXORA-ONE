import { add, compare, countedCash, DENOMINATIONS, isZero, localDay, negate } from "@nexora/domain";
import { ServerError } from "../api.ts";
import type { App, View } from "../app.ts";
import { dialog, Line } from "../app.ts";
import { amount, day, money, stamp, str, word } from "../format.ts";
import type { Paper } from "../forms.ts";
import type { Key } from "../keys.ts";
import { openList, type Column } from "../list.ts";
import { printOut } from "../output.ts";
import { notes, openRecord, upNext, type Block, type Fact, type RecordAction, type RecordView } from "../record.ts";
import { fit, S, type Screen } from "../screen.ts";
import { bonTarget, printReceipt } from "./bonprint.ts";
import { ifMatch, positions } from "./common.ts";
import { priceLabel } from "./stock.ts";

// Laden: Artikelauskunft, Kaufzettel, Kundenbestellung, Warenausgabe und Gutscheine. Kassiert wird in cash.ts; eine offene Kasse übergibt sich als `till`.

const C = "/api/v1/cash";
export interface SlipItem { position: number; productId: string | null; number: string; name: string; ownName: boolean; ownPrice: boolean; quantity: string; unit: string; unitGross: string; gross: string; taxClass: string | null; discountPercent: string | null; discountGross: string | null; serials: string[]; serial: boolean; available: string | null; location: string }
export interface Slip { id: string; number: string; status: string; partnerId: string | null; customerName: string; customerNumber: string | null; pickup: boolean; note: string; discountPercent: string | null; discountGross: string | null; gross: string; seller: string; createdAt: string; version: number; receipt: string | null; positions: number; items: SlipItem[] }
interface Pickup { id: string; number: string; status: string; receiptId: string; receipt: string; training: boolean; customerName: string; note: string; collectedBy: string; doneAt: string | null; doneBy: string; createdAt: string; version: number; items: { position: number; number: string; name: string; quantity: string; unit: string; serials: string[]; location: string }[] }
export interface OrderItem { id: string; productId: string | null; number: string; name: string; unit: string; serial: boolean; quantity: string; delivered: string; open: string; ready: string; onOrder: string; expectedOn: string | null }
export interface Order { id: string; number: string; partnerId: string; partnerName: string; phone: string; date: string; deliveryDate: string | null; gross: string; goods: boolean; ready: boolean; items: OrderItem[]; advances: { number: string; gross: string; open: string }[] }
interface Voucher { id: string; hint: string; training: boolean; origin: string; amount: string; balance: string; expiresOn: string; blocked: boolean; note: string; version: number; createdAt: string; receipt: string; status: string; entries: { receipt: string; kind: string; at: string; amount: string; operator: string }[] }
interface Info { plu?: string | null; regular: string | null; until: string | null; warrantyMonths: number | null; alternatives: { id: string; number: string; name: string; unit: string; available: string; gross: string }[]; id: string; number: string; name: string; description: string; unit: string; kind: string; manufacturer: string; manufacturerNumber: string; gtin: string; group: string; stocked: boolean; serial: boolean; active: boolean; forShop: boolean; gross: string; available: string | null; reserved: string | null; onOrder: string | null; locations: { code: string; name: string; quantity: string }[]; incoming: { expectedOn: string | null; quantity: string }[]; components: { number: string; name: string; quantity: string; unit: string }[] }
/** Die offene Kasse: nimmt Vorgänge aus den Listen zum Kassieren an */
export interface Till { slip(app: App, s: Slip): Promise<unknown>; collect(app: App, o: Order): Promise<unknown>; deposit(app: App, o: Order): Promise<unknown>; /** Nimmt die Kasse gerade etwas Neues an? */ free(app: App): boolean }

const SLIP: Record<string, string> = { open: "Offen", paid: "Abgegolten", cancelled: "Verworfen" }, PICKUP: Record<string, string> = { open: "Offen", done: "Ausgegeben", cancelled: "Storniert" }, VOUCHER: Record<string, string> = { active: "Gültig", empty: "Eingelöst", expired: "Abgelaufen", blocked: "Gesperrt" };
const rest = (o: Order) => add(o.gross, ...o.advances.map((a) => negate(add(a.gross, negate(a.open)))));
const paged = async <T>(app: App, path: string, q: string, skip: number, status = "") => { const r = await app.api.get<{ value: T[]; more: boolean }>(`${C}/${path}?q=${encodeURIComponent(q)}&skip=${skip}${status ? `&status=${status}` : ""}`); return { rows: r.value, count: skip + r.value.length + (r.more ? 1 : 0) }; };
/** Bondrucker, wenn einer da ist; sonst dasselbe Blatt auf A4 */
async function output(app: App, path: string, id: string, name: string, paper: () => Promise<Paper>) {
  if (bonTarget()) return printReceipt(app, id, false, false, `${C}/${path}`);
  await printOut(app, [{ name, paper }]);
}

/** Gutschein drucken. Der Code steht nur im Druck des Servers, und jeder Abruf wird dort protokolliert. Auf A4 entsteht ein Schmuckblatt zum Verschenken. */
export const printVoucher = (app: App, id: string) => output(app, "vouchers", id, "Gutschein", async () => {
  const [print, v] = await Promise.all([app.api.get<{ lines: { text?: string; barcode?: { text: string } }[] }>(`${C}/vouchers/${id}/print?format=json`), app.api.get<Voucher>(`${C}/vouchers/${id}`)]), code = print.lines.find((l) => l.barcode)?.barcode?.text ?? "";
  return {
    title: "Gutschein", code, refs: [["Ausgegeben", day(v.createdAt)], ["Gültig bis", day(v.expiresOn)]], ...(v.training ? { mark: "ÜBUNG - OHNE WERT" } : {}),
    blocks: [{ blank: 2 }, { rule: "*" }, { rule: "* " }, { blank: 2 }, { center: "G U T S C H E I N", big: true }, { blank: 2 }, { center: "im Wert von" }, { blank: 1 }, { center: `${money(v.amount)} EUR`, big: true }, { blank: 2 }, { center: "Für  ____________________________________" }, { blank: 1 }, { center: "Von  ____________________________________" }, { blank: 2 }, { rule: "* " }, { rule: "*" }, { blank: 2 },
      { center: `Code  ${code.replace(/(.{4})(?=.)/g, "$1 ")}` }, { blank: 2 }, { text: "Einlösbar für Waren und Leistungen in unserem Geschäft, auch in Teilbeträgen. Ein Restguthaben bleibt erhalten. Bitte sorgfältig aufbewahren: Der Code gilt wie Bargeld." }],
  };
});

interface Day { id: string; number: number; training: boolean; registerCode: string; registerName: string; registerSerial: string; openedAt: string; openedBy: string; opening: string; closedAt: string | null; closedBy: string; expected: string; counted: string | null; difference: string | null; note: string; denominations: Record<string, number> | null; counts: { sales: number; voids: number; aborted: number; unsigned: number; first: number | null; last: number | null }; summary: { cases: { businessCase: string; taxRate: string; net: string; tax: string; gross: string }[]; payments: { method: string; amount: string }[]; revenue: string } }
const CASE: Record<string, string> = { Umsatz: "Umsatz", Anfangsbestand: "Anfangsbestand", Geldtransit: "Geldtransit", Privateinlage: "Privateinlage", Privatentnahme: "Privatentnahme", DifferenzSollIst: "Kassendifferenz", Einzweckgutscheinkauf: "Gutschein verkauft", Mehrzweckgutscheinkauf: "Gutschein verkauft", MehrzweckgutscheinKauf: "Gutschein verkauft", MehrzweckgutscheinEinloesung: "Gutschein eingelöst", Anzahlungseinstellung: "Anzahlung erhalten", Anzahlungsaufloesung: "Anzahlung verrechnet", Forderungsaufloesung: "Rechnung bezahlt", Auszahlung: "Auszahlung", Einzahlung: "Einzahlung" };
/** Kassenabschluss mit Zählprotokoll; ohne Bondrucker auf A4 für die Ablage */
export const printShift = (app: App, id: string) => output(app, "shifts", id, "Kassenabschluss", async () => {
  const s = await app.api.get<Day>(`${C}/shifts/${id}`), pieces = Object.entries(s.denominations ?? {}).filter(([, n]) => n).sort(([a], [b]) => Number(b) - Number(a));
  return {
    title: "Kassenabschluss", number: `${s.registerCode}-${s.number}`, ...(s.training ? { mark: "ÜBUNGSBETRIEB" } : {}),
    refs: [["Kasse", `${s.registerCode} ${s.registerName}`], ["Kassentag", String(s.number)], ["Geöffnet", `${stamp(s.openedAt)} ${s.openedBy}`], ["Geschlossen", s.closedAt ? `${stamp(s.closedAt)} ${s.closedBy}` : "noch offen"], ["Belege", s.counts.first === null ? "keine" : `${s.counts.first} bis ${s.counts.last}`], ["Verkäufe", String(s.counts.sales)], ["Stornos", String(s.counts.voids)], ["Abbrüche", String(s.counts.aborted)], ["Ohne TSE", s.counts.unsigned ? String(s.counts.unsigned) : ""]],
    blocks: [{ head: "Geschäftsvorfälle" }, { table: [{ title: "Vorgang", width: 1, grow: true }, { title: "MwSt. %", width: 8, right: true }, { title: "Netto", width: 12, right: true }, { title: "Steuer", width: 11, right: true }, { title: "Brutto EUR", width: 12, right: true }], rows: s.summary.cases.map((c) => ({ cells: [CASE[c.businessCase] ?? c.businessCase, isZero(c.taxRate) ? "" : amount(c.taxRate), money(c.net), money(c.tax), money(c.gross)] })) },
      { head: "Zahlungsarten" }, { table: [{ title: "Art", width: 1, grow: true }, { title: "Betrag EUR", width: 12, right: true }], rows: s.summary.payments.map((p) => ({ cells: [{ cash: "Bar", card: "Karte" }[p.method] ?? p.method, money(p.amount)] })) },
      ...(pieces.length ? [{ head: "Zählprotokoll" }, { table: [{ title: "Wert", width: 1, grow: true }, { title: "Stück", width: 8, right: true }, { title: "Betrag EUR", width: 12, right: true }], rows: pieces.map(([v, n]) => ({ cells: [Number(v) >= 100 ? `${Number(v) / 100} EUR` : `${v} Cent`, String(n), money(countedCash({ [v]: n }))] })) }] : []),
      { sums: [{ label: "Soll in der Kasse", value: money(s.expected) }, { label: "Gezählt", value: s.counted === null ? "" : money(s.counted) }, { label: "DIFFERENZ EUR", value: money(s.difference ?? "0.00"), strong: true }] }, ...(s.note ? [{ text: `Bemerkung: ${s.note}` }] : []), { signatures: ["Gezählt: Datum, Unterschrift", "Geprüft: Datum, Unterschrift"] }],
    footer: `Kassen-Seriennummer ${s.registerSerial}`,
  };
});

// ── Artikelauskunft ──
export async function articleCard(app: App, id: string): Promise<void> {
  await openRecord(app, async () => {
    const a = await app.api.get<Info>(`${C}/products/${id}`), n = (v: string | null) => `${amount(v ?? "0")} ${a.unit}`;
    const incoming: Block[] = a.incoming.length ? [{ head: "Erwarteter Zulauf", tab: "Zulauf" }, { table: [{ title: "Erwartet am", width: 14 }, { title: "Menge", width: 12, right: true }], rows: a.incoming.map((x) => [x.expectedOn ? day(x.expectedOn) : "offen", n(x.quantity)]) }] : [];
    const places: Block[] = a.stocked ? [{ head: "Lagerplätze", tab: "Lagerplätze" }, { table: [{ title: "Platz", width: 14 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Bestand", width: 12, right: true }], rows: a.locations.map((x) => [x.code, x.name, n(x.quantity)]), empty: "Kein Bestand." }] : [];
    return {
      title: `Artikel ${a.number}`, status: { text: a.active ? (a.forShop ? "Verkauf an der Kasse" : "Nur Dienstleistung") : "Nicht mehr im Verkauf", ...(a.active && a.forShop ? {} : { tone: S.bad }) },
      tabs: [{ name: "Artikel", blocks: [{ text: a.name, tone: S.strong }, { text: "" }, { panels: [
        { title: "Verkauf", facts: [[a.until ? "Aktionspreis EUR" : "Preis EUR", money(a.gross), S.strong], ...(a.until ? [["Aktion bis", day(a.until)], ["Sonst EUR", money(a.regular ?? "")]] as Fact[] : []), ["Einheit", a.unit], ["Warengruppe", a.group], ["PLU", a.plu ?? ""], ["Seriennummer", a.serial ? "Wird beim Verkauf erfasst" : "Nein"]] },
        { title: "Verfügbarkeit", facts: a.stocked ? [["Frei", n(a.available), compare(a.available ?? "0", "0") > 0 ? S.good : S.bad], ["Reserviert", n(a.reserved)], ["Bestellt", n(a.onOrder)], ["Erwartet am", a.incoming[0]?.expectedOn ? day(a.incoming[0].expectedOn) : ""]] : [["Lager", "Ohne Bestandsführung"]] },
        { title: "Hersteller", facts: [["Hersteller", a.manufacturer], ["Teilenummer", a.manufacturerNumber], ["GTIN", a.gtin], ["Garantie", a.warrantyMonths ? `${a.warrantyMonths} Monate` : ""]] },
      ] }, ...notes(["Beschreibung", a.description]), ...(a.components.length ? [{ head: "Bestandteile", tab: "Bestandteile" }, { table: [{ title: "Artikel", width: 9 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Menge", width: 12, right: true }], rows: a.components.map((x) => [x.number, x.name, `${amount(x.quantity)} ${x.unit}`]) }] as Block[] : []), ...places, ...incoming, ...(a.alternatives.length ? [{ head: "Alternativen am Lager", tab: "Alternativen" }, { table: [{ title: "Artikel", width: 9 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Frei", width: 12, right: true }, { title: "EUR", width: 11, right: true }], rows: a.alternatives.map((x) => [x.number, x.name, `${amount(x.available)} ${x.unit}`, money(x.gross)]), open: (i: number, own: App) => articleCard(own, a.alternatives[i]!.id) }] as Block[] : [])] }],
      actions: [...(a.forShop && a.active && a.kind !== "bundle" && app.api.may("sales.write") ? [{ key: "f6", label: "Ladenpreis", run: async (v: RecordView) => { if (await setPrice(app, a)) await v.refresh(app); } }] : []), ...(a.active && app.api.may("product.read") ? [{ key: "f2", label: "Preisetikett", run: () => priceLabel(app, [a.id]) }] : [])],
    };
  });
}
/** Sucht und zeigt; `q` ohne Eingabe fragt erst */
export async function articleInfo(app: App, q = ""): Promise<void> {
  const text = q || str(await app.form("Artikelauskunft", [{ key: "q", label: "Nummer, GTIN oder Name", required: true, max: 100 }], async (v) => str(v.q), "Suchen"));
  if (!text) return;
  const found = await app.run(() => app.api.get<{ value: { id: string; plu?: string | null; number: string; name: string; gross: string; available: string | null }[] }>(`${C}/products?q=${encodeURIComponent(text)}`));
  if (!found) return;
  if (!found.value.length) return app.say(`Kein Artikel zu „${text}“.`, "bad");
  const exact = found.value.find((p) => p.plu === text), id = exact ? exact.id : found.value.length === 1 ? found.value[0]!.id : await app.choose(`Artikel: ${text}`, found.value.map((p) => ({ label: `${p.number}  ${p.name}`, hint: `${p.available === null ? "" : `frei ${amount(p.available)}`}  ${money(p.gross).padStart(9)}`, value: p.id })));
  if (id) await articleCard(app, id);
}

// ── Ladenpreise ──
interface ShopPrice { promotionId: string | null; id: string; number: string; name: string; gross: string; regular: string; validFrom: string; validTo: string | null; status: string; note: string; createdBy: string; version: number }
const PRICE: Record<string, string> = { active: "Gültig", planned: "Geplant", ended: "Beendet" };
type Found = { id: string; number: string; name: string; gross: string; available: string | null };
const search = async (app: App, q: string) => (await app.api.get<{ value: Found[] }>(`${C}/products?q=${encodeURIComponent(q)}`)).value;
const today = () => localDay(Date.now(), "Europe/Berlin");
/** Neuer Endpreis; mit Enddatum eine Aktion, danach gilt wieder der alte */
async function setPrice(app: App, a?: { id: string; number: string; name: string; gross: string }): Promise<boolean> {
  const r = await app.form(a ? `Ladenpreis: ${a.number} ${a.name}`.slice(0, 60) : "Ladenpreis", [
    ...(a ? [] : [{ key: "productId", label: "Artikel", kind: "lookup" as const, required: true, find: async (q: string) => (await search(app, q)).map((p) => ({ id: p.id, name: `${p.number}  ${p.name}`, hint: money(p.gross) })) }]),
    { key: "gross", label: "Preis mit MwSt.", kind: "number", required: true, ...(a ? { help: `Jetzt ${money(a.gross)} EUR` } : {}) }, { key: "validFrom", label: "Gültig ab", kind: "date", required: true, value: today() }, { key: "validTo", label: "Gültig bis", kind: "date", help: "Leer: dauerhaft. Mit Datum: Aktion" }, { key: "note", label: "Bemerkung", max: 200 },
  ], (v) => app.api.call<ShopPrice>("POST", `${C}/prices`, { productId: a?.id ?? v.productId, gross: str(v.gross).replace(",", "."), validFrom: v.validFrom, ...(v.validTo ? { validTo: v.validTo } : {}), note: str(v.note) }));
  if (r) app.say(`${r.name}: ${money(r.gross)} EUR ab ${day(r.validFrom)}${r.validTo ? ` bis ${day(r.validTo)}` : ""}.`, "good");
  return Boolean(r);
}
export async function shopPrices(app: App, q = ""): Promise<void> {
  const may = app.api.may("sales.write");
  await openList<ShopPrice>(app, {
    title: "Ladenpreise und Aktionen", search: q, filters: [{ id: "active", name: "Gültig" }, { id: "planned", name: "Geplant" }, { id: "ended", name: "Beendet" }, { id: "", name: "Alle" }], load: (text, skip, filter) => paged<ShopPrice>(app, "prices", text, skip, filter), empty: "Keine Ladenpreise. Es gilt der Verkaufspreis des Artikels.",
    columns: [{ title: "Artikel", width: 8, get: (r) => r.number }, { title: "Bezeichnung", width: 3, grow: true, get: (r) => r.name }, { title: "Art", width: 8, get: (r) => (r.validTo ? "Aktion" : "Dauerhaft") }, { title: "Status", width: 8, get: (r) => word(PRICE, r.status), tone: (r) => (r.status === "active" ? S.good : S.dim) }, { title: "Ab", width: 10, get: (r) => day(r.validFrom) }, { title: "Bis", width: 10, get: (r) => day(r.validTo) }, { title: "Normal", width: 10, right: true, minor: true, get: (r) => money(r.regular) }, { title: "EUR", width: 10, right: true, get: (r) => money(r.gross) }],
    actions: may ? [{ key: "f2", label: "Neuer Preis", free: true, run: async (_r, view) => { if (await setPrice(app)) await view.load(app, true); } }, { key: "f8", label: "Beenden", run: async (r, view) => {
      if (r.status === "ended") return app.say("Dieser Preis ist schon beendet.");
      if (r.promotionId) return app.say("Der Preis gehört zu einer Aktion. Beenden unter / AN.", "bad");
      if (await app.confirm(r.status === "planned" ? `Den geplanten Preis für ${r.name} entfernen?` : `${r.name}: Der Preis gilt noch heute, danach nicht mehr. Beenden?`, "Beenden") && (await app.run(async () => { await app.api.call("POST", `${C}/prices/${r.id}/end`, undefined, ifMatch(r.version)); return true; }, "Ladenpreis beendet."))) await view.load(app, true);
    } }] : [],
  });
}

// ── Warengruppen ──
interface Group { id: string; name: string; children?: Group[] }
/** Artikel über die Warengruppe wählen, wenn Nummer und Name fehlen */
export async function byGroup(app: App): Promise<Found | undefined> {
  const g = await app.run(() => app.api.get<{ value: Group[]; ungrouped: boolean }>(`${C}/product-groups`));
  if (!g) return undefined;
  const groups = [...g.value.map((x) => ({ label: x.name, value: x.id })), ...(g.ungrouped ? [{ label: "Ohne Warengruppe", value: "none" }] : [])], top = groups.length === 1 ? groups[0]!.value : await app.choose("Warengruppe", groups);
  if (!top) return undefined;
  const main = g.value.find((x) => x.id === top), under = main?.children ?? [], id = under.length > 1 ? await app.choose(main!.name, [{ label: "Alle", value: top }, ...under.map((x) => ({ label: x.name, value: x.id }))]) : top;
  if (!id) return undefined;
  const list = await app.run(() => app.api.get<{ value: Found[] }>(`${C}/products?groupId=${id}`));
  return list && app.choose(under.find((x) => x.id === id)?.name ?? groups.find((x) => x.value === top)!.label, list.value.map((p) => ({ label: `${p.number}  ${p.name}`, hint: `${p.available === null ? "" : `frei ${amount(p.available)}`}  ${money(p.gross).padStart(9)}`, value: p })));
}

// ── Kaufnachweis ──
interface Purchase { receiptId: string; receipt: string; training: boolean; voided: boolean; at: string; number: string; name: string; quantity: string; left: string; unit: string; gross: string; serials: string[]; customer: string; warrantyUntil: string | null }
/** Kauf ohne Bon finden; Enter öffnet den Beleg mit Rückgabe, Umtausch und Nachdruck */
export async function purchases(app: App, open: (app: App, receiptId: string) => unknown, q = ""): Promise<void> {
  const text = q || str(await app.form("Kaufnachweis suchen", [{ key: "q", label: "Suche nach", required: true, max: 100, help: "Seriennummer, Artikel, Kunde, Datum oder Betrag; auch mehrere Wörter" }], async (v) => str(v.q), "Suchen"));
  if (text.length < 2) return;
  await openList<Purchase>(app, {
    title: "Kaufnachweis", search: text, load: async (word_, skip) => (word_.length < 2 ? { rows: [], count: 0 } : paged<Purchase>(app, "purchases", word_, skip)), open: (r) => open(app, r.receiptId), empty: "Kein Kauf gefunden.",
    columns: [{ title: "Datum", width: 10, get: (r) => day(r.at) }, { title: "Beleg", width: 11, get: (r) => r.receipt }, { title: "Artikel", width: 3, grow: true, get: (r) => `${r.name}${r.serials.length ? ` SN ${r.serials.join(", ")}` : ""}` }, { title: "Kunde", width: 2, grow: true, minor: true, get: (r) => r.customer }, { title: "Stand", width: 12, get: (r) => (r.voided ? "Storniert" : compare(r.left, "0") <= 0 ? "Zurückgegeben" : r.training ? "Übung" : ""), tone: (r) => (r.voided ? S.bad : S.dim) },
      { title: "Garantie bis", width: 12, get: (r) => day(r.warrantyUntil), tone: (r) => (r.warrantyUntil && r.warrantyUntil >= today() ? S.good : S.dim) }, { title: "EUR", width: 10, right: true, get: (r) => money(r.gross) }],
  });
}

// ── Kaufzettel ──
const slipPaper = (s: Slip): Paper => ({
  title: "Kaufzettel", number: s.number, ...(s.status === "open" ? {} : { mark: s.status === "paid" ? `ABGEGOLTEN MIT BELEG ${s.receipt ?? ""}` : "VERWORFEN" }), refs: [["Datum", stamp(s.createdAt)], ["Verkauf", s.seller], ["Kunde", s.customerName], ["Ausgabe", s.pickup ? "im Lager nach Bezahlung" : "am Verkaufsplatz"]],
  blocks: [positions(s.items.map((i) => ({ position: i.position, productNumber: i.number, name: i.name, quantity: i.quantity, unit: i.unit, unitPrice: i.unitGross, netAmount: i.gross, serials: i.serials, ...(s.pickup && i.location ? { description: `Lagerplatz ${i.location}` } : {}) }))), { sums: [{ label: "GESAMT EUR", value: money(s.gross), strong: true }] }, { text: `Preise einschließlich MwSt.${s.status === "open" ? " Bitte mit diesem Zettel an der Kasse bezahlen." : ""}` }, ...(s.note ? [{ text: s.note }] : []), { text: "Kein Kassenbeleg. Die Preise gelten am Ausstellungstag." }],
});
export const printSlip = (app: App, id: string) => output(app, "slips", id, "Kaufzettel", async () => slipPaper(await app.api.get<Slip>(`${C}/slips/${id}`)));
export async function slipCard(app: App, id: string, till?: Till, edit?: (app: App, s: Slip) => Promise<unknown>): Promise<void> {
  await openRecord(app, async () => {
    const s = await app.api.get<Slip>(`${C}/slips/${id}`), open = s.status === "open", actions: RecordAction[] = [{ key: "f2", label: "Drucken", run: () => printSlip(app, id) }];
    if (open && till) actions.push({ key: "f10", label: "Kassieren", run: async (v) => { if (till.free(app)) { app.close(v); await till.slip(app, s); } } });
    if (open && edit) actions.push({ key: "f6", label: "Ändern", run: async (v) => { await edit(app, s); await v.refresh(app); } });
    if (open) actions.push({ key: "f8", label: "Verwerfen", run: async (v) => { if (await app.confirm(`Kaufzettel ${s.number} verwerfen?`, "Verwerfen", true)) { if (await app.run(() => app.api.call("POST", `${C}/slips/${id}/cancel`, {}, ifMatch(s.version)), "Kaufzettel verworfen.")) await v.refresh(app); } } });
    return {
      title: `Kaufzettel ${s.number}`, status: { text: word(SLIP, s.status), ...(open ? {} : { tone: s.status === "paid" ? S.good : S.bad }) }, forms: [{ name: "Kaufzettel", paper: () => slipPaper(s) }], actions,
      tabs: [{ name: "Zettel", blocks: [{ panels: [
        { title: "Verkauf", facts: [["Verkäufer", s.seller], ["Erfasst", stamp(s.createdAt)], ["Ausgabe", s.pickup ? "Im Lager gegen Abholschein" : "Am Verkaufsplatz"], ["Abgegolten mit", s.receipt ? `Beleg ${s.receipt}` : ""]] }, { title: "Kunde", facts: [["Name", s.customerName], ["Kundennummer", s.customerNumber ?? ""]] },
      ] }, ...upNext(open && "An der Kasse scannen und kassieren."), ...notes(["Bemerkung", s.note])] },
      { name: "Positionen", blocks: [{ table: [{ title: "Pos", width: 3 }, { title: "Artikel", width: 9 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Platz", width: 9 }, { title: "Menge", width: 10, right: true }, { title: "EUR", width: 11, right: true }], rows: s.items.map((i) => [String(i.position), i.number, i.name, i.location, `${amount(i.quantity)} ${i.unit}`, money(i.gross)]) }, { sum: [["Gesamt EUR", money(s.gross), S.strong]] }] }],
    };
  });
}
export async function slips(app: App, q = "", till?: Till, edit?: (app: App, s?: Slip) => Promise<unknown>): Promise<void> {
  await openList<Slip>(app, {
    title: "Kaufzettel", search: q, filters: [{ id: "open", name: "Offen" }, { id: "", name: "Alle" }, { id: "paid", name: "Abgegolten" }, { id: "cancelled", name: "Verworfen" }], filter: "open", load: (text, skip, status) => paged<Slip>(app, "slips", text, skip, status),
    columns: [{ title: "Zettel", width: 8, get: (r) => r.number }, { title: "Erfasst", width: 13, get: (r) => stamp(r.createdAt) }, { title: "Kunde", width: 3, grow: true, get: (r) => r.customerName }, { title: "Verkäufer", width: 16, get: (r) => r.seller, minor: true }, { title: "Pos", width: 3, right: true, get: (r) => String(r.positions) }, { title: "Status", width: 10, get: (r) => word(SLIP, r.status) }, { title: "Betrag", width: 11, right: true, get: (r) => money(r.gross) }],
    open: (r) => slipCard(app, r.id, till, edit), ...(edit ? { actions: [{ key: "f2", label: "Neuer Zettel", free: true, run: async (_r, v) => { await edit(app); await v.load(app, true); } }] } : {}), empty: "Keine Kaufzettel.",
  });
}

// ── Warenausgabe ──
const pickupPaper = (a: Pickup): Paper => ({
  title: "Abholschein", number: a.number, ...(a.training ? { mark: "ÜBUNG - KEIN GÜLTIGER BELEG" } : a.status === "open" ? {} : { mark: a.status === "done" ? "WARE AUSGEGEBEN" : "UNGÜLTIG, VERKAUF STORNIERT" }), refs: [["Datum", stamp(a.createdAt)], ["Bezahlt mit Beleg", a.receipt], ["Kunde", a.customerName], ["Abgeholt von", a.collectedBy], ["Ausgegeben von", a.doneBy]],
  blocks: [positions(a.items.map((i) => ({ position: i.position, productNumber: i.number, name: i.name, quantity: i.quantity, unit: i.unit, serials: i.serials, description: i.location ? `Lagerplatz ${i.location}` : "" })), false), ...(a.note ? [{ text: a.note }] : []), { text: "Ware vollständig und ohne sichtbare Schäden erhalten:" }, { signatures: ["Datum, Unterschrift Kunde", "Ausgegeben von"] }],
});
export const printPickup = (app: App, id: string) => output(app, "pickups", id, "Abholschein", async () => pickupPaper(await app.api.get<Pickup>(`${C}/pickups/${id}`)));
export async function pickupCard(app: App, id: string): Promise<void> {
  await openRecord(app, async () => {
    const a = await app.api.get<Pickup>(`${C}/pickups/${id}`), open = a.status === "open";
    return {
      title: `Abholschein ${a.number}`, status: { text: `${word(PICKUP, a.status)}${a.training ? ", Übung" : ""}`, ...(open ? {} : { tone: a.status === "done" ? S.good : S.bad }) }, forms: [{ name: "Abholschein", paper: () => pickupPaper(a) }],
      tabs: [{ name: "Ausgabe", blocks: [{ panels: [{ title: "Abholung", facts: [["Kunde", a.customerName], ["Bezahlt mit", `Beleg ${a.receipt}`], ["Ausgestellt", stamp(a.createdAt)], ["Ausgegeben", a.doneAt ? stamp(a.doneAt) : ""], ["Abgeholt von", a.collectedBy], ["Ausgegeben von", a.doneBy]] as Fact[] }] }, { table: [{ title: "Pos", width: 3 }, { title: "Platz", width: 10 }, { title: "Artikel", width: 9 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Menge", width: 10, right: true }], rows: a.items.map((i) => [String(i.position), i.location || "offen", i.number, `${i.name}${i.serials.length ? ` SN ${i.serials.join(", ")}` : ""}`, `${amount(i.quantity)} ${i.unit}`]), empty: "Nichts auszugeben." }, ...notes(["Bemerkung", a.note])] }],
      actions: [{ key: "f2", label: "Drucken", run: () => printPickup(app, id) }, ...(open ? [{ key: "f10", label: "Ausgeben", run: async (v) => {
        const done = await app.form(`Ware ausgeben: ${a.number}`, [{ key: "collectedBy", label: "Abgeholt von", required: true, max: 200, value: a.customerName, retype: true }, { key: "note", label: "Bemerkung", max: 500, value: a.note }], (x) => app.api.call("POST", `${C}/pickups/${id}/hand-out`, { collectedBy: x.collectedBy, note: x.note }, ifMatch(a.version)), "Ausgeben");
        if (done) { app.say("Ware ausgegeben.", "good"); await v.refresh(app); }
      } } as RecordAction] : [])],
    };
  });
}
export async function pickups(app: App, q = ""): Promise<void> {
  await openList<Pickup>(app, {
    title: "Warenausgabe", search: q, filters: [{ id: "open", name: "Offen" }, { id: "", name: "Alle" }, { id: "done", name: "Ausgegeben" }], filter: "open", load: (text, skip, status) => paged<Pickup>(app, "pickups", text, skip, status),
    columns: [{ title: "Schein", width: 8, get: (r) => r.number }, { title: "Ausgestellt", width: 13, get: (r) => stamp(r.createdAt) }, { title: "Beleg", width: 12, get: (r) => r.receipt }, { title: "Kunde", width: 3, grow: true, get: (r) => r.customerName }, { title: "Status", width: 11, get: (r) => word(PICKUP, r.status) }, { title: "Abgeholt von", width: 18, get: (r) => r.collectedBy, minor: true }],
    open: (r) => pickupCard(app, r.id), empty: "Keine Abholscheine.",
  });
}

// ── Kundenaufträge ──
const orderPaper = (o: Order): Paper => ({
  title: "Bestellschein", number: o.number, refs: [["Datum", day(o.date)], ["Kunde", o.partnerName], ["Telefon", o.phone], ["Voraussichtlich", o.deliveryDate ? day(o.deliveryDate) : ""]],
  blocks: [positions(o.items.map((i, n) => ({ position: n + 1, productNumber: i.number, name: i.name, quantity: i.quantity, unit: i.unit })), false), { sums: [{ label: "GESAMT EUR", value: money(o.gross), strong: true }, ...(compare(rest(o), o.gross) === 0 ? [] : [{ label: "Angezahlt", value: money(add(o.gross, negate(rest(o)))) }, { label: "Rest bei Abholung", value: money(rest(o)) }])] }, { text: "Betrag einschließlich MwSt. Bitte zur Abholung mitbringen." }, { signatures: ["Datum, Unterschrift Kunde"] }],
});
export const printOrder = (app: App, id: string) => output(app, "orders", id, "Bestellschein", async () => orderPaper(await app.api.get<Order>(`${C}/orders/${id}`)));
export async function orderCard(app: App, id: string, till?: Till): Promise<void> {
  await openRecord(app, async () => {
    const o = await app.api.get<Order>(`${C}/orders/${id}`), some = o.items.some((i) => compare(i.ready, "0") > 0);
    return {
      title: `Kundenauftrag ${o.number}`, status: { text: o.ready ? "Abholbereit" : some ? "Teilweise abholbereit" : "Ware bestellt", ...(some ? { tone: S.good } : {}) }, forms: [{ name: "Bestellschein", paper: () => orderPaper(o) }],
      tabs: [{ name: "Auftrag", blocks: [{ panels: [{ title: "Kunde", facts: [["Name", o.partnerName], ["Telefon", o.phone]] }, { title: "Auftrag", facts: [["Vom", day(o.date)], ["Zugesagt", o.deliveryDate ? day(o.deliveryDate) : ""], ["Gesamt EUR", money(o.gross), S.strong], ["Angezahlt EUR", money(add(o.gross, negate(rest(o))))], ["Rest EUR", money(rest(o))]] }] }, { table: [{ title: "Artikel", width: 9 }, { title: "Bezeichnung", width: 3, grow: true }, { title: "Offen", width: 8, right: true }, { title: "Bereit", width: 8, right: true }, { title: "Bestellt", width: 8, right: true }, { title: "Erwartet", width: 10 }], rows: o.items.map((i) => [i.number, i.name, amount(i.open), amount(i.ready), amount(i.onOrder), i.expectedOn ? day(i.expectedOn) : ""]) }] }],
      actions: [{ key: "f2", label: "Drucken", run: () => printOrder(app, id) }, ...(till ? [{ key: "f6", label: "Anzahlung", run: async (v) => { if (!till.free(app)) return; app.close(v); await till.deposit(app, o); } }, ...(some ? [{ key: "f10", label: "Abholen und kassieren", run: async (v) => { if (!till.free(app)) return; app.close(v); await till.collect(app, o); } } as RecordAction] : [])] as RecordAction[] : [])],
    };
  });
}
export async function shopOrders(app: App, q = "", till?: Till): Promise<void> {
  const columns: Column<Order>[] = [{ title: "Auftrag", width: 8, get: (r) => r.number }, { title: "Vom", width: 10, get: (r) => day(r.date) }, { title: "Kunde", width: 3, grow: true, get: (r) => r.partnerName }, { title: "Telefon", width: 16, get: (r) => r.phone, minor: true }, { title: "Zugesagt", width: 10, get: (r) => (r.deliveryDate ? day(r.deliveryDate) : "") }, { title: "Stand", width: 12, get: (r) => (r.ready ? "Abholbereit" : "Wartet"), tone: (r) => (r.ready ? S.good : undefined) }, { title: "Betrag", width: 11, right: true, get: (r) => money(r.gross) }];
  await openList<Order>(app, { title: "Kundenbestellungen", search: q, load: (text, skip) => paged<Order>(app, "orders", text, skip), columns, open: (r) => orderCard(app, r.id, till), empty: "Keine offenen Kundenaufträge." });
}

// ── Gutscheine ──
/** 9812 3456 7890 1234 */
const grouped = (code: string) => code.replace(/\s/g, "").replace(/(.{4})(?=.)/g, "$1 ");
export const askCode = async (app: App, title: string): Promise<Voucher | undefined> => app.form(title, [{ key: "code", label: "Gutscheincode", required: true, max: 40, help: "Strichcode scannen oder die 16 Ziffern eingeben" }], (v) => app.api.call<Voucher>("POST", `${C}/vouchers/lookup`, { code: grouped(str(v.code)) }), "Prüfen");
export async function voucherCard(app: App, id: string): Promise<void> {
  await openRecord(app, async () => {
    const g = await app.api.get<Voucher>(`${C}/vouchers/${id}`);
    return {
      title: `Gutschein ${g.hint}`, status: { text: `${word(VOUCHER, g.status)}${g.training ? ", Übung" : ""}`, tone: g.status === "active" ? S.good : S.bad },
      tabs: [{ name: "Gutschein", blocks: [{ panels: [{ title: "Guthaben", facts: [["Guthaben EUR", money(g.balance), S.strong], ["Ausgestellt über", money(g.amount)], ["Gültig bis", day(g.expiresOn)]] }, { title: "Herkunft", facts: [["Ausgegeben am", stamp(g.createdAt)], ["Beleg", g.receipt], ["Anlass", g.origin === "refund" ? "Rückgabe von Ware" : "Verkauf"]] }] }, ...notes(["Bemerkung", g.note]), { head: "Verlauf" }, { table: [{ title: "Zeit", width: 13 }, { title: "Beleg", width: 12 }, { title: "Bediener", width: 3, grow: true }, { title: "EUR", width: 11, right: true }], rows: g.entries.map((e) => [stamp(e.at), e.receipt, e.operator, money(e.amount)]) }] }],
      actions: [{ key: "f2", label: "Nachdrucken", run: async () => { if (await app.confirm("Den Gutschein nachdrucken? Der Code bleibt derselbe; jeder Druck wird protokolliert.", "Drucken")) await printVoucher(app, id); } },
        ...(app.api.may("cash.manage") ? [{ key: "f8", label: g.blocked ? "Freigeben" : "Sperren", run: async (v) => { const done = await app.form(g.blocked ? "Gutschein freigeben" : "Gutschein sperren", [{ key: "note", label: "Bemerkung", max: 500, value: g.note, required: !g.blocked }], (x) => app.api.call("PATCH", `${C}/vouchers/${id}`, { blocked: !g.blocked, note: x.note ?? "" }, ifMatch(g.version)), g.blocked ? "Freigeben" : "Sperren"); if (done) { app.say(g.blocked ? "Gutschein freigegeben." : "Gutschein gesperrt.", "good"); await v.refresh(app); } } } as RecordAction] : [])],
    };
  });
}
export async function vouchers(app: App, q = ""): Promise<void> {
  await openList<Voucher>(app, {
    title: "Gutscheine", search: q, load: (text, skip) => paged<Voucher>(app, "vouchers", text, skip), open: (r) => voucherCard(app, r.id), empty: "Keine Gutscheine.",
    columns: [{ title: "Code", width: 8, get: (r) => r.hint }, { title: "Ausgegeben", width: 13, get: (r) => stamp(r.createdAt) }, { title: "Beleg", width: 12, get: (r) => r.receipt }, { title: "Status", width: 3, grow: true, get: (r) => `${word(VOUCHER, r.status)}${r.training ? " (Übung)" : ""}`, tone: (r) => (r.status === "active" ? undefined : S.dim) }, { title: "Gültig bis", width: 10, get: (r) => day(r.expiresOn) }, { title: "Betrag", width: 11, right: true, get: (r) => money(r.amount) }, { title: "Guthaben", width: 11, right: true, sum: true, get: (r) => money(r.balance) }],
    actions: [{ key: "f2", label: "Code prüfen", free: true, run: async () => { const g = await askCode(app, "Gutschein prüfen"); if (g) await voucherCard(app, g.id); } }],
  });
}

// ── Kassensturz ──
const coin = (v: number) => (v >= 100 ? `${v / 100} EUR` : `${v} Cent`);
/** Zählprotokoll: je Schein und Münze die Stückzahl, die Summe läuft mit */
export class CountView implements View<{ counted: string; denominations: Record<string, number> }> {
  title = "Kasse zählen"; overlay = true; at = 0; lines = DENOMINATIONS.map(() => new Line()); expected: string; done?: (r: { counted: string; denominations: Record<string, number> } | undefined) => void;
  constructor(expected: string) { this.expected = expected; }
  idle() { return false; }
  keys() { return [{ key: "enter", label: "Weiter" }, { key: "↑↓", label: "Feld" }, { key: "f10", label: "Übernehmen" }, { key: "esc", label: "Zurück" }]; }
  get pieces(): Record<string, number> { return Object.fromEntries(DENOMINATIONS.flatMap((v, i) => { const n = Number(this.lines[i]!.value); return n ? [[String(v), n]] : []; })); }
  draw(s: Screen) {
    const d = dialog(s, "KASSENBESTAND ZÄHLEN", 74, 15), half = 8, sum = countedCash(this.pieces), gap = add(sum, negate(this.expected));
    s.put(d.x, d.y, fit("Wert       Stück        Betrag", 34), S.dialogStrong); s.put(d.x + 36, d.y, fit("Wert       Stück        Betrag", 34), S.dialogStrong);
    DENOMINATIONS.forEach((v, i) => {
      const x = d.x + (i < half ? 0 : 36), y = d.y + 1 + (i % half), n = Number(this.lines[i]!.value), focus = i === this.at;
      s.put(x, y, coin(v).padStart(8), S.dialog); this.lines[i]!.draw(s, x + 11, y, 6, focus ? S.focus : S.button, focus); s.put(x + 19, y, fit(n ? money(countedCash({ [v]: n })) : "", 11, "right"), S.dialog);
    });
    s.put(d.x, d.y + 10, `Gezählt EUR ${money(sum).padStart(12)}`, S.dialogStrong); s.put(d.x, d.y + 11, `Soll EUR    ${money(this.expected).padStart(12)}`, S.dialog); s.put(d.x + 36, d.y + 10, `Differenz EUR ${money(gap).padStart(12)}`, isZero(gap) ? S.dialog : S.dialogStrong);
  }
  key(k: Key, app: App) {
    const last = this.lines.length - 1;
    if (k.name === "esc") return app.close(this);
    if (k.name === "f10") return app.close(this, { counted: countedCash(this.pieces), denominations: this.pieces });
    if (k.name === "enter" || k.name === "down" || k.name === "tab") { this.at = this.at === last ? 0 : this.at + 1; return; }
    if (k.name === "up" || k.name === "shift-tab") { this.at = this.at ? this.at - 1 : last; return; }
    if (k.name === "pagedown" || k.name === "pageup") { this.at = Math.min(last, this.at < 8 ? this.at + 8 : this.at - 8); return; }
    if (k.text && this.lines[this.at]!.value.length >= 5) return;
    this.lines[this.at]!.key(k, /^\d$/);
  }
}

/** Ein Code aus dem Laden: öffnet Zettel, Schein, Gutschein oder Artikel. `receipt` und `order` gehören der Kasse. */
export async function lookup(app: App, code: string): Promise<{ type: string; id: string } | null | undefined> {
  return app.run(async () => { try { return await app.api.get<{ type: string; id: string }>(`${C}/scan?code=${encodeURIComponent(code)}`); } catch (e) { if (e instanceof ServerError && e.status === 404 && e.code === "NOT_FOUND") return null; throw e; } });
}
