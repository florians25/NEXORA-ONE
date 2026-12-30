import type { App, View } from "../app.ts";
import { today } from "../app.ts";
import { ServerError } from "../api.ts";
import { day, minutes, moment, monday, plusDays, stamp, str, time, weekday, word } from "../format.ts";
import type { Key } from "../keys.ts";
import { openList } from "../list.ts";
import { printOut } from "../output.ts";
import { fit, S, type Screen } from "../screen.ts";
import { ask, ifMatch, step } from "./common.ts";
import { agents, contacts, customers, options } from "./lookups.ts";
import { open } from "./open.ts";
import { bookTime } from "./tickets.ts";

const T = "/api/v1/time", STATUS: Record<string, string> = { recorded: "Erfasst", submitted: "Eingereicht", released: "Freigegeben", rejected: "Zurückgewiesen", billed: "Berechnet" };
interface Entry { id: string; day: string; description: string; activity: string; workSeconds: number; travelSeconds: number; breakSeconds: number; billable: boolean; status: string; orderId: string | null; taskId: string | null; orderNumber: string | null; ticketNumber: string | null; projectNumber: string | null; orderTitle: string | null; ticketTitle: string | null; projectTitle: string | null; partner: string | null; userName: string; segments: { startedAt: string; endedAt: string | null; kind: string }[] }
interface Active { id: string; startedAt?: string; description: string; paused?: boolean; status?: string; orderNumber: string | null; ticketNumber: string | null; activity?: string; segments?: { kind: string; startedAt: string; endedAt: string | null }[]; [key: string]: unknown }
const work = (e: Entry) => Math.round((e.workSeconds + e.travelSeconds) / 60);

/** Zeiten: oben die laufende Uhr, darunter die eigene Woche */
class TimeView implements View {
  title = "Zeiten"; from = monday(today()); rows: Entry[] = []; active: Active | null = null; at = 0; me = ""; done?: (r: unknown) => void;
  async load(app: App) {
    const r = await app.run(async () => { const list = await app.api.get<{ value: Entry[] }>(`${T.replace("/time", "/time-entries")}?from=${this.from}&to=${plusDays(this.from, 6)}`), t = app.api.may("time.track") ? await app.api.get<{ active: Active | null }>(`${T}/timer`) : { active: null }; return { list, t }; });
    if (!r) return;
    this.me = app.api.session?.displayName ?? ""; this.rows = r.list.value.filter((e) => e.userName === this.me).sort((a, b) => a.day.localeCompare(b.day) || str(a.segments[0]?.startedAt).localeCompare(str(b.segments[0]?.startedAt))); this.active = r.t.active; this.at = Math.min(this.at, Math.max(0, this.rows.length - 1)); app.draw();
  }
  private get paused() { const s = this.active?.segments?.filter((x) => !x.endedAt); return Boolean(this.active && (this.active.paused ?? (s ? !s.length || s[0]!.kind === "break" : false))); }
  keys() { return [...(this.active ? [{ key: "f2", label: "Stopp" }, { key: "f3", label: this.paused ? "Weiter" : "Pause" }] : [{ key: "f2", label: "Start" }]), { key: "f7", label: "Nachtragen" }, { key: "enter", label: "Vorgang" }, { key: "+/-", label: "Woche" }, { key: "f5", label: "Neu laden", minor: true }, { key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const h = s.height - 3, a = this.active, start = a && (a.startedAt ?? a.segments?.[0]?.startedAt), total = this.rows.reduce((n, e) => n + work(e), 0), room = h - 8, from = Math.max(0, Math.min(this.at - Math.floor(room / 2), this.rows.length - room));
    s.box(0, 1, s.width, h, S.frame, `Woche ${day(this.from)} bis ${day(plusDays(this.from, 6))}`);
    s.put(2, 2, a ? fit(`Zeiterfassung ${this.paused ? "angehalten" : "läuft"}${start ? ` seit ${time(start)}` : ""}: ${[a.ticketNumber && `Ticket ${a.ticketNumber}`, a.orderNumber && `Auftrag ${a.orderNumber}`, a.activity, a.description].filter(Boolean).join(", ")}`, s.width - 4) : "Es läuft keine Zeiterfassung. F2 startet sie.", a ? S.good : S.dim);
    s.rule(0, 3, s.width, S.frame);
    const w = [14, 13, 6, s.width - 62, 12, 12], row = (y: number, t: string[], style: typeof S.text | typeof S.head | typeof S.select) => { let x = 2; t.forEach((v, i) => { s.put(x, y, fit(v, w[i]!, i === 2 ? "right" : "left"), style as typeof S.text); x += w[i]! + 1; }); };
    row(4, ["Tag", "Zeit", "Dauer", "Tätigkeit", "Vorgang", "Status"], S.head);
    if (!this.rows.length) s.put(2, 5, "In dieser Woche ist nichts gebucht.", S.dim);
    this.rows.slice(from, from + room).forEach((e, i) => { const focus = from + i === this.at, y = 5 + i; if (focus) s.fill(1, y, s.width - 2, 1, S.select); row(y, [`${weekday(e.day)} ${day(e.day)}`, `${time(e.segments[0]?.startedAt)}-${time(e.segments[e.segments.length - 1]?.endedAt)}`, minutes(work(e)), [e.activity, e.description, e.partner].filter(Boolean).join(", "), str(e.ticketNumber ?? e.orderNumber ?? e.projectNumber), word(STATUS, e.status)], focus ? S.select : S.text); });
    s.rule(0, h - 2, s.width, S.frame);
    const days = Array.from({ length: 7 }, (_, i) => plusDays(this.from, i)).map((d) => ({ d, n: this.rows.filter((e) => e.day === d).reduce((n, e) => n + work(e), 0) })).filter((x) => x.n);
    s.put(2, h - 1, fit(days.map((x) => `${weekday(x.d)} ${minutes(x.n)}`).join("  "), s.width - 26), S.text); s.put(s.width - 22, h - 1, fit(`Woche ${minutes(total)} Std.`, 20, "right"), S.strong);
  }
  async key(k: Key, app: App) {
    const e = this.rows[this.at], go = (n: number) => { this.from = plusDays(this.from, n); return this.load(app); }, act = (body: object) => step(app, null, "", () => app.api.call("POST", `${T}/operations`, { id: crypto.randomUUID(), ...body }));
    switch (k.name) {
      case "esc": return app.close(this);
      case "down": this.at = Math.min(this.rows.length - 1, this.at + 1); return;
      case "up": this.at = Math.max(0, this.at - 1); return;
      case "+": case "right": return go(7);
      case "-": case "left": return go(-7);
      case "f5": return this.load(app);
      case "enter": if (e?.taskId) await open(app, "ticket", e.taskId); else if (e?.orderId) await open(app, "order", e.orderId); else if (e) app.say("Diese Zeit gehört zu keinem Ticket oder Auftrag."); return;
      case "f2": if (this.active) { if (await act({ action: "stop", entryId: this.active.id })) { await this.load(app); app.say("Zeiterfassung beendet, Zeit gebucht.", "good"); } } else if (await startTimer(app)) await this.load(app); return;
      case "f3": if (this.active && (await act({ action: this.paused ? "resume" : "pause", entryId: this.active.id }))) await this.load(app); return;
      case "f7": { const no = await app.form("Zeit nachtragen", [{ key: "number", label: "Ticket oder Auftrag", required: true, max: 20, help: "Nummer des Vorgangs" }], (v) => target(app, str(v.number)), "Weiter"); if (no) { await bookTime(app, no); await this.load(app); } return; }
      case "f12": return printOut(app, [{ name: "Stundenzettel", paper: () => ({ title: "Stundenzettel", refs: [["Name", this.me], ["Von", day(this.from)], ["Bis", day(plusDays(this.from, 6))]], blocks: [{ table: [{ title: "Tag", width: 13 }, { title: "Zeit", width: 11 }, { title: "Dauer", width: 6, right: true }, { title: "Tätigkeit", width: 1, grow: true }, { title: "Vorgang", width: 8 }], rows: this.rows.map((x) => ({ cells: [`${weekday(x.day)} ${day(x.day)}`, `${time(x.segments[0]?.startedAt)}-${time(x.segments[x.segments.length - 1]?.endedAt)}`, minutes(work(x)), x.activity, str(x.ticketNumber ?? x.orderNumber ?? x.projectNumber)], more: [x.description, x.partner].filter(Boolean).join(", ") })) }, { sums: [{ label: "Stunden der Woche", value: minutes(this.rows.reduce((n, x) => n + work(x), 0)), strong: true }] }, { signatures: ["Datum, Mitarbeiter", "Datum, geprüft"] }] }) }]);
    }
  }
}
/** Nummer zu Ticket oder Auftrag auflösen */
async function target(app: App, no: string): Promise<{ taskId?: string; orderId?: string }> {
  const q = no.replaceAll("'", "''"), t = app.api.may("ticket.read") ? (await app.api.list("Tickets", { filter: `Number eq '${q}'`, top: 1 })).rows[0] : undefined, o = t || !app.api.may("order.read") ? undefined : (await app.api.list("ServiceOrders", { filter: `Number eq '${q}'`, top: 1 })).rows[0];
  if (t) return { taskId: str(t.ID) };
  if (o) return { orderId: str(o.ID) };
  throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "number", code: "UNKNOWN", message: "Diese Nummer gibt es nicht." }]);
}
export async function startTimer(app: App, to?: { taskId?: string; orderId?: string }): Promise<boolean> {
  const known = await app.run(async () => ({ types: await options(app, "ActivityTypes"), active: (await app.api.get<{ active: Active | null }>(`${T}/timer`)).active }));
  if (!known) return false;
  const { types, active } = known;
  if (active) {
    const on = active.ticketNumber ? `Ticket ${active.ticketNumber}` : active.orderNumber ? `Auftrag ${active.orderNumber}` : active.description || "ohne Vorgang";
    const what = await app.choose<"stop" | "start">(`Zeiterfassung läuft: ${on}`, [{ label: "Beenden und Zeit buchen", value: "stop" }, { label: "Andere Zeiterfassung starten", value: "start" }]);
    if (!what) return false;
    if (what === "stop") return step(app, null, "Zeiterfassung beendet, Zeit gebucht.", () => app.api.call("POST", `${T}/operations`, { id: crypto.randomUUID(), action: "stop", entryId: active.id }));
  }
  return ask(app, null, "Zeiterfassung starten", [...(to ? [] : [{ key: "number", label: "Ticket oder Auftrag", max: 20, help: "Leer lassen: ohne Vorgang" }]), { key: "activityTypeId", label: "Tätigkeit", kind: "select", required: true, options: types }, { key: "kind", label: "Zeitart", kind: "select", required: true, options: [{ id: "work", name: "Arbeit" }, { id: "travel", name: "Anfahrt" }] }, { key: "description", label: "Was wird gemacht?", max: 2000 }, { key: "billable", label: "Berechenbar", kind: "check", value: true }], "Zeiterfassung läuft.", async (v) => {
    const link = to ?? (v.number ? await target(app, str(v.number)) : {});
    await app.api.call("POST", `${T}/operations`, { id: crypto.randomUUID(), action: "start", ...link, kind: v.kind, activityTypeId: v.activityTypeId, description: v.description, billable: v.billable });
  }, "Starten");
}
export async function times(app: App) { const v = new TimeView(), closed = app.open(v); await v.load(app); await closed; }

// ── Telefon ──
const F = "/api/v1/desk";
interface Call { id: string; direction: string; outcome: string; callerNumber: string; callerName: string; note: string; startedAt: string; seconds: number; userName: string; partnerId: string | null; partnerName: string | null; taskId: string | null; taskNumber: string | null; taskTitle: string | null }
const OUTCOME: Record<string, string> = { solved: "Gelöst", ticket: "Ticket", note: "Notiz am Ticket", follow_up: "Rückruf", info: "Auskunft", missed: "Verpasst" };
export async function callList(app: App) {
  await openList<Call>(app, {
    title: "Anrufe", filters: [{ id: "", name: "Alle" }, { id: "true", name: "Meine" }], load: async (q, _skip, filter) => { const r = await app.api.get<{ value: Call[] }>(`${F}/calls?q=${encodeURIComponent(q)}${filter ? "&mine=true" : ""}`); return { rows: r.value, count: r.value.length }; }, empty: "Noch keine Anrufe. F2 erfasst einen.",
    columns: [{ title: "Zeit", width: 12, get: (c) => stamp(c.startedAt) }, { title: "", width: 2, get: (c) => (c.direction === "in" ? "◄" : "►") }, { title: "Wer", width: 1, grow: true, get: (c) => c.partnerName ?? (c.callerName || c.callerNumber) }, { title: "Notiz", width: 2, grow: true, get: (c) => c.note || str(c.taskTitle) }, { title: "Ergebnis", width: 15, get: (c) => word(OUTCOME, c.outcome) }, { title: "Ticket", width: 8, get: (c) => str(c.taskNumber) }],
    open: (c) => (c.taskId ? open(app, "ticket", c.taskId) : c.partnerId ? open(app, "partner", c.partnerId) : app.message("Anruf", `${stamp(c.startedAt)}  ${c.callerName} ${c.callerNumber}\n\n${c.note}`)),
    actions: app.api.may("ticket.create") ? [{ key: "f2", label: "Erfassen", free: true, run: async (_c, view) => { await noteCall(app); await view.load(app, true); } }] : [],
  });
}
/** Anruf festhalten; auf Wunsch gleich mit Ticket oder Rückruf */
export async function noteCall(app: App) {
  const id = crypto.randomUUID(), startedAt = new Date().toISOString(), ticket = (v: Record<string, unknown>) => v.then === "ticket", later = (v: Record<string, unknown>) => v.then === "callback";
  const r = await app.form("Anruf", [
    { key: "direction", label: "Richtung", kind: "select", required: true, options: [{ id: "in", name: "Kunde ruft an" }, { id: "out", name: "Wir rufen an" }] }, { key: "partnerId", label: "Kunde", kind: "lookup", find: customers(app), help: "Name tippen, Enter sucht. Leer lassen: unbekannt." }, { key: "contactId", label: "Ansprechpartner", kind: "lookup", find: contacts(app), when: (v) => Boolean(v.partnerId) },
    { key: "callerName", label: "Name", max: 200 }, { key: "callerNumber", label: "Telefon", max: 50 }, { key: "note", label: "Notiz", kind: "long", help: "Ohne Ticket und Rückruf erforderlich." }, { key: "then", label: "Danach", kind: "select", required: true, options: [{ id: "none", name: "Nichts weiter" }, { id: "ticket", name: "Ticket anlegen" }, { id: "callback", name: "Rückruf vormerken" }] },
    { key: "title", label: "Titel des Tickets", required: true, max: 200, when: ticket }, { key: "subject", label: "Worum geht es?", required: true, max: 200, when: later }, { key: "day", label: "Rückruf am", kind: "date", required: true, value: today(), when: later }, { key: "clock", label: "Uhrzeit", required: true, max: 5, value: "16:00", when: later },
  ], async (v) => {
    const dueAt = later(v) ? moment(str(v.day), str(v.clock)) : null;
    if (later(v) && !dueAt) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "clock", code: "TIME", message: "Uhrzeit wie 9 oder 9:30." }]);
    if (ticket(v) && !v.partnerId) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "partnerId", code: "REQUIRED", message: "Ein Ticket braucht einen Kunden." }]);
    return app.api.call<{ taskId: string | null; taskNumber: string | null }>("POST", `${F}/calls`, { id, direction: v.direction, startedAt, endedAt: new Date().toISOString(), ...(v.partnerId ? { partnerId: v.partnerId } : {}), ...(v.contactId ? { contactId: v.contactId } : {}), ...(v.callerName ? { callerName: v.callerName } : {}), ...(v.callerNumber ? { callerNumber: v.callerNumber } : {}), ...(v.note ? { note: v.note } : {}), ...(ticket(v) ? { ticket: { type: "incident", title: v.title, description: v.note } } : {}), ...(later(v) ? { followUp: { subject: v.subject, dueAt } } : {}) });
  }, "Festhalten");
  if (!r) return;
  app.say(r.taskNumber ? `Anruf festgehalten, Ticket ${r.taskNumber} angelegt.` : "Anruf festgehalten.", "good");
  if (r.taskId) await open(app, "ticket", r.taskId);
}
interface Follow { id: string; version: number; kind: string; subject: string; phone: string; person: string; dueAt: string; status: string; attempts: number; result: string; assigneeName?: string | null; assignee?: string | null; partnerId: string | null; partnerName?: string | null; partner?: string | null; taskId: string | null; taskNumber?: string | null }
export async function followUps(app: App) {
  const write = app.api.may("ticket.create"), act = (f: Follow, method: string, path: string, body: object) => app.api.call(method, `${F}/follow-ups/${f.id}${path}`, body, ifMatch(f.version)), who = (f: Follow) => [f.partnerName ?? f.partner, f.person].filter(Boolean).join(", ");
  await openList<Follow>(app, {
    title: "Rückrufe und Wiedervorlagen", searchable: false, filters: [{ id: "status=open&mine=true", name: "Meine offenen" }, { id: "status=open", name: "Alle offenen" }, { id: "status=done", name: "Erledigte" }], load: async (_q, _s, filter) => { const r = await app.api.get<{ value: Follow[] }>(`${F}/follow-ups?${filter}`); return { rows: r.value, count: r.value.length }; }, empty: "Nichts offen.",
    columns: [{ title: "Fällig", width: 12, get: (f) => stamp(f.dueAt), tone: (f) => (f.status === "open" && Date.parse(f.dueAt) < Date.now() ? S.bad : undefined) }, { title: "Art", width: 13, get: (f) => (f.kind === "callback" ? "Rückruf" : "Wiedervorlage") }, { title: "Worum", width: 2, grow: true, get: (f) => f.subject }, { title: "Wer", width: 1, grow: true, get: who }, { title: "Telefon", width: 16, get: (f) => f.phone }, { title: "Vers.", width: 5, right: true, get: (f) => (f.attempts ? String(f.attempts) : "") }],
    open: (f) => (f.taskId ? open(app, "ticket", f.taskId) : f.partnerId ? open(app, "partner", f.partnerId) : app.message(f.subject, [who(f), f.phone, f.result].filter(Boolean).join("\n") || "Keine weiteren Angaben.")),
    actions: write ? [
      { key: "f2", label: "Neu", free: true, run: async (_f, view) => { if (await newFollowUp(app)) await view.load(app, true); } },
      { key: "f3", label: "Erledigt", run: async (f, view) => { if (await ask(app, null, f.subject, [{ key: "result", label: "Ergebnis", kind: "long" }], "Erledigt.", (v) => act(f, "POST", "/close", { status: "done", ...(v.result ? { result: v.result } : {}) }), "Erledigen")) await view.load(app, true); } },
      { key: "f4", label: "Verschieben", run: async (f, view) => { if (await ask(app, null, f.subject, dueFields(), "Verschoben.", (v) => act(f, "PATCH", "", { dueAt: due(v) }), "Verschieben")) await view.load(app, true); } },
      { key: "f6", label: "Nicht erreicht", run: async (f, view) => { const callId = crypto.randomUUID(); if (f.kind !== "callback") return app.say("Das ist kein Rückruf.", "bad"); if (await ask(app, null, `Nicht erreicht: ${f.subject}`, [...dueFields(), { key: "note", label: "Notiz", max: 500 }], "Versuch festgehalten.", (v) => act(f, "POST", "/attempt", { callId, dueAt: due(v), ...(v.note ? { note: v.note } : {}) }))) await view.load(app, true); } },
    ] : [],
  });
}
const dueFields = () => [{ key: "day", label: "Tag", kind: "date" as const, required: true, value: today(1) }, { key: "clock", label: "Uhrzeit", required: true, max: 5, value: "9:00" }];
const due = (v: Record<string, unknown>): string => { const at = moment(str(v.day), str(v.clock)); if (!at) throw new ServerError(0, "VALIDATION", "Bitte prüfen.", [{ field: "clock", code: "TIME", message: "Uhrzeit wie 9 oder 9:30." }]); return at; };
export const newFollowUp = (app: App, to: { taskId?: string; partner?: { id: string; name: string }; person?: string; phone?: string } = {}) => ask(app, null, "Rückruf oder Wiedervorlage", [{ key: "kind", label: "Art", kind: "select", required: true, options: [{ id: "callback", name: "Rückruf" }, { id: "reminder", name: "Wiedervorlage" }] }, { key: "subject", label: "Worum geht es?", required: true, max: 200 }, { key: "partnerId", label: "Kunde", kind: "lookup", find: customers(app), ...(to.partner ? { value: to.partner.id, shown: to.partner.name } : {}) }, { key: "person", label: "Name", max: 200, value: to.person }, { key: "phone", label: "Telefon", max: 50, value: to.phone }, ...dueFields(), { key: "assigneeId", label: "Zuständig", kind: "lookup", find: agents(app) }], "Vorgemerkt.", (v) => app.api.call("POST", `${F}/follow-ups`, { kind: v.kind, subject: v.subject, dueAt: due(v), ...(to.taskId ? { taskId: to.taskId } : {}), ...Object.fromEntries(["partnerId", "person", "phone", "assigneeId"].filter((x) => v[x]).map((x) => [x, v[x]])) }), "Vormerken");
