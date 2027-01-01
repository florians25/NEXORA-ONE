import { add, compare } from "@nexora/domain";
import type { App, Field } from "../app.ts";
import { today } from "../app.ts";
import { ServerError, type Row } from "../api.ts";
import { COPY, DRAFT, type Paper } from "../forms.ts";
import { amount, CLAIM, day, DELIVERY, INBOUND, money, price, PURCHASE, stamp, str, typed, until, word } from "../format.ts";
import { openList } from "../list.ts";
import { notes, openRecord, upNext, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { address, ask, ifMatch, locations, mailed, partnerAddress, positions, reason, serials, serialsAt, step, stateField, todayField } from "./common.ts";
import { mayCreate, newArticle } from "./article.ts";
import { buy, openRequests, pickRequests, reorder, settle, toLines } from "./demand.ts";
import { related } from "./flow.ts";
import { editLines, type GridLine } from "./grid.ts";
import { articleId, articleInfo, articles, map, partners } from "./lookups.ts";
import { open, register } from "./open.ts";

// ── Bestellungen ──
const PO = "/api/v1/purchase/orders";
interface OrderItem { id: string; position: number; productId: string | null; productNumber: string | null; supplierNumber: string; manufacturerNumber: string; name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; netAmount: string; taxClass: string; expectedOn: string | null; salesItemId: string | null; costCenterId: string | null; received: string; open: string; [key: string]: unknown }
interface Order { id: string; number: string; revision: number; version: number; status: string; supplierId: string; supplierName: string; contactName: string | null; orderDate: string | null; expectedOn: string | null; paymentTerm: string | null; note: string; internalNote: string; netTotal: string; createdBy: string; approvedBy: string; confirmationNumber: string; confirmedOn: string | null; cancelReason: string; overdue: boolean; receivedPercent: number; supplierEmail: string; items: OrderItem[]; totals: { net: string; gross: string; taxes: { rate: string; net: string; tax: string }[] }; receipts: { id: string; number: string; supplierNote: string; deliveredOn: string; createdBy: string }[]; invoices: { id: string; number: string; supplierNumber: string; grossTotal: string; invoiceDate: string }[] }
export async function purchaseList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Bestellungen", search, filters: [{ id: "Status ne 'completed' and Status ne 'cancelled'", name: "Laufende" }, { id: "Status eq 'ordered'", name: "Bestellt" }, { id: "Overdue eq true", name: "Überfällig" }, { id: "Status eq 'approval'", name: "Freigabe offen" }, { id: "", name: "Alle" }],
    load: (q, skip, filter) => app.api.list("PurchaseOrders", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Lieferant", width: 1, grow: true, get: (r) => str(r.SupplierName) }, { title: "Status", width: 15, get: (r) => word(PURCHASE, r.Status), tone: (r) => (r.Status === "approval" ? S.strong : undefined) }, { title: "Bestellt", width: 10, minor: true, get: (r) => day(r.OrderDate) }, { title: "Erwartet", width: 10, get: (r) => day(r.ExpectedOn), tone: (r) => (r.Overdue ? S.bad : undefined) }, { title: "Da", width: 5, right: true, get: (r) => `${str(r.ReceivedPercent)} %` }, { title: "Netto EUR", width: 11, right: true, get: (r) => money(r.NetTotal) }],
    open: (r) => order(app, str(r.ID)),
    actions: app.api.may("purchase.write") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newPurchase(app); await view.load(app, true); } }, { key: "f3", label: "Wareneingang", run: async (r, view) => { await receive(app, str(r.ID)); await view.load(app, true); } }] : [],
  });
}
export async function newPurchase(app: App) {
  const made = await app.form("Bestellung erfassen", [{ key: "supplierId", label: "Lieferant", kind: "lookup", required: true, find: partners(app, "IsSupplier eq true and Status eq 'active'") }, { key: "expectedOn", label: "Erwartet am", kind: "date" }, { key: "note", label: "Hinweis an Lieferant", kind: "long" }], (v) => app.api.call<{ id: string }>("POST", PO, v), "Weiter zu den Positionen");
  if (!made) return;
  const o = await app.run(() => app.api.get<Order>(`${PO}/${made.id}`));
  if (o) await lines(app, o, true);
  await order(app, made.id);
}
const KEEP = ["id", "productId", "supplierNumber", "manufacturerNumber", "expectedOn", "salesItemId", "costCenterId"];
const requested = (rows: GridLine[]) => new Set(rows.flatMap((l) => (l.rest.requestIds as string[] | undefined) ?? []));
interface Offer { productId: string; productNumber: string; name: string; unit: string; taxClass: string; supplierNumber: string; manufacturerNumber: string; unitPrice: string | null; quantity: string }
async function lines(app: App, o: Order, fresh = false): Promise<boolean> {
  const toItem = (l: GridLine) => ({ ...l.rest, name: l.name, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxClass: l.taxClass }), pick = async (id: string, quantity: string): Promise<GridLine[]> => (await app.api.call<{ value: Offer[] }>("POST", "/api/v1/purchase/offers", { supplierId: o.supplierId, productIds: [id] })).value.map((x) => ({ kind: "item", number: x.productNumber, name: x.name, description: "", quantity, unit: x.unit, unitPrice: x.unitPrice ?? "0", discountPercent: "0", taxClass: x.taxClass, rest: { productId: x.productId, supplierNumber: x.supplierNumber, manufacturerNumber: x.manufacturerNumber } }));
  const take = async (rows: GridLine[]) => { const chosen = await pickRequests(app, o.supplierId, requested(rows)); return chosen.length ? (await app.run(() => toLines(app, chosen, pick))) ?? [] : []; };
  // Liegt für diesen Lieferanten schon etwas bereit, zuerst das zeigen
  const start = fresh && (await app.run(() => openRequests(app, `SupplierID eq ${o.supplierId}`)))?.length ? await take([]) : [];
  return editLines(app, {
    ...(mayCreate(app) ? { create: (text: string) => newArticle(app, { text, supplier: { id: o.supplierId, name: o.supplierName } }) } : {}), info: articleInfo(app), added: (l, rows) => settle(app, l, requested(rows), pick), source: { label: "Vorschläge", run: take },
    title: `Bestellung ${o.number} - ${o.supplierName}`, texts: false, search: articles(app, true), pick,
    lines: [...start, ...o.items.map((i): GridLine => ({ kind: "item", number: str(i.productNumber), name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, discountPercent: i.discountPercent, taxClass: i.taxClass, rest: Object.fromEntries(KEEP.map((k) => [k, i[k] ?? null])) }))],
    article: async (text, quantity) => { const id = await articleId(app, text, true); return id ? pick(id, quantity) : undefined; },
    calculate: async (rows) => { const r = await app.api.call<{ nets: string[]; totals: Order["totals"] }>("POST", "/api/v1/purchase/calculate", { supplierId: o.supplierId, items: rows.map(toItem) }); return { nets: r.nets, net: r.totals.net, gross: r.totals.gross, tax: add("0.00", ...r.totals.taxes.map((x) => x.tax)) }; },
    save: (rows) => app.api.call("PUT", `${PO}/${o.id}/items`, { items: rows.map(toItem) }, ifMatch(o.version)),
  });
}
/** Neue Bestellung beim selben Lieferanten mit denselben Artikeln; Bezüge zu Auftrag und Bedarf gehen nicht mit */
async function template(app: App, o: Order) {
  if (!(await app.confirm(`Dieselben ${o.items.length} Positionen noch einmal bei ${o.supplierName} bestellen?\nEs entsteht ein Entwurf.`, "Entwurf anlegen"))) return;
  const id = await app.run(async () => {
    const made = await app.api.call<{ id: string }>("POST", PO, { supplierId: o.supplierId, ...(o.note ? { note: o.note } : {}) }), fresh = await app.api.get<Order>(`${PO}/${made.id}`);
    await app.api.call("PUT", `${PO}/${made.id}/items`, { items: o.items.map((i) => ({ productId: i.productId, supplierNumber: i.supplierNumber, manufacturerNumber: i.manufacturerNumber, costCenterId: i.costCenterId, name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, discountPercent: i.discountPercent, taxClass: i.taxClass })) }, ifMatch(fresh.version));
    return made.id;
  });
  if (id) { app.say("Neue Bestellung nach dieser Vorlage angelegt. Preise bitte prüfen.", "good"); await order(app, id); }
}
async function order(app: App, id: string) {
  const url = `${PO}/${id}`, write = app.api.may("purchase.write");
  await openRecord(app, async () => {
    const o = await app.api.get<Order>(url), v = ifMatch(o.version), act = (path: string, body?: object) => app.api.call("POST", `${url}/${path}`, body, v), draft = o.status === "draft", live = ["ordered"].includes(o.status);
    const links = await related(app, "purchase_order", id);
    return {
      flow: ["purchase_order", id], title: `Bestellung ${o.number}`, status: { text: `${word(PURCHASE, o.status)}${live ? `, ${o.receivedPercent} % geliefert` : ""}`, ...(o.overdue ? { tone: S.bad } : o.status === "completed" ? { tone: S.good } : {}) },
      tabs: [
        { name: "Daten", blocks: [{ panels: [
          { title: "Lieferant", facts: [["Name", o.supplierName], ["Kontaktperson", str(o.contactName)], ["E-Mail", o.supplierEmail], ["Zahlungsziel", str(o.paymentTerm)], ["Auftragsbest.", o.confirmationNumber]] },
          { title: "Bestellung", minor: ["Angelegt von", "Freigabe", "Fassung"], facts: [["Bestellt am", day(o.orderDate)], ["Erwartet am", (o.confirmedOn ?? o.expectedOn) ? `${day(o.confirmedOn ?? o.expectedOn)}${live ? until((o.confirmedOn ?? o.expectedOn)!) : ""}${o.confirmedOn ? " bestätigt" : ""}` : "", o.overdue ? S.bad : undefined], ["Geliefert", draft ? "" : `${o.receivedPercent} %`], ["Angelegt von", o.createdBy], ["Freigabe", o.approvedBy], o.revision > 1 ? ["Fassung", String(o.revision)] : null] },
        ] }, ...upNext(draft ? (o.items.length ? "Entwurf abschließen (F3)" : "Positionen erfassen (F2)") : o.status === "approval" ? "Freigabe (F3)" : o.status === "approved" ? "Bestellen (F3)" : live ? (o.overdue ? "Liefertermin überschritten, beim Lieferanten nachfragen" : "Wareneingang buchen (F3)") : ""), { head: "Positionen" },
          { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 7, right: true }, { title: "Offen", width: 7, right: true }, { title: "Preis", width: 10, right: true }, { title: "Netto EUR", width: 11, right: true }], rows: o.items.map((i) => [String(i.position), str(i.productNumber), i.name, amount(i.quantity), amount(i.open), price(i.unitPrice), money(i.netAmount)]), empty: "Noch keine Positionen. F2 erfasst sie.", open: (n) => (o.items[n]?.productId ? open(app, "product", o.items[n]!.productId) : undefined) },
          { sum: [["Netto EUR", money(o.totals.net)], ...o.totals.taxes.map((t): [string, string] => [`MwSt. ${amount(t.rate)} %`, money(t.tax)]), ["Gesamt EUR", money(o.totals.gross), S.strong]] }, ...notes(["Hinweis an den Lieferanten", o.note], ["Interne Notiz", o.internalNote, S.strong], ["Storniert", o.cancelReason, S.bad])] },
        { name: "Eingänge & Rechnungen", blocks: [{ head: "Wareneingänge" }, { table: [{ title: "Nummer", width: 9 }, { title: "Lieferschein", width: 1, grow: true }, { title: "Tag", width: 10 }, { title: "Von", width: 16 }], rows: o.receipts.map((r) => [r.number, r.supplierNote, day(r.deliveredOn), r.createdBy]), empty: "Noch nichts geliefert.", open: (n) => open(app, "goodsReceipt", o.receipts[n]?.id) }, { head: "Rechnungen" }, { table: [{ title: "Nummer", width: 9 }, { title: "Nr. Lieferant", width: 1, grow: true }, { title: "Vom", width: 10 }, { title: "Brutto EUR", width: 12, right: true }], rows: o.invoices.map((r) => [r.number, r.supplierNumber, day(r.invoiceDate), money(r.grossTotal)]), empty: "Noch keine.", open: (n) => open(app, "supplierInvoice", o.invoices[n]?.id) }] },
        ...links,
      ],
      actions: [
        ...(write && draft ? [{ key: "f2", label: "Positionen", run: async (w: RecordView) => { if (await lines(app, o)) { app.say("Positionen gespeichert.", "good"); await w.refresh(app); } } }, { key: "f3", label: "Abschließen", run: (w: RecordView) => step(app, w, "Entwurf abgeschlossen.", () => act("submit")) }] : []),
        ...(o.status === "approval" && app.api.may("purchase.approve") ? [{ key: "f3", label: "Freigeben", run: (w: RecordView) => ask(app, w, "Bestellung freigeben", [{ key: "note", label: "Bemerkung", kind: "long" }], "Bestellung freigegeben.", (x) => act("approve", x.note ? x : {}), "Freigeben") }] : []),
        ...(write && o.status === "approved" ? [{ key: "f3", label: "Bestellen", run: async (w: RecordView) => { if (await app.confirm("Als bestellt festschreiben? Die E-Mail an den Lieferanten folgt mit F6.", "Bestellen")) await step(app, w, "Als bestellt festgehalten.", () => act("order")); } }] : []),
        ...(live && app.api.may("stock.write") ? [{ key: "f3", label: "Wareneingang", run: async (w: RecordView) => { await receive(app, id); await w.refresh(app); } }] : []),
        ...(write && ["ordered", "cancelled"].includes(o.status) ? [{ key: "f6", label: "E-Mail", run: async () => { const operationId = crypto.randomUUID(), r = await app.form("Bestellung per E-Mail", [{ key: "recipient", label: "E-Mail-Adresse", required: true, max: 254, value: o.supplierEmail }, { key: "message", label: "Nachricht", kind: "long" }], (x) => app.api.call<{ status?: string; recipient?: string }>("POST", `${url}/mail`, { operationId, recipient: x.recipient, ...(x.message ? { message: x.message } : {}) }, v), "Senden"); if (r) app.say(mailed(r, "Bestellung"), "good"); } }] : []),
        ...(write && !draft ? [{ key: "n", label: "Nochmal", run: () => template(app, o) }] : []),
        { key: "f8", label: "Lieferant", run: () => open(app, "partner", o.supplierId) },
      ],
      more: write ? [
        ...(o.receipts.length && app.api.may("stock.read") ? [{ label: "Reklamation anlegen", hint: "gelieferte Ware", run: () => newClaim(app, { side: "supplier", query: { orderId: id } }) }] : []),
        { label: "Nochmal bestellen", hint: "neuer Entwurf", run: () => template(app, o) },
        ...(o.status === "approval" && app.api.may("purchase.approve") ? [{ label: "Freigabe ablehnen", run: (w: RecordView) => ask(app, w, "Freigabe ablehnen", [reason()], "Zurück im Entwurf.", (x) => act("reject", x), "Ablehnen") }] : []),
        ...(live ? [{ label: "Auftragsbestätigung eintragen", run: (w: RecordView) => ask(app, w, "Auftragsbestätigung", [{ key: "confirmationNumber", label: "Nummer", required: true, max: 100, value: o.confirmationNumber }, { key: "confirmedOn", label: "Bestätigt am", kind: "date", value: o.confirmedOn ?? today() }, { key: "announcedOn", label: "Zugesagter Termin", kind: "date", value: o.expectedOn }], "Bestätigung eingetragen.", (x) => app.api.call("PUT", `${url}/confirmation`, x, v)) }, { label: "Offene Restmengen schließen", run: (w: RecordView) => ask(app, w, "Restmengen schließen", [reason()], "Restmengen geschlossen.", (x) => act("close-items", x), "Schließen") }] : []),
        ...(!["completed", "cancelled"].includes(o.status) && !o.receipts.length ? [{ label: "Stornieren", run: (w: RecordView) => ask(app, w, "Bestellung stornieren", [reason()], "Bestellung storniert.", (x) => act("cancel", x), "Stornieren") }] : []),
      ] : [],
      forms: [{ name: "Bestellung", paper: async (): Promise<Paper> => ({ title: "Bestellung", number: o.number, mark: ["ordered", "completed"].includes(o.status) ? COPY : DRAFT, address: await partnerAddress(app, o.supplierId), refs: [["Bestell-Nr.", o.number], ["Datum", day(o.orderDate) || day(today())], ["Bearbeiter", o.createdBy], ["Liefertermin", day(o.expectedOn)], ["Bestätigung", o.confirmationNumber]], blocks: [positions(o.items.map((i) => ({ ...i, description: [i.supplierNumber && `Ihre Nr. ${i.supplierNumber}`, i.description].filter(Boolean).join("\n") }))), { sums: [{ label: "Netto EUR", value: money(o.totals.net) }, ...o.totals.taxes.map((t) => ({ label: `MwSt. ${amount(t.rate)} %`, value: money(t.tax) })), { label: "GESAMT EUR", value: money(o.totals.gross), strong: true }] }, ...(o.note ? [{ blank: 1 }, { text: o.note }] : []), { signatures: ["Datum", "Unterschrift"] }] }) }],
      originals: [{ name: "Bestellung vom Server", path: `${url}/pdf` }],
    };
  });
}
register("purchaseOrder", order);

// ── Wareneingang ──
interface Due { id: string; number: string; supplierName: string; defaultLocationId: string | null; items: { id: string; productNumber: string | null; name: string; unit: string; open: string; tracking: string; stocked: boolean; locationId: string | null }[] }
export async function receivable(app: App) {
  type R = { id: string; number: string; supplierName: string; expectedOn: string | null; openItems: number; receivedPercent: number; overdue: boolean; reference: string };
  let all: R[] = [];
  await openList<R>(app, {
    title: "Wareneingang: erwartete Bestellungen", load: async (q) => { all = (await app.api.get<{ value: R[] }>("/api/v1/purchase/receivable")).value; const rows = all.filter((r) => `${r.number} ${r.supplierName} ${r.reference}`.toLowerCase().includes(q.toLowerCase())); return { rows, count: rows.length }; },
    columns: [{ title: "Bestellung", width: 10, get: (r) => r.number }, { title: "Lieferant", width: 1, grow: true, get: (r) => r.supplierName }, { title: "Erwartet", width: 10, get: (r) => day(r.expectedOn), tone: (r) => (r.overdue ? S.bad : undefined) }, { title: "Offene Pos.", width: 11, right: true, get: (r) => String(r.openItems) }, { title: "Da", width: 6, right: true, get: (r) => `${r.receivedPercent} %` }, { title: "Für", width: 12, get: (r) => str(r.reference) }],
    open: async (r) => { await receive(app, r.id); }, empty: "Keine Lieferung erwartet.",
  });
}
export async function receive(app: App, id: string) {
  const o = await app.run(() => app.api.get<Due>(`/api/v1/purchase/receivable/${id}`));
  if (!o) return;
  const due = o.items.filter((i) => Number(i.open) > 0), place = o.defaultLocationId ? await app.run(() => app.api.one("StockLocations", o.defaultLocationId!)) : undefined, operationId = crypto.randomUUID();
  if (!due.length) return app.say("Diese Bestellung ist vollständig geliefert.", "bad");
  const v = await app.form(`Wareneingang ${o.number}, ${o.supplierName}`, [
    { key: "supplierNote", label: "Lieferschein-Nr.", max: 100 }, todayField("deliveredOn", "Geliefert am"), { key: "locationId", label: "Lagerort", kind: "lookup", required: due.some((i) => i.stocked), find: locations(app), ...(place ? { value: place.ID, shown: str(place.Name) } : {}) },
    { key: "h", label: "Gelieferte Mengen", kind: "head" }, ...due.map((i): Field => ({ key: i.id, label: `${str(i.productNumber)} ${i.name}`, kind: "number", value: typed(i.open), help: `${i.name}: noch ${amount(i.open)} ${i.unit} offen. 0 heißt nicht dabei.` })),
    { key: "condition", label: "Zustand", kind: "select", required: true, options: [{ id: "ok", name: "In Ordnung" }, { id: "damaged", name: "Beschädigt, sperren" }, { id: "wrong", name: "Falsche Ware, sperren" }] }, { key: "reason", label: "Was ist damit?", required: true, max: 500, when: (x) => x.condition !== "ok" }, { key: "note", label: "Bemerkung", max: 500 },
  ], async (x) => x, "Weiter");
  if (!v) return;
  const items: object[] = [];
  for (const i of due) {
    const quantity = str(v[i.id]) || "0";
    if (!(Number(quantity) > 0)) continue;
    const list = await serials(app, i.tracking, `${i.name}: gelieferte Seriennummern`, quantity);
    if (!list) return app.say("Wareneingang nicht gebucht.", "bad");
    const batch = i.tracking === "batch" ? await app.form(`Charge: ${i.name}`, [{ key: "number", label: "Chargennummer", required: true, max: 100 }, { key: "expiresOn", label: "Haltbar bis", kind: "date" }], async (x) => x, "Weiter") : null;
    if (batch === undefined) return app.say("Wareneingang nicht gebucht.", "bad");
    items.push({ orderItemId: i.id, quantity, condition: v.condition, ...(i.stocked ? { locationId: v.locationId } : {}), ...(list.length ? { serials: list } : {}), ...(batch ? { batch } : {}), ...(v.reason ? { reason: v.reason } : {}) });
  }
  if (!items.length) return app.say("Es ist keine Menge eingetragen.", "bad");
  await step(app, null, "Wareneingang gebucht.", () => app.api.call("POST", `${PO}/${id}/receipts`, { operationId, deliveredOn: v.deliveredOn, ...(v.supplierNote ? { supplierNote: v.supplierNote } : {}), ...(v.note ? { note: v.note } : {}), items }));
}

interface Arrival { id: string; number: string; kind: string; orderId: string | null; orderNumber: string | null; supplierId: string; supplierName: string; supplierNote: string; deliveredOn: string; reversed: boolean; createdBy: string; note: string; items: { position: number; productId: string | null; productNumber: string | null; name: string; quantity: string; unit: string; condition: string; location: string | null; batch: string | null; reason: string; serials: { number: string }[]; usedFor: string[] }[] }
const CONDITION: Record<string, string> = { ok: "In Ordnung", damaged: "Beschädigt", wrong: "Falsche Ware" };
register("goodsReceipt", (app, id) => openRecord(app, async () => {
  const r = await app.api.get<Arrival>(`/api/v1/purchase/receipts/${id}`), more = (i: Arrival["items"][number]) => [i.serials.length ? `S/N ${i.serials.map((s) => s.number).join(", ")}` : "", i.batch && `Charge ${i.batch}`, i.condition !== "ok" && `${word(CONDITION, i.condition)}: ${i.reason}`, i.usedFor.length && `Für ${i.usedFor.join(", ")}`].filter(Boolean).join("\n");
  return {
    flow: ["goods_receipt", id], title: `${r.kind === "return" ? "Rücksendung" : "Wareneingang"} ${r.number}`, ...(r.reversed ? { status: { text: "Zurückgenommen", tone: S.bad } } : {}),
    tabs: [{ name: "Eingang", blocks: [{ panels: [
      { title: "Lieferant", facts: [["Name", r.supplierName], ["Lieferschein", r.supplierNote], ["Bestellung", str(r.orderNumber)]] },
      { title: "Buchung", facts: [["Geliefert am", day(r.deliveredOn)], ["Gebucht von", r.createdBy], ["Positionen", String(r.items.length)]] },
    ] }, ...notes(["Bemerkung", r.note]), { head: "Positionen" }, { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 11, right: true }, { title: "Zustand", width: 12 }, { title: "Lager", width: 8 }], rows: r.items.map((i) => [String(i.position), str(i.productNumber), [i.name, more(i).replaceAll("\n", ", ")].filter(Boolean).join(" - "), `${amount(i.quantity)} ${i.unit}`, word(CONDITION, i.condition), str(i.location)]), open: (n) => open(app, "product", r.items[n]?.productId) }] }, ...await related(app, "goods_receipt", id)],
    actions: [...(r.kind !== "return" && !r.reversed && app.api.may("purchase.write") ? [{ key: "r", label: "Reklamation", run: () => newClaim(app, { side: "supplier", query: { receiptId: id } }) }] : []), ...(r.orderId ? [{ key: "f7", label: "Bestellung", run: () => open(app, "purchaseOrder", r.orderId) }] : []), { key: "f8", label: "Lieferant", run: () => open(app, "partner", r.supplierId) }],
    forms: [{ name: "Wareneingangsschein", paper: () => ({ title: "Wareneingang", number: r.number, refs: [["Eingang", r.number], ["Lieferant", r.supplierName], ["Geliefert", day(r.deliveredOn)], ["Bestellung", str(r.orderNumber)], ["Lieferschein", r.supplierNote], ["Gebucht von", r.createdBy]], blocks: [positions(r.items.map((i) => ({ ...i, description: [i.location && `Lager ${i.location}`, more(i)].filter(Boolean).join("\n"), serials: [] })), false), ...(r.note ? [{ blank: 1 }, { text: r.note }] : []), { signatures: ["Datum, angenommen", "Datum, geprüft"] }] }) }],
  };
}));

interface Inbound { id: string; number: string; status: string; orderId: string; orderNumber: string; supplierId: string; supplierName: string; expectedOn: string | null; supplierNote: string; carrier: string; trackingNumber: string; note: string; items: { position: number; productNumber: string | null; name: string; quantity: string; unit: string }[] }

register("inboundDelivery", (app, id) => openRecord(app, async () => {
  const d = await app.api.get<Inbound>(`/api/v1/purchase/inbound/${id}`), coming = !["received", "cancelled"].includes(d.status);
  return {
    flow: ["inbound_delivery", id], title: `Anlieferung ${d.number}`, status: { text: word(INBOUND, d.status) },
    tabs: [{ name: "Anlieferung", blocks: [{ panels: [
      { title: "Lieferant", facts: [["Name", d.supplierName], ["Lieferschein", d.supplierNote], ["Bestellung", str(d.orderNumber)]] },
      { title: "Versand", facts: [["Erwartet am", d.expectedOn ? `${day(d.expectedOn)}${coming ? until(d.expectedOn) : ""}` : "", coming && d.expectedOn && d.expectedOn < today() ? S.bad : undefined], ["Paketdienst", d.carrier], ["Sendungs-Nr.", d.trackingNumber]] },
    ] }, ...upNext(coming && "Wareneingang buchen (F3)"), ...notes(["Bemerkung", d.note]), { head: "Positionen" }, { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 14, right: true }], rows: d.items.map((i) => [String(i.position), str(i.productNumber), i.name, `${amount(i.quantity)} ${i.unit}`]) }] }, ...await related(app, "inbound_delivery", id)],
    actions: [...(d.status !== "received" && d.status !== "cancelled" && app.api.may("stock.write") ? [{ key: "f3", label: "Wareneingang", run: async (w: RecordView) => { await receive(app, d.orderId); await w.refresh(app); } }] : []), { key: "f7", label: "Bestellung", run: () => open(app, "purchaseOrder", d.orderId) }, { key: "f8", label: "Lieferant", run: () => open(app, "partner", d.supplierId) }],
  };
}));

// ── Lieferungen ──
const D = "/api/v1/deliveries";
export const SHIPPING: Record<string, string> = { own: "Eigene Lieferung", carrier: "Paketdienst", pickup: "Abholung" };
interface Delivery { id: string; number: string; kind: string; status: string; version: number; partnerId: string; partnerName: string; salesDocumentId: string | null; orderNumber: string | null; address: string; note: string; internalNote: string; shipping: string; carrier: string; trackingNumber: string; plannedOn: string | null; deliveredOn: string | null; postedBy: string; createdBy: string; receiver: string | null; handedOverAt: string | null; items: { id: string; position: number; productId: string; productNumber: string; tracking: string; name: string; quantity: string; unit: string; locationId: string | null; location: string | null; batch: string | null; serials: { id: string; number: string }[]; returned: string }[] }
export async function deliveryList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Lieferungen", search, filters: [{ id: "Status ne 'posted' and Status ne 'cancelled'", name: "Offene" }, { id: "Status eq 'posted'", name: "Gebuchte" }, { id: "", name: "Alle" }], filter: "", load: (q, skip, filter) => app.api.list("Deliveries", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Art", width: 9, minor: true, get: (r) => (r.Kind === "return" ? "Rücknahme" : "Lieferung") }, { title: "Kunde", width: 1, grow: true, get: (r) => str(r.PartnerName) }, { title: "Auftrag", width: 8, minor: true, get: (r) => str(r.OrderNumber) }, { title: "Status", width: 14, get: (r) => word(DELIVERY, r.Status), tone: (r) => (r.Status === "posted" ? S.good : S.strong) }, { title: "Pos.", width: 4, right: true, get: (r) => str(r.Items) }, { title: "Tag", width: 10, get: (r) => day(r.DeliveredOn) || day(r.PlannedOn), tone: (r) => (r.Overdue ? S.bad : undefined) }],
    open: (r) => delivery(app, str(r.ID)),
  });
}
async function delivery(app: App, id: string) {
  const url = `${D}/${id}`, write = app.api.may("stock.write");
  await openRecord(app, async () => {
    const d = await app.api.get<Delivery>(url), v = ifMatch(d.version), draft = !["posted", "cancelled"].includes(d.status), back = d.kind === "return";
    return {
      flow: ["delivery", id], title: `${back ? "Rücknahme" : "Lieferung"} ${d.number}`, status: { text: word(DELIVERY, d.status), ...(d.status === "posted" ? { tone: S.good } : {}) },
      tabs: [{ name: "Lieferung", blocks: [{ panels: [
        { title: "Kunde", facts: [["Name", d.partnerName], ["Auftrag", str(d.orderNumber)], ["Anschrift", d.address.split("\n").filter(Boolean).join(", ")], ["Übergeben an", str(d.receiver)], ["Übergeben am", stamp(d.handedOverAt)]] },
        { title: "Versand", minor: ["Bearbeitet von"], facts: [["Versandart", word(SHIPPING, d.shipping)], ["Geplant", d.plannedOn ? `${day(d.plannedOn)}${draft ? until(d.plannedOn) : ""}` : "", draft && d.plannedOn && d.plannedOn < today() ? S.bad : undefined], ["Geliefert", day(d.deliveredOn)], ["Paketdienst", [d.carrier, d.trackingNumber].filter(Boolean).join(" ")], ["Bearbeitet von", d.postedBy || d.createdBy]] },
      ] }, ...upNext(d.status === "draft" ? "Packen (F2)" : d.status === "picked" ? "Lieferung buchen (F3)" : d.status === "posted" && !back && !d.receiver ? "Übergabe festhalten (F4)" : ""),
        { head: "Positionen" }, { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 11, right: true }, { title: "Lager", width: 8 }, { title: "Seriennummern, Charge", width: 1, grow: true }], rows: d.items.map((i) => [String(i.position), i.productNumber, i.name, `${amount(i.quantity)} ${i.unit}`, str(i.location), [i.serials.map((s) => s.number).join(", "), i.batch].filter(Boolean).join(" ")]), open: (n) => open(app, "product", d.items[n]?.productId) }, ...notes(["Hinweis", d.note], ["Interne Notiz", d.internalNote, S.strong])] }, ...await related(app, "delivery", id)],
      actions: [
        ...(write && draft ? [{ key: "f2", label: "Packen", run: (w: RecordView) => pick(app, d, w) }, { key: "f3", label: "Buchen", run: (w: RecordView) => ask(app, w, "Lieferung buchen", [todayField("deliveredOn", "Geliefert am")], "Lieferung gebucht. F12 druckt den Lieferschein.", (x) => app.api.call("POST", `${url}/post`, x, v), "Buchen") }] : []),
        ...(write && d.status === "posted" && !back ? [{ key: "f4", label: "Übergabe", run: (w: RecordView) => ask(app, w, "Übergabe", [{ key: "name", label: "Empfänger", required: true, max: 200 }, { key: "note", label: "Bemerkung", max: 500 }], "Übergabe festgehalten.", (x) => app.api.call("POST", `${url}/handover`, { name: x.name, handedOverAt: new Date().toISOString(), ...(x.note ? { note: x.note } : {}) }, v)) }, { key: "f6", label: "Rücknahme", run: (w: RecordView) => takeBack(app, d, w) }] : []),
        ...(write && d.status === "posted" && !back ? [{ key: "r", label: "Reklamation", run: () => newClaim(app, { side: "customer", query: { deliveryId: id } }) }] : []),
        ...(d.salesDocumentId ? [{ key: "f7", label: "Auftrag", run: () => open(app, "salesOrder", d.salesDocumentId) }] : []), { key: "f8", label: "Kunde", run: () => open(app, "partner", d.partnerId) },
      ],
      more: write && draft ? [{ label: "Entwurf verwerfen", run: async (w: RecordView) => { if (await app.confirm("Diesen Lieferentwurf verwerfen?", "Verwerfen", true)) await step(app, w, "Entwurf verworfen.", () => app.api.call("POST", `${url}/cancel`, undefined, v)); } }] : [],
      forms: [...(draft ? [{ name: "Kommissionierliste", paper: () => pickList(app, d) }] : []), { name: "Lieferschein", paper: async () => ({ title: back ? "Rücknahmeschein" : "Lieferschein", number: d.number, mark: d.status === "posted" ? COPY : DRAFT, address: d.address ? address(...d.address.split("\n")) : await partnerAddress(app, d.partnerId), refs: [["Lieferschein", d.number], ["Datum", day(d.deliveredOn ?? d.plannedOn)], ["Auftrag", str(d.orderNumber)], ["Versand", word(SHIPPING, d.shipping)], ["Sendung", d.trackingNumber], ["Bearbeiter", d.createdBy]], blocks: [positions(d.items.map((i) => ({ ...i, ...(i.batch ? { description: `Charge ${i.batch}` } : {}), serials: i.serials.map((s) => s.number) })), false), ...(d.note ? [{ blank: 1 }, { text: d.note }] : []), { blank: 1 }, { text: `Positionen: ${d.items.length}     Packstücke: ______     Gewicht: ________ kg` }, { blank: 1 }, { text: "[ ] vollständig   [ ] Teillieferung   [ ] beschädigt: ______________" }, { signatures: ["Ware erhalten: Datum, Unterschrift", "Übergeben durch"] }] }) }],
      originals: d.status === "posted" ? [{ name: "Festgeschriebener Lieferschein", path: `${url}/pdf` }] : [],
    };
  });
}
register("delivery", delivery);
/** Gang durchs Lager: nach Lagerort sortiert, je Position ein Strichcode zum Abscannen */
async function pickList(app: App, d: Delivery): Promise<Paper> {
  const gtin = new Map(await Promise.all([...new Set(d.items.map((i) => i.productId))].map(async (id) => [id, str((await app.api.one("ProductList", id).catch((): Row => ({}))).Gtin)] as const)));
  return {
    title: "Kommissionierliste", number: d.number, refs: [["Lieferung", d.number], ["Auftrag", str(d.orderNumber)], ["Kunde", d.partnerName], ["Geplant", day(d.plannedOn)], ["Versand", word(SHIPPING, d.shipping)], ["Positionen", String(d.items.length)]],
    blocks: [{ table: [{ title: "Ort", width: 8 }, { title: "Artikel", width: 10 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 7, right: true }, { title: "Einh.", width: 8, unit: true }, { title: "OK", width: 4 }], rows: [...d.items].sort((a, b) => str(a.location).localeCompare(str(b.location), "de")).map((i) => { const code = gtin.get(i.productId), more = [code && `GTIN ${code}`, i.serials.length ? `S/N ${i.serials.map((s) => s.number).join(", ")}` : i.tracking === "serial" ? "S/N ______________________" : "", i.batch && `Charge ${i.batch}`].filter(Boolean).join("\n"); return { cells: [str(i.location), i.productNumber, i.name, amount(i.quantity), i.unit, "[ ]"], ...(more ? { more } : {}), code: [code, i.productNumber].filter((x): x is string => Boolean(x)) }; }) }, ...(d.internalNote ? [{ head: "Hinweis" }, { text: d.internalNote }] : []), { signatures: ["Gepackt: Datum, Name", "Geprüft: Datum, Name"] }],
  };
}
/** Seriennummern und Mengen je Position bestätigen */
async function pick(app: App, d: Delivery, view: RecordView) {
  const items: object[] = [];
  for (const i of d.items) {
    if (i.tracking !== "serial" || i.serials.length === Number(i.quantity)) { items.push({ id: i.id, quantity: i.quantity, ...(i.serials.length ? { serials: i.serials.map((s) => s.number) } : {}) }); continue; }
    const known = await app.run(() => serialsAt(app, i.productId, i.locationId)), list = known && (await serials(app, i.tracking, i.name, i.quantity, known));
    if (!list) return;
    items.push({ id: i.id, quantity: i.quantity, serials: list });
  }
  await step(app, view, "Kommissioniert. F3 bucht die Lieferung.", () => app.api.call("POST", `${D}/${d.id}/pick`, { items }, ifMatch(d.version)));
}
async function takeBack(app: App, d: Delivery, view: RecordView) {
  const left = d.items.filter((i) => Number(i.quantity) > Number(i.returned)), item = left.length === 1 ? left[0] : await app.choose("Was kommt zurück?", left.map((i) => ({ label: i.name, hint: `${amount(i.quantity)} ${i.unit}`, value: i }))), operationId = crypto.randomUUID();
  if (!left.length) return app.say("Alles ist schon zurückgenommen.", "bad");
  if (!item) return;
  const v = await app.form(`Rücknahme: ${item.name}`, [{ key: "quantity", label: "Menge", kind: "number", required: true, value: "1" }, { key: "locationId", label: "Nach Lagerort", kind: "lookup", required: true, find: locations(app) }, stateField("state", "Zustand"), { key: "credit", label: "Berechnung zurücknehmen", kind: "check", value: true }, { key: "replacement", label: "Ersatz liefern", kind: "check" }, { key: "reason", label: "Grund", required: true, max: 500 }], async (x) => x, "Weiter");
  if (!v) return;
  const list = await serials(app, item.tracking, item.name, str(v.quantity), item.serials.map((s) => s.number));
  if (list) await step(app, view, "Rücknahme gebucht.", () => app.api.call("POST", `${D}/${d.id}/returns`, { operationId, reason: v.reason, credit: v.credit, replacement: v.replacement, items: [{ itemId: item.id, quantity: v.quantity, locationId: v.locationId, state: v.state, ...(list.length ? { serials: list } : {}) }] }));
}

// ── Reklamationen ──
const C = "/api/v1/claims";
const REASON = { defective: "Defekt", wrong_item: "Falsche Ware", damaged_in_transit: "Transportschaden", not_as_described: "Nicht wie beschrieben", not_wanted: "Nicht gewünscht", surplus: "Zu viel geliefert" }, WISH = { replacement: "Ersatz", credit: "Gutschrift", repair: "Reparatur", none: "Noch offen" }, OUTCOME: Record<string, string> = { replacement: "Ersatz", credit: "Gutschrift", repair: "Reparatur", rejected: "Abgelehnt", none: "Ohne Ergebnis" };
const EVENT: Record<string, string> = { created: "Angelegt", received: "Ware eingegangen", decided: "Entschieden", passed_on: "Beim Lieferanten reklamiert", sent: "An den Lieferanten zurückgesendet", delivered: "Ersatz geliefert", given_back: "Ware an den Kunden zurückgegeben", credited: "Gutschrift erhalten", refused: "Vom Lieferanten abgelehnt", returned: "Ware vom Lieferanten zurück", done: "Erledigt", cancelled: "Zurückgezogen" };
const NEXT: Record<string, string> = { arrival: "Ware annehmen", decision: "Entscheidung treffen", deliver: "Ersatz liefern", order_goods: "Ersatz nachbestellen", pass_on: "An Lieferanten reklamieren", give_back: "Ware zurückgeben", repair: "Reparatur öffnen", send: "Ware zurücksenden", receive: "Wareneingang des Ersatzes buchen", credit: "Gutschrift erfassen", finish: "Abschließen", wait_goods: "Ersatzware abwarten", wait_delivery: "Lieferung abwarten" };
interface Claim { id: string; number: string; side: "customer" | "supplier"; status: string; version: number; passOn: boolean; supplierClaimId: string | null; replacement?: { missing: { salesItemId: string; productId: string; quantity: string }[] }; reason: string; description: string; wish: string; outcome: string | null; outcomeNote: string; partnerId: string; partnerName: string; responsibleName: string | null; dueOn: string | null; orderId: string | null; partnerReference: string; carrier: string; trackingNumber: string; creditNumber: string; createdBy: string; createdAt: string; overdue: boolean; documentNumber: string | null; items: { id: string; productId: string; productNumber: string; name: string; quantity: string; unit: string; serials: (string | { number: string })[]; places: { locationId: string; code: string; name: string; state: string; quantity: string }[] }[]; next: string | null; repairs: { id: string; number: string }[]; events: { kind: string; text: string; by: string; at: string }[] }
export async function claimList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Reklamationen", search, filters: [{ id: "Open eq true", name: "Offene" }, { id: "Open eq true and Side eq 'customer'", name: "Von Kunden" }, { id: "Open eq true and Side eq 'supplier'", name: "Bei Lieferanten" }, { id: "Overdue eq true", name: "Überfällig" }, { id: "", name: "Alle" }], load: (q, skip, filter) => app.api.list("Claims", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Seite", width: 9, get: (r) => (r.Side === "customer" ? "Kunde" : "Lieferant") }, { title: "Partner", width: 1, grow: true, get: (r) => str(r.PartnerName) }, { title: "Ware", width: 1, grow: true, get: (r) => str(r.Goods) }, { title: "Grund", width: 16, minor: true, get: (r) => word(REASON, r.Reason) }, { title: "Status", width: 14, get: (r) => word(CLAIM, r.Status) }, { title: "Frist", width: 10, get: (r) => day(r.DueOn), tone: (r) => (r.Overdue ? S.bad : undefined) }],
    open: (r) => claim(app, str(r.ID)), actions: [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newClaim(app); await view.load(app, true); } }],
  });
}
interface Source { itemId: string; documentNumber: string; partnerName: string; productNumber: string; name: string; unit: string; tracking: string; free: string; day: string; serials: { id: string; number: string }[]; /** Vorschlag aus der Reklamation des Kunden */ wanted: string | null }
/** Reklamiert wird immer eine gelieferte oder eingekaufte Position; auch nach dem Abschluss des Tickets */
export async function newClaim(app: App, from: { side?: "customer" | "supplier"; ticketId?: string; partner?: { id: string; name: string }; /** engt die Ware ein: Lieferung, Auftrag, Bestellung, Wareneingang, Artikel, Exemplar */ query?: Record<string, string>; source?: { id: string; reason: string; description: string } } = {}): Promise<void> {
  const operationId = crypto.randomUUID(), sides = [...(app.api.may("stock.write") ? [{ label: "Kunde reklamiert bei uns", value: "customer" as const }] : []), ...(app.api.may("purchase.write") ? [{ label: "Wir reklamieren beim Lieferanten", value: "supplier" as const }] : [])];
  if (!sides.length || (from.side && !sides.some((s) => s.value === from.side))) return app.say("Dafür fehlt das Recht.", "bad");
  const side = from.side ?? (sides.length === 1 ? sides[0]!.value : await app.choose("Reklamation", sides));
  if (!side) return;
  let query = from.query ?? (from.partner ? { partnerId: from.partner.id } : undefined);
  if (!query) { const id = await app.form(side === "customer" ? "Reklamation eines Kunden" : "Reklamation beim Lieferanten", [{ key: "partnerId", label: side === "customer" ? "Kunde" : "Lieferant", kind: "lookup", required: true, find: partners(app, `${side === "customer" ? "IsCustomer" : "IsSupplier"} eq true and Status ne 'archived'`) }], async (v) => str(v.partnerId), "Weiter"); if (!id) return; query = { partnerId: id }; }
  const found = (await app.run(() => app.api.get<{ value: Source[] }>(`${C}/sources?${new URLSearchParams({ side, ...query }).toString()}`)))?.value;
  if (!found) return;
  if (!found.length) return app.say(side === "customer" ? "Hier ist keine gelieferte Ware, die sich reklamieren lässt." : "Hier ist keine eingekaufte Ware am Lager, die sich reklamieren lässt.", "bad");
  let items = found.filter((s) => s.wanted);
  if (!items.length && found.length === 1) items = found;
  if (!items.length) await openList<Source>(app, {
    title: "Welche Ware wird reklamiert?", mark: true, load: async (q) => { const rows = found.filter((s) => `${s.documentNumber} ${s.productNumber} ${s.name} ${s.serials.map((x) => x.number).join(" ")}`.toLowerCase().includes(q.toLowerCase())); return { rows, count: rows.length }; },
    columns: [{ title: "Beleg", width: 9, get: (r) => r.documentNumber }, { title: "Artikel", width: 9, get: (r) => r.productNumber }, { title: "Bezeichnung", width: 1, grow: true, get: (r) => r.name }, { title: "Offen", width: 7, right: true, get: (r) => amount(r.free) }, { title: "Partner", width: 18, minor: true, get: (r) => r.partnerName }, { title: "Vom", width: 10, get: (r) => day(r.day) }],
    actions: [{ key: "f10", label: "Weiter", run: (_r, view) => { items = view.chosen; app.close(view); } }],
  });
  if (!items.length) return;
  const one = items.length === 1 ? items[0]! : null, v = await app.form(one ? `Reklamation: ${one.name}` : "Reklamation", [
    ...items.map((i): Field => ({ key: i.itemId, label: one ? "Menge" : i.name, kind: "number", required: true, value: typed(i.wanted ?? "1"), help: `Bis ${amount(i.free)} ${i.unit}, Beleg ${i.documentNumber}` })), { key: "reason", label: "Grund", kind: "select", required: true, value: from.source?.reason, options: map(REASON) }, { key: "description", label: "Beschreibung", kind: "long", value: from.source?.description }, { key: "wish", label: "Gewünscht", kind: "select", required: true, options: map(WISH) }, { key: "partnerReference", label: "Vorgang des Partners", max: 100 }, { key: "dueOn", label: "Frist", kind: "date", value: today(14) },
  ], async (x) => { const over = items.filter((i) => !(Number(x[i.itemId]) > 0) || compare(str(x[i.itemId]), i.free) > 0); if (over.length) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", over.map((i) => ({ field: i.itemId, code: "QUANTITY", message: `Bitte eine Menge über 0 bis ${amount(i.free)} eingeben.` }))); return x; }, "Weiter");
  if (!v) return;
  const lines: object[] = [];
  for (const i of items) { const list = await serials(app, i.tracking, i.name, str(v[i.itemId]), i.serials.map((s) => s.number)); if (!list) return; lines.push({ itemId: i.itemId, quantity: v[i.itemId], ...(list.length ? { serials: list } : {}) }); }
  const made = await app.run(() => app.api.call<{ id: string; number?: string }>("POST", C, { operationId, side, reason: v.reason, wish: v.wish, ...(v.description ? { description: v.description } : {}), ...(v.partnerReference ? { partnerReference: v.partnerReference } : {}), dueOn: v.dueOn, ...(from.ticketId ? { ticketId: from.ticketId } : {}), ...(from.source ? { sourceId: from.source.id } : {}), items: lines }), "Reklamation angelegt.");
  if (made) await claim(app, made.id);
}
async function claim(app: App, id: string) {
  await openRecord(app, async () => {
    const c = await app.api.get<Claim>(`${C}/${id}`), v = ifMatch(c.version), act = (path: string, body: object = {}) => app.api.call("POST", `${C}/${id}/${path}`, { operationId: crypto.randomUUID(), ...body }, v), sn = (i: Claim["items"][number]) => i.serials.map((s) => (typeof s === "string" ? s : s.number)).join(", ");
    const parcel: Field[] = [{ key: "carrier", label: "Paketdienst", max: 100 }, { key: "trackingNumber", label: "Sendungsnummer", max: 100 }], filled = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([, y]) => y !== "" && y !== null));
    const next: Record<string, (w: RecordView) => unknown> = {
      arrival: (w) => ask(app, w, "Ware des Kunden annehmen", [{ key: "locationId", label: "Lagerort", kind: "lookup", required: true, find: locations(app) }, stateField("state", "Zustand", "blocked")], "Ware angenommen.", (x) => act("arrival", x), "Annehmen"),
      decision: (w) => ask(app, w, "Entscheidung", [{ key: "outcome", label: "Ergebnis", kind: "select", required: true, value: c.wish === "none" ? "replacement" : c.wish, options: map(OUTCOME, ["replacement", "credit", "repair", "rejected"]) }, { key: "note", label: "Begründung", kind: "long", help: "Bei einer Ablehnung erforderlich" }], "Entschieden.", (x) => act("decision", filled(x)), "Entscheiden"),
      deliver: (w) => ask(app, w, "Ersatz ausliefern", [{ key: "shipping", label: "Versand", kind: "select", required: true, options: map(SHIPPING) }], "Ersatz ausgeliefert.", (x) => act("replacement", x), "Ausliefern"),
      give_back: (w) => ask(app, w, "Ware zurückgeben", parcel, "Ware zurückgegeben.", (x) => act("give-back", filled(x)), "Zurückgeben"),
      send: (w) => ask(app, w, "Ware zurücksenden", [{ key: "partnerReference", label: "RMA-Nummer", max: 100, value: c.partnerReference }, ...parcel], "Ware ist unterwegs zum Lieferanten.", (x) => act("send", filled(x)), "Senden"),
      credit: (w) => ask(app, w, "Gutschrift des Lieferanten", [{ key: "outcome", label: "Ergebnis", kind: "select", required: true, options: map(OUTCOME, ["credit", "rejected", "none"]) }, { key: "creditNumber", label: "Gutschrift-Nr.", max: 100 }, { key: "note", label: "Bemerkung", kind: "long" }], "Reklamation abgeschlossen.", (x) => act("close", filled(x)), "Abschließen"),
      repair: () => (c.repairs[0] ? open(app, "repair", c.repairs[0].id) : undefined), receive: () => receive(app, str(c.orderId)),
    };
    const missing = c.replacement?.missing ?? [], passOn = async (w: RecordView) => { await newClaim(app, { side: "supplier", query: { claimId: id }, source: { id, reason: c.reason, description: c.description } }); await w.refresh(app); };
    // Ein Tastendruck bis zur Bestellung: Bedarf mit Bezug zum Kundenauftrag melden, Lieferant bestätigen, fertig
    const again = async (w: RecordView) => {
      if (!missing.length && c.replacement && !(await app.confirm("Ware für den Ersatz ist schon da, bestellt oder gemeldet.\n\nTrotzdem noch einmal bestellen?", "Bestellen"))) return;
      if (!missing.length) await reorder(app, c.items.map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, quantity: i.quantity })));
      else { const r = await app.run(() => app.api.call<{ ids: string[] }>("POST", "/api/v1/purchase/requests", { items: missing.map((m) => ({ ...m, source: "sales_order" })) })); if (r && (!app.api.may("purchase.write") || !(await buy(app, r.ids)))) app.say("Noch nicht bestellt. Der Ersatz steht unter Bestellvorschläge."); }
      await w.refresh(app);
    };
    next.order_goods = again; next.pass_on = passOn; next.finish = next.credit!;
    const run = c.next ? next[c.next] : undefined, live = !["done", "cancelled"].includes(c.status);
    return {
      flow: ["claim", id], title: `Reklamation ${c.number}`, status: { text: word(CLAIM, c.status), ...(c.overdue ? { tone: S.bad } : c.status === "done" ? { tone: S.good } : {}) },
      tabs: [{ name: "Vorgang", blocks: [{ panels: [
        { title: c.side === "customer" ? "Kunde" : "Lieferant", facts: [["Name", c.partnerName], ["Beleg", str(c.documentNumber)], ["Vorgangs-Nr.", c.partnerReference], ["Sendung", [c.carrier, c.trackingNumber].filter(Boolean).join(" ")], ["Gutschrift", c.creditNumber]] },
        { title: "Bearbeitung", minor: ["Angelegt"], facts: [["Grund", word(REASON, c.reason)], ["Gewünscht", word(WISH, c.wish)], ["Ergebnis", word(OUTCOME, c.outcome)], ["Frist", c.dueOn ? `${day(c.dueOn)}${live ? until(c.dueOn) : ""}` : "", c.overdue ? S.bad : undefined], ["Zuständig", str(c.responsibleName)], ["Angelegt", `${stamp(c.createdAt)} ${c.createdBy}`]] },
      ] }, ...upNext(c.next && word(NEXT, c.next)),
        ...notes(["Beschreibung", c.description], ["Begründung", c.outcomeNote]), { head: "Ware" }, { table: [{ title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 2, grow: true }, { title: "Menge", width: 11, right: true }, { title: "Seriennummern", width: 1, grow: true }], rows: c.items.map((i) => [i.productNumber, i.name, `${amount(i.quantity)} ${i.unit}`, sn(i)]), open: (n) => open(app, "product", c.items[n]?.productId) }] },
        { name: "Verlauf", blocks: [{ table: [{ title: "Zeit", width: 12 }, { title: "Vorgang", width: 1, grow: true }, { title: "Von", width: 16 }], rows: c.events.map((e) => [stamp(e.at), [word(EVENT, e.kind), e.text].filter(Boolean).join(": "), e.by]) }] }, ...await related(app, "claim", id)],
      actions: [...(run ? [{ key: "f2", label: word(NEXT, c.next), run }] : []), ...(app.api.may("purchase.write", "stock.write") && c.next !== "order_goods" ? [{ key: "n", label: "Neu bestellen", run: again }] : []), { key: "f8", label: "Partner", run: () => open(app, "partner", c.partnerId) }],
      more: [...(c.passOn && c.next !== "pass_on" && app.api.may("purchase.write") ? [{ label: "An Lieferanten reklamieren", run: passOn }] : []), ...(c.supplierClaimId ? [{ label: "Reklamation beim Lieferanten öffnen", run: () => claim(app, c.supplierClaimId!) }] : []), ...(c.repairs[0] ? [{ label: "Reparatur öffnen", hint: c.repairs[0].number, run: () => open(app, "repair", c.repairs[0]!.id) }] : []), ...(live ? [...(c.status === "open" ? [{ label: "Zurückziehen", run: (w: RecordView) => ask(app, w, "Reklamation zurückziehen", [reason()], "Reklamation zurückgezogen.", (x) => act("cancel", x), "Zurückziehen") }] : []), { label: "Frist und Angaben ändern", run: (w: RecordView) => ask(app, w, "Reklamation ändern", [{ key: "dueOn", label: "Frist", kind: "date", value: c.dueOn }, { key: "partnerReference", label: "Vorgang des Partners", max: 100, value: c.partnerReference }, { key: "description", label: "Beschreibung", kind: "long", value: c.description }], "Gespeichert.", (x) => app.api.call("PATCH", `${C}/${id}`, x, v)) }] : [])],
      forms: [{ name: "Reklamation", paper: async () => ({ title: c.side === "customer" ? "Reklamation" : "Retourenschein", number: c.number, address: await partnerAddress(app, c.partnerId), refs: [["Vorgang", c.number], ["Datum", day(c.createdAt)], ["Beleg", str(c.documentNumber)], ["Ihre Nummer", c.partnerReference], ["Sendung", c.trackingNumber]], blocks: [{ facts: [["Grund", word(REASON, c.reason)], ["Gewünscht", word(WISH, c.wish)]] }, { text: c.description }, positions(c.items.map((i, n) => ({ position: n + 1, productNumber: i.productNumber, name: i.name, quantity: i.quantity, unit: i.unit, ...(sn(i) ? { serials: [sn(i)] } : {}) })), false), { signatures: ["Datum, übergeben", "Datum, erhalten"] }] }) }],
      originals: c.side === "supplier" ? [{ name: "Retourenbegleitschein", path: `${C}/${id}/pdf` }] : [],
    };
  });
}
register("claim", claim);
