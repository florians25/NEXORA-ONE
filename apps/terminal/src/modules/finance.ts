import { add, compare, isZero, percentOf, subtract } from "@nexora/domain";
import type { App } from "../app.ts";
import { today } from "../app.ts";
import type { Row } from "../api.ts";
import { COPY, DRAFT_INVOICE, type Paper, type PaperBlock } from "../forms.ts";
import { amount, day, INVOICE, INVOICE_KIND, money, price, RECEIVED, stamp, str, sub, until, word } from "../format.ts";
import { openList } from "../list.ts";
import { notes, openRecord, upNext, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { confirmed } from "../start.ts";
import { address, ask, ifMatch, mailed, partnerAddress, positions, reason, todayField } from "./common.ts";
import { open, register } from "./open.ts";
import { related } from "./flow.ts";
import { newClaim } from "./supply.ts";

const I = "/api/v1/invoices", MAIL: Record<string, string> = { queued: "In der Warteschlange", sent: "Gesendet", failed: "Fehlgeschlagen", recorded: "Nur aufgezeichnet", suppressed: "Nicht gesendet" };
interface Party { country?: string; holder?: string; creditorId?: string; name: string; addition: string; street: string; postalCode: string; city: string; number: string; vatId: string; taxNumber: string; bankName?: string; iban?: string; bic?: string; legalFooter?: string; contactName?: string }
interface Invoice { format: string; hasXml: boolean; paymentMethod: string; discountOn: string | null; termsDiscountPercent: string; correctsId: string | null; correctionReason: string; customerUser: string; customerCostCenter: string; id: string; version: number; number: string; kind: string; status: string; partnerId: string; partnerName: string; title: string; date: string | null; dueOn: string | null; reference: { label: string }; orderReference: string; intro: string; closing: string; internalNote: string; discountPercent: string; netDays: number; seller: Party; buyer: Party; notes: (string | { text: string })[]; advances: Record<string, unknown>[]; totals: { lineTotal: string; discount: string; net: string; tax: string; gross: string; groups: { rate: string; base: string; tax: string }[] }; issuedBy: string; issuedAt: string | null; issues: { message?: string; code?: string }[]; items: { id: string; position: number; kind: string; article: string | null; name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; netAmount: string; treatment: string; serviceFrom: string | null; serviceTo: string | null }[]; openItem: { id: string; amount: string; open: string; dueOn: string | null; dunningLevel: number } | null; payments: Record<string, unknown>[]; mails: { recipient?: string; status?: string; createdAt?: string }[]; related: { id: string; number: string; kind: string; status: string }[] }

export async function invoiceList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Rechnungen", search, filters: [{ id: "", name: "Alle" }, { id: "Status eq 'draft'", name: "Entwürfe" }, { id: "State eq 'open' or State eq 'overdue' or State eq 'partial'", name: "Offene" }, { id: "State eq 'overdue'", name: "Überfällige" }, { id: "State eq 'paid'", name: "Bezahlte" }],
    load: (q, skip, filter) => app.api.list("Invoices", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true, expand: "Partner($select=Name)" }),
    columns: [{ title: "Nummer", width: 9, get: (r) => str(r.Number) || "Entwurf" }, { title: "Art", width: 16, minor: true, get: (r) => word(INVOICE_KIND, r.Kind) }, { title: "Kunde", width: 1, grow: true, get: (r) => str(sub(r, "Partner").Name) }, { title: "Vom", width: 10, minor: true, get: (r) => day(r.InvoiceDate) }, { title: "Fällig", width: 10, get: (r) => day(r.DueOn), tone: (r) => (r.State === "overdue" ? S.bad : undefined) }, { title: "Status", width: 12, get: (r) => word(INVOICE, r.State), tone: (r) => (r.State === "paid" ? S.good : r.State === "overdue" ? S.bad : r.State === "draft" ? S.strong : undefined) }, { title: "Brutto EUR", width: 12, right: true, get: (r) => money(r.GrossTotal) }],
    open: (r) => invoice(app, str(r.ID)),
  });
}
/** Was der Kunde wann zahlen soll; gleicher Sinn wie auf dem festgeschriebenen Beleg */
function due(i: Invoice, rest: string): PaperBlock {
  const text = (t: string): PaperBlock => ({ text: t });
  if (i.totals.gross.startsWith("-")) return text("Der Betrag wird mit offenen Rechnungen verrechnet oder erstattet.");
  if (!Number(i.totals.gross)) return text("Es ist kein Betrag zu zahlen.");
  if (i.paymentMethod === "direct_debit") return text(`${rest ? `Der Rest von ${money(rest)} EUR` : "Der Betrag"} wird zum ${day(i.dueOn)} per SEPA-Lastschrift eingezogen.${i.seller.creditorId ? ` Gläubiger-ID ${i.seller.creditorId}.` : ""}`);
  if (i.paymentMethod === "card") return text("Betrag mit Karte bezahlt.");
  if (i.paymentMethod === "cash") return text("Betrag an der Kasse bezahlt.");
  // Nach einer Teilzahlung gilt der Rest; ein Skonto darauf ließe sich hier nicht sicher beziffern
  if (rest) return { due: [[`Rest zahlbar bis ${day(i.dueOn)} ohne Abzug`, money(rest)]] };
  if (!i.discountOn) return text(`Zahlbar bis ${day(i.dueOn)} ohne Abzug.`);
  return { due: [[`Zahlbar bis ${day(i.discountOn)} mit ${amount(i.termsDiscountPercent)} % Skonto`, money(subtract(i.totals.gross, percentOf(i.totals.gross, i.termsDiscountPercent)))], [`Zahlbar bis ${day(i.dueOn)} ohne Abzug`, money(i.totals.gross)]] };
}
/** Ausdruck der festgeschriebenen Rechnung: alle Beträge kommen vom Beleg. ZUGFeRD-Rechnungen tragen dieselbe XML wie das Original. */
const paper = (i: Invoice): Paper => {
  const issued = i.status === "issued" || i.status === "cancelled", days = i.items.flatMap((x) => [x.serviceFrom, x.serviceTo]).filter((x): x is string => Boolean(x)).sort(), span = (a?: string | null, b?: string | null) => (!a ? "" : a === b || !b ? day(a) : `${day(a)} - ${day(b)}`), all = span(days[0], days.at(-1)), origin = i.related.find((r) => r.id === i.correctsId)?.number ?? "", transfer = i.paymentMethod === "transfer" && Number(i.totals.gross) > 0, received = add("0.00", ...i.payments.map((x) => str(x.amount))), plus = i.status === "issued" && Number(i.totals.gross) > 0 && !isZero(received), paid = plus && compare(received, i.totals.gross) >= 0,
    // Nur wenn Zahlungen allein den offenen Rest erklären, nicht bei Verrechnung oder Skonto
    rest = plus && !paid && i.openItem && compare(subtract(i.totals.gross, received), i.openItem.open) === 0 ? i.openItem.open : "", small = i.items.length > 0 && i.items.every((x) => x.treatment === "small_business"), iban = str(i.seller.iban).replace(/(.{4})(?=.)/g, "$1 "), foreign = i.buyer.country && i.buyer.country !== "DE" ? `${i.buyer.country}-` : "";
  return {
    title: word(INVOICE_KIND, i.kind), ...(i.number ? { number: i.number } : {}), mark: issued ? COPY : DRAFT_INVOICE, address: address(i.buyer.name, i.buyer.addition, i.buyer.street, `${foreign}${i.buyer.postalCode} ${i.buyer.city}`.trim()),
    ...(issued && i.format === "zugferd" && i.hasXml ? { xml: `${I}/${i.id}/xml` } : {}),
    refs: [["Rechnung", i.number || "noch keine"], ["Datum", day(i.date)], ["Kunden-Nr.", i.buyer.number], ["Leistung", all], ["Zu Rechnung", origin], ["Auftrag", i.reference.label], ["Ihr Zeichen", i.orderReference], ["Anwender", i.customerUser], ["Kostenstelle", i.customerCostCenter], ["Ihre USt-Id", i.buyer.vatId], ["Bearbeiter", str(i.seller.contactName)]],
    blocks: [...(i.title ? [{ text: i.title }] : []), ...(i.correctionReason ? [{ text: `Grund: ${i.correctionReason}` }] : []), ...(i.intro ? [{ blank: 1 }, { text: i.intro }] : []), { blank: 1 },
      positions(i.items.map((x) => ({ ...x, productNumber: x.article, ...(x.serviceFrom && span(x.serviceFrom, x.serviceTo) !== all ? { period: `Leistung ${span(x.serviceFrom, x.serviceTo)}` } : {}) }))),
      { sums: [...(Number(i.totals.discount) ? [{ label: "Summe Positionen", value: money(i.totals.lineTotal) }, { label: Number(i.discountPercent) ? `Rabatt ${amount(i.discountPercent)} %` : "Rabatt", value: `-${money(i.totals.discount)}` }] : []), ...(small ? [] : [{ label: "Netto EUR", value: money(i.totals.net), parted: Boolean(Number(i.totals.discount)) }, ...i.totals.groups.map((g) => ({ label: `MwSt. ${amount(g.rate)} % auf ${money(g.base)}`, value: money(g.tax) }))]), { label: i.totals.gross.startsWith("-") ? "GUTSCHRIFT EUR" : issued && !rest && Number(i.totals.gross) && !["card", "cash"].includes(i.paymentMethod) ? "ZU ZAHLEN EUR" : "GESAMT EUR", value: money(i.totals.gross), strong: true }, ...(rest ? [{ label: "bereits bezahlt", value: `-${money(received)}` }, { label: "REST EUR", value: money(rest), strong: true }] : [])] },
      ...(paid ? [{ note: "BETRAG DANKEND ERHALTEN" }] : []),
      ...i.advances.map((a) => ({ text: `Abgezogene Abschlagsrechnung ${str(a.number)} vom ${day(a.date)}: Entgelt ${money(a.net)}, MwSt. ${money(a.tax)} EUR` })), ...i.notes.map((n) => ({ text: typeof n === "string" ? n : n.text })),
      ...(issued ? [{ blank: 1 }, due(i, rest)] : []),
      ...(i.closing ? [{ blank: 1 }, { text: i.closing }] : []),
      ...(transfer && !paid ? [{ tear: "ZAHLUNGSABSCHNITT", facts: [["Empfänger", i.seller.holder || i.seller.name], ["IBAN", iban], ["BIC", str(i.seller.bic)], ["Bank", str(i.seller.bankName)], ["Betrag EUR", money(rest || i.totals.gross)], ["Zahlbar bis", day(i.dueOn)], ["Verwendung", i.number]] as [string, string][] }] : [])],
    imprint: { columns: [[i.seller.name, i.seller.street, `${i.seller.postalCode} ${i.seller.city}`.trim()], [str(i.seller.bankName), str(i.seller.iban) && iban, str(i.seller.bic) && `BIC ${i.seller.bic}`], [i.seller.taxNumber && `St.-Nr. ${i.seller.taxNumber}`, i.seller.vatId && `USt-IdNr. ${i.seller.vatId}`]], legal: str(i.seller.legalFooter) },
    footer: [i.seller.taxNumber && `Steuernummer ${i.seller.taxNumber}`, i.seller.vatId && `USt-IdNr. ${i.seller.vatId}`, i.seller.legalFooter].filter(Boolean).join(" - "),
  };
};
async function invoice(app: App, id: string) {
  const url = `${I}/${id}`;
  await openRecord(app, async () => {
    const i = await app.api.get<Invoice>(url), v = ifMatch(i.version), draft = i.status === "draft", o = i.openItem, state = draft ? "draft" : i.status !== "issued" ? i.status : !o || Number(o.open) === 0 ? "paid" : Number(o.open) < Number(o.amount) ? "partial" : o.dueOn && o.dueOn < today() ? "overdue" : "open";
    const links = await related(app, "invoice", id);
    return {
      flow: ["invoice", id], title: `${word(INVOICE_KIND, i.kind)} ${i.number || "(Entwurf)"}`, status: { text: word(INVOICE, state), ...(state === "paid" ? { tone: S.good } : state === "overdue" ? { tone: S.bad } : {}) },
      tabs: [
        { name: "Rechnung", blocks: [{ panels: [
          { title: "Kunde", minor: ["USt-IdNr.", "Anwender"], facts: [["Kunden-Nr.", i.buyer.number], ["Name", i.partnerName], ["Straße", i.buyer.street], ["Ort", `${i.buyer.postalCode} ${i.buyer.city}`.trim()], ["USt-IdNr.", i.buyer.vatId], ["Bestell-Nr.", i.orderReference], ["Anwender", i.customerUser], ["Kostenstelle", i.customerCostCenter]] },
          { title: "Rechnung", minor: ["Festgeschr."], facts: [["Titel", i.title], ["Datum", day(i.date)], ["Fällig", i.dueOn ? `${day(i.dueOn)}${o && Number(o.open) ? until(i.dueOn) : ""}` : i.netDays ? `${i.netDays} Tage netto` : "", state === "overdue" ? S.bad : undefined], ["Skonto", i.discountOn ? `${amount(i.termsDiscountPercent)} % bis ${day(i.discountOn)}` : ""], ["Zahlungsart", word({ transfer: "Überweisung", direct_debit: "Lastschrift", card: "Karte" }, i.paymentMethod)], ["Offen EUR", o ? money(o.open) : "", o && Number(o.open) ? S.strong : S.good], ["Mahnstufe", o?.dunningLevel ? String(o.dunningLevel) : o ? "keine" : ""], ["Festgeschr.", i.issuedAt ? `${stamp(i.issuedAt)} ${i.issuedBy}` : ""]] },
        ] },
          ...upNext(draft ? (i.issues.length ? "Fehlende Angaben ergänzen" : "Festschreiben (F2)") : o && Number(o.open) ? (state === "overdue" ? "Zahlung buchen (F3) oder mahnen" : "Zahlungseingang abwarten") : ""),
          ...(draft && i.issues.length ? [{ head: "Vor dem Festschreiben fehlt" }, { text: i.issues.map((x) => str(x.message ?? x.code)).join("\n"), tone: S.bad }] : []), { head: "Positionen" },
          { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 12, right: true }, { title: "Preis", width: 10, right: true }, { title: "Netto EUR", width: 11, right: true }], rows: i.items.map((x) => [String(x.position), str(x.article), x.name, x.kind === "text" ? "" : `${amount(x.quantity)} ${x.unit}`, x.kind === "text" ? "" : price(x.unitPrice), x.kind === "text" ? "" : money(x.netAmount)]), empty: "Keine Positionen." },
          { sum: [...(Number(i.totals.discount) ? [["Zwischensumme", money(i.totals.lineTotal)], [`Rabatt ${amount(i.discountPercent)} %`, `-${money(i.totals.discount)}`]] as [string, string][] : []), ["Netto EUR", money(i.totals.net)], ...i.totals.groups.map((t): [string, string] => [`MwSt. ${amount(t.rate)} %`, money(t.tax)]), ["Gesamt EUR", money(i.totals.gross), S.strong], ...(o && Number(o.open) !== Number(o.amount) ? [["Offen EUR", money(o.open), Number(o.open) ? S.strong : S.good] as [string, string, typeof S.good]] : [])] }, ...notes(["Grund der Korrektur", i.correctionReason], ["Interne Notiz", i.internalNote, S.strong])] },
        { name: "Zahlungen & Versand", blocks: [{ head: "Zahlungen" }, { table: [{ title: "Tag", width: 10 }, { title: "Verwendungszweck", width: 1, grow: true }, { title: "Betrag EUR", width: 12, right: true }], rows: i.payments.map((p) => [day(p.paidOn ?? p.date), str(p.reference), money(p.amount)]), empty: "Noch keine Zahlung." }, { head: "Versand" }, { table: [{ title: "Zeit", width: 12 }, { title: "Empfänger", width: 1, grow: true }, { title: "Stand", width: 22 }], rows: i.mails.map((m) => [stamp(m.createdAt), str(m.recipient), word(MAIL, m.status)]), empty: "Noch nicht versendet." }, ...(i.related.length ? [{ head: "Zugehörige Belege" }, { table: [{ title: "Nummer", width: 9 }, { title: "Art", width: 1, grow: true }, { title: "Status", width: 16 }], rows: i.related.map((r) => [r.number, word(INVOICE_KIND, r.kind), word(INVOICE, r.status)]), open: (n: number) => invoice(app, i.related[n]!.id) }] : [])] },
        ...links,
      ],
      actions: [
        ...(draft && app.api.may("invoice.issue") ? [{ key: "f2", label: "Festschreiben", run: async (w: RecordView) => { if (!(await app.confirm(`Rechnung über ${money(i.totals.gross)} EUR an ${i.partnerName} festschreiben? Danach lässt sie sich nur noch durch einen Folgebeleg ändern.`, "Festschreiben", true))) return; if (await confirmed(app, async () => { await app.api.call("POST", `${url}/issue`, undefined, v); return true; })) { app.say("Rechnung festgeschrieben.", "good"); await w.refresh(app); } } }] : []),
        ...(o && Number(o.open) > 0 && app.api.may("finance.write") ? [{ key: "f3", label: "Zahlung", run: async (w: RecordView) => { await pay(app, { id: o.id, number: i.number, partnerId: i.partnerId, partnerName: i.partnerName, open: o.open }); await w.refresh(app); } }] : []),
        ...(i.status === "issued" && app.api.may("invoice.issue") ? [{ key: "f6", label: "E-Mail", run: async (w: RecordView) => { const r = await app.form("Rechnung per E-Mail", [{ key: "recipient", label: "E-Mail-Adresse", max: 254, help: "Leer lassen: Rechnungsadresse des Kunden" }], (x) => app.api.call<{ status?: string; recipient?: string }>("POST", `${url}/send`, x.recipient ? { recipient: x.recipient } : {}), "Senden"); if (r) { app.say(mailed(r, "Rechnung"), "good"); await w.refresh(app); } } }] : []),
        ...(!draft && app.api.may("stock.write", "stock.read") ? [{ key: "r", label: "Reklamation", run: () => newClaim(app, { side: "customer", query: { partnerId: i.partnerId } }) }] : []),
        { key: "f8", label: "Kunde", run: () => open(app, "partner", i.partnerId) },
      ],
      forms: [{ name: word(INVOICE_KIND, i.kind), paper: () => paper(i) }], originals: draft ? [] : [{ name: "Festgeschriebener Beleg", path: `${url}/pdf` }],
    };
  });
}
register("invoice", invoice);

// ── Offene Posten ──
interface Item { id: string; side: string; number: string; partnerId: string; partnerName: string; invoiceId: string | null; supplierInvoiceId: string | null; supplierNumber: string | null; date: string; dueOn: string | null; amount: string; open: string; daysOverdue: number; dunningLevel: number }
type Due = Pick<Item, "id" | "number" | "partnerId" | "partnerName" | "open">;
async function pay(app: App, i: Due): Promise<boolean> {
  return ask(app, null, `Zahlung zu ${i.number}, ${i.partnerName}`, [todayField("paidOn", "Zahltag"), { key: "amount", label: "Betrag EUR", kind: "number", required: true, value: i.open, help: `Offen sind ${money(i.open)} EUR.` }, { key: "reference", label: "Verwendungszweck", max: 200, value: i.number }], "Zahlung gebucht.", (v) => app.api.call("POST", "/api/v1/finance/payments", { partnerId: i.partnerId, paidOn: v.paidOn, amount: str(v.amount), reference: v.reference, allocations: [{ openItemId: i.id, amount: str(v.amount) }] }), "Buchen");
}
/** Kontoauszug des Kunden: was offen ist, mit Fälligkeit und laufender Summe */
export async function statement(app: App, partnerId: string, number: string): Promise<Paper> {
  const [items, to] = await Promise.all([app.api.get<{ value: Item[] }>(`/api/v1/finance/open-items?side=receivable&partnerId=${partnerId}`), partnerAddress(app, partnerId)]), rows = items.value, total = (x: Item[]) => money(x.reduce((n, i) => add(n, i.open), "0.00")), late = rows.filter((i) => i.daysOverdue > 0);
  return {
    title: "Kontoauszug", number, address: to, refs: [["Kunden-Nr.", number], ["Stand", day(today())], ["Posten", String(rows.length)]],
    blocks: [{ text: "Nach unseren Büchern sind zum genannten Tag folgende Posten offen." }, { blank: 1 },
      { carry: true, table: [{ title: "Beleg", width: 9 }, { title: "Vom", width: 10 }, { title: "Fällig", width: 10 }, { title: "Tage", width: 1, grow: true }, { title: "Betrag", width: 12, right: true }, { title: "Offen EUR", width: 12, right: true }], rows: rows.map((i) => ({ cells: [i.number, day(i.date), day(i.dueOn), i.daysOverdue > 0 ? `${i.daysOverdue} Tage überfällig` : "", money(i.amount), money(i.open)], amount: i.open })), empty: "Keine offenen Posten" },
      { sums: [...(late.length ? [{ label: "davon überfällig", value: total(late) }] : []), { label: "SALDO EUR", value: total(rows), strong: true }] }, { text: "Zahlungen der letzten Tage sind möglicherweise noch nicht berücksichtigt." }],
  };
}
export async function openItems(app: App) {
  let key = "", all: Item[] = [];
  await openList<Item>(app, {
    title: "Offene Posten", filters: [{ id: "receivable", name: "Forderungen" }, { id: "receivable-due", name: "Überfällige Forderungen" }, { id: "payable", name: "Verbindlichkeiten" }],
    load: async (q, skip, filter) => {
      const side = filter.split("-")[0]!;
      if (!skip || key !== side) { all = (await app.api.get<{ value: Item[] }>(`/api/v1/finance/open-items?side=${side}`)).value; key = side; }
      const rows = all.filter((i) => (!filter.endsWith("-due") || i.daysOverdue > 0) && `${i.number} ${i.partnerName} ${str(i.supplierNumber)}`.toLowerCase().includes(q.toLowerCase()));
      return { rows, count: rows.length };
    },
    columns: [{ title: "Beleg", width: 9, get: (i) => i.number }, { title: "Partner", width: 1, grow: true, get: (i) => i.partnerName }, { title: "Vom", width: 10, minor: true, get: (i) => day(i.date) }, { title: "Fällig", width: 10, get: (i) => day(i.dueOn), tone: (i) => (i.daysOverdue > 0 ? S.bad : undefined) }, { title: "Tage", width: 5, right: true, get: (i) => (i.daysOverdue > 0 ? String(i.daysOverdue) : "") }, { title: "Mahn.", width: 5, right: true, get: (i) => (i.dunningLevel ? String(i.dunningLevel) : "") }, { title: "Betrag", width: 11, right: true, get: (i) => money(i.amount) }, { title: "Offen EUR", width: 11, right: true, get: (i) => money(i.open), tone: () => S.strong }],
    open: (i) => (i.invoiceId ? open(app, "invoice", i.invoiceId) : i.supplierInvoiceId ? open(app, "supplierInvoice", i.supplierInvoiceId) : app.say("Übernommener Altposten ohne Beleg im System.")),
    actions: [...(app.api.may("finance.write") ? [{ key: "f3", label: "Zahlung", run: async (i: Item, view: { load: (a: App, k: boolean) => Promise<void> }) => { if (i.side !== "receivable") return app.say("Eigene Zahlungen laufen über den Zahllauf in der Weboberfläche.", "bad"); if (await pay(app, i)) await view.load(app, true); } }] : []), { key: "f8", label: "Partner", run: (i: Item) => open(app, "partner", i.partnerId) }],
    paper: (rows, subtitle) => ({ title: "Offene Posten", refs: [["Auswahl", subtitle], ["Posten", String(rows.length)], ["Stand", day(today())]], blocks: [{ carry: true, table: [{ title: "Beleg", width: 9 }, { title: "Partner", width: 1, grow: true }, { title: "Fällig", width: 10 }, { title: "Tage", width: 5, right: true }, { title: "Betrag", width: 11, right: true }, { title: "Offen EUR", width: 11, right: true }], rows: rows.map((i) => ({ cells: [i.number, i.partnerName, day(i.dueOn), i.daysOverdue > 0 ? String(i.daysOverdue) : "", money(i.amount), money(i.open)], amount: i.open })) }] }),
  });
}

// ── Eingangsrechnungen ──
const SI = "/api/v1/supplier-invoices";
const DEVIATION: Record<string, string> = { SUPPLIER: "anderer Lieferant als in der Bestellung", NO_ORDER: "ohne Bestellbezug", NOT_RECEIVED: "noch nicht geliefert", QUANTITY: "mehr berechnet als geliefert", PRICE: "Preis weicht ab", FREIGHT: "Fracht nicht bestellt", NO_ASSIGNMENT: "Zuordnung oder Kostenstelle fehlt", CREDIT_QUANTITY: "mehr gutgeschrieben als berechnet", NET_TOTAL: "Positionen ergeben nicht den Nettobetrag", TAX_TOTAL: "Steuerbetrag rechnerisch abweichend" };
interface Incoming { id: string; number: string; version: number; kind: string; status: string; statusNote: string; supplierId: string; supplierName: string; supplierNumber: string; invoiceDate: string; receivedOn: string; dueOn: string | null; netTotal: string; taxTotal: string; grossTotal: string; createdBy: string; approvedBy: string; openAmount: string | null; items: { position: number; name: string; quantity: string; unit: string; unitPrice: string; netAmount: string; taxRate: string; orderId: string | null; orderNumber: string | null; costCenter: string | null }[]; deviations: { code: string; position: number | null }[] }
export async function incomingList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Eingangsrechnungen", search, filters: [{ id: "Status eq 'received' or Status eq 'review'", name: "Zu prüfen" }, { id: "Status eq 'approved'", name: "Freigegebene" }, { id: "Overdue eq true", name: "Überfällig" }, { id: "", name: "Alle" }], load: (q, skip, filter) => app.api.list("SupplierInvoices", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Lieferant", width: 1, grow: true, get: (r) => str(r.SupplierName) }, { title: "Nr. Lieferant", width: 15, minor: true, get: (r) => str(r.SupplierNumber) }, { title: "Vom", width: 10, minor: true, get: (r) => day(r.InvoiceDate) }, { title: "Fällig", width: 10, get: (r) => day(r.DueOn), tone: (r) => (r.Overdue ? S.bad : undefined) }, { title: "Status", width: 14, get: (r) => word(RECEIVED, r.Status) }, { title: "Brutto EUR", width: 11, right: true, get: (r) => money(r.GrossTotal) }],
    open: (r) => incoming(app, str(r.ID)),
  });
}
async function incoming(app: App, id: string) {
  await openRecord(app, async () => {
    const i = await app.api.get<Incoming>(`${SI}/${id}`), v = ifMatch(i.version), todo = ["received", "review"].includes(i.status), odd = i.deviations.length > 0, act = (path: string, body: object = {}) => app.api.call("POST", `${SI}/${id}/${path}`, body, v), note = (label: string) => ({ ...reason(label), key: "note" });
    return {
      flow: ["supplier_invoice", id], title: `${i.kind === "credit_note" ? "Gutschrift" : "Eingangsrechnung"} ${i.number}`, status: { text: word(RECEIVED, i.status), ...(i.status === "approved" ? { tone: S.good } : i.status === "rejected" ? { tone: S.bad } : {}) },
      tabs: [{ name: "Rechnung", blocks: [{ panels: [
        { title: "Lieferant", minor: ["Eingegangen"], facts: [["Name", i.supplierName], ["Rechnungs-Nr.", i.supplierNumber], ["Rechnung vom", day(i.invoiceDate)], ["Eingegangen", day(i.receivedOn)], ["Bestellung", [...new Set(i.items.map((x) => x.orderNumber).filter(Boolean))].join(", ")]] },
        { title: "Prüfung und Zahlung", minor: ["Erfasst von"], facts: [["Erfasst von", i.createdBy], ["Freigabe", i.approvedBy], ["Abweichungen", odd ? String(i.deviations.length) : "keine", odd ? S.bad : undefined], ["Fällig", i.dueOn ? `${day(i.dueOn)}${Number(i.openAmount) ? until(i.dueOn) : ""}` : "", Number(i.openAmount) && i.dueOn && i.dueOn < today() ? S.bad : undefined], ["Offen EUR", money(i.openAmount), Number(i.openAmount) ? S.strong : undefined]] },
      ] }, ...upNext(todo ? `${odd ? "Abweichungen klären, dann freigeben" : "Prüfen und freigeben"} (F2)` : Number(i.openAmount) ? "Zahlung veranlassen" : ""), ...(odd ? [{ head: "Abweichungen, Freigabe nur mit Begründung" }, { text: i.deviations.map((x) => `${x.position ? `Position ${x.position}: ` : ""}${word(DEVIATION, x.code)}`).join("\n"), tone: S.bad }] : []), ...notes(["Bemerkung", i.statusNote]), { head: "Positionen" },
        { table: [{ title: "Pos", width: 3, right: true }, { title: "Bezeichnung", width: 2, grow: true }, { title: "Menge", width: 11, right: true }, { title: "Preis", width: 10, right: true }, { title: "Netto EUR", width: 11, right: true }, { title: "Bestellung", width: 10 }], rows: i.items.map((x) => [String(x.position), x.name, `${amount(x.quantity)} ${x.unit}`, price(x.unitPrice), money(x.netAmount), str(x.orderNumber)]), open: (n) => (i.items[n]?.orderId ? open(app, "purchaseOrder", i.items[n]!.orderId) : app.say("Diese Position gehört zu keiner Bestellung.")) }, { sum: [["Netto EUR", money(i.netTotal)], ["MwSt.", money(i.taxTotal)], ["Gesamt EUR", money(i.grossTotal), S.strong]] }] }, ...await related(app, "supplier_invoice", id)],
      actions: [
        ...(todo && app.api.may("purchase.approve") ? [{ key: "f2", label: "Freigeben", run: async (w: RecordView) => { if (odd) await ask(app, w, "Freigabe trotz Abweichung", [note("Begründung")], "Rechnung freigegeben.", (x) => act("approve", x), "Freigeben"); else if (await app.confirm(`${money(i.grossTotal)} EUR sachlich und rechnerisch freigeben?`, "Freigeben")) { if (await confirmed(app, async () => { await act("approve"); return true; })) { app.say("Rechnung freigegeben.", "good"); await w.refresh(app); } } } }] : []),
        ...(todo && app.api.may("purchase.write") ? [...(i.status === "received" ? [{ key: "f3", label: "Klären", run: (w: RecordView) => ask(app, w, "In Klärung geben", [note("Was ist zu klären?")], "In Klärung.", (x) => act("review", x)) }] : []), { key: "f4", label: "Zurückweisen", run: (w: RecordView) => ask(app, w, "Rechnung zurückweisen", [note("Grund")], "Rechnung zurückgewiesen.", (x) => act("reject", x), "Zurückweisen") }] : []),
        { key: "f8", label: "Lieferant", run: () => open(app, "partner", i.supplierId) },
      ],
    };
  });
}
register("supplierInvoice", incoming);
