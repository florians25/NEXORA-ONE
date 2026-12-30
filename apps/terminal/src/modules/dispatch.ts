import { today, type App, type View } from "../app.ts";
import { berlinDay, day, minutes, monday, plusDays, str, time, weekday } from "../format.ts";
import type { Key } from "../keys.ts";
import { printOut } from "../output.ts";
import { fit, S, type Screen, type Style } from "../screen.ts";
import { open } from "./open.ts";
import { plan } from "./orders.ts";

interface Tech { id: string; name: string; absences: { from?: string; to?: string; startsOn?: string; endsOn?: string }[]; capacityMinutes: number; plannedMinutes: number }
interface Visit { id: string; orderId: string; startsAt: string; endsAt: string; number: string; title: string; partner: string; city: string | null; status: string; note: string; technicianIds: string[] }
interface Waiting { id: string; number: string; title: string; partner: string; plannedMinutes: number; dueOn: string | null }
interface Plan { technicians: Tech[]; appointments: Visit[]; unscheduled: Waiting[]; holidays: string[] }
type Entry = { visit: Visit; waiting?: undefined } | { waiting: Waiting; visit?: undefined };

/** Einsatzplan: Woche als Tafel je Techniker, Tag als Zeitstrahl; darunter, was noch keinen Termin hat */
class DispatchView implements View {
  title = "Einsatzplan"; date: string; week = true; plan: Plan | null = null; at = 0; done?: (r: unknown) => void;
  constructor(date: string) { this.date = date; }
  private get from() { return this.week ? monday(this.date) : this.date; }
  private get days() { return Array.from({ length: this.week ? 7 : 1 }, (_, i) => plusDays(this.from, i)); }
  private get visits(): Visit[] { return (this.plan?.appointments ?? []).filter((v) => v.status !== "cancelled").sort((a, b) => a.startsAt.localeCompare(b.startsAt)); }
  private get entries(): Entry[] { return [...this.visits.map((visit) => ({ visit })), ...(this.plan?.unscheduled ?? []).map((waiting) => ({ waiting }))]; }
  async load(app: App) { const r = await app.run(() => app.api.get<Plan>(`/api/v1/dispatch?from=${this.from}&days=${this.days.length}`)); if (r) { this.plan = r; this.at = Math.max(0, Math.min(this.at, this.entries.length - 1)); app.draw(); } }
  keys() { return [{ key: "enter", label: "Öffnen" }, { key: "f2", label: this.week ? "Tag" : "Woche" }, { key: "f3", label: "Planen" }, { key: "f4", label: "Heute" }, { key: "+/-", label: this.week ? "Woche weiter" : "Tag weiter" }, { key: "f5", label: "Neu laden", minor: true }, { key: "f12", label: "Drucken" }, { key: "esc", label: "Zurück" }]; }
  draw(s: Screen) {
    const h = s.height - 3, days = this.days, p = this.plan, entry = this.entries[this.at];
    s.box(0, 1, s.width, h, S.frame, this.week ? `Woche ${day(days[0])} bis ${day(days[6])}` : `${weekday(this.date)} ${day(this.date)}`);
    if (!p) return;
    const name = s.width < 100 ? 11 : 16, body = s.width - 3 - name;
    let y = 3;
    const limit = h - 9;
    if (this.week) {
      const w = Math.floor(body / 7), rest = body - w * 7;
      days.forEach((d, i) => { s.put(2 + name + i * w, 2, fit(` ${weekday(d)} ${day(d).slice(0, 6)}`, w), p.holidays.includes(d) || i > 4 ? S.dim : d === today() ? S.good : S.head); });
      s.put(1, 2, fit("Techniker", name), S.head); s.rule(0, 3, s.width, S.frame); y = 4;
      for (const t of p.technicians) {
        const cells = days.map((d) => this.visits.filter((v) => v.technicianIds.includes(t.id) && berlinDay(v.startsAt) === d)), rows = Math.max(2, ...cells.map((c) => c.length));
        if (y + rows > limit) { s.put(2, limit, "Weitere Techniker: F2 zeigt den Tag oder das Fenster vergrößern.", S.strong); break; }
        s.put(2, y, fit(t.name, name - 1), S.text); s.put(2, y + 1, fit(`${minutes(t.plannedMinutes)}/${minutes(t.capacityMinutes)}`, name - 1), S.dim);
        cells.forEach((c, i) => { s.put(1 + name + i * w, y, "│".padEnd(1), S.frame); c.slice(0, rows).forEach((v, n) => { const style: Style = v === entry?.visit ? S.select : S.good; s.put(2 + name + i * w, y + n, fit(w >= 14 ? `${time(v.startsAt)} ${v.number}` : `${time(v.startsAt).slice(0, 2)}h${v.number.slice(-Math.max(4, w - 4))}`, w - 1 + (i === 6 ? rest : 0)), style); }); });
        y += rows; for (let i = 0; i < 7; i++) for (let n = 1; n < rows; n++) s.put(1 + name + i * w, y - rows + n, "│", S.frame);
      }
    } else {
      // Ein Zeichen je Viertelstunde, wenn der Platz reicht, sonst je halbe
      const start = 6, hours = 14, per = Math.max(2, Math.min(8, Math.floor(body / hours))), pos = (at: string) => { const [hh, mm] = time(at).split(":").map(Number); return Math.max(0, Math.min(hours * per, Math.round((hh! + mm! / 60 - start) * per))); };
      for (let i = 0; i < hours; i++) s.put(2 + name + i * per, 2, fit(String(start + i).padStart(2, "0"), per), S.head);
      s.rule(0, 3, s.width, S.frame); y = 4;
      for (const t of p.technicians) {
        if (y + 1 > limit) { s.put(2, limit, "Weitere Techniker: Fenster vergrößern.", S.strong); break; }
        s.put(2, y, fit(t.name, name - 1), S.text); s.put(2 + name, y, Array.from({ length: hours }, () => "·".padEnd(per)).join(""), S.dim);
        for (const v of this.visits.filter((x) => x.technicianIds.includes(t.id))) { const a = pos(v.startsAt), b = Math.max(a + 1, pos(v.endsAt)); s.put(2 + name + a, y, fit(` ${v.number} ${v.title}`, b - a), v === entry?.visit ? S.focus : S.select); }
        y += 2;
      }
    }
    // Unten die Liste: hier wandert die Markierung
    const top = Math.max(y + 1, Math.min(limit + 1, h - 9)), room = h - top - 1, list = this.entries, from = Math.max(0, Math.min(this.at - Math.floor(room / 2), list.length - room));
    s.rule(0, top - 1, s.width, S.frame); s.put(2, top - 1, ` Termine ${this.visits.length}, ohne Termin ${p.unscheduled.length} `, S.strong);
    if (!list.length) s.put(2, top, "Nichts geplant und nichts offen.", S.dim);
    list.slice(from, from + room).forEach((e, i) => {
      const focus = from + i === this.at, v = e.visit, left = v ? `${weekday(berlinDay(v.startsAt))} ${day(berlinDay(v.startsAt)).slice(0, 6)} ${time(v.startsAt)}-${time(v.endsAt)}` : `offen${e.waiting!.dueOn ? `, fällig ${day(e.waiting!.dueOn).slice(0, 6)}` : ""}`, x = v ?? e.waiting!, style = focus ? S.select : v ? S.text : S.strong;
      if (focus) s.fill(1, top + i, s.width - 2, 1, S.select);
      s.put(2, top + i, fit(left, 22), style); s.put(25, top + i, fit(x.number, 8), style); s.put(34, top + i, fit(`${x.title} - ${x.partner}${v?.city ? `, ${v.city}` : ""}`, s.width - 37), style);
    });
  }
  async key(k: Key, app: App) {
    const e = this.entries[this.at], move = (n: number) => { this.date = plusDays(this.date, n * (this.week ? 7 : 1)); return this.load(app); };
    switch (k.name) {
      case "esc": return app.close(this);
      case "down": this.at = Math.min(this.entries.length - 1, this.at + 1); return;
      case "up": this.at = Math.max(0, this.at - 1); return;
      case "pagedown": this.at = Math.min(this.entries.length - 1, this.at + 8); return;
      case "pageup": this.at = Math.max(0, this.at - 8); return;
      case "right": case "+": return move(1);
      case "left": case "-": return move(-1);
      case "f2": if (this.week && e?.visit) this.date = berlinDay(e.visit.startsAt); this.week = !this.week; return this.load(app);
      case "f4": this.date = today(); return this.load(app);
      case "f5": return this.load(app);
      case "enter": if (e) { await open(app, "order", e.visit?.orderId ?? e.waiting!.id); await this.load(app); } return;
      case "f3": if (!app.api.may("schedule.write")) return app.say("Dafür fehlt das Recht zum Planen.", "bad"); if (e?.waiting) { if (await plan(app, e.waiting.id, `${e.waiting.number} ${e.waiting.title}`, e.waiting.plannedMinutes)) await this.load(app); } else app.say("Einen offenen Auftrag markieren. Termine verschiebt Enter, Reiter Termine.", "bad"); return;
      case "f12": return printOut(app, [{ name: "Einsatzplan", paper: () => ({ title: "Einsatzplan", refs: [["Von", day(this.days[0])], ["Bis", day(this.days[this.days.length - 1])]], blocks: [
        ...this.days.flatMap((d) => { const list = this.visits.filter((v) => berlinDay(v.startsAt) === d); return list.length ? [{ head: `${weekday(d)} ${day(d)}` }, { table: [{ title: "Zeit", width: 11 }, { title: "Techniker", width: 16 }, { title: "Auftrag", width: 8 }, { title: "Titel und Kunde", width: 1, grow: true }], rows: list.map((v) => ({ cells: [`${time(v.startsAt)}-${time(v.endsAt)}`, v.technicianIds.map((id) => str(this.plan?.technicians.find((t) => t.id === id)?.name)).join(", "), v.number, v.title], more: [v.partner, v.city, v.note].filter(Boolean).join(", ") })) }] : []; }),
        ...(this.plan?.unscheduled.length ? [{ head: "Noch ohne Termin" }, { table: [{ title: "Auftrag", width: 8 }, { title: "Titel", width: 1, grow: true }, { title: "Kunde", width: 1, grow: true }, { title: "Fällig", width: 10 }], rows: this.plan.unscheduled.map((w) => ({ cells: [w.number, w.title, w.partner, day(w.dueOn)] })) }] : []),
      ] }) }]);
    }
  }
}
export async function dispatch(app: App) { const v = new DispatchView(today()), closed = app.open(v); await v.load(app); await closed; }
