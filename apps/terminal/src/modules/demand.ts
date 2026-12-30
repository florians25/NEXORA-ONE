import { add, compare, isZero, subtract } from "@nexora/domain";
import { today, type App, type Field } from "../app.ts";
import type { Row } from "../api.ts";
import { amount, day, DEMAND, price, str, typed, word } from "../format.ts";
import { openList, type ListView } from "../list.ts";
import type { RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { ask, step, stockProducts } from "./common.ts";
import type { GridLine } from "./grid.ts";
import { partners } from "./lookups.ts";
import { open } from "./open.ts";
import { newInquiry } from "./sourcing.ts";

// Teile und Bestellvorschläge: Was fehlt, meldet der Server als Bedarf. Hier wird daraus eine Bestellung, und der Bezug zu Reparatur oder Auftrag bleibt erhalten.

const PF = "/api/v1/parts-flow";
interface Part { productNumber: string; name: string; unit: string; quantity: string; reserved: string; done: string; missing: string; requested: string; asked: boolean; requestIds: string[]; purchases: { id: string; number: string; status: string }[] }
interface Offer { id: string; name: string; quantity: string; unit: string; neededOn: string | null; supplierId: string | null; offers: { supplierId: string; name: string; price: string; leadDays: number | null }[] }
interface Placed { id: string; number: string; status: string; unpriced: boolean }

/** Offene Bestellvorschläge bestellen: je Position ein Lieferant, je Lieferant entsteht eine Bestellung */
export async function buy(app: App, ids: string[]): Promise<Placed[] | undefined> {
  const load = async () => { const offers: Offer[] = []; for (let i = 0; i < ids.length; i += 100) offers.push(...(await app.api.get<{ value: Offer[] }>(`${PF}/offers?requestIds=${ids.slice(i, i + 100).join(",")}`)).value); return offers; };
  const offers = await app.run(load), operationId = crypto.randomUUID();
  if (!offers) return undefined;
  if (!offers.length) { app.say("Hierzu ist kein Bestellvorschlag mehr offen.", "bad"); return undefined; }
  const suppliers = partners(app, "IsSupplier eq true and Status eq 'active'"), named = offers.some((o) => o.supplierId && !o.offers.some((x) => x.supplierId === o.supplierId)) ? (await app.run(() => suppliers(""))) ?? [] : [];
  const orders = await app.form("Jetzt bestellen", [
    ...offers.map((o) => { const id = o.supplierId ?? o.offers[0]?.supplierId, name = o.offers.find((x) => x.supplierId === id)?.name ?? named.find((x) => x.id === id)?.name ?? ""; return {
      key: o.id, label: `${amount(o.quantity)} ${o.unit} ${o.name}`, kind: "lookup" as const, required: true, ...(id && name ? { value: id, shown: name } : {}), help: o.offers.length ? o.offers.map((x) => `${x.name} ${isZero(x.price) ? "ohne Preis" : price(x.price)}${x.leadDays === null ? "" : `, ${x.leadDays} Tage`}`).join(" / ") : "Für diesen Artikel ist noch kein Lieferant hinterlegt. F4 zeigt alle.",
      find: async (q: string) => { const own = o.offers.filter((x) => x.name.toLowerCase().includes(q.toLowerCase())).map((x) => ({ id: x.supplierId, name: x.name, hint: `${price(x.price)}${x.leadDays === null ? "" : `, ${x.leadDays} Tage`}` })); return [...own, ...(await suppliers(q)).filter((x) => !own.some((y) => y.id === x.id))]; } }; }),
    { key: "place", label: "Gleich als bestellt", kind: "check", value: true, help: "Sonst entsteht ein Entwurf. Ohne Preis oder über der Freigabegrenze bleibt die Bestellung davor stehen." },
  ], (v) => app.api.call<{ orders: Placed[] }>("POST", `${PF}/order`, { operationId, place: v.place === true, items: offers.map((o) => ({ requestId: o.id, supplierId: v[o.id] })) }).then((r) => r.orders), "Bestellen");
  if (!orders) return undefined;
  const numbers = orders.map((o) => o.number).join(", ");
  app.say(orders.some((o) => o.unpriced) ? `Bestellung ${numbers} angelegt. Es fehlt noch ein Preis, deshalb ist nicht alles bestellt.` : orders.some((o) => o.status === "approval") ? `Bestellung ${numbers} angelegt, die Freigabe steht aus.` : orders.every((o) => o.status === "ordered") ? `Bestellung ${numbers} als bestellt festgehalten. Die E-Mail an den Lieferanten geht aus der Bestellung mit F6.` : `Bestellung ${numbers} als Entwurf angelegt.`, "good");
  return orders;
}
export interface Again { productId: string; name: string; unit: string; quantity?: string; supplierId?: string | null }
/** Nachbestellen: Menge, Lieferant, fertig ist die Bestellung. Bricht jemand dazwischen ab, bleibt der Bedarf als Bestellvorschlag. */
export async function reorder(app: App, items: Again[]): Promise<void> {
  if (!app.api.may("purchase.write", "stock.write")) return app.say("Nachbestellen verlangt die Rechte für Einkauf und Lager.", "bad");
  if (!items.length) return app.say("Hier ist kein Lagerartikel zum Nachbestellen.", "bad");
  const one = items.length === 1, ids = await app.form(one ? `Nachbestellen: ${items[0]!.name}` : "Nachbestellen", [...items.map((i): Field => ({ key: i.productId, label: one ? "Menge" : i.name, kind: "number", required: one, value: typed(i.quantity ?? "1"), help: `${i.name}, in ${i.unit}.${one ? "" : " 0 lässt den Artikel weg."}` })), { key: "neededOn", label: "Benötigt am", kind: "date" }],
    async (v) => { const list = items.filter((i) => compare(str(v[i.productId]) || "0", "0") > 0); return list.length ? (await app.api.call<{ ids: string[] }>("POST", "/api/v1/purchase/requests", { items: list.map((i) => ({ productId: i.productId, quantity: v[i.productId], neededOn: v.neededOn, ...(i.supplierId ? { supplierId: i.supplierId } : {}) })) })).ids : []; }, "Weiter zum Lieferanten");
  if (!ids) return;
  if (!ids.length) return app.say("Es ist keine Menge eingetragen.", "bad");
  if (!(await buy(app, ids))) app.say(`Noch nicht bestellt. ${ids.length === 1 ? "Der Bedarf steht" : `${ids.length} Artikel stehen`} unter Bestellvorschläge.`);
}
/** Übliche Menge: bis zum Zielbestand, sonst eins */
export const refill = (s?: { available: string; onOrder: string; targetStock: string } | null): string => { const n = s ? subtract(subtract(s.targetStock, s.available), s.onOrder) : "0"; return compare(n, "0") > 0 ? n : "1"; };
const some = (list: Part[], field: "reserved" | "requested" | "missing") => list.filter((p) => compare(p[field], "0") > 0).map((p) => `${amount(p[field])} ${p.unit} ${p.name}`);
/** Was aus einer Zusage geworden ist: reservierte Teile und neue Bestellvorschläge, mit dem Weg zur Bestellung */
export async function outcome(app: App, title: string, query: string): Promise<void> {
  if (!app.api.may("stock.read")) return;
  const list = (await app.run(() => app.api.get<{ value: Part[] }>(`${PF}?${query}`)))?.value;
  if (!list?.length) return;
  const reserved = some(list, "reserved"), requested = some(list, "requested"), missing = some(list.filter((p) => isZero(p.requested)), "missing"), ids = [...new Set(list.flatMap((p) => p.requestIds))];
  const text = [title, "", ...(reserved.length ? ["Reserviert:", ...reserved.map((x) => `- ${x}`)] : []), ...(requested.length ? ["Bestellvorschlag erstellt:", ...requested.map((x) => `- ${x}`)] : []), ...(missing.length ? ["Fehlt noch, ohne Bestellvorschlag:", ...missing.map((x) => `- ${x}`)] : [])].join("\n");
  if (!ids.length || !app.api.may("purchase.write")) { await app.message("Teile", text); return; }
  if (await app.confirm(text, "Jetzt bestellen")) await buy(app, ids);
}
/** Alles bestellen, was zu diesem Vorgang noch offen vorgeschlagen ist */
export async function buyFor(app: App, query: string): Promise<void> {
  const list = await app.run(() => app.api.get<{ value: Part[] }>(`${PF}?${query}`)), ids = [...new Set((list?.value ?? []).flatMap((p) => p.requestIds))];
  if (ids.length) await buy(app, ids); else if (list) app.say("Hierzu ist kein Bestellvorschlag offen.", "bad");
}
/** Ware für einen Kundenauftrag sichern: reservieren, was da ist, für den Rest Bestellvorschläge */
export async function secure(app: App, salesDocumentId: string, number: string): Promise<void> {
  const operationId = crypto.randomUUID(), done = await app.run(() => app.api.call<{ requestIds: string[] }>("POST", `${PF}/cover`, { operationId, salesDocumentId }));
  if (done) await outcome(app, `Kundenauftrag ${number}`, `orderId=${salesDocumentId}`);
}
/** Nach dem Erfassen eines Auftrags gleich fragen, solange noch Ware ungedeckt ist */
export async function offerSecure(app: App, salesDocumentId: string, number: string): Promise<void> {
  if (!app.api.may("stock.write") || !app.api.may("stock.read")) return;
  const short = ((await app.run(() => app.api.get<{ value: (Part & { uncovered?: string })[] }>(`${PF}?orderId=${salesDocumentId}`)))?.value ?? []).filter((p) => compare(p.uncovered ?? p.missing, "0") > 0);
  if (short.length && (await app.confirm(`Ware für Auftrag ${number} sichern?\n\n${short.map((p) => `- ${amount(p.uncovered ?? p.missing)} ${p.unit} ${p.name}`).join("\n")}\n\nVorhandenes wird reserviert, für den Rest entstehen Bestellvorschläge.`, "Ware sichern"))) await secure(app, salesDocumentId, number);
}

// ── Bestellvorschläge in der Bestellerfassung ──
const isOpen = (r: Row) => !r.InquiryNumber;
const purpose = (r: Row) => str(r.Reference) || word(DEMAND, r.Source);
export const openRequests = async (app: App, filter = ""): Promise<Row[]> => (app.api.may("stock.read") ? (await app.api.list("PurchaseRequests", { filter: ["Status eq 'open'", filter].filter(Boolean).join(" and "), orderby: "Name,CreatedAt", top: 200 })).rows.filter(isOpen) : []);
type Make = (productId: string, quantity: string) => Promise<GridLine[]>;
interface Need { salesItemId: string | null; requestIds: string[]; expectedOn: string | null }
/** Aus gewählten Vorschlägen werden Positionen. Je Kundenauftragsposition eine eigene, damit die Ware beim Eingang dorthin geht. */
export async function toLines(app: App, rows: Row[], make: Make, typed?: GridLine): Promise<GridLine[]> {
  const out: GridLine[] = [], sales = new Map<string, Need[]>();
  for (const id of new Set(rows.map((r) => str(r.SalesDocumentID)).filter(Boolean))) sales.set(id, (await app.api.get<{ value: Need[] }>(`/api/v1/purchase/needs?kind=order&id=${id}`)).value);
  for (const r of rows) {
    const id = str(r.ID), productId = str(r.ProductID), quantity = str(r.Quantity), need = sales.get(str(r.SalesDocumentID))?.find((n) => n.requestIds.includes(id)), item = need?.salesItemId ?? null, same = productId ? out.find((l) => l.rest.productId === productId && l.rest.salesItemId === item) : undefined;
    if (same) { same.quantity = add(same.quantity, quantity); (same.rest.requestIds as string[]).push(id); continue; }
    const base = typed ?? (productId ? (await make(productId, quantity))[0] : undefined) ?? { kind: "item", number: "", name: str(r.Name), description: "", quantity, unit: str(r.Unit), unitPrice: "0", discountPercent: "0", taxClass: "standard", rest: {} };
    out.push({ ...base, quantity, rest: { ...base.rest, requestIds: [id], salesItemId: item, expectedOn: need?.expectedOn ?? (str(r.NeededOn) || null) } });
  }
  // Was von Hand darüber hinaus eingegeben wurde, bleibt freie Menge
  const extra = typed ? subtract(typed.quantity, out.reduce((n, l) => add(n, l.quantity), "0")) : "0", free = out.find((l) => !l.rest.salesItemId);
  if (typed && compare(extra, "0") > 0) { if (free) free.quantity = add(free.quantity, extra); else out.push({ ...typed, quantity: extra }); }
  return out;
}
/** Vorschläge ankreuzen und als Positionen übernehmen */
export async function pickRequests(app: App, supplierId: string, taken: Set<string>): Promise<Row[]> {
  let chosen: Row[] = [];
  await openList<Row>(app, {
    title: "Bestellvorschläge übernehmen", empty: "Keine offenen Bestellvorschläge.", filters: [{ id: `(SupplierID eq ${supplierId} or SupplierID eq null)`, name: "Dieser Lieferant" }, { id: "", name: "Alle offenen" }], searchable: false, mark: true,
    load: async (_q, _s, filter) => { const rows = (await openRequests(app, filter)).filter((r) => !taken.has(str(r.ID))); return { rows, count: rows.length }; },
    columns: columns(app), actions: [{ key: "f10", label: "Übernehmen", run: (_r, view) => { chosen = view.chosen; app.close(view); } }],
  });
  return chosen;
}
/** Von Hand eingetippter Artikel, zu dem schon ein Vorschlag offen ist: erledigt ihn diese Bestellung? */
export async function settle(app: App, line: GridLine, taken: Set<string>, make: Make): Promise<GridLine[]> {
  if (!line.rest.productId || (line.rest.requestIds as string[] | undefined)?.length) return [line];
  const rows = (await app.run(() => openRequests(app, `ProductID eq ${str(line.rest.productId)}`)))?.filter((r) => !taken.has(str(r.ID))) ?? [];
  if (!rows.length || !(await app.confirm(`Zu ${line.name} ist schon ein Bestellvorschlag offen:\n\n${rows.map((r) => `- ${amount(r.Quantity)} ${str(r.Unit)}, ${purpose(r)}`).join("\n")}\n\nMit dieser Position erledigen? Die Menge deckt dann mindestens diesen Bedarf.`, "Erledigen"))) return [line];
  return (await app.run(() => toLines(app, rows, make, line))) ?? [line];
}

// ── Liste ──
const columns = (app: App) => [
  { title: "Menge", width: 7, right: true, get: (r: Row) => amount(r.Quantity) }, { title: "Einh.", width: 7, minor: true, get: (r: Row) => str(r.Unit) }, { title: "Artikel", width: 8, get: (r: Row) => str(r.ProductNumber) }, { title: "Bezeichnung", width: 3, grow: true, get: (r: Row) => str(r.Name) },
  { title: "Für", width: 13, get: purpose }, ...(app.api.may("purchase.read") ? [{ title: "Lieferant", width: 2, grow: true, get: (r: Row) => str(r.SupplierName) || "offen", tone: (r: Row) => (r.SupplierName ? undefined : S.strong) }] : []), { title: "Benötigt", width: 10, get: (r: Row) => day(r.NeededOn), tone: (r: Row) => (r.NeededOn && str(r.NeededOn) < today() ? S.bad : undefined) }, { title: "Vom", width: 10, minor: true, get: (r: Row) => day(r.CreatedAt) },
];
interface Low { productId: string; number: string; name: string; unit: string; available: string; minimumStock: string; supplierId: string | null; supplierName: string | null; quantity: string }
/** Bestellvorschläge: gemeldeter Bedarf und Artikel unter Mindestbestand */
export async function demandList(app: App, search = ""): Promise<void> {
  const write = app.api.may("purchase.write"), note = app.api.may("stock.write");
  const order = async (rows: Row[], view: ListView<Row>) => {
    // Mindestbestand ist noch kein gemeldeter Bedarf: erst melden, dann bestellen
    const low = rows.filter((r) => r.Low), known = rows.filter((r) => !r.Low && r.Status === "open" && isOpen(r)).map((r) => str(r.ID));
    if (!low.length && !known.length) return app.say("Davon ist nichts mehr zu bestellen.", "bad");
    if (low.length && !note) return app.say("Bedarf aus dem Mindestbestand zu melden, verlangt das Recht zum Buchen im Lager.", "bad");
    const made = low.length ? await app.run(() => app.api.call<{ ids: string[] }>("POST", "/api/v1/purchase/requests", { items: low.map((r) => ({ productId: r.ProductID, quantity: r.Quantity, supplierId: r.SupplierID, source: "minimum_stock" })) })) : { ids: [] };
    if (made) await buy(app, [...known, ...made.ids]);
    const status = app.status; view.marks.clear(); await view.load(app, true); if (status.text) app.say(status.text, status.tone);
  };
  await openList<Row>(app, {
    title: "Bestellvorschläge", search, empty: "Nichts zu bestellen.",
    filters: [{ id: "Status eq 'open'", name: "Offene" }, { id: "Status eq 'open' and RepairOrderID ne null", name: "Für Reparaturen" }, { id: "Status eq 'open' and SalesDocumentID ne null", name: "Für Kundenaufträge" }, ...(app.api.may("purchase.read") ? [{ id: "low", name: "Unter Mindestbestand" }] : []), { id: "Status eq 'ordered'", name: "Bestellte" }],
    load: async (q, skip, filter) => {
      if (filter !== "low") return app.api.list("PurchaseRequests", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true });
      const rows = (await app.api.get<{ value: Low[] }>("/api/v1/purchase/suggestions")).value.filter((x) => `${x.number} ${x.name}`.toLowerCase().includes(q.toLowerCase()));
      return { count: rows.length, rows: rows.map((x): Row => ({ ID: x.productId, Low: true, ProductID: x.productId, ProductNumber: x.number, Name: x.name, Quantity: x.quantity, Unit: x.unit, SupplierID: x.supplierId, SupplierName: x.supplierName, Source: "minimum_stock", Status: "open", NeededOn: null, CreatedAt: null, Reference: `frei ${amount(x.available)}/${amount(x.minimumStock)}` })) };
    },
    columns: [...columns(app), { title: "Bestellung", width: 10, minor: true, get: (r) => str(r.OrderNumber) || (r.InquiryNumber ? `A ${str(r.InquiryNumber)}` : "") }],
    open: (r) => (r.OrderID ? open(app, "purchaseOrder", r.OrderID) : r.RepairOrderID ? open(app, "repair", r.RepairOrderID) : r.SalesDocumentID ? open(app, "salesOrder", r.SalesDocumentID) : r.ServiceOrderID ? open(app, "order", r.ServiceOrderID) : open(app, "product", r.ProductID)),
    actions: [...(write ? [{ key: "f3", label: "Bestellen", run: (_r: Row, view: ListView<Row>) => order(view.chosen, view) }] : []),
      ...(write && note ? [{ key: "f8", label: "Nochmal", run: async (_r: Row, view: ListView<Row>) => { await reorder(app, view.chosen.filter((r) => r.ProductID).map((r) => ({ productId: str(r.ProductID), name: str(r.Name), unit: str(r.Unit), quantity: str(r.Quantity), supplierId: str(r.SupplierID) || null }))); await view.load(app, true); } }] : []),
      ...(note ? [{ key: "f2", label: "Neu", free: true, run: async (_r: Row, view: ListView<Row>) => { await ask(app, null, "Bedarf melden", [{ key: "productId", label: "Artikel", kind: "lookup", required: true, find: stockProducts(app) }, { key: "quantity", label: "Menge", kind: "number", required: true, value: "1" }, { key: "neededOn", label: "Benötigt am", kind: "date" }, { key: "note", label: "Bemerkung", max: 500 }], "Bedarf gemeldet.", (v) => app.api.call("POST", "/api/v1/purchase/requests", { items: [{ productId: v.productId, quantity: v.quantity, neededOn: v.neededOn, note: v.note || "" }] }), "Melden"); await view.load(app, true); } }] : [])],
    ...(note ? { batch: [...(write ? [{ label: "Lieferanten anfragen", run: async (rows: Row[], view: ListView<Row>) => { const ids = rows.filter((r) => !r.Low && r.Status === "open" && isOpen(r)).map((r) => str(r.ID)); if (!ids.length) return app.say("Davon ist nichts mehr offen.", "bad"); await newInquiry(app, ids); await view.load(app, true); } }] : []), { label: "Vorschläge verwerfen", run: async (rows: Row[], view: ListView<Row>) => { const ids = rows.filter((r) => !r.Low && r.Status === "open").map((r) => str(r.ID)); if (ids.length && (await app.confirm(`${ids.length} Vorschläge verwerfen? Der Bedarf gilt dann als erledigt.`, "Verwerfen", true)) && (await step(app, null as RecordView | null, "Verworfen.", () => app.api.call("POST", "/api/v1/purchase/requests/cancel", { ids })))) await view.load(app, true); } }] } : {}),
  });
}
