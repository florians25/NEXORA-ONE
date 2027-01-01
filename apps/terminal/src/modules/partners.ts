import type { App } from "../app.ts";
import type { Row } from "../api.ts";
import { stamp, str, sub, subs, TICKET, word, REPAIR, ORDER, day } from "../format.ts";
import { openList } from "../list.ts";
import { notes, openRecord, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { open, register } from "./open.ts";
import { ask } from "./common.ts";
import { newServiceOrder } from "./orders.ts";
import { intake } from "./repairs.ts";
import { newOrder, newQuote } from "./sales.ts";
import { statement } from "./finance.ts";
import { newClaim } from "./supply.ts";
import { newTicket } from "./tickets.ts";
import { newFollowUp } from "./time.ts";
import { DOC, INVOICE, INVOICE_KIND, money } from "../format.ts";

const STATUS: Record<string, string> = { active: "Aktiv", blocked: "Gesperrt", archived: "Archiviert" };
const roles = (r: Row) => [r.IsCustomer && "Kunde", r.IsSupplier && "Lieferant", r.IsProspect && "Interessent"].filter(Boolean).join(", ");
export async function partnerList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Geschäftspartner", search, filters: [{ id: "Status ne 'archived'", name: "Alle aktiven" }, { id: "IsCustomer eq true and Status ne 'archived'", name: "Kunden" }, { id: "IsSupplier eq true and Status ne 'archived'", name: "Lieferanten" }, { id: "IsProspect eq true and Status ne 'archived'", name: "Interessenten" }, { id: "Status eq 'archived'", name: "Archiv" }],
    load: (q, skip, filter) => app.api.list("BusinessPartners", { search: q, filter, orderby: "Name", top: 100, skip, count: true, expand: "Sites($filter=IsPrimary eq true)" }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Kd.-Nr.", width: 8, minor: true, get: (r) => str(r.CustomerNumber) || str(r.SupplierNumber) }, { title: "Name", width: 5, grow: true, get: (r) => str(r.Name), tone: (r) => (r.Status === "blocked" ? S.bad : undefined) }, { title: "Ort", width: 2, grow: true, get: (r) => str(subs(r, "Sites")[0]?.City) }, { title: "Telefon", width: 18, get: (r) => str(r.Phone) }, { title: "Rolle", width: 18, minor: true, get: roles }],
    open: (r) => partner(app, str(r.ID)),
    actions: app.api.may("partner.write") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newPartner(app); await view.load(app, true); } }] : [],
  });
}
export async function newPartner(app: App) {
  const made = await app.form("Geschäftspartner anlegen", [
    { key: "Kind", label: "Art", kind: "select", required: true, options: [{ id: "company", name: "Firma" }, { id: "person", name: "Person" }] },
    { key: "Name", label: "Name", required: true, max: 200, when: (v) => v.Kind !== "person" }, { key: "FirstName", label: "Vorname", max: 100, when: (v) => v.Kind === "person" }, { key: "LastName", label: "Nachname", required: true, max: 100, when: (v) => v.Kind === "person" },
    { key: "IsCustomer", label: "Kunde", kind: "check", value: true }, { key: "IsSupplier", label: "Lieferant", kind: "check" },
    { key: "Phone", label: "Telefon", max: 50 }, { key: "Email", label: "E-Mail", max: 254 }, { key: "h", label: "Anschrift", kind: "head" },
    { key: "Street", label: "Straße, Nr.", max: 200 }, { key: "PostalCode", label: "PLZ", max: 20 }, { key: "City", label: "Ort", max: 100 },
  ], async (v) => {
    const p = await app.api.create("BusinessPartners", { Kind: v.Kind, ...(v.Kind === "person" ? { FirstName: v.FirstName, LastName: v.LastName, Name: `${str(v.FirstName)} ${str(v.LastName)}`.trim() } : { Name: v.Name }), IsCustomer: v.IsCustomer, IsSupplier: v.IsSupplier, Phone: v.Phone, Email: v.Email });
    if (v.Street || v.City) await app.api.create("Sites", { PartnerID: p.ID, Name: "Hauptsitz", Street: v.Street, PostalCode: v.PostalCode, City: v.City, Country: "DE", IsPrimary: true });
    return p;
  }, "Anlegen");
  if (made) { app.say(`${str(made.Name)} mit Nummer ${str(made.Number)} angelegt.`, "good"); await partner(app, str(made.ID)); }
}
interface Desk { contacts: { name: string; phone: string; mobile?: string; email: string }[]; open: { id: string; number: string; title: string; status: string; kind?: string }[]; contracts: { number: string; name?: string; title?: string; endsOn?: string | null }[]; devices: { id: string; number: string; name: string; serialNumber?: string }[]; repairs: { id: string; number: string; device?: string; deviceName?: string; status: string }[] }
async function partner(app: App, id: string) {
  await openRecord(app, async () => {
    const [p, tickets, orders, docs, invoices] = await Promise.all([
      app.api.one("BusinessPartners", id, "Sites,Contacts,PaymentTerm"),
      app.api.may("ticket.read") ? app.api.list("Tickets", { filter: `PartnerID eq ${id}`, orderby: "CreatedAt desc", top: 50 }) : { rows: [], count: 0 },
      app.api.may("order.read") ? app.api.list("ServiceOrders", { filter: `PartnerID eq ${id}`, orderby: "CreatedAt desc", top: 50 }) : { rows: [], count: 0 },
      app.api.may("sales.read") ? app.api.list("SalesDocuments", { filter: `PartnerID eq ${id}`, orderby: "CreatedAt desc", top: 50 }) : { rows: [], count: 0 },
      app.api.may("invoice.internal") ? app.api.list("Invoices", { filter: `PartnerID eq ${id}`, orderby: "CreatedAt desc", top: 50 }) : { rows: [], count: 0 },
    ]);
    const desk = app.api.may("ticket.write") ? await app.api.get<Desk>(`/api/v1/desk/partners/${id}`).catch(() => null) : null, main = subs(p, "Sites").find((s) => s.IsPrimary) ?? {}, repairs = desk?.repairs ?? [], devices = desk?.devices ?? [], me = { id, name: str(p.Name) };
    return {
      title: `${str(p.Name)}`, status: { text: word(STATUS, p.Status), ...(p.Status === "blocked" ? { tone: S.bad } : p.Status === "active" ? { tone: S.good } : {}) },
      tabs: [
        { name: "Daten", blocks: [
          { panels: [
            { title: "Stammdaten", minor: ["Zusatz"], facts: [["Partner-Nr.", str(p.Number)], ["Kunden-Nr.", str(p.CustomerNumber)], ["Lieferanten-Nr", str(p.SupplierNumber)], ["Rolle", roles(p)], ["Name", str(p.Name)], ["Zusatz", str(p.NameAddition)]] },
            { title: "Anschrift und Kontakt", minor: ["Land", "Internet"], facts: [["Straße", str(main.Street)], ["Ort", `${str(main.PostalCode)} ${str(main.City)}`.trim()], ["Land", str(main.Country)], ["Telefon", str(p.Phone)], ["E-Mail", str(p.Email)], ["Internet", str(p.Website)]] },
            { title: "Konditionen", minor: ["Steuernummer", "Leitweg-ID", "Alte Nummer", "Angelegt"], facts: [["Zahlungsziel", str(sub(p, "PaymentTerm").Name)], ["USt-IdNr.", str(p.VatID)], ["Steuernummer", str(p.TaxNumber)], ["Leitweg-ID", str(p.BuyerReference)], ["Alte Nummer", str(p.LegacyNumber)], ["Angelegt", day(p.CreatedAt)]] },
            { title: "Vorgänge", facts: [app.api.may("ticket.read") ? ["Tickets", String(tickets.count)] : null, app.api.may("order.read") ? ["Serviceauftr.", String(orders.count)] : null, app.api.may("sales.read") ? ["Angeb./Auftr.", String(docs.count)] : null, app.api.may("invoice.internal") ? ["Rechnungen", String(invoices.count)] : null, desk ? ["Reparaturen", String(repairs.length)] : null, desk ? ["Geräte", String(devices.length)] : null] },
          ] },
          ...notes(["Interne Notiz", p.InternalNote, S.strong]),
          { head: "Ansprechpartner", tab: "Kontakte" }, { table: [{ title: "Name", width: 2, grow: true }, { title: "Funktion", width: 18 }, { title: "Telefon", width: 18 }, { title: "E-Mail", width: 2, grow: true }], rows: subs(p, "Contacts").map((c) => [`${str(c.FirstName)} ${str(c.LastName)}`, str(c.JobTitle), str(c.Phone) || str(c.Mobile), str(c.Email)]) },
          { head: "Standorte" }, { table: [{ title: "Name", width: 2, grow: true }, { title: "Anschrift", width: 3, grow: true }, { title: "Telefon", width: 18 }], rows: subs(p, "Sites").map((s) => [str(s.Name), `${str(s.Street)}, ${str(s.PostalCode)} ${str(s.City)}`, str(s.Phone)]) },
        ] },
        { name: `Tickets (${tickets.count})`, blocks: [{ table: [{ title: "Nummer", width: 8 }, { title: "Titel", width: 3, grow: true }, { title: "Status", width: 15 }, { title: "Vom", width: 12 }], rows: tickets.rows.map((t) => [str(t.Number), str(t.Title), word(TICKET, t.Status), stamp(t.CreatedAt)]), open: (i) => open(app, "ticket", tickets.rows[i]?.ID) }] },
        { name: `Aufträge (${orders.count})`, blocks: [{ table: [{ title: "Nummer", width: 8 }, { title: "Titel", width: 3, grow: true }, { title: "Status", width: 15 }, { title: "Vom", width: 12 }], rows: orders.rows.map((t) => [str(t.Number), str(t.Title), word(ORDER, t.Status), stamp(t.CreatedAt)]), open: (i) => open(app, "order", orders.rows[i]?.ID) }] },
        ...(app.api.may("sales.read") || app.api.may("invoice.internal") ? [{ name: "Belege", blocks: [{ head: "Angebote und Aufträge" }, { table: [{ title: "Nummer", width: 8 }, { title: "Art", width: 9 }, { title: "Titel", width: 3, grow: true }, { title: "Status", width: 14 }, { title: "Brutto EUR", width: 12, right: true }], rows: docs.rows.map((d) => [str(d.Number), d.Kind === "quote" ? "Angebot" : "Auftrag", str(d.Title), word(DOC, d.Status), money(d.GrossTotal)]), open: (i: number) => open(app, docs.rows[i]?.Kind === "quote" ? "quote" : "salesOrder", docs.rows[i]?.ID) }, { head: "Rechnungen" }, { table: [{ title: "Nummer", width: 9 }, { title: "Art", width: 3, grow: true }, { title: "Vom", width: 10 }, { title: "Status", width: 14 }, { title: "Brutto EUR", width: 12, right: true }], rows: invoices.rows.map((d) => [str(d.Number) || "Entwurf", word(INVOICE_KIND, d.Kind), day(d.InvoiceDate), word(INVOICE, d.State), money(d.GrossTotal)]), open: (i: number) => open(app, "invoice", invoices.rows[i]?.ID) }] }] : []),
        ...(desk ? [{ name: "Geräte & Werkstatt", blocks: [{ head: "Reparaturen" }, { table: [{ title: "Nummer", width: 8 }, { title: "Gerät", width: 3, grow: true }, { title: "Status", width: 20 }], rows: repairs.map((r) => [r.number, r.deviceName ?? r.device ?? "", word(REPAIR, r.status)]), open: (i: number) => open(app, "repair", repairs[i]?.id) }, { head: "Geräte" }, { table: [{ title: "Nummer", width: 9 }, { title: "Gerät", width: 3, grow: true }, { title: "Seriennummer", width: 20 }], rows: devices.map((d) => [d.number, d.name, d.serialNumber ?? ""]), open: (i: number) => open(app, "asset", devices[i]?.id) }] }] : []),
      ],
      actions: [
        ...(app.api.may("ticket.create") && p.IsCustomer ? [{ key: "f2", label: "Neues Ticket", run: async (v: RecordView) => { await newTicket(app, { id, name: str(p.Name) }); await v.refresh(app); } }] : []),
        ...(app.api.may("partner.write") ? [{ key: "f4", label: "Ändern", run: async (v: RecordView) => {
          const r = await app.form("Geschäftspartner ändern", [{ key: "Name", label: "Name", value: p.Name, required: true, max: 200 }, { key: "Phone", label: "Telefon", value: p.Phone, max: 50 }, { key: "Email", label: "E-Mail", value: p.Email, max: 254 }, { key: "Website", label: "Internet", value: p.Website, max: 200 }, ...(app.api.may("partner.internal") ? [{ key: "InternalNote", label: "Interne Notiz", kind: "long" as const, value: p.InternalNote }] : [])], (x) => app.api.change("BusinessPartners", p, x));
          if (r) { app.say("Gespeichert.", "good"); await v.refresh(app); }
        } }, { key: "f6", label: "Ansprechpartner", run: async (v: RecordView) => {
          const r = await app.form("Ansprechpartner anlegen", [{ key: "FirstName", label: "Vorname", max: 100 }, { key: "LastName", label: "Nachname", required: true, max: 100 }, { key: "JobTitle", label: "Funktion", max: 100 }, { key: "Phone", label: "Telefon", max: 50 }, { key: "Mobile", label: "Mobil", max: 50 }, { key: "Email", label: "E-Mail", max: 254 }], (x) => app.api.create("Contacts", { PartnerID: id, ...x }), "Anlegen");
          if (r) { app.say("Ansprechpartner angelegt.", "good"); await v.refresh(app); }
        } }] : []),
      ],
      more: [
        ...(p.IsCustomer && app.api.may("order.write") ? [{ label: "Neuer Serviceauftrag", run: async (v: RecordView) => { await newServiceOrder(app, undefined, me); await v.refresh(app); } }] : []),
        ...(p.IsCustomer && app.api.may("repair.write") ? [{ label: "Gerät annehmen", run: async (v: RecordView) => { await intake(app, me); await v.refresh(app); } }] : []),
        ...(app.api.may("sales.write") ? [{ label: "Neues Angebot", run: () => newQuote(app, me) }, { label: "Neuer Kundenauftrag", run: () => newOrder(app, me) }] : []),
        ...(app.api.may("stock.write") || app.api.may("purchase.write") ? [{ label: "Reklamation anlegen", run: () => newClaim(app, { partner: me, ...(p.IsCustomer && !p.IsSupplier ? { side: "customer" as const } : !p.IsCustomer && p.IsSupplier ? { side: "supplier" as const } : {}) }) }] : []),
        ...(app.api.may("ticket.create") ? [{ label: "Rückruf oder Wiedervorlage", run: () => newFollowUp(app, { partner: me, phone: str(p.Phone) }) }] : []),
        ...(app.api.may("partner.write") ? [{ label: "Standort anlegen", run: (v: RecordView) => ask(app, v, "Standort anlegen", [{ key: "Name", label: "Name", required: true, max: 200 }, { key: "Street", label: "Straße, Nr.", max: 200 }, { key: "PostalCode", label: "PLZ", max: 20 }, { key: "City", label: "Ort", max: 100 }, { key: "Phone", label: "Telefon", max: 50 }], "Standort angelegt.", (x) => app.api.create("Sites", { PartnerID: id, ...x, Country: "DE" }), "Anlegen") }] : []),
      ],
      forms: [...(p.IsCustomer && app.api.may("finance.read") ? [{ name: "Kontoauszug", paper: () => statement(app, id, str(p.CustomerNumber)) }] : []), { name: "Stammblatt", paper: () => ({ title: "Stammblatt", number: str(p.Number), address: [str(p.Name), str(main.Street), `${str(main.PostalCode)} ${str(main.City)}`.trim()].filter(Boolean), refs: [["Nummer", str(p.Number)], ["Kunden-Nr.", str(p.CustomerNumber)], ["Lieferanten-Nr.", str(p.SupplierNumber)], ["Rolle", roles(p)], ["Telefon", str(p.Phone)], ["Zahlungsziel", str(sub(p, "PaymentTerm").Name)]], blocks: [{ facts: [["E-Mail", str(p.Email)], ["Internet", str(p.Website)], ["USt-IdNr.", str(p.VatID)], ["Status", word(STATUS, p.Status)]] }, { head: "Ansprechpartner" }, { table: [{ title: "Name", width: 1, grow: true }, { title: "Telefon", width: 18 }, { title: "E-Mail", width: 30 }], rows: subs(p, "Contacts").map((c) => ({ cells: [`${str(c.FirstName)} ${str(c.LastName)}`.trim(), str(c.Phone) || str(c.Mobile), str(c.Email)] })) }, { head: "Standorte" }, { table: [{ title: "Name", width: 24 }, { title: "Anschrift", width: 1, grow: true }], rows: subs(p, "Sites").map((s) => ({ cells: [str(s.Name), `${str(s.Street)}, ${str(s.PostalCode)} ${str(s.City)}`] })) }] }) }],
    };
  });
}
register("partner", partner);
for (const [type, set] of [["contact", "Contacts"], ["site", "Sites"]] as const) register(type, async (app, id) => { const r = await app.run(() => app.api.one(set, id)); if (r) await partner(app, str(r.PartnerID)); });
