import { compare, subtract } from "@nexora/domain";
import { ServerError, type Row } from "../api.ts";
import type { App } from "../app.ts";
import { amount, day, PURCHASE, stamp, str, sub, subs, TICKET, word } from "../format.ts";
import { openList } from "../list.ts";
import type { Block, RecordAction, RecordView } from "../record.ts";
import { S, type Style } from "../screen.ts";
import { mayCreate, newArticle } from "./article.ts";
import { ask, etagOf, serials, step, stockProducts, todayField } from "./common.ts";
import { buy, secure } from "./demand.ts";
import { editLines, type GridLine } from "./grid.ts";
import { articleId, articleInfo, articles, contacts, map, partnerField, sites } from "./lookups.ts";
import { open } from "./open.ts";
import { receive, SHIPPING } from "./supply.ts";

// Materialanforderung: ein Ticket mit Positionen. Besorgt, bestellt und übergeben wird mit den vorhandenen Vorgängen; hier steht nur, was als Nächstes dran ist.

const LIVE = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected' and Status ne 'resolved'", CLOSED = ["closed", "cancelled", "rejected"];
type Stage = "done" | "ready" | "ordered" | "draft" | "requested" | "missing";
export interface Part { origin: { type: "repair" | "order" | "service_order"; id: string; number: string }; productId: string; productNumber: string; name: string; unit: string; quantity: string; reserved: string; done: string; missing: string; requestIds: string[]; asked: boolean; stage: Stage; purchases: { id: string; number: string; status: string; expectedOn: string | null }[]; salesItemId?: string; open?: string; planned?: string; uncovered?: string; serials?: string[] }
const STAGE: Record<Stage, string> = { missing: "Fehlt", requested: "Zu bestellen", draft: "Bestellung offen", ordered: "Bestellt", ready: "Liegt bereit", done: "Übergeben" };
const least = (a: string, b: string) => (compare(a, b) < 0 ? a : b), goes = (p: Part) => (p.origin.type === "order" && p.salesItemId ? least(p.reserved, subtract(p.open ?? "0", p.planned ?? "0")) : "0");

export async function materialList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Materialanforderungen", search, filters: [{ id: LIVE, name: "Offene" }, { id: "Status eq 'resolved' or Status eq 'closed'", name: "Erledigt" }, { id: "", name: "Alle" }],
    load: (q, skip, filter) => app.api.list("Tickets", { search: q, filter: ["Type eq 'material'", filter && `(${filter})`].filter(Boolean).join(" and "), orderby: "CreatedAt desc", top: 100, skip, count: true, expand: "Partner($select=Name),Materials" }),
    columns: [
      { title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Material", width: 5, grow: true, get: (r) => subs(r, "Materials").map((m) => `${amount(m.Quantity)} ${str(m.Name)}`).join(", ") || str(r.Title) }, { title: "Kunde", width: 3, grow: true, get: (r) => str(sub(r, "Partner").Name) },
      { title: "Material fehlt", width: 14, get: (r) => { const m = subs(r, "Materials"), left = m.filter((x) => !x.OrderID); return !m.length ? "keine Position" : left.some((x) => !x.ProductID) ? "Artikel wählen" : left.length ? "zu besorgen" : "in Arbeit"; } },
      { title: "Status", width: 14, get: (r) => str(r.StateName) || word(TICKET, r.Status), tone: (r) => (r.Status === "new" ? S.strong : r.Status === "resolved" ? S.good : undefined) }, { title: "Gemeldet", width: 12, get: (r) => stamp(r.CreatedAt), minor: true },
    ],
    open: (r) => open(app, "ticket", r.ID), empty: "Keine Materialanforderung offen.",
    actions: app.api.may("ticket.create") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newMaterial(app); await view.load(app, true); } }] : [],
  });
}

/** Positionen nur mit Menge: Artikelnummer oder freier Text */
async function wish(app: App, title: string, action: string, save: (lines: GridLine[]) => Promise<unknown>): Promise<boolean> {
  const pick = async (id: string, quantity: string): Promise<GridLine[]> => {
    const r = (await app.api.list("ProductList", { filter: `ID eq ${id}`, top: 1 })).rows[0];
    if (!r) return [];
    if (r.Stocked !== true) throw new ServerError(0, "VALIDATION", `${str(r.Name)} wird nicht im Lager geführt und lässt sich hier nicht besorgen. F5 erfasst freien Text.`);
    return [{ kind: "item", number: str(r.Number), name: str(r.Name), description: "", quantity, unit: str(r.Unit), unitPrice: "0", discountPercent: "0", taxClass: "standard", rest: { productId: id } }];
  };
  return editLines(app, {
    title, action, lines: [], texts: false, wish: true, search: articles(app), info: articleInfo(app), pick, ...(mayCreate(app) ? { create: (text: string) => newArticle(app, { text }) } : {}),
    article: async (text, quantity) => { const id = await articleId(app, text); return id ? pick(id, quantity) : undefined; }, calculate: () => Promise.resolve({ nets: [], net: "0", tax: "0", gross: "0" }),
    save: (lines) => { if (!lines.length) throw new ServerError(0, "VALIDATION", "Es ist noch keine Position erfasst."); return save(lines); },
  });
}
const position = (l: GridLine) => ({ Name: l.name, Quantity: l.quantity, ...(l.rest.productId ? { ProductID: l.rest.productId } : { Unit: l.unit }) });
const devices = (app: App) => async (q: string, v: Record<string, unknown>) =>
  (await app.api.list("ConfigurationItems", { search: q, filter: `PartnerID eq ${str(v.partnerId)} and Status ne 'retired' and Status ne 'disposed'`, orderby: "Name", top: 60 })).rows.map((r) => ({ id: str(r.ID), name: str(r.Name), hint: str(r.SerialNumber) || str(r.Number) }));

/** Erst Kunde und Gerät, dann die Positionen; gespeichert wird beides in einem Zug */
export async function newMaterial(app: App, partner?: { id: string; name: string }, from?: Row) {
  const v = await app.form("Materialanforderung", [
    partnerField(app, partner), { key: "ciId", label: "Gerät", kind: "lookup", find: devices(app), help: "Wofür das Material ist. Enter ohne Eingabe überspringt, F4 zeigt die Geräte des Kunden." },
    { key: "contactId", label: "Ansprechpartner", kind: "lookup", find: contacts(app) }, { key: "siteId", label: "Standort", kind: "lookup", find: sites(app) },
    { key: "description", label: "Hinweis", kind: "long", value: from?.Description }, { key: "urgency", label: "Dringlichkeit", kind: "select", required: true, value: str(from?.Urgency) || "2", options: [{ id: "1", name: "Hoch – nichts geht" }, { id: "2", name: "Mittel – eingeschränkt" }, { id: "3", name: "Niedrig – kann warten" }] },
  ], async (x) => x, "Weiter zu den Positionen");
  if (v) await createMaterial(app, { PartnerID: v.partnerId, ContactID: v.contactId, SiteID: v.siteId, Impact: 3, Urgency: Number(v.urgency), Description: str(v.description), ...(v.ciId ? { Items: [{ CiID: v.ciId }] } : {}) });
}
export async function createMaterial(app: App, ticket: Record<string, unknown>) {
  const ci = (ticket.Items as { CiID: unknown }[] | undefined)?.[0]?.CiID;
  let made: Row | undefined;
  await wish(app, "Was wird gebraucht?", "Anfordern", async (lines) => { const what = lines.map((l) => `${amount(l.quantity)} ${l.unit} ${l.name}`).join(", "); made = await app.api.create("Tickets", { ...ticket, Type: "material", Title: str(ticket.Title) || what.slice(0, 200), Description: str(ticket.Description) || what, Materials: lines.map((l) => ({ ...position(l), ...(ci ? { CiID: ci } : {}) })) }); });
  if (made) { app.say(`Materialanforderung ${str(made.Number)} angelegt.`, "good"); await open(app, "ticket", made.ID); }
}
const addTo = async (app: App, ticketId: string, view: RecordView) => { if (await wish(app, "Weiteres Material", "Anfordern", async (lines) => { for (const l of [...lines]) { await app.api.create("TicketMaterials", { TicketID: ticketId, ...position(l) }); lines.splice(lines.indexOf(l), 1); } })) { app.say("Material ergänzt.", "good"); await view.refresh(app); } };
/** Bedarf zu einem Serviceauftrag: Er steht danach dort und unter den Bestellvorschlägen */
export async function reportNeed(app: App, serviceOrderId: string, number: string, view: RecordView) {
  const v = await app.form(`Bedarf zu Serviceauftrag ${number}`, [{ key: "neededOn", label: "Benötigt am", kind: "date" }, { key: "note", label: "Bemerkung", max: 500 }], async (x) => x, "Weiter zu den Positionen");
  if (v && (await wish(app, `Bedarf zu Serviceauftrag ${number}`, "Melden", (lines) => app.api.call("POST", "/api/v1/purchase/requests", { items: lines.map((l) => ({ serviceOrderId, name: l.name, quantity: l.quantity, unit: l.unit, ...(l.rest.productId ? { productId: l.rest.productId } : {}), ...(v.neededOn ? { neededOn: v.neededOn } : {}), ...(v.note ? { note: v.note } : {}) })) })))) { app.say("Bedarf gemeldet.", "good"); await view.refresh(app); }
}

export const partsOf = async (app: App, ticketId: string): Promise<Part[]> => (app.api.may("stock.read", "ticket.internal") ? (await app.api.get<{ value: Part[] }>(`/api/v1/parts-flow?ticketId=${ticketId}`)).value : []);
const from = (p?: Part) => (p?.purchases.length ? p.purchases.map((x) => `${x.number}${x.expectedOn ? ` ${day(x.expectedOn)}` : ""}`).join(", ") : p ? p.origin.number : ""), tone = (s: Stage): Style | undefined => (s === "done" || s === "ready" ? S.good : s === "missing" ? S.bad : undefined);

/** Positionen und Teile am Ticket */
export function materialBlocks(app: App, t: Row, parts: Part[]): Block[] {
  const items = subs(t, "Materials") as Row[], rest = [...parts], found = new Map<Row, Part>(), next = steps(app, t, parts)[0];
  // Derselbe Artikel kann mehrmals gefragt sein: Jede Auftragszeile gehört zu genau einer Position
  for (const exact of [true, false]) for (const m of items) { const at = found.has(m) ? -1 : rest.findIndex((p) => p.origin.id === m.OrderID && p.productId === m.ProductID && (!exact || compare(p.quantity, str(m.Quantity)) === 0)); if (at >= 0) found.set(m, rest.splice(at, 1)[0]!); }
  const mine = (m: Row) => found.get(m), cols = [{ title: "Menge", width: 11, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Stand", width: 16 }, { title: "Auftrag, Bestellung", width: 20 }];
  const show = (p: Part) => (p.purchases[0] ? open(app, "purchaseOrder", p.purchases[0].id) : open(app, p.origin.type === "service_order" ? "order" : p.origin.type === "repair" ? "repair" : "salesOrder", p.origin.id));
  return [
    { table: cols, empty: "Noch keine Position. F9 ergänzt Material.", rows: items.map((m) => { const p = mine(m); return [`${amount(m.Quantity)} ${str(m.Unit)}`, str(sub(m, "Product").Number), str(m.Name), p ? STAGE[p.stage] : m.OrderID ? "In Arbeit" : m.ProductID ? "Zu besorgen" : "Artikel wählen", from(p) || str(sub(m, "Order").Number)]; }), open: (i) => { const m = items[i]!, p = mine(m); return p ? show(p) : m.OrderID ? open(app, "salesOrder", m.OrderID) : edit(app, m); } },
    ...(rest.length ? [{ head: "Teile aus Aufträgen und Reparaturen" }, { table: cols, rows: rest.map((p) => [`${amount(p.quantity)} ${p.unit}`, p.productNumber, p.name, STAGE[p.stage], from(p)]), open: (i: number) => show(rest[i]!) }] : []),
    { text: "" }, next ? { text: `Nächster Schritt: ${next.long}. F10 führt ihn aus.`, tone: S.strong } : parts.length && parts.every((p) => p.stage === "done") ? { text: "Alles übergeben.", tone: tone("done")! } : { text: items.some((m) => !m.OrderID && !m.ProductID) ? "Enter auf der Position ordnet den Artikel zu, danach geht es mit F10 weiter." : "", tone: S.dim },
  ];
}
async function edit(app: App, m: Row) {
  const view = app.top as unknown as RecordView, id = str(m.ID), write = app.api.may("ticket.write");
  if (!write) return;
  const what = await app.choose(str(m.Name), [{ label: m.ProductID ? "Anderen Artikel wählen" : "Artikel zuordnen", value: "article" }, ...(mayCreate(app) && !m.ProductID ? [{ label: "Neuen Artikel anlegen", value: "create" }] : []), { label: "Menge oder Text ändern", value: "change" }, { label: "Entfernen", value: "delete" }]), now = what && (await app.run(() => app.api.one("TicketMaterials", id)));
  if (!what || !now) return;
  if (what === "article") await ask(app, view, `Artikel für: ${str(m.Name)}`, [{ key: "ProductID", label: "Artikel", kind: "lookup", required: true, find: stockProducts(app), help: "Nummer oder Name; F4 zeigt alle Lagerartikel." }], "Artikel zugeordnet.", (v) => app.api.change("TicketMaterials", now, v), "Zuordnen");
  else if (what === "create") { const made = await newArticle(app, { text: str(m.Name) }); if (made) await step(app, view, "Artikel angelegt und zugeordnet.", () => app.api.change("TicketMaterials", now, { ProductID: made })); }
  else if (what === "change") await ask(app, view, "Position ändern", [{ key: "Name", label: "Bezeichnung", required: true, max: 200, value: now.Name }, { key: "Quantity", label: "Menge", kind: "number", required: true, value: amount(now.Quantity) }, { key: "Unit", label: "Einheit", required: true, max: 20, value: now.Unit }], "Position geändert.", (v) => app.api.change("TicketMaterials", now, v));
  else if (await app.confirm(`${str(m.Name)} aus der Anforderung nehmen?`, "Entfernen")) await step(app, view, "Position entfernt.", () => app.api.call("DELETE", `/odata/v4/TicketMaterials(${id})`, undefined, etagOf(now)));
}

interface Next { label: string; long: string; run: (view: RecordView) => Promise<unknown> }
/** Was an diesem Ticket ansteht, das Dringendste zuerst. Der Stand kommt vom Server, nichts davon merkt sich das Programm. */
function steps(app: App, t: Row, parts: Part[]): Next[] {
  const may = (...p: string[]) => app.api.may(...p), id = str(t.ID), over = CLOSED.includes(str(t.Status)), items = subs(t, "Materials"), out: Next[] = [], fresh = (work: () => Promise<unknown>) => async (view: RecordView) => { await work(); await view.refresh(app); };
  if (!over && items.some((m) => m.ProductID && !m.OrderID) && may("stock.write", "sales.write")) out.push({ label: "Besorgen", long: "Besorgen: Vorrat reservieren, den Rest zum Bestellen vormerken", run: (view) => supply(app, id, view) });
  const ids = [...new Set(parts.flatMap((p) => p.requestIds))], bought = [...new Map(parts.flatMap((p) => p.purchases).map((x) => [x.id, x])).values()];
  if (ids.length && may("purchase.write", "purchase.read")) out.push({ label: "Bestellen", long: `Bestellen: ${[...new Set(parts.filter((p) => p.requestIds.length).map((p) => p.name))].join(", ")}`, run: fresh(() => buy(app, ids)) });
  const short = [...new Map(parts.filter((p) => p.origin.type === "order" && compare(p.uncovered ?? "0", "0") > 0).map((p) => [p.origin.id, p.origin])).values()];
  for (const o of may("stock.write") ? short : []) out.push({ label: "Ware sichern", long: `Fehlende Ware für Auftrag ${o.number} sichern`, run: fresh(() => secure(app, o.id, o.number)) });
  for (const x of may("purchase.write") ? bought.filter((b) => b.status !== "ordered") : []) out.push({ label: "Bestellung", long: `Bestellung ${x.number} fertigstellen, sie ist noch ${x.status === "draft" ? "ein Entwurf" : word(PURCHASE, x.status).toLowerCase()}`, run: fresh(() => open(app, "purchaseOrder", x.id)) });
  for (const x of may("stock.write") ? bought.filter((b) => b.status === "ordered") : []) out.push({ label: "Wareneingang", long: `Wareneingang zu Bestellung ${x.number}`, run: fresh(() => receive(app, x.id)) });
  for (const o of may("stock.write") ? new Map(parts.filter((p) => compare(goes(p), "0") > 0).map((p) => [p.origin.id, p.origin])).values() : []) out.push({ label: "Übergeben", long: `Übergeben: ${parts.filter((p) => p.origin.id === o.id && compare(goes(p), "0") > 0).map((p) => `${amount(goes(p))} ${p.unit} ${p.name}`).join(", ")}`, run: (view) => handOver(app, o.id, parts.filter((p) => p.origin.id === o.id && compare(goes(p), "0") > 0), view) });
  if (t.Type === "material" && !over && t.Status !== "resolved" && items.length && items.every((m) => m.OrderID) && parts.length && parts.every((p) => p.stage === "done") && may("ticket.write")) out.push({ label: "Ticket lösen", long: "Alles übergeben, Ticket lösen", run: (view) => resolve(app, id, parts, view) });
  return out;
}
export const materialActions = (app: App, t: Row, parts: Part[]): RecordAction[] => steps(app, t, parts).slice(0, 1).map((n) => ({ key: "f10", label: n.label, run: (view) => n.run(view) }));
export const materialMore = (app: App, t: Row, parts: Part[]) => [
  ...steps(app, t, parts).slice(1).map((n) => ({ label: n.long, run: (view: RecordView) => n.run(view) })),
  ...(app.api.may("ticket.create", "ticket.internal") && !CLOSED.includes(str(t.Status)) ? [{ label: "Material anfordern", hint: "zu diesem Ticket", run: (view: RecordView) => addTo(app, str(t.ID), view) }] : []),
];

async function supply(app: App, id: string, view: RecordView) {
  const operationId = crypto.randomUUID(), made = await app.run(() => app.api.call<{ number: string }>("POST", `/api/v1/tickets/${id}/materials/supply`, { operationId }));
  if (!made) return;
  app.say(`Kundenauftrag ${made.number} angelegt. Vorhandenes ist reserviert.`, "good"); await view.refresh(app);
}
async function handOver(app: App, salesDocumentId: string, parts: Part[], view: RecordView) {
  const operationId = crypto.randomUUID(), v = await app.form(`Übergeben zu Auftrag ${parts[0]!.origin.number}`, [{ key: "h", label: parts.map((p) => `${amount(goes(p))} ${p.unit} ${p.name}`).join(", "), kind: "head" }, { key: "shipping", label: "Wie", kind: "select", required: true, value: "pickup", options: map(SHIPPING) }, todayField("deliveredOn", "Übergeben am")], async (x) => x, "Übergeben");
  if (!v) return;
  const items: object[] = [];
  for (const p of parts) {
    const got = p.serials?.length ? await serials(app, "serial", `${p.name}: übergebene Seriennummern`, goes(p), p.serials) : [];
    if (!got) { if (app.status.tone !== "bad") app.say("Nicht übergeben.", "bad"); return; }
    items.push({ salesItemId: p.salesItemId, quantity: goes(p), ...(got.length ? { serials: got } : {}) });
  }
  const made = await app.run(() => app.api.call<{ id: string; number: string }>("POST", "/api/v1/parts-flow/hand-over", { operationId, salesDocumentId, shipping: v.shipping, deliveredOn: v.deliveredOn, items }));
  if (!made) return;
  app.say(`Übergeben mit Lieferung ${made.number}.`, "good"); await view.refresh(app);
}
async function resolve(app: App, id: string, parts: Part[], view: RecordView) {
  await ask(app, view, "Ticket lösen", [{ key: "resolution", label: "Lösung (für den Kunden)", kind: "long", required: true, value: `Übergeben: ${parts.map((p) => `${amount(p.quantity)} ${p.unit} ${p.name}`).join(", ")}` }], "Ticket gelöst.", async (v) => {
    const next = () => app.api.get<{ etag: string; value: string[] }>(`/api/v1/tickets/${id}/transitions`), send = (etag: string, body: object) => app.api.call("POST", `/api/v1/tickets/${id}/status`, body, { "if-match": etag });
    let now = await next();
    // Von „Neu“ geht es nur über die Bearbeitung zur Lösung
    if (!now.value.includes("resolved") && now.value.includes("in_progress")) { await send(now.etag, { status: "in_progress" }); now = await next(); }
    await send(now.etag, { status: "resolved", resolution: v.resolution });
  }, "Lösen");
}

// ── Serviceauftrag ──
export interface Request { id: string; productNumber: string | null; name: string; quantity: string; unit: string; neededOn: string | null; note: string; status: "open" | "ordered" | "cancelled"; orderId: string | null; orderNumber: string | null; orderStatus: string | null; expectedOn: string | null; inquiryNumber: string | null; createdBy: string; createdAt: string }
const standing = (r: Request) => (r.status === "cancelled" ? "Verworfen" : r.orderNumber ? word(PURCHASE, r.orderStatus) : r.inquiryNumber ? "Angefragt" : "Zu bestellen");
export const requestBlocks = (app: App, list: Request[], view: RecordView): Block[] => [{ head: "Gemeldeter Bedarf" }, {
  table: [{ title: "Menge", width: 11, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Stand", width: 14 }, { title: "Bestellung", width: 20 }, { title: "Gemeldet", width: 22 }], empty: "Kein Bedarf gemeldet.",
  rows: list.map((r) => [`${amount(r.quantity)} ${r.unit}`, str(r.productNumber), [r.name, r.note, r.neededOn && r.status === "open" ? `bis ${day(r.neededOn)}` : ""].filter(Boolean).join(" - "), standing(r), r.orderNumber ? `${r.orderNumber}${r.expectedOn ? ` ${day(r.expectedOn)}` : ""}` : str(r.inquiryNumber), `${day(r.createdAt)} ${r.createdBy}`]),
  open: async (i) => {
    const r = list[i]!;
    if (r.orderId) return open(app, "purchaseOrder", r.orderId);
    if (r.status !== "open") return;
    const what = await app.choose(r.name, [...(!r.inquiryNumber && app.api.may("purchase.write", "purchase.read") ? [{ label: "Jetzt bestellen", value: "buy" }] : []), ...(app.api.may("stock.write") ? [{ label: "Bedarf verwerfen", value: "cancel" }] : [])]);
    if (what === "buy") { await buy(app, [r.id]); await view.refresh(app); }
    if (what === "cancel" && (await app.confirm(`Bedarf ${amount(r.quantity)} ${r.unit} ${r.name} verwerfen?`, "Verwerfen"))) await step(app, view, "Bedarf verworfen.", () => app.api.call("POST", "/api/v1/purchase/requests/cancel", { ids: [r.id] }));
  },
}];
