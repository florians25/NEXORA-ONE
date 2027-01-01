import { Line, today, type App, type View } from "../app.ts";
import { ServerError, type Row } from "../api.ts";
import { amount, day, price, PURCHASE, SERIAL, stamp, str, typed, word } from "../format.ts";
import type { Paper } from "../forms.ts";
import type { Key } from "../keys.ts";
import { openList } from "../list.ts";
import { openFile, printOut } from "../output.ts";
import { openRecord, upNext, type RecordView } from "../record.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import { ifMatch, locations, serials, serialsAt, stateField, STATE, step, stockProducts } from "./common.ts";
import { copyArticle, editArticle, mayCreate, newArticle, offerForm } from "./article.ts";
import { refill, reorder, type Again } from "./demand.ts";
import { open, register } from "./open.ts";
import { newClaim } from "./supply.ts";

const P = "/api/v1/stock", KIND: Record<string, string> = { goods: "Ware", service: "Leistung", bundle: "Paket", labor: "Leistung" };
const MOVE: Record<string, string> = { opening: "Anfangsbestand", receipt: "Wareneingang", transfer: "Umlagerung", state_change: "Zustand geändert", delivery: "Lieferung", customer_return: "Rückgabe Kunde", supplier_return: "Rückgabe Lieferant", issue_service: "Service, berechnet", issue_warranty: "Garantie", issue_consumable: "Verbrauch", loss: "Verlust", scrap: "Verschrottung", inventory_gain: "Inventur Mehrbestand", inventory_loss: "Inventur Fehlbestand", custody_in: "Fremdware angenommen", custody_out: "Fremdware zurück", reversal: "Storno", reserve: "Reserviert", release: "Reservierung aufgehoben", delivery_return: "Rückgabe Lieferung", issue_return: "Rückgabe Verbrauch" };

/** Zeile der Artikelliste als Nachbestellung */
const again = (r: Row & { stock?: Row }): Again => ({ productId: str(r.ID), name: str(r.Name), unit: str(r.Unit), quantity: r.stock ? refill({ available: str(r.stock.Available), onOrder: str(r.stock.OnOrder), targetStock: str(r.stock.TargetStock ?? "0") }) : "1" });
export async function productList(app: App, search = "") {
  const stock = app.api.may("stock.read"), buy = app.api.may("purchase.read"), buyer = app.api.may("purchase.write", "stock.write");
  await openList<Row & { stock?: Row }>(app, {
    title: "Artikel und Bestand", search,
    filters: [{ id: "Active eq true", name: "Aktive" }, { id: "Active eq true and Stocked eq true", name: "Lagerartikel" }, { id: "Active eq true and Kind eq 'service'", name: "Leistungen" }, { id: "Active eq false", name: "Ausgelaufen" }],
    load: async (q, skip, filter) => {
      const r = await app.api.list("ProductList", { search: q, filter, orderby: "Number", top: 60, skip, count: true }), goods = r.rows.filter((x) => x.Stocked), levels = stock && goods.length ? (await app.api.list("StockProducts", { filter: goods.map((g) => `ID eq ${str(g.ID)}`).join(" or "), top: 60 })).rows : [];
      return { count: r.count, rows: r.rows.map((x) => { const s = levels.find((l) => l.ID === x.ID); return { ...x, ...(s ? { stock: s } : {}) }; }) };
    },
    columns: [{ title: "Nummer", width: 9, get: (r) => str(r.Number) }, { title: "Bezeichnung", width: 1, grow: true, get: (r) => str(r.Name) }, ...(stock ? [{ title: "Frei", width: 7, right: true, get: (r: Row & { stock?: Row }) => amount(r.stock?.Available), tone: (r: Row & { stock?: Row }) => (r.stock?.Shortage ? S.bad : S.good) }, { title: "Bestellt", width: 8, right: true, get: (r: Row & { stock?: Row }) => (Number(r.stock?.OnOrder) ? amount(r.stock?.OnOrder) : "") }] : []), { title: "Einh.", width: 8, get: (r) => str(r.Unit) }, { title: "VK netto", width: 10, right: true, get: (r) => price(r.SalesPrice) }, ...(buy ? [{ title: "EK netto", width: 10, right: true, get: (r: Row) => price(r.PurchasePrice) }] : []), { title: "Gruppe", width: 14, minor: true, get: (r) => str(r.GroupName) }],
    open: (r) => product(app, str(r.ID)), batch: [...(buyer ? [{ label: "Nachbestellen", run: (rows: (Row & { stock?: Row })[]) => reorder(app, rows.filter((r) => r.Stocked).map(again)) }] : []), { label: "Preisetiketten", run: (rows) => priceLabel(app, rows.map((r) => str(r.ID))) }],
    actions: [...(mayCreate(app) ? [{ key: "f2", label: "Neu", free: true, run: async (_r: Row | undefined, view: { load: (a: App, k: boolean) => Promise<void> }) => { const id = await newArticle(app); if (id) { await product(app, id); await view.load(app, true); } } }] : []), ...(buyer ? [{ key: "f8", label: "Nachbestellen", run: async (r: Row & { stock?: Row }) => (r.Stocked ? reorder(app, [again(r)]) : app.say("Das ist kein Lagerartikel.", "bad")) }] : []), ...(app.api.may("stock.write") ? [{ key: "f3", label: "Umlagern", free: true, run: async (r: Row | undefined, view: { load: (a: App, k: boolean) => Promise<void> }) => { await posting(app, "transfer", r?.Stocked ? { id: str(r.ID), name: str(r.Name) } : undefined); await view.load(app, true); } }] : []), { key: "f6", label: "Preisetikett", run: (r: Row) => priceLabel(app, [str(r.ID)]) }],
  });
}
/** Preisetikett mit Strichcode für die Kasse; die Datei kommt fertig vom Server */
export async function priceLabel(app: App, ids: string[]) {
  const v = await app.form("Preisetikett", [{ key: "copies", label: "Anzahl", kind: "number", required: true, value: "1" }, { key: "format", label: "Etikett", kind: "select", required: true, options: [{ id: "62x29", name: "62 x 29 mm" }, { id: "57x32", name: "57 x 32 mm" }, { id: "50x25", name: "50 x 25 mm" }] }], async (x) => x, "Erstellen");
  if (v) await openFile(app, "Preisetikett", `/api/v1/labels/prices?ids=${ids.join(",")}&format=${str(v.format)}&copies=${Math.min(100, Math.max(1, Math.floor(Number(v.copies))))}`);
}
interface Stock { unit: string; tracking: string; available: string; reserved: string; blocked: string; defective: string; onOrder: string; minimumStock: string; targetStock: string; shortage: boolean; balances: { code: string; name: string; state: string; ownerName: string | null; batch: string | null; quantity: string }[]; reservations: { quantity: string; number?: string; documentNumber?: string; label?: string }[]; purchases: { id: string; number: string; status: string; supplier: string; open: string; expectedOn: string | null }[] }
async function product(app: App, id: string) {
  await openRecord(app, async () => {
    const p = await app.api.one("ProductList", id), stocked = Boolean(p.Stocked) && app.api.may("stock.read"), [s, moves, exact, prices] = await Promise.all([
      stocked ? app.api.get<Stock>(`${P}/products/${id}`) : null, stocked ? app.api.list("StockMovements", { filter: `ProductID eq ${id}`, orderby: "Seq desc", top: 50 }) : null,
      stocked ? app.api.list("StockSerials", { filter: `ProductID eq ${id}`, orderby: "Number", top: 200 }) : null, app.api.may("sales.internal") ? app.api.list("ProductPrices", { filter: `ProductID eq ${id}`, orderby: "MinQuantity", expand: "PriceList,Partner", top: 100 }).catch(() => null) : null]);
    const write = app.api.may("stock.write") && Boolean(s), me = { id, name: str(p.Name) };
    return {
      flow: ["product", id], title: `Artikel ${str(p.Number)}`, status: { text: p.Active ? (s ? (s.shortage ? "Bestand knapp" : "Am Lager") : word(KIND, p.Kind)) : "Ausgelaufen", ...(s?.shortage ? { tone: S.bad } : { tone: S.good }) },
      tabs: [
        { name: "Artikel", blocks: [{ panels: [
          { title: "Artikel", minor: ["GTIN"], facts: [["Artikel-Nr.", str(p.Number)], ["Bezeichnung", str(p.Name)], ["Art", word(KIND, p.Kind)], ["Warengruppe", str(p.GroupName)], ["Einheit", str(p.Unit)], ["GTIN", str(p.Gtin)], ["PLU", str(p.Plu)]] },
          { title: "Verkauf", minor: ["Preislisten"], facts: [["VK netto EUR", price(p.SalesPrice), S.strong], ["Steuerklasse", word({ standard: "Voll", reduced: "Ermäßigt", exempt: "Steuerfrei" }, p.TaxClass)], p.MarginPercent != null ? ["Marge", `${amount(p.MarginPercent)} %`] : null, p.HourlyPrice != null ? ["Stundensatz", price(p.HourlyPrice)] : null, ["Preislisten", prices ? String(prices.rows.length) : ""]] },
          { title: "Einkauf", facts: [["Hersteller", str(p.Manufacturer)], ["Hersteller-Nr.", str(p.ManufacturerNumber)], ...(app.api.may("purchase.read") ? [["Lieferant", str(p.MainSupplier)], ["EK netto EUR", price(p.PurchasePrice)]] as [string, string][] : [])] },
          ...(s ? [{ title: "Bestand", facts: [["Frei verfügbar", `${amount(s.available)} ${s.unit}`, s.shortage ? S.bad : S.good] as [string, string, Style], ["Reserviert", amount(s.reserved)], ["Gesperrt", amount(s.blocked)], ["Defekt", amount(s.defective)], ["Bestellt", amount(s.onOrder)], ["Mindestbestand", amount(s.minimumStock)], ["Sollbestand", amount(s.targetStock)]] as [string, string, Style?][] }] : []),
        ] }, ...upNext(s?.shortage && (Number(s.onOrder) > 0 ? "Wareneingang abwarten, Bestellung läuft" : "Nachbestellen (N)")),
          ...(s ? [{ head: "Lagerorte", tab: "Lager" }, { table: [{ title: "Ort", width: 10 }, { title: "Name", width: 1, grow: true }, { title: "Zustand", width: 15 }, { title: "Charge", width: 12 }, { title: "Menge", width: 10, right: true }], rows: s.balances.map((b) => [b.code, `${b.name}${b.ownerName ? ` (Eigentum ${b.ownerName})` : ""}`, word({ ...STATE, reserved: "Reserviert" }, b.state), str(b.batch), amount(b.quantity)]), empty: "Kein Bestand." }, ...(s.purchases.length ? [{ head: "Bestellt" }, { table: [{ title: "Bestellung", width: 10 }, { title: "Lieferant", width: 1, grow: true }, { title: "Status", width: 16 }, { title: "Offen", width: 8, right: true }, { title: "Erwartet", width: 10 }], rows: s.purchases.map((o) => [o.number, o.supplier, word(PURCHASE, o.status), amount(o.open), day(o.expectedOn)]), open: (n: number) => open(app, "purchaseOrder", s.purchases[n]?.id) }] : [])] : [])] },
        ...(prices ? [{ name: "Preise", blocks: [{ table: [{ title: "Gilt für", width: 1, grow: true }, { title: "ab Menge", width: 9, right: true }, { title: "Preis netto", width: 12, right: true }, { title: "Rabatt %", width: 8, right: true }, { title: "Von", width: 10 }, { title: "Bis", width: 10 }], rows: prices.rows.map((x) => [str((x.Partner as Row | null)?.Name ?? (x.PriceList as Row | null)?.Name), amount(x.MinQuantity), price(x.UnitPrice), amount(x.DiscountPercent), day(x.ValidFrom), day(x.ValidTo)]), empty: "Es gilt überall der Artikelpreis." }] }] : []),
        ...(moves ? [{ name: "Bewegungen", blocks: [{ table: [{ title: "Zeit", width: 12 }, { title: "Vorgang", width: 20 }, { title: "Menge", width: 8, right: true }, { title: "Von", width: 8 }, { title: "Nach", width: 8 }, { title: "Beleg", width: 9 }, { title: "Grund", width: 1, grow: true }], rows: moves.rows.map((m) => [stamp(m.CreatedAt), word(MOVE, m.Kind), amount(m.Quantity), str(m.FromCode), str(m.ToCode), str(m.DocumentNumber), str(m.Reason)]) }] }] : []),
        ...(exact?.rows.length ? [{ name: `Seriennummern (${exact.rows.length})`, blocks: [{ table: [{ title: "Seriennummer", width: 20 }, { title: "Status", width: 14 }, { title: "Ort", width: 9 }, { title: "Kunde", width: 1, grow: true }], rows: exact.rows.map((x) => [str(x.Number), word(SERIAL, x.Status), str(x.LocationCode), str(x.PartnerName)]), open: (n: number) => serial(app, str(exact.rows[n]?.ID)) }] }] : []),
      ],
      actions: [
        ...(mayCreate(app) ? [{ key: "f2", label: "Ändern", run: async (v: RecordView) => { if (await editArticle(app, id)) await v.refresh(app); } }] : []), ...(s && app.api.may("purchase.write", "stock.write") ? [{ key: "n", label: "Nachbestellen", run: async (v: RecordView) => { await reorder(app, [{ productId: id, name: me.name, unit: str(p.Unit), quantity: refill(s) }]); await v.refresh(app); } }] : []),
        ...(write ? [{ key: "f7", label: "Umlagern", run: async (v: RecordView) => { await posting(app, "transfer", me); await v.refresh(app); } }, { key: "f3", label: "Verlust", run: async (v: RecordView) => { await posting(app, "loss", me); await v.refresh(app); } }, { key: "f4", label: "Zustand", run: async (v: RecordView) => { await posting(app, "state_change", me); await v.refresh(app); } }] : []),
        { key: "f6", label: "Preisetikett", run: () => priceLabel(app, [id]) },
      ],
      more: [
        ...(mayCreate(app) ? [{ label: "Als Vorlage kopieren", hint: "neuer Artikel", run: async () => { const made = await copyArticle(app, id); if (made) await product(app, made); } }] : []), ...(app.api.may("purchase.write") && p.Kind !== "bundle" ? [{ label: "Lieferanten und Konditionen", run: async (v: RecordView) => { if (await offerForm(app, id)) await v.refresh(app); } }] : []),
        ...(s && (app.api.may("stock.write") || app.api.may("purchase.write")) ? [{ label: "Reklamation anlegen", run: () => newClaim(app, { query: { productId: id } }) }] : []),
        ...(write ? [{ label: "Anfangsbestand buchen", run: async (v: RecordView) => { await posting(app, "opening", me); await v.refresh(app); } }, { label: "Verschrotten", run: async (v: RecordView) => { await posting(app, "scrap", me); await v.refresh(app); } }] : [])],
    };
  });
}
register("product", product);

type Posting = "transfer" | "loss" | "scrap" | "state_change" | "opening";
const POST: Record<Posting, string> = { transfer: "Umlagern", loss: "Verlust buchen", scrap: "Verschrotten", state_change: "Zustand ändern", opening: "Anfangsbestand" };
export async function posting(app: App, kind: Posting, preset?: { id: string; name: string }) {
  const operationId = crypto.randomUUID(), from = kind !== "opening", to = kind === "transfer" || kind === "opening";
  const v = await app.form(POST[kind], [
    { key: "productId", label: "Artikel", kind: "lookup", required: true, find: stockProducts(app), ...(preset ? { value: preset.id, shown: preset.name } : {}) }, { key: "quantity", label: "Menge", kind: "number", required: true, value: "1" },
    ...(from ? [{ key: "fromLocationId", label: "Von Lagerort", kind: "lookup" as const, required: true, find: locations(app) }, stateField("fromState", "Zustand", kind === "scrap" ? "defective" : "available")] : []),
    ...(to ? [{ key: "toLocationId", label: "Nach Lagerort", kind: "lookup" as const, required: true, find: locations(app) }] : []), ...(kind === "state_change" ? [stateField("toState", "Neuer Zustand", "blocked")] : []),
    ...(kind === "opening" ? [{ key: "unitCost", label: "Einstandspreis netto", kind: "number" as const, required: true }] : []),
    { key: "reason", label: "Grund", max: 500, required: kind !== "transfer" },
  ], async (x) => {
    if (kind === "transfer" && x.fromLocationId === x.toLocationId) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "toLocationId", code: "SAME", message: "Bitte einen anderen Lagerort wählen." }]);
    return { ...x, tracking: str((await app.api.one("StockProducts", str(x.productId))).Tracking) } as Record<string, unknown>;
  }, "Weiter");
  if (!v) return;
  const known = from && v.tracking === "serial" ? await app.run(() => serialsAt(app, str(v.productId), str(v.fromLocationId), str(v.fromState))) : [], list = known && (await serials(app, str(v.tracking), POST[kind], str(v.quantity), known));
  if (!list) return;
  const batch = v.tracking === "batch" ? await app.form("Charge", [{ key: "n", label: "Chargennummer", required: true, max: 100 }], async (x) => str(x.n), "Weiter") : "";
  if (batch === undefined) return;
  // Verlust und Schrott lassen sich nicht zurücknehmen
  if (["loss", "scrap"].includes(kind) && !(await app.confirm(`${amount(v.quantity)} Stück endgültig ausbuchen?`, "Ausbuchen", true))) return;
  await step(app, null, "Gebucht.", () => app.api.call("POST", `${P}/postings`, { operationId, kind, productId: v.productId, quantity: v.quantity, ...(from ? { fromLocationId: v.fromLocationId, fromState: v.fromState } : {}), ...(to ? { toLocationId: v.toLocationId } : {}), ...(kind === "transfer" ? { toState: v.fromState } : kind === "opening" ? { toState: "available", unitCost: typed(v.unitCost) } : kind === "state_change" ? { toLocationId: v.fromLocationId, toState: v.toState } : {}), ...(list.length ? { serials: list } : {}), ...(batch ? { batch: { number: batch } } : {}), ...(v.reason ? { reason: v.reason } : {}) }));
}
export const transfer = (app: App) => posting(app, "transfer");

// ── Seriennummern ──
interface Exact { number: string; productNumber: string; productName: string; manufacturer: string; status: string; state: string | null; locationName: string | null; partnerId: string | null; partnerName: string | null; ownerName: string | null; warrantyUntil: string | null; ciId: string | null; ciNumber: string | null; productId: string; links: { type: string; id: string; number: string; label: string; at: string }[]; movements: { kind: string; from: string | null; to: string | null; documentNumber: string | null; partnerName: string | null; reason: string; createdBy: string; createdAt: string }[] }
const LINK: Record<string, string> = { service_order: "order", goods_receipt: "goodsReceipt", configuration_item: "asset", order: "salesOrder", repair_order: "repair", repair: "repair", ticket: "ticket", delivery: "delivery", sales_document: "salesOrder", purchase_order: "purchaseOrder", ci: "asset", claim: "claim", invoice: "invoice" };
async function serial(app: App, id: string) {
  await openRecord(app, async () => {
    const s = await app.api.get<Exact>(`${P}/serials/${id}`);
    return {
      flow: ["serial", id], title: `Seriennummer ${s.number}`, status: { text: word(SERIAL, s.status) },
      tabs: [{ name: "Exemplar", blocks: [{ panels: [
        { title: "Artikel", facts: [["Artikel-Nr.", s.productNumber], ["Bezeichnung", s.productName], ["Hersteller", s.manufacturer], ["Garantie bis", day(s.warrantyUntil), s.warrantyUntil && s.warrantyUntil < today() ? S.bad : undefined]] },
        { title: "Verbleib", facts: [["Zustand", word({ ...STATE, reserved: "Reserviert" }, s.state)], ["Lagerort", str(s.locationName)], ["Kunde", str(s.partnerName)], ["Eigentum", str(s.ownerName)], ["Gerät", str(s.ciNumber)]] },
      ] },
        { head: "Vorgänge", tab: "Bewegungen" }, { table: [{ title: "Nummer", width: 10 }, { title: "Vorgang", width: 1, grow: true }, { title: "Zeit", width: 12 }], rows: s.links.map((l) => [l.number, l.label, stamp(l.at)]), empty: "Keine.", open: (n) => open(app, LINK[s.links[n]!.type] ?? s.links[n]!.type, s.links[n]!.id) },
        { head: "Bewegungen" }, { table: [{ title: "Zeit", width: 12 }, { title: "Vorgang", width: 20 }, { title: "Von", width: 9 }, { title: "Nach", width: 9 }, { title: "Beleg", width: 9 }, { title: "Bemerkung", width: 1, grow: true }], rows: s.movements.map((m) => [stamp(m.createdAt), word(MOVE, m.kind), str(m.from), str(m.to), str(m.documentNumber), [m.partnerName, m.reason].filter(Boolean).join(", ")]) }] }],
      actions: [{ key: "f2", label: "Artikel", run: () => open(app, "product", s.productId) }, ...(app.api.may(s.partnerId ? "stock.write" : "purchase.write") ? [{ key: "r", label: "Reklamation", run: () => newClaim(app, { side: s.partnerId ? "customer" : "supplier", query: { serialId: id } }) }] : []), ...(s.partnerId ? [{ key: "f8", label: "Kunde", run: () => open(app, "partner", s.partnerId) }] : []), ...(s.ciId ? [{ key: "f6", label: "Gerät", run: () => open(app, "asset", s.ciId) }] : [])],
    };
  });
}
register("stockSerial", serial);
export async function serialList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Seriennummern", search, empty: "Seriennummer tippen und Enter.", filters: [{ id: "", name: "Alle" }, { id: "Status eq 'in_stock'", name: "Am Lager" }, { id: "Status eq 'delivered' or Status eq 'installed'", name: "Beim Kunden" }],
    load: (q, skip, filter) => app.api.list("StockSerials", { search: q, filter, orderby: "Number", top: 100, skip, count: true }),
    columns: [{ title: "Seriennummer", width: 20, get: (r) => str(r.Number) }, { title: "Artikel", width: 1, grow: true, get: (r) => `${str(r.ProductNumber)} ${str(r.ProductName)}` }, { title: "Status", width: 16, get: (r) => word(SERIAL, r.Status), tone: (r) => (r.Status === "in_stock" ? S.good : undefined) }, { title: "Ort oder Kunde", width: 1, grow: true, get: (r) => str(r.LocationName) || str(r.PartnerName) }],
    open: (r) => serial(app, str(r.ID)),
  });
}

// ── Inventur ──
const COUNT: Record<string, string> = { open: "Wird gezählt", posted: "Gebucht", cancelled: "Verworfen" };
interface CountItem { id: string; productId: string; productNumber: string; productName: string; unit: string; tracking: string; state: string; batch: string | null; serial: string | null; expected: string | null; counted: string | null; reason: string; countedBy: string }
interface Count { id: string; number: string; code: string; locationName: string; countDay: string; blind: boolean; status: string; note: string; version: number; items: CountItem[] }
export async function countList(app: App) {
  await openList<Row>(app, {
    title: "Inventur", searchable: false, filters: [{ id: "", name: "Alle" }, { id: "Status eq 'open'", name: "Offene" }], load: (q, skip, filter) => app.api.list("StockCounts", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true }), empty: "Noch keine Zählliste. F2 legt eine an.",
    columns: [{ title: "Nummer", width: 9, get: (r) => str(r.Number) }, { title: "Lagerort", width: 1, grow: true, get: (r) => `${str(r.LocationCode)}  ${str(r.LocationName)}` }, { title: "Tag", width: 10, get: (r) => day(r.CountDay) }, { title: "Gezählt", width: 10, right: true, get: (r) => `${str(r.Counted)}/${str(r.Items)}` }, { title: "Status", width: 13, get: (r) => word(COUNT, r.Status) }],
    open: (r) => count(app, str(r.ID)),
    actions: app.api.may("stock.write") ? [{ key: "f2", label: "Neue Zählliste", free: true, run: async (_r, view) => { const r = await app.form("Zählliste anlegen", [{ key: "locationId", label: "Lagerort", kind: "lookup", required: true, find: locations(app) }, { key: "blind", label: "Verdeckt zählen", kind: "check", value: true, help: "Die Sollmenge bleibt beim Zählen verborgen." }, { key: "note", label: "Bemerkung", max: 500 }], (v) => app.api.call<{ id: string }>("POST", `${P}/counts`, v), "Anlegen"); if (r) await count(app, r.id); await view.load(app, true); } }] : [],
  });
}
async function count(app: App, id: string) { const c = await app.run(() => app.api.get<Count>(`${P}/counts/${id}`)); if (c) await app.open(new CountView(c)); }
register("stockCount", count);
/** Zählen wie auf Papier: Zeile für Zeile Menge eintippen, Enter springt weiter. Jede Menge ist sofort gespeichert. */
class CountView implements View {
  title = "Inventur"; c: Count; at = 0; line = new Line(); done?: (r: unknown) => void;
  constructor(c: Count) { this.c = c; this.at = Math.max(0, c.items.findIndex((i) => i.counted === null)); }
  idle() { return !this.line.value; }
  keys() { return this.c.status === "open" ? [{ key: "enter", label: "Eintragen" }, { key: "f2", label: "Ergänzen" }, { key: "f4", label: "Grund" }, { key: "f10", label: "Buchen" }, { key: "f9", label: "Verwerfen" }, { key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }] : [{ key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const h = s.height - 3, room = h - 5, c = this.c, from = Math.max(0, Math.min(this.at - Math.floor(room / 2), c.items.length - room)), cols = [9, s.width - 71, 13, 10, 10, 20];
    s.box(0, 1, s.width, h, S.frame, `Inventur ${c.number}  ${c.code} ${c.locationName}  ${day(c.countDay)}`);
    const row = (y: number, t: string[], style: Style) => { let x = 2; t.forEach((v, i) => { s.put(x, y, fit(v, cols[i]!, i === 3 || i === 4 ? "right" : "left"), style); x += cols[i]! + 1; }); };
    row(2, ["Artikel", "Bezeichnung", "Zustand", "Soll", "Gezählt", "Serie, Charge, Grund"], S.head); s.rule(0, 3, s.width, S.frame);
    c.items.slice(from, from + room).forEach((i, n) => { const y = 4 + n, focus = from + n === this.at, off = i.counted !== null && i.expected !== null && Number(i.counted) !== Number(i.expected); if (focus) s.fill(1, y, s.width - 2, 1, S.select); row(y, [i.productNumber, i.productName, word({ ...STATE, reserved: "Reserviert" }, i.state), i.expected === null ? "?" : amount(i.expected), amount(i.counted), [i.serial, i.batch, i.reason].filter(Boolean).join(" ")], focus ? S.select : off ? S.bad : S.text); if (focus && c.status === "open") { const x = 2 + cols[0]! + cols[1]! + cols[2]! + cols[3]! + 4; this.line.draw(s, x, y, 10, S.focus, true); } });
    s.put(2, h, ` ${c.items.filter((i) => i.counted !== null).length} von ${c.items.length} gezählt, ${word(COUNT, c.status)} `, S.strong);
  }
  private async reload(app: App) { const c = await app.run(() => app.api.get<Count>(`${P}/counts/${this.c.id}`)); if (c) { this.c = c; this.at = Math.min(this.at, Math.max(0, c.items.length - 1)); } }
  private async put(app: App, body: object) { if (await app.run(async () => { await app.api.call("PUT", `${P}/counts/${this.c.id}/items`, body, ifMatch(this.c.version)); return true; })) { await this.reload(app); return true; } return false; }
  async key(k: Key, app: App) {
    const i = this.c.items[this.at], live = this.c.status === "open", go = (n: number) => { this.at = Math.max(0, Math.min(this.c.items.length - 1, this.at + n)); this.line.set(""); };
    if (k.name === "esc") return app.close(this);
    if (k.name === "down") return go(1);
    if (k.name === "up") return go(-1);
    if (k.name === "pagedown") return go(10);
    if (k.name === "pageup") return go(-10);
    if (k.name === "f12") return printOut(app, [{ name: "Zählliste", paper: (): Paper => ({ title: "Zählliste", number: this.c.number, refs: [["Lagerort", `${this.c.code} ${this.c.locationName}`], ["Zähltag", day(this.c.countDay)], ["Status", word(COUNT, this.c.status)]], blocks: [{ table: [{ title: "Art.-Nr.", width: 9 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Zustand", width: 9 }, { title: "Soll", width: 8, right: true }, { title: "Gezählt", width: 9, right: true }, { title: "Einh.", width: 8 }], rows: this.c.items.map((x) => ({ cells: [x.productNumber, x.productName, word(STATE, x.state), amount(x.expected), x.counted === null ? "_______" : amount(x.counted), x.unit], ...(x.serial || x.batch || x.reason ? { more: [x.serial && `S/N ${x.serial}`, x.batch && `Charge ${x.batch}`, x.reason].filter(Boolean).join(", ") } : {}) })) }, { signatures: ["Gezählt durch", "Geprüft durch"] }] }) }]);
    if (!live || !app.api.may("stock.write")) return;
    if (k.name === "enter") { const q = this.line.value.trim().replace(",", "."); if (!i) return; if (!q) return go(1); if (!/^\d{1,8}(\.\d{1,3})?$/.test(q)) return app.say("Bitte eine Menge eingeben.", "bad"); if (await this.put(app, { counted: [{ id: i.id, quantity: q }] })) go(1); return; }
    if (k.name === "f4" && i) { const why = await app.form("Grund der Abweichung", [{ key: "reason", label: "Grund", required: true, max: 500, value: i.reason }], async (v) => str(v.reason)); if (why) await this.put(app, { counted: [{ id: i.id, quantity: i.counted, reason: why }] }); return; }
    if (k.name === "f2") { const v = await app.form("Nicht erwarteter Artikel", [{ key: "productId", label: "Artikel", kind: "lookup", required: true, find: stockProducts(app) }, { key: "quantity", label: "Menge", kind: "number", value: "1" }, stateField("state", "Zustand"), { key: "serial", label: "Seriennummer", max: 100 }, { key: "batch", label: "Charge", max: 100 }, { key: "reason", label: "Grund", max: 500 }], async (x) => x, "Ergänzen"); if (v) await this.put(app, { found: { productId: v.productId, state: v.state, ...(v.serial ? { serial: v.serial } : { quantity: v.quantity ?? "1" }), ...(v.batch ? { batch: { number: v.batch } } : {}), ...(v.reason ? { reason: v.reason } : {}) } }); return; }
    if (k.name === "f10" && (await app.confirm("Inventur buchen? Abweichungen werden zu Lagerbewegungen.", "Buchen"))) { if (await step(app, null, "Inventur gebucht.", () => app.api.call("POST", `${P}/counts/${this.c.id}/post`, undefined, ifMatch(this.c.version)))) { const s = app.status; await this.reload(app); app.say(s.text, s.tone); } return; }
    if (k.name === "f9" && (await app.confirm("Diese Zählliste verwerfen?", "Verwerfen", true))) { if (await step(app, null, "Zählliste verworfen.", () => app.api.call("POST", `${P}/counts/${this.c.id}/cancel`, undefined, ifMatch(this.c.version)))) app.close(this); return; }
    this.line.key(k, /^[\d.,]$/);
  }
}
