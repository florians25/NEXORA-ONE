import { quiet, type App, type Filled } from "../app.ts";
import { ServerError, type Row } from "../api.ts";
import { expiry, CI, day, LEVEL, minutes, PRIORITY, priorityTone, SOURCE, span, stamp, str, sub, subs, TICKET, TICKET_TYPE, TIME_STATE, WAIT, word, ORDER } from "../format.ts";
import { each, openList, together } from "../list.ts";
import type { Paper } from "../forms.ts";
import { openRecord, type Block, type Fact, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { partnerAddress } from "./common.ts";
import { flowTable, type Flow } from "./flow.ts";
import { newServiceOrder } from "./orders.ts";
import { newClaim } from "./supply.ts";
import { newFollowUp, startTimer } from "./time.ts";
import { agents, contacts, deviceFields, map, options, partnerField, sites } from "./lookups.ts";
import { createMaterial, materialActions, materialBlocks, materialMore, newMaterial, partsOf } from "./materials.ts";
import { open, register } from "./open.ts";

const OUTCOME = { fixed: "Behoben", workaround: "Umgehung", advice: "Beratung", no_fault: "Kein Fehler", third_party: "Durch Dritte", no_response: "Keine Rückmeldung" };
const LIVE = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected'";
const overdue = (r: Row) => Boolean(r.DueAt) && Date.parse(str(r.DueAt)) < Date.now() && !["resolved", "closed", "cancelled", "rejected"].includes(str(r.Status));

export async function ticketList(app: App, search = "") {
  const me = (await app.api.list("Agents", { filter: `DisplayName eq '${(app.api.session?.displayName ?? "").replaceAll("'", "''")}'`, top: 1 }).catch(() => null))?.rows[0]?.ID, internal = app.api.may("ticket.internal");
  await openList<Row>(app, {
    title: "Tickets", search,
    filters: [{ id: LIVE, name: "Offene" }, ...(me ? [{ id: `${LIVE} and AssigneeID eq ${me}`, name: "Meine offenen" }] : []), ...(internal ? [{ id: `${LIVE} and AssigneeID eq null`, name: "Nicht zugewiesen" }] : []), { id: `Status eq 'waiting'`, name: "Wartend" }, { id: "Status eq 'resolved' or Status eq 'closed'", name: "Gelöst und abgeschlossen" }, { id: "", name: "Alle" }],
    load: (q, skip, filter) => app.api.list("Tickets", { search: q, filter, orderby: "Priority,CreatedAt desc", top: 100, skip, count: true, expand: `Partner($select=Name)${internal ? ",Assignee($select=DisplayName)" : ""}` }),
    columns: [
      { title: "Nummer", width: 8, get: (r) => str(r.Number) },
      { title: "Prio", width: 8, get: (r) => word(PRIORITY, r.Priority), tone: (r) => priorityTone(r.Priority) },
      { title: "Titel", width: 5, grow: true, get: (r) => str(r.Title) },
      { title: "Kunde", width: 3, grow: true, get: (r) => str(sub(r, "Partner").Name) },
      { title: "Status", width: 14, get: (r) => str(r.StateName) || word(TICKET, r.Status), tone: (r) => (r.Status === "new" ? S.strong : r.Status === "resolved" ? S.good : undefined) },
      { title: "Fällig", width: 12, get: (r) => stamp(r.DueAt), tone: (r) => (overdue(r) ? S.bad : undefined) },
      ...(internal ? [{ title: "Zuständig", width: 14, get: (r: Row) => str(sub(r, "Assignee").DisplayName) }] : []),
    ],
    open: (r) => ticket(app, str(r.ID)),
    ...(app.api.may("ticket.write") ? { batch: [
      { label: "Zuweisen", run: async (rows, view) => { const list = await app.run(() => agents(app)("")), id = list && (await app.choose("Zuständig", [{ label: "– niemand –", value: "" }, ...list.map((a) => ({ label: a.name, value: a.id }))])); if (id === undefined) return; await each(app, rows, (r) => str(r.Number), (r) => app.api.change("Tickets", r, { AssigneeID: id || null }), "zugewiesen"); await view.load(app, true); } },
      { label: "Status ändern", run: async (rows, view) => { if (await together(app, rows, { path: (r) => `/api/v1/tickets/${str(r.ID)}`, name: (r) => str(r.Number), word: (s) => word(TICKET, s), ask: ["resolved", "waiting", "cancelled", "rejected"] })) await view.load(app, true); } },
    ] } : {}),
    actions: [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newTicket(app); await view.load(app, true); } }],
  });
}

export async function newTicket(app: App, partner?: { id: string; name: string }, from?: Row) {
  if (from?.Type === "material") return newMaterial(app, partner, from);
  const categories = await app.run(() => options(app, "TicketCategories"));
  if (!categories) return;
  const who = deviceFields(app, partnerField(app, partner), {}, (d): Filled => (d.SiteID ? { siteId: { id: str(d.SiteID), name: str(sub(d, "Site").Name) } } : {}));
  const made = await app.form("Ticket erfassen", [
    who.partner, ...who.device,
    { key: "contactId", label: "Ansprechpartner", kind: "lookup", find: contacts(app), help: "Enter ohne Eingabe überspringt, F4 zeigt alle Ansprechpartner des Kunden.", ...(from?.ContactID ? { value: from.ContactID, shown: `${str(sub(from, "Contact").FirstName)} ${str(sub(from, "Contact").LastName)}`.trim() } : {}) },
    { key: "siteId", label: "Standort", kind: "lookup", find: sites(app), ...(from?.SiteID ? { value: from.SiteID, shown: str(sub(from, "Site").Name) } : {}) },
    { key: "type", label: "Art", kind: "select", required: true, options: map(TICKET_TYPE), value: from?.Type ?? "incident" },
    { key: "title", label: "Titel", required: true, max: 200, value: from?.Title },
    { key: "description", label: "Beschreibung", kind: "long", required: true, value: from?.Description },
    { key: "impact", label: "Auswirkung", kind: "select", required: true, value: str(from?.Impact) || "3", options: [{ id: "1", name: "Hoch – viele betroffen" }, { id: "2", name: "Mittel – mehrere" }, { id: "3", name: "Niedrig – eine Person" }] },
    { key: "urgency", label: "Dringlichkeit", kind: "select", required: true, value: str(from?.Urgency) || "2", options: [{ id: "1", name: "Hoch – nichts geht" }, { id: "2", name: "Mittel – eingeschränkt" }, { id: "3", name: "Niedrig – kann warten" }] },
    { key: "categoryId", label: "Kategorie", kind: "select", options: categories, value: from?.CategoryID },
  ], async (v): Promise<Row> => {
    const body = { PartnerID: v.partnerId, ContactID: v.contactId, SiteID: v.siteId, Type: v.type, Title: v.title, Description: v.description, Impact: Number(v.impact), Urgency: Number(v.urgency), CategoryID: v.categoryId || null, ...(v.ciId ? { Items: [{ CiID: v.ciId }] } : {}) };
    return v.type === "material" ? body : app.api.create("Tickets", body);
  }, "Anlegen");
  if (made && !made.ID) return createMaterial(app, made);
  if (made) { app.say(`Ticket ${str(made.Number)} angelegt.`, "good"); await ticket(app, str(made.ID)); }
}

/** Was nur intern zum Ticket gehört; ohne Leserecht bleibt der Teil leer, statt das Ticket zu verschließen */
interface Ref { id: string; number: string; title: string; status: string }
interface Inside { tags: string[]; reopenCount: number; handoffCount: number; estimatedMinutes: number | null; bookedMinutes: number; waitingSince: string | null; schedule: string | null; parent: Ref | null; duplicateOf: Ref | null; children: Ref[]; duplicates: Ref[]; related: Ref[]; steps: { title: string; assigneeName: string | null; dueOn: string | null; doneAt: string | null; doneByName: string; overdue: boolean }[]; problems: (Ref & { workaround: string })[]; changes: (Ref & { plannedStart: string | null })[]; major: Ref | null; alerts: { title: string; status: string; severity: string; occurrences: number; lastAt: string; source: string }[]; ratings: { score: number; comment: string; byName: string; createdAt: string }[] }
interface Booked { id: string; day: string; userName: string; activity: string; description: string; workSeconds: number; travelSeconds: number; billable: boolean; billableMinutes: number | null; status: string }
interface Step { at: string; actor: string; status?: { old: string; new: string }; waitReason?: string; priority?: { old: number; new: number }; ownState?: string; assignee?: { new: string | null } }
const soft = <T>(p: Promise<T>): Promise<T | null> => p.catch((e: unknown) => { if (e instanceof ServerError && [403, 404].includes(e.status)) return null; throw e; });
/** Frist in Worten: was bleibt oder um wie viel sie verfehlt ist */
function clock(c: Row): Fact {
  const end = Date.parse(str(c.DueAt)), now = c.StoppedAt ? Date.parse(str(c.StoppedAt)) : c.PausedAt ? Date.parse(str(c.PausedAt)) : Date.now(), late = now > end;
  return [c.Target === "response" ? "Reaktion" : "Lösung", c.StoppedAt ? late ? `verfehlt um ${span(now - end)}` : "eingehalten" : c.PausedAt ? `angehalten, noch ${span(end - now)}` : late ? `seit ${span(now - end)} überfällig` : `noch ${span(end - now)}`, late ? S.bad : undefined];
}

async function ticket(app: App, id: string) {
  const internal = app.api.may("ticket.internal"), write = app.api.may("ticket.write");
  await openRecord(app, async () => {
    // Die Vorschau neben der Liste braucht nur das Nötige
    const brief = Boolean(quiet.getStore()), may = internal && !brief;
    const expand = ["Partner", "Contact", "Site", "Category", "Messages($orderby=CreatedAt desc)", "ServiceOrders", "Items($expand=Ci)", internal ? "Materials($orderby=Position;$expand=Product($select=Number),Order($select=Number))" : "Materials", ...(internal ? ["Assignee", "Queue", "SlaClocks"] : [])].join(",");
    const [t, parts, x, log, times, flow] = await Promise.all([app.api.one("Tickets", id, expand), partsOf(app, id), may ? soft(app.api.get<Inside>(`/api/v1/itsm/tickets/${id}`)) : null, brief ? null : soft(app.api.get<{ value: Step[] }>(`/api/v1/tickets/${id}/timeline`)), may && app.api.may("order.internal") ? soft(app.api.get<{ value: Booked[] }>(`/api/v1/time-entries?ticketId=${id}`)) : null, brief ? null : soft(app.api.get<Flow>(`/api/v1/document-flow/ticket/${id}`))]);
    const messages = subs(t, "Messages"), contact = sub(t, "Contact"), site = sub(t, "Site"), partner = sub(t, "Partner"), person = `${str(contact.FirstName)} ${str(contact.LastName)}`.trim(), devices = subs(t, "Items").map((i) => sub(i, "Ci")), clocks = subs(t, "SlaClocks"), open_ = x?.steps.filter((k) => !k.doneAt).length ?? 0;
    const talk: Block[] = messages.flatMap((m): Block[] => [{ text: `${m.FromCustomer ? "◄" : m.Visibility === "internal" ? "■" : "►"} ${stamp(m.CreatedAt)}  ${str(m.AuthorName)}${m.Visibility === "internal" ? "  (interne Notiz)" : ""}`, tone: m.FromCustomer ? S.good : m.Visibility === "internal" ? S.strong : S.label }, { text: str(m.Body) }, { text: "" }]);
    const refs = (name: string, list: Ref[]) => list.map((r) => ({ name, r })), linked = x ? [...refs("Übergeordnet", x.parent ? [x.parent] : []), ...refs("Untergeordnet", x.children), ...refs("Duplikat von", x.duplicateOf ? [x.duplicateOf] : []), ...refs("Duplikat", x.duplicates), ...refs("Verwandt", x.related)] : [], itil = x ? [...refs("Problem", x.problems), ...refs("Änderung", x.changes), ...refs("Großstörung", x.major ? [x.major] : [])] : [];
    const state = str(t.StateName) || word(TICKET, t.Status), worked = (times?.value ?? []).filter((e) => e.status !== "rejected");
    return {
      flow: ["ticket", id], title: `Ticket ${str(t.Number)}`, status: { text: state, ...(t.Status === "resolved" || t.Status === "closed" ? { tone: S.good } : {}) },
      tabs: [
        ...(t.Type === "material" ? [{ name: "Material", blocks: [{ facts: [["Kunde", str(partner.Name)], ["Gerät", devices.map((c) => str(c.Name)).join(", ")], ["Gemeldet", `${stamp(t.CreatedAt)} ${str(t.CreatedByName)}`], ["Priorität", word(PRIORITY, t.Priority), priorityTone(t.Priority)]] }, { text: "" }, ...materialBlocks(app, t, parts)] as Block[] }] : []),
        { name: "Übersicht", blocks: [
          { text: str(t.Title), tone: S.strong }, { text: "" },
          { panels: [
            { title: "Kunde", minor: ["Standort"], facts: [["Kunden-Nr.", str(partner.Number)], ["Name", str(partner.Name)], ["Kontaktperson", person], ["Telefon", str(contact.Phone) || str(contact.Mobile) || str(partner.Phone)], ["E-Mail", str(contact.Email) || str(partner.Email)], ["Standort", str(site.Name)], ["Anschrift", [str(site.Street), [str(site.PostalCode), str(site.City)].filter(Boolean).join(" ")].filter(Boolean).join(", ")]] },
            ...(devices[0] ? [{ title: "Gerät", facts: [["Geräte-Nr.", str(devices[0].Number)], ["Bezeichnung", str(devices[0].Name)], ["Hersteller", str(devices[0].Manufacturer)], ["Modell", str(devices[0].Model)], ["Serien-Nr.", str(devices[0].SerialNumber)], ["Garantie bis", devices[0].WarrantyUntil ? expiry(str(devices[0].WarrantyUntil)) : ""], devices.length > 1 ? ["Weitere", devices.slice(1).map((c) => str(c.Name)).join(", ")] : null] as Fact[] }] : []),
            { title: "Vorgang", minor: ["Auswirkung", "Dringlichkeit"], facts: [["Art", word(TICKET_TYPE, t.Type)], ["Kategorie", str(sub(t, "Category").Name)], ["Priorität", word(PRIORITY, t.Priority), priorityTone(t.Priority)], ["Auswirkung", word(LEVEL, t.Impact)], ["Dringlichkeit", word(LEVEL, t.Urgency)], t.WaitReason ? ["Wartegrund", word(WAIT, t.WaitReason), S.strong] : ["Ergebnis", t.Outcome ? word(OUTCOME, t.Outcome) : ""]] },
            { title: "Termine", minor: ["Erfasst von", "Eingang"], facts: [["Gemeldet", stamp(t.CreatedAt)], ["Erfasst von", str(t.CreatedByName)], ...(internal ? [["Eingang", word(SOURCE, t.Source)], ["Fällig", stamp(t.DueAt), overdue(t) ? S.bad : undefined], ...clocks.map(clock)] as Fact[] : []), ["Gelöst", stamp(t.ResolvedAt)]] },
            internal ? { title: "Bearbeitung", minor: ["Weitergaben", "Wiedereröffnet", "Stichworte"], facts: [["Team", str(sub(t, "Queue").Name)], ["Bearbeiter", str(sub(t, "Assignee").DisplayName)], ["Aufwand", x ? `${minutes(x.bookedMinutes)} Std${x.estimatedMinutes ? ` von ${minutes(x.estimatedMinutes)} geplant` : ""}` : "", x?.estimatedMinutes && x.bookedMinutes > x.estimatedMinutes ? S.bad : undefined], ["Aufgaben", x?.steps.length ? `${x.steps.length - open_} von ${x.steps.length} erledigt` : ""], ["Weitergaben", x ? String(x.handoffCount) : ""], ["Wiedereröffnet", x ? String(x.reopenCount) : ""], ["Stichworte", x?.tags.join(", ") ?? ""]] } : { title: "Bearbeitung", facts: [["Status", state]] },
          ] },
          { head: "Beschreibung" }, { text: str(t.Description) || "Keine Beschreibung." }, ...(t.Resolution ? [{ head: "Lösung" }, { text: str(t.Resolution), tone: S.good }] : []),
          ...(x?.problems.filter((k) => k.workaround).map((k) => ({ text: `Bekannter Fehler ${k.number}: ${k.workaround}`, tone: S.strong })) ?? []),
        ] },
        { name: `Nachrichten (${messages.length})`, blocks: talk.length ? talk : [{ text: "Kein Schriftverkehr.", tone: S.dim }] },
        { name: "Vorgänge", blocks: [
          { head: "Geräte" }, { table: [{ title: "Nummer", width: 9 }, { title: "Gerät", width: 3, grow: true }, { title: "Hersteller, Modell", width: 2, grow: true }, { title: "Seriennummer", width: 18 }, { title: "Status", width: 13 }], rows: devices.map((c) => [str(c.Number), str(c.Name), [str(c.Manufacturer), str(c.Model)].filter(Boolean).join(" "), str(c.SerialNumber), word(CI, c.Status)]), empty: "Kein Gerät verknüpft.", open: (i) => open(app, "asset", devices[i]?.ID) },
          { head: "Reparaturen, Aufträge und Belege" }, flow ? flowTable(flow, app) : { table: [{ title: "Nummer", width: 9 }, { title: "Titel", width: 3, grow: true }, { title: "Status", width: 14 }], rows: subs(t, "ServiceOrders").map((o) => [str(o.Number), str(o.Title), word(ORDER, o.Status)]), empty: "Kein Auftrag.", open: (i) => open(app, "order", subs(t, "ServiceOrders")[i]?.ID) },
          ...(linked.length ? [{ head: "Verknüpfte Tickets" }, { table: [{ title: "Beziehung", width: 14 }, { title: "Nummer", width: 9 }, { title: "Titel", width: 1, grow: true }, { title: "Status", width: 14 }], rows: linked.map(({ name, r }) => [name, r.number, r.title, word(TICKET, r.status)]), open: (i: number) => open(app, "ticket", linked[i]?.r.id) }] : []),
          ...(itil.length ? [{ head: "Probleme und Änderungen" }, { table: [{ title: "Art", width: 14 }, { title: "Nummer", width: 9 }, { title: "Titel", width: 1, grow: true }], rows: itil.map(({ name, r }) => [name, r.number, r.title]) }] : []),
          ...(x?.alerts.length ? [{ head: "Meldungen der Überwachung" }, { table: [{ title: "Zuletzt", width: 12 }, { title: "Quelle", width: 16 }, { title: "Meldung", width: 1, grow: true }, { title: "Anzahl", width: 6, right: true }], rows: x.alerts.map((a) => [stamp(a.lastAt), a.source, a.title, str(a.occurrences)]) }] : []),
        ] },
        ...(t.Type !== "material" && (parts.length || subs(t, "Materials").length) ? [{ name: "Material", blocks: materialBlocks(app, t, parts) }] : []),
        ...(x ? [{ name: `Aufgaben & Zeit${open_ ? ` (${open_})` : ""}`, blocks: [
          { head: "Aufgaben" }, { table: [{ title: "", width: 3 }, { title: "Aufgabe", width: 1, grow: true }, { title: "Zuständig", width: 18 }, { title: "Fällig", width: 10 }, { title: "Erledigt", width: 28 }], rows: x.steps.map((k) => [k.doneAt ? "[x]" : "[ ]", k.title, k.assigneeName ?? "", `${day(k.dueOn)}`, k.doneAt ? `${stamp(k.doneAt)} ${k.doneByName}` : k.overdue ? "überfällig" : ""]), empty: "Keine Aufgaben." },
          { head: "Gebuchte Zeit" }, { table: [{ title: "Tag", width: 10 }, { title: "Wer", width: 16 }, { title: "Tätigkeit", width: 1, grow: true }, { title: "Arbeit", width: 6, right: true }, { title: "Fahrt", width: 6, right: true }, { title: "Berechnet", width: 9, right: true }, { title: "Status", width: 12 }], rows: (times?.value ?? []).map((e) => [day(e.day), e.userName, [e.activity, e.description].filter(Boolean).join(": "), minutes(e.workSeconds / 60), e.travelSeconds ? minutes(e.travelSeconds / 60) : "", !e.billable ? "nein" : e.billableMinutes === null ? "" : minutes(e.billableMinutes), word(TIME_STATE, e.status)]), empty: "Keine Zeit gebucht (F7)." },
          ...(worked.length ? [{ text: `Summe Arbeit ${minutes(worked.reduce((n, e) => n + e.workSeconds, 0) / 60)}   Fahrt ${minutes(worked.reduce((n, e) => n + e.travelSeconds, 0) / 60)}   geplant ${x.estimatedMinutes ? minutes(x.estimatedMinutes) : "-"}`, tone: S.strong }] : []),
        ] as Block[] }] : []),
        { name: "Protokoll", blocks: [
          { table: [{ title: "Zeit", width: 12 }, { title: "Änderung", width: 1, grow: true }, { title: "Von", width: 20 }], rows: [...(log?.value ?? []).map((e) => [stamp(e.at), [e.status ? `Status: ${word(TICKET, e.status.old)} → ${word(TICKET, e.status.new)}${e.waitReason ? ` ${word(WAIT, e.waitReason)}` : ""}` : "", e.ownState ? `Stand: ${e.ownState}` : "", e.priority ? `Priorität: ${word(PRIORITY, e.priority.old)} → ${word(PRIORITY, e.priority.new)}` : "", e.assignee ? `Zuständig: ${e.assignee.new ?? "niemand"}` : ""].filter(Boolean).join(", "), e.actor]), [stamp(t.CreatedAt), "Ticket erfasst", str(t.CreatedByName)]] },
          ...(x?.ratings.length ? [{ head: "Bewertung des Kunden" }, ...x.ratings.map((r) => ({ text: `${stamp(r.createdAt)}  ${"★".repeat(r.score)}${"☆".repeat(Math.max(0, 5 - r.score))}  ${r.byName}${r.comment ? `: ${r.comment}` : ""}` }))] : []),
        ] },
      ],
      actions: [
        ...(app.api.may("ticket.create") ? [{ key: "f2", label: "Antwort", run: (v: RecordView) => reply(app, id, v, "public") }] : []),
        ...(write ? [{ key: "f3", label: "Notiz", run: (v: RecordView) => reply(app, id, v, "internal") }, { key: "f4", label: "Status", run: (v: RecordView) => status(app, t, v) }, { key: "f6", label: "Zuweisen", run: (v: RecordView) => assign(app, t, v) }] : []),
        ...(app.api.may("time.track") ? [{ key: "f7", label: "Zeit", run: (v: RecordView) => bookTime(app, { taskId: id }, v) }] : []),
        { key: "f8", label: "Kunde", run: () => open(app, "partner", t.PartnerID) }, ...materialActions(app, t, parts),
      ],
      more: [
        ...materialMore(app, t, parts),
        ...(app.api.may("time.track") ? [{ label: "Zeiterfassung starten oder beenden", run: () => startTimer(app, { taskId: id }) }] : []),
        ...(app.api.may("order.write") ? [{ label: "Serviceauftrag anlegen", run: async (v: RecordView) => { await newServiceOrder(app, { ...t, TicketID: id }, { id: str(t.PartnerID), name: str(partner.Name) }); await v.refresh(app); } }] : []),
        ...(app.api.may("stock.write") || app.api.may("purchase.write") ? [{ label: "Reklamation anlegen", hint: "auch nach Abschluss", run: () => newClaim(app, { side: "customer", ticketId: id, partner: { id: str(t.PartnerID), name: str(partner.Name) } }) }] : []),
        ...(app.api.may("ticket.create") ? [{ label: "Rückruf oder Wiedervorlage", run: () => newFollowUp(app, { taskId: id, partner: { id: str(t.PartnerID), name: str(partner.Name) }, person: `${str(contact.FirstName)} ${str(contact.LastName)}`.trim(), phone: str(contact.Phone) || str(contact.Mobile) || str(partner.Phone) }) }, { label: "Ticket kopieren", run: () => newTicket(app, { id: str(t.PartnerID), name: str(partner.Name) }, t) }] : []),
      ],
      forms: [{ name: "Ticketblatt", paper: async (): Promise<Paper> => ({
        title: "Ticket", number: str(t.Number), address: await partnerAddress(app, str(t.PartnerID), str(t.SiteID) || null), refs: [["Ticket-Nr.", str(t.Number)], ["Gemeldet", stamp(t.CreatedAt)], ["Status", str(t.StateName) || word(TICKET, t.Status)], ["Priorität", word(PRIORITY, t.Priority)], ["Fällig", stamp(t.DueAt)], ["Bearbeiter", str(sub(t, "Assignee").DisplayName)]],
        blocks: [{ text: str(t.Title) }, { blank: 1 }, { facts: [["Ansprechpartner", `${str(contact.FirstName)} ${str(contact.LastName)}`.trim()], ["Telefon", str(contact.Phone) || str(contact.Mobile) || str(partner.Phone)], ["Art", word(TICKET_TYPE, t.Type)], ["Kategorie", str(sub(t, "Category").Name)]] }, { head: "Beschreibung" }, { text: str(t.Description) || "-" }, ...subs(t, "Items").map((i) => sub(i, "Ci")).map((c) => ({ text: `Gerät ${str(c.Number)}  ${str(c.Name)}  ${str(c.SerialNumber) && `SN ${str(c.SerialNumber)}`}` })),
          ...(t.Resolution ? [{ head: "Lösung" }, { text: str(t.Resolution) }] : []),
          // Das Blatt kann der Kunde in die Hand bekommen: interne Notizen bleiben draußen
          ...(messages.some((m) => m.Visibility !== "internal") ? [{ head: "Verlauf" }, ...messages.filter((m) => m.Visibility !== "internal").reverse().map((m) => ({ text: `${stamp(m.CreatedAt)}  ${str(m.AuthorName)}:\n${str(m.Body)}` }))] : []), { signatures: ["Datum, Techniker", "Datum, Kunde"] }] }) }],
    };
  });
}
register("ticket", ticket);

async function reply(app: App, id: string, view: RecordView, visibility: string) {
  const inner = visibility === "internal", timed = app.api.may("ticket.write", "time.track");
  const now = await app.run(async () => ({ next: await app.api.get<Next>(`/api/v1/tickets/${id}/transitions`), types: timed ? await options(app, "ActivityTypes") : [] }));
  if (!now) return;
  const done = await app.form(inner ? "Interne Notiz" : "Antwort an den Kunden", [
    { key: "body", label: "Text", kind: "long", required: true, help: "F2 beginnt eine neue Zeile, F10 sendet." },
    ...(inner || !app.api.may("ticket.write") ? [] : [{ key: "status", label: "Danach", kind: "select" as const, options: [{ id: "in_progress", name: "In Bearbeitung" }, { id: "waiting", name: "Wartet auf den Kunden" }, { id: "resolved", name: "Gelöst" }] }]),
    ...(timed && now.types.length ? [{ key: "minutes", label: "Arbeitszeit in Minuten", kind: "number" as const, help: "Leer: keine Zeit buchen. Die Zeit endet jetzt." }, { key: "activityTypeId", label: "Tätigkeit", kind: "select" as const, options: now.types, value: now.types[0]!.id }] : []),
  ], async (v) => { if (v.status === "resolved" && !(await warnOpen(app, now.next))) return undefined; await app.api.call("POST", `/api/v1/tickets/${id}/reply`, { body: v.body, visibility, ...(v.status ? { status: v.status, ...(v.status === "waiting" ? { waitReason: "customer" } : {}) } : {}), ...(v.minutes ? { minutes: Number(v.minutes), activityTypeId: v.activityTypeId } : {}) }, { "if-match": now.next.etag }); return true; }, inner ? "Speichern" : "Senden");
  if (done) { app.say(inner ? "Notiz gespeichert." : "Antwort gespeichert.", "good"); await view.refresh(app); }
}
/** Was am Ticket noch läuft; wer trotzdem löst, tut es bewusst */
interface Next { etag: string; value: string[]; openWork?: { kind: string; number: string; name: string }[] }
const warnOpen = async (app: App, next: Next) => !next.openWork?.length || (await app.choose("Noch nicht fertig", [...next.openWork.map((w) => ({ label: `${w.kind === "repair" ? "Reparatur" : "Serviceauftrag"} ${w.number}`, hint: w.name.slice(0, 30), value: false, disabled: "Bitte wählen Sie, ob das Ticket trotzdem gelöst wird." })), { label: "Trotzdem lösen", value: true }, { label: "Abbrechen", value: false }])) === true;
async function status(app: App, t: Row, view: RecordView) {
  const next = await app.run(() => app.api.get<Next>(`/api/v1/tickets/${str(t.ID)}/transitions`));
  if (!next) return;
  if (!next.value.length) return app.say("In diesem Status ist kein Wechsel möglich.", "bad");
  const to = await app.choose("Neuer Status", next.value.map((v) => ({ label: word(TICKET, v), value: v })));
  if (!to || (to === "resolved" && !(await warnOpen(app, next)))) return;
  const send = (body: object) => app.api.call("POST", `/api/v1/tickets/${str(t.ID)}/status`, { status: to, ...body }, { "if-match": next.etag }).then(() => true);
  const done = to === "resolved" ? await app.form("Ticket lösen", [{ key: "resolution", label: "Lösung (für den Kunden)", kind: "long", required: true }, { key: "outcome", label: "Ergebnis", kind: "select", options: map(OUTCOME) }], (v) => send({ resolution: v.resolution, ...(v.outcome ? { outcome: v.outcome } : {}) }), "Lösen")
    : to === "waiting" ? await app.form("Ticket wartet", [{ key: "waitReason", label: "Worauf", kind: "select", required: true, options: map(WAIT) }], (v) => send({ waitReason: v.waitReason }))
      : ["cancelled", "rejected"].includes(to) ? await app.form(word(TICKET, to), [{ key: "note", label: "Begründung", kind: "long", required: true, help: "Der Kunde sieht diese Nachricht." }], (v) => send({ note: v.note }))
        : await app.run(() => send({}));
  if (done) { app.say(`Status: ${word(TICKET, to)}.`, "good"); await view.refresh(app); }
}
async function assign(app: App, t: Row, view: RecordView) {
  const list = await app.run(() => agents(app)(""));
  if (!list) return;
  const id = await app.choose("Zuständig", [{ label: "– niemand –", value: "" }, ...list.map((a) => ({ label: a.name, value: a.id }))]);
  if (id !== undefined && (await app.run(() => app.api.change("Tickets", t, { AssigneeID: id || null }), "Zuständigkeit geändert."))) await view.refresh(app);
}

/** Zeit nachtragen: Dauer in Minuten bis jetzt; die Abrechnung entscheidet der Server */
export async function bookTime(app: App, to: { taskId?: string; orderId?: string }, view?: RecordView) {
  const types = await app.run(() => options(app, "ActivityTypes"));
  if (!types) return;
  const done = await app.form("Zeit buchen", [
    { key: "activityTypeId", label: "Tätigkeit", kind: "select", required: true, options: types }, { key: "minutes", label: "Dauer in Minuten", kind: "number", required: true, value: "15", help: "Die Zeit endet jetzt." }, { key: "travel", label: "davon Anfahrt", kind: "number" },
    { key: "description", label: "Was wurde gemacht?", kind: "long", help: "Erscheint im Leistungsnachweis." }, { key: "billable", label: "Berechenbar", kind: "check", value: true },
  ], async (v) => {
    const total = Number(v.minutes), travel = Math.min(Number(v.travel ?? 0), total), end = Date.now(), split = end - (total - travel) * 60_000, at = (n: number) => new Date(n).toISOString();
    await app.api.call("POST", "/api/v1/time-entries", { id: crypto.randomUUID(), ...to, activityTypeId: v.activityTypeId, description: v.description, billable: v.billable, segments: [...(travel ? [{ kind: "travel", startedAt: at(split - travel * 60_000), endedAt: at(split) }] : []), ...(total > travel ? [{ kind: "work", startedAt: at(split), endedAt: at(end) }] : [])] });
    return total;
  }, "Buchen");
  if (done) { app.say(`${minutes(done)} Stunden gebucht.`, "good"); await view?.refresh(app); }
}
