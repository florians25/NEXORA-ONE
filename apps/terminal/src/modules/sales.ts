import { today, type App } from "../app.ts";
import { ServerError, type Row } from "../api.ts";
import { COPY, DRAFT, type Paper } from "../forms.ts";
import { amount, day, DOC, expiry, money, price, str, sub, typed, until, word } from "../format.ts";
import { openList } from "../list.ts";
import { openFile } from "../output.ts";
import { notes, openRecord, upNext, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { address, ask, ifMatch, partnerAddress, positions, reason, step, type Position } from "./common.ts";
import { mayCreate, newArticle } from "./article.ts";
import { buyFor, offerSecure, outcome, secure } from "./demand.ts";
import { editLines, type GridLine, type Totals } from "./grid.ts";
import { related } from "./flow.ts";
import { articleId, articleInfo, articles, contacts, partnerField, sites } from "./lookups.ts";
import { open, register } from "./open.ts";
import { newClaim } from "./supply.ts";

const P = "/api/v1/sales";
interface Item extends Position { id: string; kind: "item" | "text"; productId: string | null; productNumber: string | null; description: string; unitPrice: string; discountPercent: string; netAmount: string; taxClass: string; delivered: string; ordered: string; [key: string]: unknown }
interface Doc {
  id: string; version: number; kind: "quote" | "order"; estimate: boolean; number: string; revision: number; status: string; title: string; intro: string; closing: string; customerReference: string; documentDate: string; validUntil: string | null; deliveryDate: string | null; discountPercent: string; internalNote: string; statusNote: string; createdBy: string; expired: boolean;
  partner: { id: string; name: string; number: string; email: string }; contact: { id: string; name: string; email: string } | null; site: { id: string; name: string } | null; owner: { name: string } | null; paymentTerm: { name: string } | null; items: Item[];
  totals: { subtotal: string; discount: string; net: string; tax: string; gross: string; optional: string; taxes: { rate: string; net: string; tax: string }[] }; files: { id: string; kind: string; number: string; createdAt: string }[]; decision: { decision: string; name: string; note: string; channel: string } | null; orders: { id: string; number: string; status: string }[]; quote: { id: string; number: string } | null; revisions: { id: string; revision: number; status: string; netTotal: string; createdAt: string }[];
}
const kindName = (d: { kind: string; estimate: boolean }) => (d.kind === "order" ? "Kundenauftrag" : d.estimate ? "Kostenvoranschlag" : "Angebot");
/** Der Entwurf entsteht aus den Reservierungen. Gibt es noch keine, wird erst reserviert, was verfügbar ist. */
async function deliver(app: App, id: string) {
  const make = () => app.api.call<{ id: string }>("POST", "/api/v1/deliveries", { salesDocumentId: id });
  try { return await make(); } catch (e) { if (!(e instanceof ServerError) || !e.issues.some((d) => d.field === "items" && d.code === "REQUIRED")) throw e; }
  await app.api.call("POST", `/api/v1/fulfilment/${id}/reserve`, { operationId: crypto.randomUUID() });
  try { return await make(); } catch (e) { throw e instanceof ServerError && e.status === 422 ? new ServerError(e.status, e.code, "Es ist nichts zu liefern: kein Artikel am Lager oder schon alles eingeplant.") : e; }
}
const CHANNEL = [{ id: "phone", name: "Telefon" }, { id: "email", name: "E-Mail" }, { id: "letter", name: "Brief" }, { id: "on_site", name: "Vor Ort" }];
/** Was der Server je Position entgegennimmt */
const FIELDS = ["id", "kind", "productId", "unitCode", "unitCost", "optional", "priceSource", "bundleName", "costFixed", "supplierId", "sourcing", "neededOn", "internalNote"];
const toGrid = (i: Partial<Item>): GridLine => ({ kind: i.kind ?? "item", number: str(i.productNumber), name: str(i.name), description: str(i.description), quantity: str(i.quantity) || "1", unit: str(i.unit), unitPrice: str(i.unitPrice) || "0", discountPercent: str(i.discountPercent) || "0", taxClass: str(i.taxClass) || "standard", rest: Object.fromEntries(FIELDS.filter((f) => i[f] !== undefined).map((f) => [f, i[f]])) });
const toItem = (l: GridLine) => ({ ...l.rest, kind: l.kind, name: l.name, description: l.description, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, discountPercent: l.discountPercent, taxClass: l.taxClass });

export const quoteList = (app: App, search = "") => list(app, "quote", search);
export const orderList = (app: App, search = "") => list(app, "order", search);
async function list(app: App, kind: "quote" | "order", search: string) {
  const quote = kind === "quote", K = `Kind eq '${kind}'`;
  await openList<Row>(app, {
    title: quote ? "Angebote und Kostenvoranschläge" : "Kundenaufträge", search,
    filters: quote ? [{ id: `${K} and (Status eq 'draft' or Status eq 'sent' or Status eq 'accepted')`, name: "Laufende" }, { id: `${K} and Status eq 'draft'`, name: "Entwürfe" }, { id: `${K} and Status eq 'sent'`, name: "Versendet" }, { id: `${K} and Status eq 'accepted'`, name: "Angenommen" }, { id: K, name: "Alle" }] : [{ id: `${K} and Status eq 'open'`, name: "Offene" }, { id: `${K} and Status eq 'completed'`, name: "Abgeschlossen" }, { id: K, name: "Alle" }],
    load: (q, skip, filter) => app.api.list("SalesDocuments", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true, expand: "Partner($select=Name)" }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, ...(quote ? [{ title: "Art", width: 5, get: (r: Row) => (r.Estimate ? "KV" : "Ang.") }] : []), { title: "Titel", width: 4, grow: true, get: (r) => str(r.Title) }, { title: "Kunde", width: 3, grow: true, get: (r) => str(sub(r, "Partner").Name) }, { title: "Status", width: 12, get: (r) => word(DOC, r.Status), tone: (r) => (r.Status === "accepted" ? S.good : r.Status === "draft" ? S.strong : undefined) }, { title: "Netto EUR", width: 12, right: true, get: (r) => money(r.NetTotal) }, { title: "Vom", width: 10, minor: true, get: (r) => day(r.DocumentDate) }],
    open: (r) => document(app, str(r.ID)),
    actions: app.api.may("sales.write") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await (quote ? newQuote(app) : newOrder(app)); await view.load(app, true); } }, { key: "f6", label: "Kopieren", run: async (r, view) => { const d = await app.run(() => app.api.get<Doc>(`${P}/documents/${str(r.ID)}`)); if (d) await copy(app, d); await view.load(app, true); } }] : [],
  });
}
export const newQuote = (app: App, partner?: { id: string; name: string }) => create(app, "quote", partner);
export const newOrder = (app: App, partner?: { id: string; name: string }) => create(app, "order", partner);
async function create(app: App, kind: "quote" | "order", partner?: { id: string; name: string }) {
  const quote = kind === "quote", made = await app.form(quote ? "Angebot erfassen" : "Kundenauftrag erfassen", [
    partnerField(app, partner), { key: "ContactID", label: "Ansprechpartner", kind: "lookup", find: contacts(app), help: "Enter ohne Eingabe überspringt, F4 zeigt alle Ansprechpartner des Kunden." }, { key: "SiteID", label: "Standort", kind: "lookup", find: sites(app) },
    { key: "Title", label: "Titel", required: true, max: 200 }, ...(quote ? [{ key: "Estimate", label: "Kostenvoranschlag", kind: "check" as const, help: "Unverbindliche Kalkulation statt eines festen Angebots" }, { key: "ValidUntil", label: "Gültig bis", kind: "date" as const, help: "Leer lassen: übliche Frist" }] : [{ key: "DeliveryDate", label: "Liefertermin", kind: "date" as const }]),
    { key: "CustomerReference", label: "Bestellnr. des Kunden", max: 200 }, { key: "Intro", label: "Einleitung", kind: "long" }, { key: "Closing", label: "Schlusstext", kind: "long" },
  ], (v) => { const { partnerId, ...rest } = v; return app.api.create("SalesDocuments", { Kind: kind, PartnerID: partnerId, ...Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== null && x !== "")) }); }, "Weiter zu den Positionen");
  if (!made) return;
  const d = await app.run(() => app.api.get<Doc>(`${P}/documents/${str(made.ID)}`));
  if (d && (await lines(app, d)) && !quote) await offerSecure(app, d.id, d.number);
  await document(app, str(made.ID));
}
async function lines(app: App, d: Doc): Promise<boolean> {
  const pick = async (id: string, quantity: string) => (await app.api.get<{ lines: Item[] }>(`${P}/products/${id}/lines?partnerId=${d.partner.id}&quantity=${quantity}`)).lines.map(toGrid);
  return editLines(app, {
    title: `${kindName(d)} ${d.number} - ${d.partner.name}`, texts: true, info: articleInfo(app), ...(mayCreate(app) ? { create: (text: string) => newArticle(app, { text }) } : {}), lines: d.items.map(toGrid), search: articles(app), pick,
    article: async (text, quantity) => { const id = await articleId(app, text); return id ? pick(id, quantity) : undefined; },
    calculate: async (rows): Promise<Totals> => { const r = await app.api.call<{ nets: string[]; totals: Doc["totals"] }>("POST", `${P}/calculate`, { items: rows.map(toItem), discountPercent: d.discountPercent }); return { nets: r.nets, ...r.totals }; },
    save: (rows) => app.api.call("PUT", `${P}/documents/${d.id}/items`, { items: rows.map(toItem) }, ifMatch(d.version)),
  });
}
async function copy(app: App, d: Doc, estimate?: boolean) { const r = await app.run(() => app.api.call<{ id: string }>("POST", `${P}/documents/${d.id}/copy`, estimate === undefined ? {} : { estimate }, ifMatch(d.version)), "Kopie als Entwurf angelegt."); if (r) await document(app, r.id); }

/** Neuer Auftrag mit denselben Positionen; Mengen und Preise wie in der Vorlage */
async function template(app: App, d: Doc) {
  if (!(await app.confirm(`Neuen Auftrag für ${d.partner.name} mit denselben ${d.items.length} Positionen anlegen?`, "Auftrag anlegen"))) return;
  const id = await app.run(async () => {
    const made = await app.api.create("SalesDocuments", { Kind: "order", PartnerID: d.partner.id, Title: d.title, ...(d.contact ? { ContactID: d.contact.id } : {}), ...(d.site ? { SiteID: d.site.id } : {}), ...(d.intro ? { Intro: d.intro } : {}), ...(d.closing ? { Closing: d.closing } : {}), ...(Number(d.discountPercent) ? { DiscountPercent: Number(d.discountPercent) } : {}) }), fresh = await app.api.get<Doc>(`${P}/documents/${str(made.ID)}`);
    await app.api.call("PUT", `${P}/documents/${fresh.id}/items`, { items: d.items.map((i) => { const { id: _, ...item } = toItem(toGrid(i)) as Record<string, unknown>; return item; }) }, ifMatch(fresh.version));
    return fresh.id;
  });
  if (id) { app.say("Neuer Auftrag nach dieser Vorlage angelegt.", "good"); await document(app, id); }
}

/** Angebot, Kostenvoranschlag oder Auftrag auf Papier; Summen und Steuer stammen vom Server */
export async function paper(app: App, d: Doc): Promise<Paper> {
  const fixed = d.files.length > 0 && d.status !== "draft", where = d.site?.id ?? null;
  return {
    title: d.kind === "order" ? "Auftragsbestätigung" : kindName(d), number: `${d.number}${d.revision > 1 ? `/${d.revision}` : ""}`, code: d.number, mark: fixed ? COPY : DRAFT, address: await partnerAddress(app, d.partner.id, where).then((a) => address(a[0], d.contact?.name, ...a.slice(1))),
    refs: [["Nummer", d.number], ["Datum", day(d.documentDate)], ["Kunden-Nr.", d.partner.number], ["Bearbeiter", str(d.owner?.name)], ["Ihr Zeichen", d.customerReference], [d.kind === "quote" ? "Gültig bis" : "Liefertermin", day(d.kind === "quote" ? d.validUntil : d.deliveryDate)]],
    blocks: [{ text: d.title }, ...(d.intro ? [{ blank: 1 }, { text: d.intro }] : []), { blank: 1 }, positions(d.items),
      { sums: [...(Number(d.totals.discount) ? [{ label: "Summe Positionen", value: money(d.totals.subtotal) }, { label: `Rabatt ${amount(d.discountPercent)} %`, value: `-${money(d.totals.discount)}` }] : []), { label: "Netto EUR", value: money(d.totals.net) }, ...d.totals.taxes.map((t) => ({ label: `MwSt. ${amount(t.rate)} % auf ${money(t.net)}`, value: money(t.tax) })), { label: "GESAMT EUR", value: money(d.totals.gross), strong: true }] },
      ...(d.closing ? [{ blank: 1 }, { text: d.closing }] : []), ...(d.paymentTerm ? [{ text: `Zahlung: ${d.paymentTerm.name}` }] : []),
      ...(d.kind === "quote" ? [{ signatures: ["Ort, Datum", "Unterschrift des Kunden"] }] : [])],
  };
}
async function document(app: App, id: string) {
  const write = app.api.may("sales.write"), url = `${P}/documents/${id}`;
  await openRecord(app, async () => {
    const d = await app.api.get<Doc>(url), v = ifMatch(d.version), call = (path: string, body: object = {}) => app.api.call<{ mailed?: boolean; id?: string }>("POST", `${url}/${path}`, body, v), quote = d.kind === "quote", draft = d.status === "draft", editable = write && (quote ? draft : d.status === "open");
    const sent = (r: { mailed?: boolean } | undefined, mail: boolean, what: string) => { if (r) app.say(!mail ? `${what} festgeschrieben.` : r.mailed ? `${what} festgeschrieben und per E-Mail unterwegs.` : `${what} festgeschrieben. Die E-Mail wurde nur aufgezeichnet, nicht versendet.`, "good"); };
    // Aus dem Entwurf heraus: Der Beleg wird zuerst festgeschrieben, denn zugesagt wird immer eine feste Fassung
    const decide = async (view: RecordView) => { let accepted = false; if (!(await ask(app, view, draft ? `${kindName(d)} ist angenommen` : "Entscheidung des Kunden", [...(draft ? [] : [{ key: "decision", label: "Antwort", kind: "select" as const, required: true, value: "accept", options: [{ id: "accept", name: "Angenommen" }, { id: "reject", name: "Abgelehnt" }] }]), { key: "name", label: "Wer hat entschieden?", required: true, max: 200, value: str(d.contact?.name) }, { key: "channel", label: "Weg", kind: "select", required: true, options: CHANNEL, ...(draft ? { help: "F10 schreibt den Beleg fest und bucht die Zusage." } : {}) }, { key: "note", label: "Bemerkung", kind: "long" }], "Entscheidung festgehalten.", async (x) => {
      if (draft && (await app.api.get<Doc>(url)).status === "draft") await call("send", { mail: false });
      const { version } = await app.api.get<Doc>(url);
      await app.api.call("POST", `${url}/decision`, { decision: "accept", ...x }, ifMatch(version));
      accepted = d.estimate && x.decision !== "reject";
    })) || !accepted) return;
      // Beim Kostenvoranschlag entsteht der Auftrag samt Reservierung und Bestellvorschlag von selbst
      const order = (await app.run(() => app.api.get<Doc>(url)))?.orders[0];
      if (order && app.api.may("stock.read")) await outcome(app, `Kundenauftrag ${order.number} angelegt`, `orderId=${order.id}`); else if (order) app.say(`Kundenauftrag ${order.number} angelegt.`, "good");
    };
    const fix = async (view: RecordView, path: string, what: string) => { let mail = false; const r = await app.form(what, [{ key: "mail", label: "Auch per E-Mail", kind: "check", help: `An ${d.contact?.email || d.partner.email || "den Kunden"}. F10 schreibt den Beleg fest.` }], (x) => { mail = Boolean(x.mail); return call(path, { mail }); }, "Festschreiben"); sent(r, mail, what); if (r) await view.refresh(app); };
    const links = await related(app, quote ? "quote" : "order", id);
    return {
      flow: [quote ? "quote" : "order", id], title: `${kindName(d)} ${d.number}`, status: { text: d.expired ? "Abgelaufen" : word(DOC, d.status), ...(d.status === "accepted" || d.status === "completed" ? { tone: S.good } : d.status === "rejected" || d.status === "cancelled" || d.expired ? { tone: S.bad } : {}) },
      tabs: [
        { name: "Daten", blocks: [
          { panels: [
            { title: "Kunde", minor: ["Standort"], facts: [["Kunden-Nr.", d.partner.number], ["Name", d.partner.name], ["Kontaktperson", str(d.contact?.name)], ["E-Mail", d.contact?.email || d.partner.email], ["Standort", str(d.site?.name)], ["Bestell-Nr.", d.customerReference]] },
            { title: kindName(d), minor: ["Bearbeiter", "Fassung"], facts: [["Titel", d.title], ["Datum", day(d.documentDate)], quote ? ["Gültig bis", d.validUntil ? ["draft", "sent"].includes(d.status) ? expiry(d.validUntil) : day(d.validUntil) : "", d.expired ? S.bad : undefined] : ["Liefertermin", d.deliveryDate ? `${day(d.deliveryDate)}${d.status === "open" ? until(d.deliveryDate) : ""}` : "", d.status === "open" && d.deliveryDate && d.deliveryDate < today() ? S.bad : undefined], ["Zahlungsziel", str(d.paymentTerm?.name)], ["Bearbeiter", str(d.owner?.name) || d.createdBy], quote ? ["Auftrag", d.orders.map((o) => o.number).join(", ")] : ["Aus Angebot", str(d.quote?.number)], d.revision > 1 ? ["Fassung", String(d.revision)] : null] },
          ] },
          ...upNext(quote ? (draft ? (d.items.length ? "Versenden (F3)" : "Positionen erfassen (F2)") : d.status === "sent" ? (d.expired ? "Gültigkeit abgelaufen, Angebot erneuern" : "Entscheidung des Kunden festhalten") : d.status === "accepted" && !d.orders.length ? "Auftrag anlegen (F3)" : "") : d.status === "open" ? (d.items.some((i) => i.kind === "item" && Number(i.delivered) < Number(i.quantity)) ? "Liefern (F6)" : "Rechnung stellen") : ""),
          { head: "Positionen" },
          { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 8, right: true }, { title: "Einheit", width: 8 }, ...(quote ? [] : [{ title: "Gelief.", width: 7, right: true }]), { title: "E-Preis", width: 10, right: true }, { title: "Rab.", width: 4, right: true }, { title: "Betrag", width: 11, right: true }], rows: d.items.map((i) => (i.kind === "text" ? [String(i.position), "", i.name || i.description] : [String(i.position), str(i.productNumber), `${i.name}${i.optional ? " (Wahl)" : ""}`, amount(i.quantity), i.unit, ...(quote ? [] : [amount(i.delivered)]), price(i.unitPrice), Number(i.discountPercent) ? amount(i.discountPercent) : "", money(i.netAmount)])), empty: "Noch keine Positionen. F2 erfasst sie.", open: (n) => (d.items[n]?.productId ? open(app, "product", d.items[n]!.productId) : undefined) },
          { sum: [...(Number(d.totals.discount) ? [["Zwischensumme", money(d.totals.subtotal)], [`Rabatt ${amount(d.discountPercent)} %`, `-${money(d.totals.discount)}`]] as [string, string][] : []), ["Netto EUR", money(d.totals.net)], ...d.totals.taxes.map((t): [string, string] => [`MwSt. ${amount(t.rate)} %`, money(t.tax)]), ["Gesamt EUR", money(d.totals.gross), S.strong], ...(Number(d.totals.optional) ? [["Wahlpositionen", money(d.totals.optional)] as [string, string]] : [])] },
          ...(d.decision ? [{ head: "Entscheidung" }, { text: `${d.decision.decision === "accept" ? "Angenommen" : "Abgelehnt"} von ${d.decision.name} (${CHANNEL.find((c) => c.id === d.decision!.channel)?.name ?? "Kundenzugang"}) ${d.decision.note}` }] : []), ...notes(["Begründung", d.statusNote], ["Interne Notiz", d.internalNote, S.strong]),
        ] },
        ...(d.intro || d.closing ? [{ name: "Texte", blocks: notes(["Einleitung", d.intro], ["Schlusstext", d.closing]) }] : []), ...links,
        { name: "Verlauf", blocks: [
          { head: "Festgeschriebene Dokumente" }, { table: [{ title: "Nummer", width: 16 }, { title: "Vom", width: 12 }], rows: d.files.map((f) => [f.number, day(f.createdAt)]), empty: "Noch keins.", open: (n) => openFile(app, `${kindName(d)} ${d.files[n]!.number}`, `${P}/files/${d.files[n]!.id}/pdf`) },
          ...(quote ? [{ head: "Fassungen" }, { table: [{ title: "Fassung", width: 8 }, { title: "Status", width: 14 }, { title: "Netto EUR", width: 12, right: true }, { title: "Vom", width: 12 }], rows: d.revisions.map((r) => [String(r.revision), word(DOC, r.status), money(r.netTotal), day(r.createdAt)]), open: (n: number) => (d.revisions[n]!.id === id ? undefined : document(app, d.revisions[n]!.id)) }, { head: "Aufträge" }, { table: [{ title: "Nummer", width: 9 }, { title: "Status", width: 14 }], rows: d.orders.map((o) => [o.number, word(DOC, o.status)]), empty: "Noch kein Auftrag.", open: (n: number) => document(app, d.orders[n]!.id) }] : []),
        ] },
      ],
      actions: [
        ...(editable ? [{ key: "f2", label: "Positionen", run: async (view: RecordView) => { if (await lines(app, d)) { if (!quote) await offerSecure(app, id, d.number); if (!app.status.text) app.say("Positionen gespeichert.", "good"); await view.refresh(app); } } }] : []),
        ...(write && quote && draft ? [{ key: "f3", label: "Versenden", run: (view: RecordView) => fix(view, "send", kindName(d)) }] : []),
        ...(write && quote && (draft || d.status === "sent") ? [{ key: draft ? "f6" : "f3", label: draft ? "Angenommen" : "Annehmen, ablehnen", run: decide }] : []),
        ...(write && quote && d.status === "accepted" && !d.orders.length ? [{ key: "f3", label: "Auftrag anlegen", run: async (view: RecordView) => { let made: string | undefined; await ask(app, view, "Auftrag aus Angebot", [{ key: "customerReference", label: "Bestellnr. des Kunden", max: 200, value: d.customerReference }, { key: "deliveryDate", label: "Liefertermin", kind: "date" }], "Auftrag angelegt.", async (x) => { made = (await call("order", x)).id; }, "Anlegen"); if (made) { const o = await app.run(() => app.api.get<Doc>(`${P}/documents/${made!}`)); if (o) await offerSecure(app, o.id, o.number); await document(app, made); } } }] : []),
        ...(write && !quote && d.status === "open" ? [{ key: "f3", label: "Bestätigung", run: (view: RecordView) => fix(view, "confirmation", "Auftragsbestätigung") }] : []),
        ...(editable ? [{ key: "f4", label: "Ändern", run: (view: RecordView) => head(app, d, view) }] : []),
        ...(!quote && d.status === "open" && app.api.may("stock.write") ? [{ key: "f6", label: "Liefern", run: async () => { const r = await app.run(() => deliver(app, id), "Lieferung als Entwurf angelegt."); if (r) await open(app, "delivery", r.id); } }] : []),
        ...(write && !quote ? [{ key: "n", label: "Nochmal", run: () => template(app, d) }] : []),
        { key: "f8", label: "Kunde", run: () => open(app, "partner", d.partner.id) },
      ],
      more: write ? [
        ...(!quote && app.api.may("stock.write", "stock.read") ? [{ label: "Reklamation anlegen", hint: "gelieferte Ware", run: () => newClaim(app, { side: "customer", query: { salesDocumentId: id } }) }] : []),
        ...(!quote && d.status === "open" && app.api.may("stock.write", "stock.read") ? [{ label: "Ware sichern", hint: "reservieren, Rest bestellen", run: async (view: RecordView) => { await secure(app, id, d.number); await view.refresh(app); } }] : []),
        ...(!quote && d.status === "open" && app.api.may("purchase.write", "stock.read") ? [{ label: "Fehlende Ware bestellen", run: async (view: RecordView) => { await buyFor(app, `orderId=${id}`); await view.refresh(app); } }] : []),
        ...(quote ? [] : [{ label: "Nochmal als neuer Auftrag", run: () => template(app, d) }]), { label: "Als Angebot kopieren", run: () => copy(app, d, false) }, { label: "Als Kostenvoranschlag kopieren", run: () => copy(app, d, true) },
        ...(quote && !draft && d.status !== "superseded" ? [{ label: "Neue Fassung beginnen", run: async () => { const r = await app.run(() => call("revisions"), "Neue Fassung angelegt."); if (r?.id) await document(app, r.id); } }] : []),
        ...(quote && d.status === "sent" ? [{ label: "Per E-Mail nachfassen", run: async (view: RecordView) => { if (!(await app.confirm("Den Kunden jetzt per E-Mail erinnern?", "Erinnern"))) return; const r = await app.run(() => call("remind")); if (r) app.say(r.mailed ? "Erinnerung ist unterwegs." : "Die Erinnerung wurde nur aufgezeichnet, nicht versendet.", "good"); await view.refresh(app); } }] : []),
        ...(quote && draft && d.revision === 1 ? [{ label: "Entwurf löschen", run: async (view: RecordView) => { if ((await app.confirm("Diesen Entwurf löschen?", "Löschen", true)) && (await app.run(async () => { await app.api.call("DELETE", url, undefined, v); return true; }, "Entwurf gelöscht."))) app.close(view); } }] : []),
        ...(!quote && d.status === "open" ? [{ label: "Auftrag abschließen", run: (view: RecordView) => step(app, view, "Auftrag abgeschlossen.", () => call("status", { status: "completed" })) }, { label: "Auftrag stornieren", run: (view: RecordView) => ask(app, view, "Auftrag stornieren", [reason()], "Auftrag storniert.", (x) => call("status", { status: "cancelled", reason: x.reason }), "Stornieren") }] : []),
        ...(!quote && d.status !== "open" ? [{ label: "Wieder öffnen", run: (view: RecordView) => step(app, view, "Auftrag wieder offen.", () => call("status", { status: "open" })) }] : []),
      ] : [],
      forms: [{ name: kindName(d), paper: () => paper(app, d) }], ...(d.files[0] ? { originals: [{ name: "Festgeschriebener Beleg", path: `${P}/files/${d.files[0].id}/pdf` }] } : {}),
    };
  });
}
async function head(app: App, d: Doc, view: RecordView) {
  const row = await app.run(() => app.api.one("SalesDocuments", d.id));
  if (row) await ask(app, view, "Beleg ändern", [{ key: "Title", label: "Titel", required: true, max: 200, value: d.title }, { key: "ContactID", label: "Ansprechpartner", kind: "lookup", ...(d.contact ? { value: d.contact.id, shown: d.contact.name } : {}), find: async () => contacts(app)("", { partnerId: d.partner.id }) }, { key: "CustomerReference", label: "Bestellnr. des Kunden", max: 200, value: d.customerReference }, d.kind === "quote" ? { key: "ValidUntil", label: "Gültig bis", kind: "date", value: d.validUntil } : { key: "DeliveryDate", label: "Liefertermin", kind: "date", value: d.deliveryDate }, { key: "DiscountPercent", label: "Rabatt auf alles in %", kind: "number", value: Number(d.discountPercent) ? typed(d.discountPercent) : "" }, { key: "Intro", label: "Einleitung", kind: "long", value: d.intro }, { key: "Closing", label: "Schlusstext", kind: "long", value: d.closing }, ...(app.api.may("sales.internal") ? [{ key: "InternalNote", label: "Interne Notiz", kind: "long" as const, value: d.internalNote }] : [])], "Gespeichert.", (x) => app.api.change("SalesDocuments", row, { ...x, DiscountPercent: Number(x.DiscountPercent ?? 0) }));
}
register("quote", document);
register("salesOrder", document);
