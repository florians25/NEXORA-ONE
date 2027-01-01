import { today, type App, type Field } from "../app.ts";
import { serviceForm } from "./blanks.ts";
import { ServerError, type Row } from "../api.ts";
import { COPY, type Paper } from "../forms.ts";
import { amount, day, minutes, moment, money, ORDER, ORDER_TYPE, PRIORITY, priorityTone, stamp, str, sub, subs, time, typed, until, word } from "../format.ts";
import { openList, together } from "../list.ts";
import { notes, openRecord, upNext, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { ask, etagOf, locations, partnerAddress, reason, serials, serialsAt, step, stockProducts } from "./common.ts";
import { related } from "./flow.ts";
import { agents, contacts, deviceFields, map, options, partnerField, sites } from "./lookups.ts";
import { reportNeed, requestBlocks, type Request } from "./materials.ts";
import { open, register } from "./open.ts";
import { bookTime } from "./tickets.ts";

const O = "/api/v1/service-orders", LIVE = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'completed'";
const PRIORITIES = map(PRIORITY), MATERIAL = { issue_service: "Berechnet", issue_warranty: "Garantie", issue_consumable: "Verbrauch" }, STATE: Record<string, string> = { open: "[ ]", done: "[X]", not_applicable: "[-]" }, VISIT: Record<string, string> = { planned: "Geplant", cancelled: "Abgesagt", done: "Erledigt" };
const late = (r: Row) => Boolean(r.DueOn) && str(r.DueOn) < today() && !["completed", "closed", "cancelled"].includes(str(r.Status));

export async function serviceOrders(app: App, search = "") {
  const internal = app.api.may("order.internal"), me = internal ? (await app.api.list("Agents", { filter: `DisplayName eq '${(app.api.session?.displayName ?? "").replaceAll("'", "''")}'`, top: 1 }).catch(() => null))?.rows[0]?.ID : undefined;
  await openList<Row>(app, {
    title: "Serviceaufträge", search,
    filters: [{ id: LIVE, name: "Offene" }, ...(me ? [{ id: `${LIVE} and LeadID eq ${me}`, name: "Meine offenen" }] : []), { id: "Status eq 'new'", name: "Noch nicht geplant" }, { id: "Status eq 'completed'", name: "Erledigt, noch nicht abgeschlossen" }, { id: "", name: "Alle" }],
    load: (q, skip, filter) => app.api.list("ServiceOrders", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true, expand: `Partner($select=Name)${internal ? ",Lead($select=DisplayName)" : ""}` }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Art", width: 12, minor: true, get: (r) => word(ORDER_TYPE, r.Type) }, { title: "Titel", width: 4, grow: true, get: (r) => str(r.Title), tone: (r) => priorityTone(r.Priority) }, { title: "Kunde", width: 3, grow: true, get: (r) => str(sub(r, "Partner").Name) }, { title: "Status", width: 13, get: (r) => word(ORDER, r.Status), tone: (r) => (r.Status === "new" ? S.strong : r.Status === "completed" ? S.good : undefined) }, { title: "Fällig", width: 10, get: (r) => day(r.DueOn), tone: (r) => (late(r) ? S.bad : undefined) }, ...(internal ? [{ title: "Leitung", width: 13, get: (r: Row) => str(sub(r, "Lead").DisplayName) }] : [])],
    open: (r) => order(app, str(r.ID)),
    ...(app.api.may("order.write") ? { batch: [{ label: "Status ändern", run: async (rows, view) => { if (await together(app, rows, { path: (r) => `${O}/${str(r.ID)}`, name: (r) => str(r.Number), word: (s) => word(ORDER, s), ask: ["completed", "on_hold", "cancelled", "scheduled"] })) await view.load(app, true); } }] } : {}),
    actions: app.api.may("order.write") ? [{ key: "f2", label: "Neu", free: true, run: async (_r, view) => { await newServiceOrder(app); await view.load(app, true); } }, { key: "f3", label: "Termin", run: async (r, view) => { if (await plan(app, str(r.ID), `${str(r.Number)} ${str(r.Title)}`, Number(r.PlannedMinutes))) await view.load(app, true); } }, { key: "f6", label: "Kopieren", run: async (r, view) => { await newServiceOrder(app, r); await view.load(app, true); } }] : [],
  });
}
/** Vorlage kann ein Auftrag oder ein Ticket sein */
export async function newServiceOrder(app: App, from?: Row, partner?: { id: string; name: string }) {
  const internal = app.api.may("order.internal"), known = from ? { id: str(from.PartnerID), name: str(sub(from, "Partner").Name) } : partner, who = deviceFields(app, partnerField(app, known)), made = await app.form(from ? "Serviceauftrag nach Vorlage" : "Serviceauftrag erfassen", [
    // Geräte eines Tickets kommen ohnehin mit
    who.partner, ...(from?.TicketID ? [] : who.device), { key: "ContactID", label: "Ansprechpartner", kind: "lookup", find: contacts(app), help: "Enter ohne Eingabe überspringt, F4 zeigt alle Ansprechpartner des Kunden.", ...(from && sub(from, "Contact").LastName ? { value: from.ContactID, shown: `${str(sub(from, "Contact").FirstName)} ${str(sub(from, "Contact").LastName)}`.trim() } : {}) }, { key: "SiteID", label: "Standort", kind: "lookup", find: sites(app), ...(from && sub(from, "Site").Name ? { value: from.SiteID, shown: str(sub(from, "Site").Name) } : {}) },
    { key: "Type", label: "Art", kind: "select", required: true, options: map(ORDER_TYPE), value: from && str(from.Type) in ORDER_TYPE ? from.Type : "onsite" }, { key: "Title", label: "Titel", required: true, max: 200, value: from?.Title }, { key: "Description", label: "Arbeitsauftrag", kind: "long", value: from?.Description },
    ...(internal ? [{ key: "Priority", label: "Priorität", kind: "select" as const, required: true, options: PRIORITIES, value: str(from?.Priority) || "3" }, { key: "PlannedMinutes", label: "Geplante Minuten", kind: "number" as const, value: str(from?.PlannedMinutes) || "60" }, { key: "LeadID", label: "Leitung", kind: "lookup" as const, find: agents(app) }] : []),
    { key: "DueOn", label: "Fällig am", kind: "date" }, ...(internal ? [{ key: "InternalNote", label: "Interne Notiz", kind: "long" as const }] : []),
  ], (v) => { const { partnerId, ciId, Priority, PlannedMinutes, ...rest } = v; return app.api.create("ServiceOrders", { PartnerID: partnerId, ...rest, ...(internal ? { Priority: Number(Priority), PlannedMinutes: Number(PlannedMinutes ?? 0) } : {}), ...(from?.TicketID ? { TicketID: from.TicketID } : {}), ...(ciId ? { Assets: [{ CiID: ciId }] } : {}) }); }, "Anlegen");
  if (made) { app.say(`Serviceauftrag ${str(made.Number)} angelegt.`, "good"); await order(app, str(made.ID)); }
}

interface Visit { id?: string; etag?: string; startsAt?: string; endsAt?: string; technicians?: string[]; note?: string }
const CONFLICT: Record<string, string> = { OVERLAP: "hat schon einen Termin", ABSENCE: "ist abwesend", OUTSIDE_HOURS: "arbeitet da nicht", QUALIFICATION: "fehlt eine Qualifikation" };
/** Termin planen oder verschieben. Widerspricht der Plan, braucht es eine Begründung. */
export async function plan(app: App, orderId: string, what: string, planned = 60, visit: Visit = {}): Promise<boolean> {
  const team = await app.run(() => agents(app)(""));
  if (!team) return false;
  const dayOf = visit.startsAt ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(visit.startsAt)) : "", length = visit.startsAt && visit.endsAt ? (Date.parse(visit.endsAt) - Date.parse(visit.startsAt)) / 60_000 : planned || 60, who = visit.technicians ?? [], tech = (n: number): Partial<Field> => (who[n] ? { value: who[n], shown: team.find((t) => t.id === who[n])?.name ?? "" } : {});
  let body: Record<string, unknown> | null = null;
  const send = (extra = {}) => (visit.id ? app.api.call("PUT", `/api/v1/appointments/${visit.id}`, { ...body, ...extra }, { "if-match": visit.etag! }) : app.api.call("POST", `${O}/${orderId}/appointments`, { ...body, ...extra }));
  const first = await app.form(`Termin: ${what}`, [
    { key: "day", label: "Tag", kind: "date", required: true, value: dayOf }, { key: "startsAt", label: "Beginn", required: true, max: 5, value: time(visit.startsAt), help: "Uhrzeit wie 9 oder 9:30" }, { key: "minutes", label: "Dauer in Minuten", kind: "number", required: true, value: String(length) },
    { key: "technicianIds", label: "Techniker", kind: "lookup", required: true, find: agents(app), ...tech(0) }, { key: "second", label: "Zweiter Techniker", kind: "lookup", find: agents(app), ...tech(1) }, { key: "note", label: "Hinweis für den Einsatz", kind: "long", value: visit.note },
  ], async (v) => {
    const start = moment(str(v.day), str(v.startsAt)), length_ = Number(v.minutes);
    if (!start) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "startsAt", code: "TIME", message: "Uhrzeit wie 9 oder 9:30." }]);
    if (!(length_ > 0)) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "minutes", code: "TIME", message: "Bitte eine Dauer eingeben." }]);
    body = { startsAt: start, endsAt: new Date(Date.parse(start) + length_ * 60_000).toISOString(), technicianIds: [...new Set([v.technicianIds, v.second].filter(Boolean))], ...(v.note ? { note: v.note } : {}) };
    try { await send(); return "done"; } catch (e) { if (e instanceof ServerError && e.code === "APPOINTMENT_CONFLICT") return "conflict"; throw e; }
  }, "Planen");
  if (first !== "conflict") { if (first) app.say("Termin geplant.", "good"); return first === "done"; }
  const found = await app.run(() => app.api.call<{ value: { name: string; code: string; detail: string }[] }>("POST", "/api/v1/appointments/check", { ...body, orderId, ...(visit.id ? { appointmentId: visit.id } : {}) }));
  if (!found) return false;
  await app.message("Der Termin passt nicht zum Plan", found.value.map((c) => `${c.name} ${CONFLICT[c.code] ?? ""}${c.detail ? ` (${c.detail})` : ""}`).join("\n"));
  return ask(app, null, "Trotzdem planen", [{ key: "overrideReason", label: "Begründung", kind: "long", required: true }], "Termin geplant.", (v) => send({ overrideReason: v.overrideReason }), "Planen");
}

interface Material { closed: boolean; ownLocationId: string | null; movements: Record<string, unknown>[]; reservations: Record<string, unknown>[]; requests?: Request[] }
async function order(app: App, id: string) {
  const internal = app.api.may("order.internal"), write = app.api.may("order.write"), schedule = app.api.may("schedule.write");
  await openRecord(app, async (view) => {
    const expand = ["Partner", "Site", "Contact", "Ticket", "Items($orderby=Position)", "Reports($orderby=ReportVersion desc)", `Appointments($orderby=StartsAt${internal ? ";$expand=Technicians" : ""})`, ...(internal ? ["Lead", "Positions", "Assets($expand=Ci)"] : [])].join(",");
    const [o, stock] = await Promise.all([app.api.one("ServiceOrders", id, expand), app.api.may("stock.read", "order.internal") ? app.api.get<Material>(`${O}/${id}/material`).catch(() => null) : null]);
    const partner = sub(o, "Partner"), contact = sub(o, "Contact"), site = sub(o, "Site"), items = subs(o, "Items") as Row[], visits = subs(o, "Appointments") as Row[], reports = subs(o, "Reports") as Row[], devices = subs(o, "Assets").map((a) => sub(a, "Ci")), done = ["completed", "closed", "cancelled"].includes(str(o.Status)), ticket = sub(o, "Ticket");
    const crew = (v: Row) => subs(v, "Technicians").map((t) => str(t.Name)).join(", ");
    const links = await related(app, "service_order", id), visit = visits.find((v) => v.Status === "planned"), openPoints = items.filter((i) => i.State === "open").length;
    return {
      flow: ["service_order", id], title: `Serviceauftrag ${str(o.Number)}`, status: { text: word(ORDER, o.Status), ...(o.Status === "completed" || o.Status === "closed" ? { tone: S.good } : {}) },
      tabs: [
        { name: "Auftrag", blocks: [
          { panels: [
            { title: "Kunde", minor: ["Kostenstelle"], facts: [["Kunden-Nr.", str(partner.CustomerNumber) || str(partner.Number)], ["Name", str(partner.Name)], ["Kontaktperson", `${str(contact.FirstName)} ${str(contact.LastName)}`.trim()], ["Telefon", str(contact.Phone) || str(contact.Mobile) || str(partner.Phone)], ["Bestell-Nr.", str(o.CustomerOrderNo)], ["Kostenstelle", [o.CustomerCostCenter, o.CustomerUser].filter(Boolean).join(", ")]] },
            { title: "Auftrag", minor: ["Angelegt"], facts: [["Titel", str(o.Title)], ["Art", word(ORDER_TYPE, o.Type)], internal ? ["Priorität", word(PRIORITY, o.Priority), priorityTone(o.Priority)] : null, internal ? ["Leitung", str(sub(o, "Lead").DisplayName)] : null, ["Ticket", str(ticket.Number)], ["Angelegt", `${stamp(o.CreatedAt)} ${str(o.CreatedByName)}`]] },
            { title: "Einsatzort", minor: ["Telefon"], facts: [["Standort", str(site.Name)], ["Straße", str(site.Street)], ["Ort", `${str(site.PostalCode)} ${str(site.City)}`.trim()], ["Telefon", str(site.Phone)], ["Zutritt", str(site.AccessNote)]] },
            { title: "Termin und Aufwand", minor: ["Abgeschlossen"], facts: [["Fällig", o.DueOn ? `${day(o.DueOn)}${done ? "" : until(str(o.DueOn))}` : "", late(o) ? S.bad : undefined], ["Termin", visit ? `${stamp(visit.StartsAt)}-${time(visit.EndsAt)}` : done ? "" : "nicht geplant", visit || done ? undefined : S.strong], internal ? ["Techniker", visit ? crew(visit) : ""] : null, internal ? ["Geplant", Number(o.PlannedMinutes) ? `${minutes(Number(o.PlannedMinutes))} Std` : ""] : null, ["Checkliste", items.length ? `${items.length - openPoints} von ${items.length} erledigt` : ""], ["Abgeschlossen", stamp(o.CompletedAt)]] },
          ] },
          ...upNext(done ? "" : !visit && ["new"].includes(str(o.Status)) ? "Termin planen (F3)" : o.Status === "in_progress" ? (openPoints ? "Checkliste abarbeiten, dann Leistungsnachweis" : "Leistungsnachweis und Abschluss (F2)") : o.Status === "scheduled" ? "Arbeit beginnen (F2)" : ""),
          { head: "Arbeitsauftrag" }, { text: str(o.Description) || "Keine Beschreibung." }, ...notes(["Ausgeführte Arbeiten", o.WorkSummary, S.good], ["Interne Notiz", o.InternalNote, S.strong], ["Bemerkung zum Status", o.StatusNote]),
        ] },
        { name: `Checkliste (${items.filter((i) => i.State === "open").length} offen)`, blocks: [{ table: [{ title: "", width: 3 }, { title: "Punkt", width: 3, grow: true }, { title: "Ergebnis", width: 2, grow: true }, { title: "Von", width: 14 }], rows: items.map((i) => [STATE[str(i.State)] ?? "", `${str(i.Title)}${i.Required ? " *" : ""}`, str(i.Result), str(i.DoneByName)]), empty: "Keine Prüfpunkte.", ...(write && !done ? { open: (n: number) => check(app, view, str(items[n]?.ID)) } : {}) }, { text: "" }, { text: "* Pflichtpunkt. Enter hakt den markierten Punkt ab.", tone: S.dim }] },
        { name: stock?.requests?.some((r) => r.status === "open") ? "Material & Kosten (!)" : "Material & Kosten", blocks: [
          ...(stock?.requests ? requestBlocks(app, stock.requests, view) : []), ...(stock ? [{ head: "Entnommen" }, { table: [{ title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 10, right: true }, { title: "Art", width: 12 }, { title: "Lager", width: 9 }], rows: stock.movements.map((m) => [str(m.productNumber), str(m.productName ?? m.name), `${amount(m.quantity)} ${str(m.unit)}`, word({ ...MATERIAL, loss: "Verlust", return: "Rückgabe" }, m.kind), str(m.location ?? m.locationCode)]), empty: "Noch kein Material." }, { head: "Reserviert" }, { table: [{ title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 10, right: true }], rows: stock.reservations.map((m) => [str(m.productNumber), str(m.productName ?? m.name), `${amount(m.quantity)} ${str(m.unit)}`]), empty: "Nichts reserviert." }] : []),
          { head: "Weitere Kosten" }, { table: [{ title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 10, right: true }, { title: "Kosten EUR", width: 12, right: true }, { title: "Am", width: 10 }], rows: subs(o, "Positions").map((p) => [str(p.Description), `${amount(p.Quantity)} ${str(p.Unit)}`, money(p.Cost), day(p.IncurredOn)]), empty: "Keine." },
        ] },
        { name: `Termine (${visits.filter((v) => v.Status === "planned").length})`, blocks: [{ table: [{ title: "Beginn", width: 12 }, { title: "Ende", width: 6 }, { title: "Techniker", width: 1, grow: true }, { title: "Status", width: 10 }, { title: "Hinweis", width: 1, grow: true }], rows: visits.map((v) => [stamp(v.StartsAt), time(v.EndsAt), crew(v), word(VISIT, v.Status), str(v.Note)]), empty: "Noch kein Termin.", open: async (n) => {
          const v = visits[n]!;
          if (!schedule || v.Status !== "planned") return;
          const what = await app.choose(`Termin ${stamp(v.StartsAt)}`, [{ label: "Verschieben oder umbesetzen", value: "move" }, { label: "Absagen", value: "cancel" }]), now = what && (await app.run(() => app.api.one("Appointments", str(v.ID))));
          if (!now) return;
          if (what === "move") await plan(app, id, `${str(o.Number)} ${str(o.Title)}`, 60, { id: str(v.ID), etag: str(now["@odata.etag"]), startsAt: str(v.StartsAt), endsAt: str(v.EndsAt), technicians: subs(v, "Technicians").map((t) => str(t.UserID)), note: str(v.Note) });
          else await ask(app, null, "Termin absagen", [{ ...reason(), help: "Der Kunde sieht diesen Grund." }], "Termin abgesagt.", (x) => app.api.call("POST", `/api/v1/appointments/${str(v.ID)}/cancel`, x, etagOf(now)), "Absagen");
          await view.refresh(app);
        } }] },
        { name: "Geräte & Nachweise", blocks: [{ head: "Geräte" }, { table: [{ title: "Nummer", width: 9 }, { title: "Gerät", width: 1, grow: true }, { title: "Seriennummer", width: 18 }], rows: devices.map((d) => [str(d.Number), str(d.Name), str(d.SerialNumber)]), empty: "Kein Gerät verknüpft.", open: (n) => open(app, "asset", devices[n]?.ID) }, { head: "Leistungsnachweise" }, { table: [{ title: "Nummer", width: 16 }, { title: "Fassung", width: 8 }, { title: "Vom", width: 12 }, { title: "Erstellt von", width: 1, grow: true }], rows: reports.map((r) => [str(r.Number), str(r.ReportVersion), stamp(r.CreatedAt), str(r.CreatedByName)]), empty: "Noch keiner." }] },
        ...links,
      ],
      actions: [
        ...(write ? [{ key: "f2", label: "Status", run: (v: RecordView) => status(app, o, v) }] : []),
        ...(schedule && !done ? [{ key: "f3", label: "Termin", run: async (v: RecordView) => { if (await plan(app, id, `${str(o.Number)} ${str(o.Title)}`, Number(o.PlannedMinutes))) await v.refresh(app); } }] : []),
        ...(write && o.Status !== "closed" ? [{ key: "f4", label: "Ändern", run: (v: RecordView) => ask(app, v, "Serviceauftrag ändern", [{ key: "Title", label: "Titel", required: true, max: 200, value: o.Title }, { key: "Type", label: "Art", kind: "select", required: true, options: map(ORDER_TYPE), value: o.Type }, { key: "Description", label: "Arbeitsauftrag", kind: "long", value: o.Description }, { key: "DueOn", label: "Fällig am", kind: "date", value: o.DueOn }, ...(internal ? [{ key: "Priority", label: "Priorität", kind: "select" as const, required: true, options: PRIORITIES, value: str(o.Priority) }, { key: "PlannedMinutes", label: "Geplante Minuten", kind: "number" as const, value: str(o.PlannedMinutes) }, { key: "InternalNote", label: "Interne Notiz", kind: "long" as const, value: o.InternalNote }] : [])], "Gespeichert.", (x) => app.api.change("ServiceOrders", o, { ...x, ...(internal ? { Priority: Number(x.Priority), PlannedMinutes: Number(x.PlannedMinutes ?? 0) } : {}) })) }] : []),
        ...(app.api.may("order.write", "stock.read") && stock && !stock.closed && !done ? [{ key: "f6", label: "Material", run: (v: RecordView) => material(app, id, stock, v) }] : []),
        ...(app.api.may("time.track") && !["closed", "cancelled"].includes(str(o.Status)) ? [{ key: "f7", label: "Zeit", run: (v: RecordView) => bookTime(app, { orderId: id }, v) }] : []),
        { key: "f8", label: "Kunde", run: () => open(app, "partner", o.PartnerID) },
      ],
      more: [
        ...(app.api.may("stock.write") && stock && !stock.closed && !done ? [{ label: "Bedarf melden", hint: "Teil fehlt", run: (v: RecordView) => reportNeed(app, id, str(o.Number), v) }] : []),
        ...(o.TicketID ? [{ label: "Ticket öffnen", hint: str(ticket.Number), run: () => open(app, "ticket", o.TicketID) }] : []),
        ...(write && !done ? [{ label: "Prüfpunkt ergänzen", run: (v: RecordView) => ask(app, v, "Prüfpunkt", [{ key: "Title", label: "Punkt", required: true, max: 200 }, { key: "Required", label: "Pflichtpunkt", kind: "check" }], "Prüfpunkt ergänzt.", (x) => app.api.create("ServiceOrderItems", { OrderID: id, ...x }), "Ergänzen") },
          { label: "Checkliste aus Vorlage", run: async (v: RecordView) => { const list = await app.run(() => options(app, "ChecklistTemplates")); if (!list) return; if (!list.length) return app.say("Es gibt noch keine Vorlage.", "bad"); const t = await app.choose("Vorlage", list.map((x) => ({ label: x.name, value: x.id }))); if (t) await step(app, v, "Checkliste übernommen.", () => app.api.call("POST", `${O}/${id}/checklist`, { templateId: t })); } }] : []),
        ...(write && o.Status === "completed" ? [{ label: "Leistungsnachweis festschreiben", run: async (v: RecordView) => { if (await app.confirm("Den Leistungsnachweis mit dem jetzigen Stand festschreiben?", "Festschreiben")) await step(app, v, "Leistungsnachweis festgeschrieben. F12 druckt ihn.", () => app.api.call("POST", `${O}/${id}/reports`, {}, etagOf(o))); } }] : []),
        ...(write ? [{ label: "Kopieren", run: () => newServiceOrder(app, { ...o, TicketID: undefined }) }] : []),
      ],
      forms: [{ name: "Arbeitszettel", paper: () => sheet(app, o, stock) }, { name: "Serviceschein zum Ausfüllen", paper: async () => {
        const at = visit?.StartsAt ? `${day(visit.StartsAt)} ${time(visit.StartsAt)}` : "", device = devices[0];
        return serviceForm({ number: str(o.Number), ticket: str(ticket.Number), address: await partnerAddress(app, str(o.PartnerID), o.SiteID as string | null), contact: `${str(contact.FirstName)} ${str(contact.LastName)}`.trim(), phone: str(contact.Phone) || str(contact.Mobile) || str(partner.Phone), device: str(device?.Name), serial: str(device?.SerialNumber), technician: visit ? crew(visit) : "", appointment: at, task: [str(o.Title), str(o.Description)].filter(Boolean).join("\n"), points: items.slice(0, 6).map((i) => str(i.Title)) });
      } }], originals: reports.slice(0, 1).map((r) => ({ name: `Leistungsnachweis ${str(r.Number)}`, path: `/api/v1/service-reports/${str(r.ID)}/pdf` })),
    };
  });
}
register("order", order);

async function check(app: App, view: RecordView, itemId: string) {
  const i = await app.run(() => app.api.one("ServiceOrderItems", itemId));
  if (i) await ask(app, view, str(i.Title), [{ key: "State", label: "Stand", kind: "select", required: true, value: i.State === "open" ? "done" : i.State, options: [{ id: "done", name: "Erledigt" }, { id: "not_applicable", name: "Entfällt" }, { id: "open", name: "Offen" }] }, { key: "Result", label: "Ergebnis", kind: "long", value: i.Result, help: "Entfällt ein Pflichtpunkt, steht hier der Grund." }], "Prüfpunkt gespeichert.", (v) => app.api.change("ServiceOrderItems", i, v));
}
async function status(app: App, o: Row, view: RecordView) {
  const next = await app.run(() => app.api.get<{ etag: string; value: string[] }>(`${O}/${str(o.ID)}/transitions`));
  if (!next) return;
  if (!next.value.length) return app.say("In diesem Status ist kein Wechsel möglich.", "bad");
  const to = await app.choose("Neuer Status", next.value.map((v) => ({ label: word(ORDER, v), ...(v === "scheduled" ? { hint: "F3 plant einen Termin" } : {}), value: v })));
  if (!to) return;
  const send = (body: object) => app.api.call("POST", `${O}/${str(o.ID)}/status`, { status: to, ...body }, { "if-match": next.etag });
  if (to === "completed") await ask(app, view, "Auftrag erledigt", [{ key: "workSummary", label: "Ausgeführte Arbeiten", kind: "long", required: true, value: o.WorkSummary, help: "Steht im Leistungsnachweis für den Kunden." }], "Auftrag erledigt.", send, "Erledigt");
  else if (["on_hold", "cancelled"].includes(to) || (to === "in_progress" && o.Status === "completed")) await ask(app, view, word(ORDER, to), [{ key: "note", label: "Begründung", kind: "long", required: true }], `Status: ${word(ORDER, to)}.`, send);
  else await step(app, view, `Status: ${word(ORDER, to)}.`, () => send({}));
}
async function material(app: App, id: string, stock: Material, view: RecordView) {
  const operationId = crypto.randomUUID(), own = stock.ownLocationId ? (await app.run(() => app.api.one("StockLocations", stock.ownLocationId!))) : undefined;
  const v = await app.form("Material entnehmen", [
    { key: "productId", label: "Artikel", kind: "lookup", required: true, find: stockProducts(app) }, { key: "quantity", label: "Menge", kind: "number", required: true, value: "1" }, { key: "locationId", label: "Lagerort", kind: "lookup", required: true, find: locations(app), ...(own ? { value: own.ID, shown: str(own.Name) } : {}) },
    { key: "kind", label: "Abrechnung", kind: "select", required: true, options: map(MATERIAL) }, { key: "reason", label: "Grund", max: 500, when: (x) => x.kind !== "issue_service" }, { key: "unitPrice", label: "Preis netto", kind: "number", help: "Leer lassen: Preis des Kunden", when: (x) => x.kind === "issue_service" },
  ], async (x) => ({ ...x, tracking: str((await app.api.one("StockProducts", str(x.productId))).Tracking) }) as Record<string, unknown>, "Weiter");
  if (!v) return;
  const known = v.tracking === "serial" ? await app.run(() => serialsAt(app, str(v.productId), str(v.locationId))) : [];
  if (!known) return;
  const list = await serials(app, str(v.tracking), "Material für den Auftrag", str(v.quantity), known);
  if (!list) return;
  let batch: string | undefined;
  if (v.tracking === "batch") { batch = await app.form("Charge", [{ key: "n", label: "Chargennummer", required: true, max: 100 }], async (x) => str(x.n), "Weiter"); if (!batch) return; }
  await step(app, view, "Material entnommen.", () => app.api.call("POST", `${O}/${id}/material`, { operationId, kind: v.kind, productId: v.productId, quantity: v.quantity, locationId: v.locationId, ...(list.length ? { serials: list } : {}), ...(batch ? { batch: { number: batch } } : {}), ...(v.reason ? { reason: v.reason } : {}), ...(v.unitPrice && v.kind === "issue_service" ? { unitPrice: typed(v.unitPrice) } : {}) }));
}
/** Arbeitszettel für den Einsatz, mit Platz für Zeiten und Unterschriften */
async function sheet(app: App, o: Row, stock: Material | null): Promise<Paper> {
  const contact = sub(o, "Contact"), visits = subs(o, "Appointments").filter((v) => v.Status === "planned"), items = subs(o, "Items"), devices = subs(o, "Assets").map((a) => sub(a, "Ci"));
  return {
    title: "Serviceauftrag", number: str(o.Number), ...(o.Status === "closed" ? { mark: COPY } : {}), address: await partnerAddress(app, str(o.PartnerID), o.SiteID as string | null),
    refs: [["Auftrag", str(o.Number)], ["Art", word(ORDER_TYPE, o.Type)], ["Ticket", str(sub(o, "Ticket").Number)], ["Kontakt", `${str(contact.FirstName)} ${str(contact.LastName)}`.trim()], ["Telefon", str(contact.Phone) || str(contact.Mobile) || str(sub(o, "Partner").Phone)], ["Fällig", day(o.DueOn)]],
    blocks: [{ text: str(o.Title) }, { head: "Arbeitsauftrag" }, { text: str(o.Description) || "-" },
      ...(visits.length ? [{ head: "Termine" }, { facts: visits.map((v): [string, string] => [`${stamp(v.StartsAt)}-${time(v.EndsAt)}`, [subs(v, "Technicians").map((t) => str(t.Name)).join(", "), str(v.Note)].filter(Boolean).join(" - ")]) }] : []),
      ...(devices.length ? [{ head: "Geräte" }, { table: [{ title: "Nummer", width: 9 }, { title: "Gerät", width: 1, grow: true }, { title: "Seriennummer", width: 22 }], rows: devices.map((d) => ({ cells: [str(d.Number), str(d.Name), str(d.SerialNumber)] })) }] : []),
      ...(items.length ? [{ head: "Checkliste" }, { table: [{ title: "", width: 3 }, { title: "Prüfpunkt", width: 3, grow: true }, { title: "Ergebnis", width: 2, grow: true }], rows: items.map((i) => ({ cells: [STATE[str(i.State)] ?? "", str(i.Title), str(i.Result)] })) }] : []),
      ...(stock?.movements.length ? [{ head: "Material" }, { table: [{ title: "Art.-Nr.", width: 9 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 7, right: true }, { title: "Einh.", width: 8, unit: true }], rows: stock.movements.map((m) => ({ cells: [str(m.productNumber), str(m.productName ?? m.name), amount(m.quantity), str(m.unit)] })) }] : []),
      { head: "Ausgeführte Arbeiten" }, ...(o.WorkSummary ? [{ text: str(o.WorkSummary) }] : [{ table: [{ title: "Datum", width: 10 }, { title: "Beginn", width: 7 }, { title: "Ende", width: 7 }, { title: "Tätigkeit", width: 1, grow: true }, { title: "Techniker", width: 14 }], rows: Array.from({ length: 4 }, () => ({ cells: ["", "", "", "", ""], more: " " })) }]),
      { signatures: ["Datum, Unterschrift Techniker", "Datum, Unterschrift Kunde"] }],
  };
}
