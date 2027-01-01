import { compare, divide, multiply } from "@nexora/domain";
import type { App, View } from "../app.ts";
import { today } from "../app.ts";
import type { Row } from "../api.ts";
import { amount, berlinDay, BILLING, CHANGE, CI, CONTRACT, CONTRACT_KIND, day, expiry, minutes, monday, money, ORDER, price, PROJECT, REPAIR, stamp, str, sub, subs, TICKET, time, until, word } from "../format.ts";
import { openList } from "../list.ts";
import type { Key } from "../keys.ts";
import { printOut } from "../output.ts";
import { notes, openRecord, type Block, type RecordView } from "../record.ts";
import { fit, S, type Screen } from "../screen.ts";
import { ask, step } from "./common.ts";
import { related } from "./flow.ts";
import { map } from "./lookups.ts";
import { open, register } from "./open.ts";

// ── Geräte ──
const CI_TYPE: Record<string, string> = { workstation: "Arbeitsplatz", server: "Server", vm: "Virtuelle Maschine", network: "Netzwerk", printer: "Drucker", mobile: "Mobilgerät", cloud_service: "Cloud-Dienst", domain: "Domain", certificate: "Zertifikat", software: "Software", service: "Dienst", other: "Sonstiges" };

const SPEC: Record<string, string> = { os: "Betriebssystem", cpu: "Prozessor", ram: "Arbeitsspeicher", storage: "Speicher", hostname: "Hostname", ip: "IP-Adresse", mac: "MAC-Adresse", firmware: "Firmware", phone: "Rufnummer", imei: "IMEI", url: "Adresse (URL)", registrar: "Registrar", nameserver: "Nameserver", issuer: "Aussteller", release: "Version" };
interface Asset { lifecycle: { from: string; to: string; reason: string; by: string; at: string }[]; holders: { name?: string; from?: string; to?: string | null }[]; specs: Record<string, unknown> }
export async function assetList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Geräte", search, filters: [{ id: "Status ne 'retired' and Status ne 'disposed'", name: "Im Einsatz" }, { id: "", name: "Alle" }], filter: "", load: (q, skip, filter) => app.api.list("ConfigurationItems", { search: q, filter, orderby: "Number", top: 100, skip, count: true, expand: "Partner($select=Name)" }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Gerät", width: 1, grow: true, get: (r) => str(r.Name) }, { title: "Art", width: 13, minor: true, get: (r) => word(CI_TYPE, r.Type) }, { title: "Seriennummer", width: 16, minor: true, get: (r) => str(r.SerialNumber) }, { title: "Kunde", width: 1, grow: true, get: (r) => str(sub(r, "Partner").Name) }, { title: "Status", width: 12, get: (r) => word(CI, r.Status), tone: (r) => (r.Status === "active" ? S.good : undefined) }],
    open: (r) => asset(app, str(r.ID)),
  });
}
async function asset(app: App, id: string) {
  await openRecord(app, async () => {
    const [c, more, repairs, orders] = await Promise.all([
      app.api.one("ConfigurationItems", id, "Partner,Site,Contact,Relations($expand=Target),TicketLinks($expand=Ticket)").catch(() => app.api.one("ConfigurationItems", id, "Partner,Site,Contact")),
      app.api.may("ci.internal") ? app.api.get<Asset>(`/api/v1/inventory/items/${id}`).catch(() => null) : null, app.api.may("repair.read") ? app.api.list("Repairs", { filter: `CiID eq ${id}`, orderby: "CreatedAt desc", top: 50 }).catch(() => null) : null,
      app.api.may("order.internal") ? app.api.list("ServiceOrderAssets", { filter: `CiID eq ${id}`, expand: "Order", top: 50 }).catch(() => null) : null]);
    const contact = sub(c, "Contact"), site = sub(c, "Site"), tickets = subs(c, "TicketLinks").map((l) => sub(l, "Ticket")).filter((t) => t.ID);
    return {
      flow: ["asset", id], title: `Gerät ${str(c.Number)}`, status: { text: word(CI, c.Status), ...(c.Status === "active" ? { tone: S.good } : {}) },
      tabs: [{ name: "Gerät", blocks: [{ panels: [
        { title: "Gerät", facts: [["Bezeichnung", str(c.Name)], ["Art", word(CI_TYPE, c.Type)], ["Hersteller", str(c.Manufacturer)], ["Modell", str(c.Model)], ["Serien-Nr.", str(c.SerialNumber)], ["Inventar-Nr.", str(c.InventoryNumber)]] },
        { title: "Standort", facts: [["Kunde", str(sub(c, "Partner").Name)], ["Standort", str(site.Name)], ["Ort", `${str(site.PostalCode)} ${str(site.City)}`.trim()], ["Raum", str(c.Room)], ["Benutzer", `${str(contact.FirstName)} ${str(contact.LastName)}`.trim()], ["Eigentum", word({ customer: "Kunde", leased: "Leasing", rented: "Miete", provider: "Dienstleister" }, c.Ownership)]] },
        { title: "Fristen", facts: [["Garantie bis", c.WarrantyUntil ? expiry(str(c.WarrantyUntil)) : "", c.WarrantyUntil && str(c.WarrantyUntil) < today() ? S.bad : undefined], ["Läuft ab", c.ExpiresOn ? expiry(str(c.ExpiresOn)) : "", c.ExpiresOn && str(c.ExpiresOn) < today() ? S.bad : undefined], ["Ersatz geplant", day(c.ReplaceOn)]] },
        { title: "Anschaffung", facts: [["Gekauft am", day(c.PurchasedOn)], ["Lieferant", str(c.Supplier)], c.PurchaseValue != null ? ["Kaufwert EUR", money(c.PurchaseValue)] : null, ["Beleg", str(c.ReceiptReference)]] },
        ...(more && Object.keys(more.specs).length ? [{ title: "Ausstattung", facts: Object.entries(more.specs).map(([k, v]): [string, string] => [word(SPEC, k), str(v)]) }] : []),
      ] }, ...notes(["Notiz", c.Notes])] },
        { name: "Historie", blocks: [
          { head: "Tickets" }, { table: [{ title: "Nummer", width: 8 }, { title: "Titel", width: 1, grow: true }, { title: "Status", width: 15 }], rows: tickets.map((t) => [str(t.Number), str(t.Title), word(TICKET, t.Status)]), empty: "Keine.", open: (n) => open(app, "ticket", tickets[n]?.ID) },
          { head: "Reparaturen" }, { table: [{ title: "Nummer", width: 8 }, { title: "Fehler", width: 1, grow: true }, { title: "Status", width: 18 }], rows: (repairs?.rows ?? []).map((r) => [str(r.Number), str(r.Symptom), word(REPAIR, r.Status)]), empty: "Keine.", open: (n) => open(app, "repair", repairs?.rows[n]?.ID) },
          { head: "Serviceaufträge" }, { table: [{ title: "Nummer", width: 8 }, { title: "Titel", width: 1, grow: true }, { title: "Status", width: 15 }], rows: (orders?.rows ?? []).map((r) => [str(sub(r, "Order").Number), str(sub(r, "Order").Title), word(ORDER, sub(r, "Order").Status)]), empty: "Keine.", open: (n) => open(app, "order", sub(orders!.rows[n]!, "Order").ID) },
          ...(more?.lifecycle.length ? [{ head: "Lebenslauf" }, { table: [{ title: "Zeit", width: 12 }, { title: "Von", width: 13 }, { title: "Nach", width: 13 }, { title: "Grund", width: 1, grow: true }], rows: more.lifecycle.map((l) => [stamp(l.at), word(CI, l.from), word(CI, l.to), l.reason]) }] : [])] }],
      actions: [{ key: "f8", label: "Kunde", run: () => open(app, "partner", c.PartnerID) }, ...(app.api.may("ci.write") ? [{ key: "f4", label: "Ändern", run: (w: RecordView) => ask(app, w, "Gerät ändern", [{ key: "Name", label: "Name", required: true, max: 200, value: c.Name }, { key: "SerialNumber", label: "Seriennummer", max: 100, value: c.SerialNumber }, { key: "Room", label: "Raum", max: 100, value: c.Room }, { key: "WarrantyUntil", label: "Garantie bis", kind: "date", value: c.WarrantyUntil }, { key: "Notes", label: "Notiz", kind: "long", value: c.Notes }], "Gespeichert.", (x) => app.api.change("ConfigurationItems", c, x)) }] : [])],
    };
  });
}
register("asset", asset);

// ── Verträge ──
const ENTRY: Record<string, string> = { opening: "Anfang", grant: "Zugang", payment: "Zahlung", refund: "Rückerstattung", correction: "Korrektur", consumption: "Verbrauch", reservation: "Vormerkung", release: "Freigabe", expiry: "Verfall", topup: "Aufladung", settlement: "Abrechnung" };
interface Contract { monthlyValue: string; yearlyValue: string; term: { termEnd: string | null; noticeBy: string | null; renewsOn: string | null }; items: { position: number; name: string; quantity: string; unit: string; unitPrice: string; intervalMonths: number; validFrom: string; validTo: string | null }[]; lines: { from: string; to: string; name: string; amount: string; billableStatus: string }[]; termination: Record<string, unknown> | null }
const balance = (v: unknown, unit: unknown) => (str(v) === "" ? "" : unit === "money" ? `${money(v)} EUR` : `${Number(v) < 0 ? "-" : ""}${minutes(Math.abs(Number(v)))} Std.`);
export async function contractList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Verträge", search, filters: [{ id: "Status eq 'active' or Status eq 'paused' or Status eq 'terminated'", name: "Laufende" }, { id: "Status eq 'terminated'", name: "Gekündigte" }, { id: "", name: "Alle" }], load: (q, skip, filter) => app.api.list("Contracts", { search: q, filter, orderby: "Number desc", top: 100, skip, count: true, expand: "Partner($select=Name)" }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Titel", width: 1, grow: true, get: (r) => str(r.Title) }, { title: "Kunde", width: 1, grow: true, get: (r) => str(sub(r, "Partner").Name) }, { title: "Art", width: 16, minor: true, get: (r) => word(CONTRACT_KIND, r.Kind) }, { title: "Status", width: 10, get: (r) => word(CONTRACT, r.Status), tone: (r) => (r.Status === "active" ? S.good : undefined) }, { title: "Kündb. bis", width: 10, get: (r) => day(r.NoticeBy) }, { title: "Monat EUR", width: 10, right: true, get: (r) => money(r.MonthlyValue) }],
    open: (r) => contract(app, str(r.ID)),
  });
}
async function contract(app: App, id: string) {
  await openRecord(app, async () => {
    const [c, o] = await Promise.all([app.api.one("Contracts", id, "Partner,Owner,Coverages,Accounts($expand=Entries($orderby=Sequence desc;$top=30))").catch(() => app.api.one("Contracts", id, "Partner,Accounts($expand=Entries)")), app.api.get<Contract>(`/api/v1/contracts/${id}/overview`)]), accounts = subs(c, "Accounts");
    const links = await related(app, "contract", id);
    return {
      flow: ["contract", id], title: `Vertrag ${str(c.Number)}`, status: { text: word(CONTRACT, c.Status), ...(c.Status === "active" ? { tone: S.good } : {}) },
      tabs: [
        { name: "Vertrag", blocks: [{ panels: [
          { title: "Kunde", facts: [["Kunden-Nr.", str(sub(c, "Partner").CustomerNumber)], ["Name", str(sub(c, "Partner").Name)], ["Zeichen Kunde", str(c.CustomerReference)], ["Betreuer", str(sub(c, "Owner").DisplayName)]] },
          { title: "Vertrag", minor: ["Angelegt", "Alte Nummer"], facts: [["Titel", str(c.Title)], ["Art", word(CONTRACT_KIND, c.Kind)], ["Angelegt", `${day(berlinDay(c.CreatedAt))} ${str(c.CreatedByName)}`], ["Alte Nummer", str(c.PreviousNumber)]] },
          { title: "Laufzeit", facts: [["Beginn", day(c.StartDate)], ["Laufzeit bis", day(o.term.termEnd)], ["Kündbar bis", o.term.noticeBy ? expiry(o.term.noticeBy) : "", o.term.noticeBy && o.term.noticeBy < today(30) ? S.strong : undefined], ["Verlängert am", day(o.term.renewsOn)], ["Gekündigt am", day(c.TerminatedOn), S.bad]] },
          { title: "Abrechnung", facts: [["Ab", day(c.BillingFrom)], ["Monat EUR", money(o.monthlyValue), S.strong], ["Jahr EUR", money(o.yearlyValue)], ["Leistungen", String(o.items.length)], ["Kontingente", String(accounts.length)]] },
        ] }, ...notes(["Beschreibung", c.Description], ["Interne Notiz", c.InternalNote, S.strong]),
          { head: "Leistungen" }, { table: [{ title: "Pos", width: 3, right: true }, { title: "Leistung", width: 1, grow: true }, { title: "Menge", width: 12, right: true }, { title: "Preis netto", width: 11, right: true }, { title: "Alle", width: 9 }, { title: "Ab", width: 10 }], rows: o.items.map((i) => [String(i.position), i.name, `${amount(i.quantity)} ${i.unit}`, price(i.unitPrice), i.intervalMonths === 1 ? "Monat" : `${i.intervalMonths} Mon.`, day(i.validFrom)]) }] },
        { name: `Kontingente (${accounts.length})`, blocks: accounts.length ? accounts.flatMap((a): Block[] => { const e = subs(a, "Entries").sort((x, y) => Number(y.Sequence) - Number(x.Sequence)), now = e[0]?.BalanceAfter ?? "0", low = a.LowBalance !== null && Number(now) <= Number(a.LowBalance); return [{ head: str(a.Name) }, { text: `Stand ${balance(now, a.Unit)}${low ? "   knapp" : ""}`, tone: low ? S.bad : S.good }, { table: [{ title: "Tag", width: 10 }, { title: "Buchung", width: 14 }, { title: "Beleg", width: 12 }, { title: "Bemerkung", width: 1, grow: true }, { title: "Menge", width: 13, right: true }, { title: "Stand", width: 13, right: true }], rows: e.slice(0, 30).map((x) => [day(x.BookedOn), word(ENTRY, x.Type), str(x.DocumentLabel), str(x.Note), balance(x.Amount, a.Unit), balance(x.BalanceAfter, a.Unit)]) }]; }) : [{ text: "Dieser Vertrag hat kein Kontingent.", tone: S.dim }] },
        { name: "Abrechnung", blocks: [{ table: [{ title: "Von", width: 10 }, { title: "Bis", width: 10 }, { title: "Leistung", width: 1, grow: true }, { title: "Netto EUR", width: 11, right: true }, { title: "Stand", width: 14 }], rows: o.lines.map((l) => [day(l.from), day(l.to), l.name, money(l.amount), word({ open: "Abrechenbar", billed: "Berechnet", drafted: "Im Entwurf", withdrawn: "Zurückgezogen", blocked: "In Klärung" }, l.billableStatus)]), empty: "Noch nichts abgerechnet." }] },
        ...links,
      ],
      actions: [{ key: "f8", label: "Kunde", run: () => open(app, "partner", c.PartnerID) }],
    };
  });
}
register("contract", contract);

// ── Projekte ──
const HEALTH: Record<string, string> = { green: "Im Plan", yellow: "Gefährdet", red: "Kritisch" }, TASK: Record<string, string> = { open: "Offen", in_progress: "In Arbeit", blocked: "Blockiert", done: "Erledigt", cancelled: "Entfallen" }, PART: Record<string, string> = { phase: "Phase", package: "Arbeitspaket", task: "Aufgabe", milestone: "Meilenstein" };
interface PlanItem { id: string; etag: string; parentId: string | null; kind: string; name: string; status: string; progress: number; assignee: string | null; effortMinutes: number; actualMinutes: number; start: string | null; end: string | null; statusNote: string }
export async function projectList(app: App, search = "") {
  await openList<Row>(app, {
    title: "Projekte", search, filters: [{ id: "Template eq false and Status ne 'completed' and Status ne 'cancelled'", name: "Laufende" }, { id: "Template eq false", name: "Alle" }], load: (q, skip, filter) => app.api.list("Projects", { search: q, filter, orderby: "Number desc", top: 100, skip, count: true, expand: "Partner($select=Name)" }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Titel", width: 1, grow: true, get: (r) => str(r.Title) }, { title: "Kunde", width: 1, grow: true, get: (r) => str(sub(r, "Partner").Name) || "Intern" }, { title: "Status", width: 13, get: (r) => word(PROJECT, r.Status) }, { title: "Lage", width: 10, get: (r) => word(HEALTH, r.Health), tone: (r) => (r.Health === "red" ? S.bad : r.Health === "yellow" ? S.strong : S.good) }, { title: "Fertig", width: 6, right: true, get: (r) => `${str(r.Progress)} %` }, { title: "Termin", width: 10, get: (r) => day(r.DueDate) }],
    open: (r) => project(app, str(r.ID)),
  });
}
async function project(app: App, id: string) {
  await openRecord(app, async (view) => {
    const [p, plan] = await Promise.all([app.api.one("Projects", id, "Partner,Lead"), app.api.get<{ items: PlanItem[]; plannedEnd: string | null }>(`/api/v1/projects/${id}/plan`)]), depth = (i: PlanItem): number => { const up = plan.items.find((x) => x.id === i.parentId); return up ? 1 + depth(up) : 0; };
    // Reihenfolge der Gliederung: Eltern vor Kindern
    const tree = (parent: string | null): PlanItem[] => plan.items.filter((i) => i.parentId === parent).flatMap((i) => [i, ...tree(i.id)]), items = tree(null), leaves = items.filter((i) => !items.some((x) => x.parentId === i.id));
    return {
      flow: ["project", id], title: `Projekt ${str(p.Number)}`, status: { text: word(PROJECT, p.Status) },
      tabs: [{ name: "Projekt", blocks: [{ panels: [
        { title: "Projekt", minor: ["Angelegt"], facts: [["Titel", str(p.Title)], ["Kunde", str(sub(p, "Partner").Name) || "Intern"], ["Leitung", str(sub(p, "Lead").DisplayName)], ["Abrechnung", word({ ...BILLING, fixed: "Festpreis", time_material: "Nach Aufwand", internal: "Intern" }, p.BillingType)], ["Angelegt", `${day(berlinDay(p.CreatedAt))} ${str(p.CreatedByName)}`]] },
        { title: "Termine und Stand", facts: [["Beginn", day(p.StartDate)], ["Termin", p.DueDate ? `${day(p.DueDate)}${["completed", "cancelled"].includes(str(p.Status)) ? "" : until(str(p.DueDate))}` : ""], ["Geplantes Ende", day(plan.plannedEnd), p.DueDate && plan.plannedEnd && plan.plannedEnd > str(p.DueDate) ? S.bad : undefined], ["Fertig", `${str(p.Progress)} %`], ["Stunden", `${minutes(leaves.reduce((n, i) => n + i.actualMinutes, 0))} von ${minutes(leaves.reduce((n, i) => n + i.effortMinutes, 0))} geplant`], ["Lage", word(HEALTH, p.Health), p.Health === "red" ? S.bad : undefined]] },
      ] }, ...notes(["Begründung der Lage", p.HealthReason], ["Beschreibung", p.Description], ["Interne Notiz", p.InternalNote, S.strong], ["Bemerkung zum Status", p.StatusNote])] },
        { name: `Plan (${items.filter((i) => !["done", "cancelled"].includes(i.status)).length} offen)`, blocks: [{ table: [{ title: "Vorgang", width: 1, grow: true }, { title: "Art", width: 12 }, { title: "Wer", width: 13 }, { title: "Beginn", width: 6 }, { title: "Ende", width: 6 }, { title: "Std.", width: 6, right: true }, { title: "Fertig", width: 6, right: true }, { title: "Status", width: 10 }], rows: items.map((i) => [`${"  ".repeat(depth(i))}${i.name}`, word(PART, i.kind), str(i.assignee), day(i.start).slice(0, 6), day(i.end).slice(0, 6), minutes(i.effortMinutes), `${i.progress} %`, word(TASK, i.status)]), empty: "Noch kein Plan.", open: async (n) => { const i = items[n]!; await ask(app, view, i.name, [{ key: "status", label: "Stand", kind: "select", required: true, value: i.status, options: map(TASK) }, ...(["task", "package"].includes(i.kind) ? [{ key: "progress", label: "Fertig in %", kind: "number" as const, value: String(i.progress) }] : []), { key: "note", label: "Bemerkung", max: 500, value: i.statusNote }], "Stand gemeldet.", (v) => app.api.call("POST", `/api/v1/project-items/${i.id}/status`, { status: v.status, ...(v.progress && v.status !== "done" ? { progress: Number(v.progress) } : {}), ...(v.note ? { note: v.note } : {}) }, { "if-match": i.etag })); } }, { text: "" }, { text: "Enter meldet Stand und Fortschritt eines Vorgangs.", tone: S.dim }] }, ...await related(app, "project", id)],
      actions: p.PartnerID ? [{ key: "f8", label: "Kunde", run: () => open(app, "partner", p.PartnerID) }] : [],
    };
  });
}
register("project", project);

// ── Wissen ──
interface Article { id: string; number: string; title: string; summary: string; category: string; publishedAt: string; html?: string; related: { id: string; title: string }[]; tags: string[] }
/** Aufbereiteten Text aus dem gelieferten HTML lesen; das Terminal zeigt nur Zeichen */
export const readable = (html: string): string => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, "").replace(/<li[^>]*>/gi, "\n * ").replace(/<h[1-6][^>]*>/gi, "\n\n== ").replace(/<\/h[1-6]>/gi, " ==\n").replace(/<br\s*\/?>|<\/(p|div|ul|ol|pre|tr|table|blockquote)>/gi, "\n").replace(/<\/t[dh]>/gi, "  ").replace(/<img[^>]*alt="([^"]*)"[^>]*>/gi, "[Bild: $1]").replace(/<[^>]+>/g, "").replace(/&(lt|gt|quot|nbsp|#39|#x27);/g, (_, x: string) => ({ lt: "<", gt: ">", quot: '"', nbsp: " " })[x] ?? "'").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
export async function knowledge(app: App, search = "") {
  type Hit = { id: string; number: string; title: string; summary: string; category?: string; publishedAt: string };
  await openList<Hit>(app, {
    title: "Wissen", search, empty: "Nichts gefunden.", load: async (q) => { const rows = q ? (await app.api.get<{ value: Hit[] }>(`/api/v1/knowledge/search?q=${encodeURIComponent(q)}`)).value : (await app.api.get<{ recent: Hit[] }>("/api/v1/knowledge/home")).recent; return { rows, count: rows.length }; },
    columns: [{ title: "Nummer", width: 8, get: (r) => r.number }, { title: "Titel", width: 1, grow: true, get: (r) => r.title }, { title: "Worum es geht", width: 1, grow: true, get: (r) => r.summary }, { title: "Stand", width: 10, get: (r) => day(r.publishedAt) }], open: (r) => article(app, r.id),
  });
}
async function article(app: App, id: string) {
  await openRecord(app, async () => {
    const a = await app.api.get<Article>(`/api/v1/knowledge/articles/${id}`);
    return { title: `Wissen ${a.number}`, tabs: [{ name: "Artikel", blocks: [{ text: a.title, tone: S.strong }, { text: [a.category, day(a.publishedAt), a.tags.join(", ")].filter(Boolean).join(" - "), tone: S.dim }, { text: "" }, ...readable(str(a.html)).split("\n").map((t) => ({ text: t, ...(t.startsWith("== ") ? { tone: S.strong } : {}) })), ...(a.related.length ? [{ head: "Verwandt" }, { table: [{ title: "Titel", width: 1, grow: true }], rows: a.related.map((r) => [r.title]), open: (n: number) => article(app, a.related[n]!.id) }] : [])] }],
      actions: [{ key: "f2", label: "Hilfreich", run: () => step(app, null, "Danke für die Rückmeldung.", () => app.api.call("POST", `/api/v1/knowledge/articles/${id}/feedback`, { helpful: true })) }, { key: "f3", label: "Nicht hilfreich", run: () => ask(app, null, "Was fehlt?", [{ key: "comment", label: "Hinweis", kind: "long" }], "Danke für die Rückmeldung.", (v) => app.api.call("POST", `/api/v1/knowledge/articles/${id}/feedback`, { helpful: false, ...(v.comment ? { comment: v.comment } : {}) }), "Senden") }] };
  });
}
register("article", article);

// ── Änderungen ──
const CTYPE: Record<string, string> = { standard: "Standard", normal: "Normal", emergency: "Notfall" }, RISK: Record<string, string> = { "1": "Hoch", "2": "Mittel", "3": "Niedrig" };
export async function changeList(app: App) {
  const from = new Date(`${today()}T00:00:00Z`).toISOString(), to = new Date(`${today(1)}T00:00:00Z`).toISOString();
  await openList<Row>(app, {
    title: "Änderungen", filters: [{ id: "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected'", name: "Laufende" }, { id: `PlannedStart ge ${from} and PlannedStart lt ${to}`, name: "Heute geplant" }, { id: "", name: "Alle" }], load: (q, skip, filter) => app.api.list("Changes", { search: q, filter, orderby: "PlannedStart desc", top: 100, skip, count: true, expand: "Assignee" }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Titel", width: 1, grow: true, get: (r) => str(r.Title) }, { title: "Art", width: 8, minor: true, get: (r) => word(CTYPE, r.Type) }, { title: "Risiko", width: 7, get: (r) => word(RISK, r.Risk), tone: (r) => (r.Risk === 1 ? S.bad : undefined) }, { title: "Geplant", width: 12, get: (r) => stamp(r.PlannedStart) }, { title: "Status", width: 13, get: (r) => word(CHANGE, r.Status) }, { title: "Zuständig", width: 13, get: (r) => str(sub(r, "Assignee").DisplayName) }],
    open: (r) => change(app, str(r.ID)),
  });
}
async function change(app: App, id: string) {
  await openRecord(app, async () => {
    const c = await app.api.one("Changes", id, "Assignee"), go = (status: string, body: object = {}) => app.api.call("POST", `/api/v1/itsm/changes/${id}/status`, { status, ...body }, { "if-match": str(c["@odata.etag"]) }), write = app.api.may("change.write");
    return {
      flow: ["change", id], title: `Änderung ${str(c.Number)}`, status: { text: word(CHANGE, c.Status) },
      tabs: [{ name: "Änderung", blocks: [{ panels: [
        { title: "Änderung", minor: ["Angelegt"], facts: [["Titel", str(c.Title)], ["Art", word(CTYPE, c.Type)], ["Risiko", word(RISK, c.Risk), c.Risk === 1 ? S.bad : undefined], ["Zuständig", str(sub(c, "Assignee").DisplayName)], ["Angelegt", `${stamp(c.CreatedAt)} ${str(c.CreatedByName)}`]] },
        { title: "Ablauf", facts: [["Geplant von", stamp(c.PlannedStart)], ["Geplant bis", stamp(c.PlannedEnd)], ["Entschieden", [str(c.ApprovalByName), stamp(c.ApprovalAt)].filter(Boolean).join(" ")], ["Begonnen", stamp(c.ActualStart)], ["Beendet", stamp(c.ActualEnd)]] },
      ] }, { head: "Beschreibung" }, { text: str(c.Description) || "-" }, ...notes(["Bemerkung zur Genehmigung", c.ApprovalNote], ["Ergebnis", c.ReviewNote])] }, { name: "Umsetzung", blocks: [{ head: "Umsetzung" }, { text: str(c.ImplementPlan) || "-" }, { head: "Test" }, { text: str(c.TestPlan) || "-" }, { head: "Rückweg" }, { text: str(c.BackoutPlan) || "-" }] }, ...await related(app, "change", id)],
      actions: [...(write && (c.Status === "approved" || (c.Status === "draft" && c.Type === "emergency")) ? [{ key: "f2", label: "Beginnen", run: (w: RecordView) => step(app, w, "Umsetzung begonnen.", () => go("implementing")) }] : []), ...(write && c.Status === "implementing" ? [{ key: "f2", label: "Fertig", run: (w: RecordView) => step(app, w, "Umsetzung beendet, jetzt prüfen.", () => go("review")) }] : []),
        ...(write && c.Status === "draft" && c.Type !== "emergency" ? [{ key: "f2", label: c.Type === "standard" ? "Einplanen" : "Zur Genehmigung", run: (w: RecordView) => step(app, w, "Weitergegeben.", () => go(c.Type === "standard" ? "approved" : "approval")) }] : [])],
    };
  });
}
register("change", change);

// ── Tagesübersicht ──
interface Tile { label: string; value: string; tone?: typeof S.good | typeof S.bad | typeof S.strong; run?: () => Promise<unknown> }
export interface Lists { tickets: () => Promise<unknown>; orders: () => Promise<unknown>; repairs: () => Promise<unknown>; items: () => Promise<unknown>; dispatch: () => Promise<unknown>; follow: () => Promise<unknown>; stock: () => Promise<unknown>; purchase: () => Promise<unknown> }
/** Zahlen des Tages; jede führt zu ihrer Liste. Der Server zählt, hier wird nichts geschätzt. */
class DayView implements View {
  title = "Tagesübersicht"; tiles: Tile[] = []; visits: Row[] = []; at = 0; lists: Lists; done?: (r: unknown) => void;
  constructor(lists: Lists) { this.lists = lists; }
  async load(app: App) {
    const may = (p: string) => app.api.may(p), n = (set: string, filter: string) => app.api.list(set, { filter, top: 1, count: true, select: "ID" }).then((r) => r.count), l = this.lists, d = today(), live = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected' and Status ne 'resolved'", workshop = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'handed_over'";
    const r = await app.run(async () => {
      const wanted: (Promise<Tile> | false)[] = [
        may("ticket.read") && n("Tickets", live).then((x) => ({ label: "Offene Tickets", value: String(x), run: l.tickets })),
        may("ticket.read") && n("Tickets", `${live} and DueAt lt ${new Date().toISOString()}`).then((x) => ({ label: "Tickets über der Frist", value: String(x), ...(x ? { tone: S.bad } : {}), run: l.tickets })),
        may("ticket.internal") && n("Tickets", `${live} and AssigneeID eq null`).then((x) => ({ label: "Tickets ohne Zuständigen", value: String(x), ...(x ? { tone: S.strong } : {}), run: l.tickets })),
        may("ticket.internal") && app.api.get<{ openFollowUps: number; overdueFollowUps: number; calls: number }>("/api/v1/desk/summary").then((x) => ({ label: "Offene Rückrufe (überfällig)", value: `${x.openFollowUps} (${x.overdueFollowUps})`, ...(x.overdueFollowUps ? { tone: S.bad } : {}), run: l.follow })),
        may("order.read") && n("ServiceOrders", "Status eq 'new'").then((x) => ({ label: "Aufträge ohne Termin", value: String(x), ...(x ? { tone: S.strong } : {}), run: l.dispatch })),
        may("order.read") && n("ServiceOrders", "Status eq 'completed'").then((x) => ({ label: "Erledigte, nicht abgeschlossen", value: String(x), run: l.orders })),
        may("repair.read") && n("Repairs", workshop).then((x) => ({ label: "Geräte in der Werkstatt", value: String(x), run: l.repairs })), may("repair.read") && n("Repairs", "Status eq 'ready'").then((x) => ({ label: "Abholbereit", value: String(x), ...(x ? { tone: S.good } : {}), run: l.repairs })),
        may("stock.read") && n("StockProducts", "Shortage eq true and Active eq true").then((x) => ({ label: "Artikel mit knappem Bestand", value: String(x), ...(x ? { tone: S.bad } : {}), run: l.stock })), may("purchase.read") && n("PurchaseOrders", "Overdue eq true").then((x) => ({ label: "Überfällige Bestellungen", value: String(x), ...(x ? { tone: S.bad } : {}), run: l.purchase })),
        may("invoice.internal") && n("Invoices", "Status eq 'draft'").then((x) => ({ label: "Rechnungsentwürfe", value: String(x) })), may("invoice.internal") && n("Invoices", "State eq 'overdue'").then((x) => ({ label: "Überfällige Rechnungen", value: String(x), ...(x ? { tone: S.bad } : {}), run: l.items })),
      ];
      const tiles = await Promise.all(wanted.filter((x) => x !== false)), visits = may("order.internal") ? (await app.api.get<{ appointments: Row[] }>(`/api/v1/dispatch?from=${d}&days=1`)).appointments.filter((v) => v.status !== "cancelled" && berlinDay(v.startsAt) === d) : [];
      return { tiles, visits };
    });
    if (r) { this.tiles = r.tiles; this.visits = r.visits; app.draw(); }
  }
  keys() { return [{ key: "enter", label: "Liste öffnen" }, { key: "f5", label: "Neu laden" }, { key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const h = s.height - 3; s.box(0, 1, s.width, h, S.frame, `Heute, ${day(today())}`);
    this.tiles.forEach((t, i) => { const y = 3 + i, focus = i === this.at; if (y > h - 1) return; if (focus) s.fill(2, y, 46, 1, S.select); s.put(3, y, fit(t.label, 33), focus ? S.select : S.text); s.put(36, y, fit(t.value, 10, "right"), focus ? S.select : t.tone ?? S.text); });
    const x = 51, w = s.width - x - 2; s.put(x, 3, fit("Termine heute", w), S.head);
    if (!this.visits.length) s.put(x, 4, "Keine.", S.dim);
    this.visits.slice(0, h - 5).forEach((v, i) => { s.put(x, 4 + i, fit(`${time(v.startsAt)} ${str(v.number)} ${str(v.partner)}`, w), S.text); });
  }
  async key(k: Key, app: App) {
    if (k.name === "esc") return app.close(this);
    if (k.name === "down") this.at = Math.min(this.tiles.length - 1, this.at + 1);
    if (k.name === "up") this.at = Math.max(0, this.at - 1);
    if (k.name === "f5") return this.load(app);
    if (k.name === "enter") { const t = this.tiles[this.at]; if (t?.run) { await t.run(); await this.load(app); } else app.say("Dazu gibt es keine eigene Liste."); }
    if (k.name === "f12") return printOut(app, [{ name: "Tagesübersicht", paper: () => ({ title: "Tagesübersicht", refs: [["Tag", day(today())]], blocks: [{ table: [{ title: "Kennzahl", width: 1, grow: true }, { title: "Stand", width: 14, right: true }], rows: this.tiles.map((t) => ({ cells: [t.label, t.value] })) }, { head: "Termine" }, { table: [{ title: "Zeit", width: 11 }, { title: "Auftrag", width: 8 }, { title: "Titel", width: 1, grow: true }, { title: "Kunde", width: 1, grow: true }], rows: this.visits.map((v) => ({ cells: [`${time(v.startsAt)}-${time(v.endsAt)}`, str(v.number), str(v.title), str(v.partner)] })) }] }) }]);
  }
}
export async function dayView(app: App, lists: Lists) { const v = new DayView(lists), closed = app.open(v); await v.load(app); await closed; }

// ── Kassenbericht ──
interface Report { hours: { hour: number; gross: string; sales: number }[]; revenue: string; net: string; sales: number; average: string; cash: string; card: string; returns: string; days: { day: string; gross: string; sales: number }[]; groups: { name: string; gross: string }[]; operators: { name: string; gross: string; sales: number }[]; sellers: { name: string; gross: string; sales: number }[]; vouchers: { count: number; balance: string }; products: { number: string; name: string; quantity: string; unit: string; gross: string }[] }
export async function cashReport(app: App) {
  const list = await app.run(() => app.api.get<{ value: { id: string; code: string; name: string; mode: string }[] }>("/api/v1/cash/registers"));
  if (!list) return;
  if (!list.value.length) return app.say("Es ist keine Kasse eingerichtet.", "bad");
  const v = await app.form("Kassenbericht", [{ key: "id", label: "Kasse", kind: "select", required: true, options: list.value.map((r) => ({ id: r.id, name: `${r.code}  ${r.name}` })) }, { key: "from", label: "Von", kind: "date", required: true, value: monday(today()) }, { key: "to", label: "Bis", kind: "date", required: true, value: today() }], async (x) => x, "Anzeigen");
  if (!v) return;
  const register_ = list.value.find((r) => r.id === v.id)!;
  await openRecord(app, async () => {
    const r = await app.api.get<Report>(`/api/v1/cash/registers/${register_.id}/report?from=${str(v.from)}&to=${str(v.to)}`);
    return { title: `Kassenbericht ${register_.code}`, status: { text: `${day(v.from)} bis ${day(v.to)}${register_.mode === "training" ? ", Übung" : ""}` }, actions: [], tabs: [{ name: "Umsatz", blocks: [{ panels: [
      { title: "Umsatz", facts: [["Brutto EUR", money(r.revenue), S.strong], ["Netto EUR", money(r.net)], ["Verkäufe", String(r.sales)], ["Je Verkauf EUR", money(r.average)]] },
      { title: "Zahlungen", facts: [["Bar EUR", money(r.cash)], ["Karte EUR", money(r.card)], ["Rückgaben EUR", money(r.returns)]] }, { title: "Gutscheine", facts: [["Im Umlauf", String(r.vouchers.count)], ["Guthaben EUR", money(r.vouchers.balance)]] },
    ] }, { head: "Tage", tab: "Tage" }, { table: [{ title: "Tag", width: 12 }, { title: "Verkäufe", width: 9, right: true }, { title: "Umsatz EUR", width: 13, right: true }], rows: r.days.map((d) => [day(d.day), String(d.sales), money(d.gross)]), empty: "Kein Umsatz." }, { head: "Uhrzeit", tab: "Uhrzeit" }, { table: [{ title: "Stunde", width: 14 }, { title: "Verkäufe", width: 9, right: true }, { title: "Umsatz EUR", width: 13, right: true }, { title: "Anteil %", width: 9, right: true }], rows: r.hours.map((h) => [`${String(h.hour).padStart(2, "0")} - ${String(h.hour + 1).padStart(2, "0")} Uhr`, String(h.sales), money(h.gross), compare(r.revenue, "0") > 0 ? amount(divide(multiply([h.gross, "100"]), r.revenue, 1)) : ""]), empty: "Kein Umsatz." }, { head: "Bediener" }, { table: [{ title: "Name", width: 1, grow: true }, { title: "Verkäufe", width: 9, right: true }, { title: "Umsatz EUR", width: 13, right: true }], rows: r.operators.map((d) => [d.name, String(d.sales), money(d.gross)]) }, ...(r.sellers.length ? [{ head: "Verkäufer (Kaufzettel)" }, { table: [{ title: "Name", width: 1, grow: true }, { title: "Zettel", width: 9, right: true }, { title: "Umsatz EUR", width: 13, right: true }], rows: r.sellers.map((d) => [d.name, String(d.sales), money(d.gross)]) }] : [])] }, { name: "Artikel", blocks: [{ head: "Warengruppen" }, { table: [{ title: "Gruppe", width: 1, grow: true }, { title: "Umsatz EUR", width: 13, right: true }], rows: r.groups.map((g) => [g.name || "Ohne Gruppe", money(g.gross)]) }, { head: "Meistverkauft" }, { table: [{ title: "Artikel", width: 9 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 12, right: true }, { title: "Umsatz EUR", width: 13, right: true }], rows: r.products.map((p) => [str(p.number), p.name, `${amount(p.quantity)} ${p.unit}`, money(p.gross)]) }] }] };
  });
}
