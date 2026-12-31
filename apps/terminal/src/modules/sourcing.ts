import { today, type App, type Field } from "../app.ts";
import type { Row } from "../api.ts";
import { amount, day, money, price, PURCHASE, str, until, word } from "../format.ts";
import { openList } from "../list.ts";
import { openFile } from "../output.ts";
import { notes, openRecord, upNext, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { ask, ifMatch, step, stockProducts } from "./common.ts";
import { related } from "./flow.ts";
import { partners } from "./lookups.ts";
import { open, register } from "./open.ts";

// Lieferantenanfragen mit Preisvergleich und Rahmenverträge mit Abruf

// ── Anfragen ──
const Q = "/api/v1/purchase/inquiries", INQUIRY: Record<string, string> = { draft: "Entwurf", open: "Angefragt", ordered: "Bestellt", cancelled: "Verworfen" }, INVITED: Record<string, string> = { invited: "Angefragt", quoted: "Angebot da", declined: "Abgesagt" };
interface Invitation { id: string; supplierId: string; name: string; email: string; status: string; quoteNumber: string; validUntil: string | null; expired: boolean; shippingCost: string; note: string; orderId: string | null; orderNumber: string | null; prices: { itemId: string; unitPrice: string; net: string; availableOn: string | null; awarded: boolean }[]; total: string; offered: number; complete: boolean; best: boolean }
interface Inquiry { id: string; version: number; number: string; status: string; dueOn: string | null; neededOn: string | null; note: string; overdue: boolean; reference: string; createdBy: string; suppliers: Invitation[]; items: { id: string; position: number; productId: string | null; productNumber: string | null; name: string; quantity: string; unit: string; cheapest: string[] }[] }
const suppliersOf = (app: App) => partners(app, "IsSupplier eq true and Status eq 'active'");
export async function inquiryList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Lieferantenanfragen", search, filters: [{ id: "Status eq 'draft' or Status eq 'open'", name: "Laufende" }, { id: "Status eq 'open' and Overdue eq true", name: "Frist vorbei" }, { id: "", name: "Alle" }], empty: "Keine Anfragen. F2 legt eine an.",
    load: (q, skip, filter) => app.api.list("SupplierInquiries", { search: q, filter, orderby: "Number desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 9, get: (r) => str(r.Number) }, { title: "Lieferanten", width: 1, grow: true, get: (r) => str(r.SupplierNames) }, { title: "Für", width: 12, minor: true, get: (r) => str(r.Reference) }, { title: "Angebote", width: 8, right: true, get: (r) => `${str(r.Quotes)}/${str(r.Suppliers)}` }, { title: "Bis", width: 10, get: (r) => day(r.DueOn), tone: (r) => (r.Overdue ? S.bad : undefined) }, { title: "Status", width: 10, get: (r) => word(INQUIRY, r.Status) }],
    open: (r) => inquiry(app, str(r.ID)), actions: app.api.may("purchase.write") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newInquiry(app); await view.load(app, true); } }] : [],
  });
}
/** Anfrage frei oder aus gewählten Bestellvorschlägen */
export async function newInquiry(app: App, requestIds?: string[]) {
  const supplier = (n: number): Field => ({ key: `s${n}`, label: `${n}. Lieferant`, kind: "lookup", required: n === 1, find: suppliersOf(app), ...(n > 1 ? { when: (v: Record<string, unknown>) => Boolean(v[`s${n - 1}`]) } : {}) }), article = (n: number): Field[] => { const when = n > 1 ? { when: (v: Record<string, unknown>) => Boolean(v[`p${n - 1}`]) } : {}; return [{ key: `p${n}`, label: `${n}. Artikel`, kind: "lookup", required: n === 1, find: stockProducts(app), ...when }, { key: `q${n}`, label: "Menge", kind: "number", required: true, value: "1", ...when }]; };
  const r = await app.form("Lieferantenanfrage", [supplier(1), supplier(2), supplier(3), supplier(4), { key: "dueOn", label: "Antwort bis", kind: "date", value: today(7) }, { key: "neededOn", label: "Benötigt am", kind: "date" }, { key: "note", label: "Hinweis an Lieferanten", kind: "long" }, ...(requestIds ? [] : [1, 2, 3, 4, 5].flatMap(article))],
    (v) => app.api.call<{ id: string }>("POST", Q, { supplierIds: [...new Set([1, 2, 3, 4].map((n) => v[`s${n}`]).filter(Boolean))], dueOn: v.dueOn, neededOn: v.neededOn, note: v.note ?? "", ...(requestIds ? { requestIds } : { items: [1, 2, 3, 4, 5].filter((n) => v[`p${n}`]).map((n) => ({ productId: v[`p${n}`], quantity: v[`q${n}`] || "1" })) }) }), "Anlegen");
  if (r) await inquiry(app, r.id);
}
async function inquiry(app: App, id: string) {
  const url = `${Q}/${id}`, write = app.api.may("purchase.write");
  await openRecord(app, async () => {
    const q = await app.api.get<Inquiry>(url), v = ifMatch(q.version), live = q.status === "open", quoted = q.suppliers.filter((s) => s.offered);
    /** Je Position der günstigste gültige Preis; die Bestellungen entstehen als Entwurf */
    const order = async (w: RecordView, only?: Invitation) => {
      const usable = (only ? [only] : quoted).filter((s) => !s.expired), awards = q.items.flatMap((i) => { const best = (only ? usable : usable.filter((s) => i.cheapest.includes(s.id))).find((s) => s.prices.some((p) => p.itemId === i.id)) ?? usable.find((s) => s.prices.some((p) => p.itemId === i.id)); return best ? [{ itemId: i.id, invitationId: best.id, name: best.name }] : []; }), operationId = crypto.randomUUID();
      if (!awards.length) return app.say("Es liegt kein gültiges Angebot vor.", "bad");
      if (!(await app.confirm(`Bestellen bei:\n\n${[...new Set(awards.map((a) => a.name))].map((n) => `- ${n}: ${awards.filter((a) => a.name === n).length} von ${q.items.length} Positionen`).join("\n")}\n\nEs entstehen Bestellentwürfe.`, "Bestellen"))) return;
      if (await step(app, w, "Bestellentwurf angelegt.", () => app.api.call("POST", `${url}/order`, { operationId, awards: awards.map(({ itemId, invitationId }) => ({ itemId, invitationId })) }, v))) { const after = w.data && (await app.run(() => app.api.get<Inquiry>(url))), first = after?.suppliers.find((s) => s.orderId); if (first && after!.suppliers.filter((s) => s.orderId).length === 1) await open(app, "purchaseOrder", first.orderId); }
    };
    const quote = async (w: RecordView, s: Invitation) => {
      await ask(app, w, `Angebot von ${s.name}`, [{ key: "declined", label: "Abgesagt", kind: "check", value: s.status === "declined" }, ...([{ key: "quoteNumber", label: "Angebots-Nr.", max: 100, value: s.quoteNumber }, { key: "validUntil", label: "Gültig bis", kind: "date", value: s.validUntil }, { key: "shippingCost", label: "Versand netto", kind: "number", value: Number(s.shippingCost) ? s.shippingCost : "" }, { key: "h", label: "Preise netto je Einheit, leer: nicht angeboten", kind: "head" }, ...q.items.map((i) => ({ key: i.id, label: `${amount(i.quantity)} ${i.unit} ${i.name}`, kind: "number", value: s.prices.find((p) => p.itemId === i.id)?.unitPrice ?? "" }))] as Field[]).map((f) => ({ ...f, when: (x: Record<string, unknown>) => !x.declined }))],
        "Angebot festgehalten.", (x) => app.api.call("PUT", `${url}/suppliers/${s.id}/quote`, x.declined ? { declined: true } : { quoteNumber: x.quoteNumber ?? "", validUntil: x.validUntil ?? null, shippingCost: x.shippingCost || "0", prices: q.items.filter((i) => x[i.id]).map((i) => ({ itemId: i.id, unitPrice: x[i.id] })) }, v));
    };
    const which = async (title: string, list = q.suppliers) => (list.length === 1 ? list[0] : app.choose(title, list.map((s) => ({ label: s.name, hint: word(INVITED, s.status), value: s }))));
    const links = await related(app, "supplier_inquiry", id);
    return {
      flow: ["supplier_inquiry", id], title: `Lieferantenanfrage ${q.number}`, status: { text: q.overdue ? "Frist vorbei" : word(INQUIRY, q.status), ...(q.overdue ? { tone: S.bad } : {}) },
      tabs: [
        { name: "Anfrage", blocks: [
          { panels: [
            { title: "Anfrage", facts: [["Für", q.reference], ["Angelegt von", q.createdBy], ["Positionen", String(q.items.length)]] },
            { title: "Termine und Rücklauf", facts: [["Antwort bis", q.dueOn ? `${day(q.dueOn)}${live ? until(q.dueOn) : ""}` : "", q.overdue ? S.bad : undefined], ["Benötigt am", day(q.neededOn)], ["Angebote", `${quoted.length} von ${q.suppliers.length}`]] },
          ] }, ...upNext(q.status === "draft" ? "Anfrage festschreiben (F3)" : live ? (quoted.length ? "Preise vergleichen und bestellen (F3)" : "Angebote der Lieferanten eintragen (F2)") : ""), { head: "Lieferanten", tab: "Vergleich" },
          { table: [{ title: "Lieferant", width: 1, grow: true }, { title: "Status", width: 11 }, { title: "Pos", width: 5, right: true }, { title: "Gültig bis", width: 10 }, { title: "Gesamt EUR", width: 12, right: true }, { title: "", width: 9 }, { title: "Bestellung", width: 10 }], rows: q.suppliers.map((s) => [s.name, word(INVITED, s.status), `${s.offered}/${q.items.length}`, day(s.validUntil), s.offered ? money(s.total) : "", s.expired ? "abgelauf." : s.best ? "günstig" : "", str(s.orderNumber)]), open: (n) => { const s = q.suppliers[n]!; return s.orderId ? open(app, "purchaseOrder", s.orderId) : open(app, "partner", s.supplierId); } },
          { head: "Positionen und Preise" }, { table: [{ title: "Menge", width: 11, right: true }, { title: "Bezeichnung", width: 2, grow: true }, ...q.suppliers.slice(0, 3).map((s) => ({ title: s.name, width: 13, right: true }))], rows: q.items.map((i) => [`${amount(i.quantity)} ${i.unit}`, i.name, ...q.suppliers.slice(0, 3).map((s) => { const p = s.prices.find((x) => x.itemId === i.id); return p ? `${i.cheapest.includes(s.id) ? "* " : ""}${price(p.unitPrice)}` : "–"; })]), empty: "Keine Positionen.", open: (n) => (q.items[n]!.productId ? open(app, "product", q.items[n]!.productId) : undefined) },
          ...(q.items.some((i) => i.cheapest.length) ? [{ text: "* günstigster Preis je Position", tone: S.dim }] : []), ...notes(["Hinweis", q.note]),
        ] },
        ...links,
      ],
      actions: [
        ...(write && q.status === "draft" ? [{ key: "f3", label: "Anfragen", run: async (w: RecordView) => { if (await app.confirm("Die Positionen festschreiben und als angefragt festhalten? Versendet wird erst mit F6.", "Festhalten")) await step(app, w, "Als angefragt festgehalten.", () => app.api.call("POST", `${url}/send`, undefined, v)); } }] : []),
        ...(write && live ? [
          { key: "f2", label: "Angebot eintragen", run: async (w: RecordView) => { const s = await which("Angebot von"); if (s) await quote(w, s); } },
          { key: "f3", label: "Bestellen", run: (w: RecordView) => order(w) },
          { key: "f6", label: "E-Mail", run: async (w: RecordView) => { const operationId = crypto.randomUUID(); let sent: { value?: { status: string }[] } = {}; if (await ask(app, w, "Anfrage per E-Mail", q.suppliers.filter((s) => s.status === "invited").map((s) => ({ key: s.id, label: s.name, max: 254, value: s.email ?? "", help: "Leer lassen: dieser Lieferant erhält keine E-Mail.", check: (t: string) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? "" : "Diese E-Mail-Adresse ist unvollständig.") })), "", async (x) => { sent = await app.api.call("POST", `${url}/mail`, { operationId, recipients: Object.entries(x).filter(([, to]) => to).map(([invitationId, recipient]) => ({ invitationId, recipient })) }, v); }, "Senden")) app.say(sent.value?.some((m) => m.status === "queued" || m.status === "sent") ? "Die Anfragen sind unterwegs." : "Der Versand ist im Testbetrieb: Die Anfragen wurden nur aufgezeichnet.", "good"); } },
        ] : []),
        { key: "f7", label: "PDF", run: async () => { const s = await which("Anfrage an"); if (s) await openFile(app, `Anfrage ${q.number} ${s.name}`, `${url}/suppliers/${s.id}/pdf`); } },
      ],
      more: write && live ? [...quoted.filter((s) => !s.expired).map((s) => ({ label: `Alles bei ${s.name} bestellen`, hint: money(s.total), run: (w: RecordView) => order(w, s) })), { label: "Anfrage verwerfen", run: async (w: RecordView) => { if (await app.confirm("Die Anfrage verwerfen? Der Bedarf bleibt offen.", "Verwerfen", true)) await step(app, w, "Anfrage verworfen.", () => app.api.call("POST", `${url}/cancel`, undefined, v)); } }] : [],
    };
  });
}
register("supplierInquiry", inquiry);

// ── Rahmenverträge ──
const A = "/api/v1/purchase/agreements", PHASE: Record<string, string> = { draft: "Entwurf", upcoming: "Beginnt später", active: "Läuft", expiring: "Läuft bald aus", expired: "Abgelaufen", used_up: "Ausgeschöpft", closed: "Beendet" };
interface Agreement { id: string; version: number; number: string; status: string; phase: string; supplierId: string; supplierName: string; supplierReference: string; validFrom: string; validTo: string | null; note: string; internalNote: string; closeReason: string; total: string; openTotal: string; calledPercent: number; callable: boolean; items: { id: string; position: number; productId: string | null; productNumber: string | null; name: string; quantity: string; unit: string; unitPrice: string; called: string; delivered: string; open: string }[]; orders: { id: string; number: string; status: string; orderDate: string | null; netTotal: string; contents: string }[] }
export async function agreementList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Rahmenverträge", search, filters: [{ id: "State ne 'closed'", name: "Laufende" }, { id: "State eq 'expiring'", name: "Laufen aus" }, { id: "", name: "Alle" }], empty: "Keine Rahmenverträge. Angelegt werden sie in der Weboberfläche.",
    load: (q, skip, filter) => app.api.list("PurchaseAgreements", { search: q, filter, orderby: "Number desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 9, get: (r) => str(r.Number) }, { title: "Lieferant", width: 1, grow: true, get: (r) => str(r.SupplierName) }, { title: "Inhalt", width: 1, grow: true, get: (r) => str(r.Contents) }, { title: "Bis", width: 10, get: (r) => day(r.ValidTo) || "offen" }, { title: "Abger.", width: 6, right: true, get: (r) => `${str(r.CalledPercent)} %` }, { title: "Offen EUR", width: 12, right: true, get: (r) => money(r.OpenTotal) }, { title: "Status", width: 14, get: (r) => word(PHASE, r.State), tone: (r) => (r.State === "expiring" ? S.strong : undefined) }],
    open: (r) => agreement(app, str(r.ID)),
  });
}
async function agreement(app: App, id: string) {
  const url = `${A}/${id}`;
  await openRecord(app, async () => {
    const a = await app.api.get<Agreement>(url);
    const callOff = async (w: RecordView) => {
      const operationId = crypto.randomUUID(), list = a.items.filter((i) => Number(i.open) > 0);
      if (!list.length) return app.say("Die vereinbarte Menge ist vollständig abgerufen.", "bad");
      const r = await app.form(`Abruf aus ${a.number}`, [{ key: "expectedOn", label: "Liefertermin", kind: "date" }, { key: "note", label: "Hinweis an Lieferant", kind: "long" }, { key: "h", label: "Mengen, leer: nicht abrufen", kind: "head" }, ...list.map((i): Field => ({ key: i.id, label: i.name, kind: "number", help: `Offen ${amount(i.open)} ${i.unit} zu ${price(i.unitPrice)} EUR` }))],
        (v) => app.api.call<{ id: string }>("POST", `${url}/call-offs`, { operationId, expectedOn: v.expectedOn ?? null, note: v.note ?? "", items: list.filter((i) => Number(v[i.id]) > 0).map((i) => ({ itemId: i.id, quantity: v[i.id] })) }), "Abrufen");
      if (!r) return;
      app.say("Abruf als Bestellentwurf angelegt.", "good"); await open(app, "purchaseOrder", r.id); await w.refresh(app);
    };
    return {
      flow: ["purchase_agreement", id], title: `Rahmenvertrag ${a.number}`, status: { text: word(PHASE, a.phase), ...(a.phase === "active" ? { tone: S.good } : {}) },
      tabs: [
        { name: "Daten", blocks: [{ panels: [
          { title: "Lieferant", facts: [["Name", a.supplierName], ["Zeichen", a.supplierReference], ["Gültig ab", day(a.validFrom)], ["Gültig bis", a.validTo ? `${day(a.validTo)}${a.phase === "active" ? until(a.validTo) : ""}` : "auf Weiteres"]] },
          { title: "Abruf", facts: [["Vereinbart EUR", money(a.total)], ["Offen EUR", money(a.openTotal), S.strong], ["Abgerufen", `${a.calledPercent} %`], ["Bestellungen", String(a.orders.length)]] },
        ] }, ...upNext(a.callable && Number(a.openTotal) > 0 && "Menge abrufen (F3)"), { head: "Positionen" }, { table: [{ title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Vereinb.", width: 8, right: true }, { title: "Abger.", width: 8, right: true }, { title: "Gelief.", width: 8, right: true }, { title: "Offen", width: 8, right: true }, { title: "Preis", width: 10, right: true }], rows: a.items.map((i) => [str(i.productNumber), i.name, amount(i.quantity), amount(i.called), amount(i.delivered), amount(i.open), price(i.unitPrice)]), empty: "Keine Positionen.", open: (n) => (a.items[n]!.productId ? open(app, "product", a.items[n]!.productId) : undefined) }, ...notes(["Bedingungen", a.note], ["Interne Notiz", a.internalNote, S.strong], ["Grund der Beendigung", a.closeReason])] },
        { name: "Abrufe", blocks: [{ table: [{ title: "Bestellung", width: 10 }, { title: "Vom", width: 10 }, { title: "Inhalt", width: 1, grow: true }, { title: "Netto EUR", width: 12, right: true }, { title: "Status", width: 14 }], rows: a.orders.map((o) => [o.number, day(o.orderDate), o.contents, money(o.netTotal), word(PURCHASE, o.status)]), empty: "Noch kein Abruf.", open: (n) => open(app, "purchaseOrder", a.orders[n]!.id) }] },
      ],
      actions: [...(a.callable && app.api.may("purchase.write") ? [{ key: "f3", label: "Abrufen", run: callOff }] : []), { key: "f8", label: "Lieferant", run: () => open(app, "partner", a.supplierId) }],
      originals: [{ name: "Vertrag vom Server", path: `${url}/pdf` }],
    };
  });
}
register("purchaseAgreement", agreement);
