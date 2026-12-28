import type Dialog from "sap/m/Dialog";
import type Control from "sap/ui/core/Control";
import orderFormatter from "../model/orderFormatter";
import { ApiError, request } from "../service/Api";
import { addDays, berlinAt, berlinDay, berlinTime } from "../service/dates";
import FinanceBase from "./FinanceBase";

const W = "/api/v1/worktime";
type State = "out" | "in" | "break";
interface Hint { code: string; minutes?: number; limit?: number }
interface Row { day: string; shiftId: string | null; startedAt: string | null; endedAt: string | null; breakMinutes: number; workMinutes: number | null; running: boolean; corrected: boolean; note: string; part: string; span: string; missing: boolean; hints: Hint[] }
interface Now { state: State; shiftId?: string; since?: string; breakSince?: string | null; workMinutes?: number; breakMinutes?: number; forgotten?: boolean }
interface Sums { target: number; work: number; break: number; balance: number }
interface Month {
	person: { id: string; name: string }; month: string; etag: string; status: string; over: boolean; ready: boolean; started: boolean; through: string | null; totals: Sums; account: { carry: number; paidOut: number; balance: number } | null; payouts: Payout[]; rule: Rule | null; outlook: Outlook[]; reductions: Reduction[]; rows: Row[]; average: Hint | null; hintsOff: boolean;
	event: { kind: string; at: string; by: string; reason: string } | null; settings: { hints: boolean; hintsNote: string; plannedBreak: number; openingMinutes: number; openingFixed: boolean; leftOn: string | null; version: number } | null; can: Record<string, boolean>; now: Now | null;
}
interface Outlook { kind: "cap" | "expiry"; month: string; minutes: number }
interface Reduction { kind: "cap" | "expiry"; minutes: number; limit: number | null; origin: string | null; after: number | null; withdrawn: boolean }
interface Rule { cap: { cut: boolean; minutes: number } | null; expiry: { months: number } | null }
interface Payout { id: string; day: string; minutes: number; note: string; by: string; withdrawnReason: string }
interface Person extends Sums { account: number; outlook: Outlook[]; id: string; name: string; started: boolean; status: string; running: boolean; hints: number }
interface Times { from: string; to: string }
interface Detail extends Times2 { id: string; day: string; version: number; stamps: { kind: string; at: string; receivedAt: string | null }[]; corrections: (Times2 & { removed: boolean; reason: string; at: string; by: string })[] }
interface Times2 { startedAt: string; endedAt: string | null; breaks: Times[] }
interface Entry { id: string; version: number; userId: string; edit: boolean; running: boolean; day: string; from: string; to: string; next: string; breaks: Times[]; reason: string; known: string[]; history: { title: string; text: string }[]; title: string }

const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
const signed = (minutes: number) => `${minutes > 0 ? "+" : minutes < 0 ? "−" : ""}${clock(Math.abs(minutes))}`;
/** „+12:30“, „-3“ oder „4:15“ in Minuten; null, wenn es keine Dauer ist */
const duration = (value: string) => { const m = /^([+\-−]?)(\d{1,3})(?::([0-5]\d))?$/.exec(value.trim()); return m ? (m[1] === "-" || m[1] === "−" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : null; };
/** Diese Hinweise sind mögliche Verstöße; die übrigen nur zur Kenntnis */
const SERIOUS = ["BREAK_SHORT", "BREAK_LATE", "DAY_MAX", "REST_SHORT", "WEEK_MAX", "AVERAGE_OVER"];

/**
 * Arbeitszeit: jetziger Stand mit Stempeln, darunter der Monat. Die Leitung sieht zusätzlich andere Personen.
 * @namespace nexora.web.controller
 */
export default class Worktime extends FinanceBase {
	private ticker: ReturnType<typeof setInterval>;
	private month = "";

	onInit() {
		const lead = this.may("worktime.manage");
		this.setJson("w", { lead, people: [], user: "", data: null, now: null, rows: [], payouts: [], overview: [], busy: false, current: true, monthText: "" });
		this.onRoute("worktime", (_a, q) => {
			this.month = /^20\d\d-(0[1-9]|1[0-2])$/.test(q.month ?? "") ? q.month : berlinDay().slice(0, 7);
			this.json("w").setProperty("/user", lead ? q.user ?? (this.may("worktime.own") ? this.session().id : "all") : this.session().id);
			void this.load();
		});
		// Laufende Zeit fortschreiben, ohne den Server zu fragen
		this.ticker = setInterval(() => this.showNow(), 30_000);
	}
	onExit() { clearInterval(this.ticker); }

	private data() { return this.json("w").getProperty("/data") as Month; }
	private user() { return this.json("w").getProperty("/user") as string; }
	private go(month: string, user = this.user()) { this.router().navTo("worktime", { "?query": { month, ...(user === this.session().id ? {} : { user }) } }, true); }
	onShift(event: { getSource(): Control }) {
		const [year, month] = this.month.split("-").map(Number), d = new Date(Date.UTC(year, month - 1 + Number(event.getSource().data("by")), 1));
		this.go(d.toISOString().slice(0, 7));
	}
	onPerson() { this.go(this.month); }
	onOpenPerson(event: { getSource(): Control }) { this.go(this.month, this.row<Person>(event, "w").id); }

	private async load() {
		const model = this.json("w"), { month } = this, user = this.user(), lead = this.may("worktime.manage");
		this.patch(model, { busy: true, current: month >= berlinDay().slice(0, 7), monthText: this.monthName(month) });
		await this.run(async () => {
			const [data, overview] = await Promise.all([
				user === "all" ? null : request<Month>("GET", `${W}?month=${month}&userId=${user}`),
				lead ? request<{ value: Person[] }>("GET", `${W}/overview?month=${month}`) : null
			]);
			if (month !== this.month || user !== this.user()) return; // inzwischen weitergeblättert
			const own = this.session().id, people = (overview?.value ?? []).map((p) => ({ key: p.id, text: p.name }));
			if (data && !people.some((p) => p.key === user)) people.push({ key: user, text: data.person.name });
			this.patch(model, {
				people: [...people.filter((p) => p.key === own), { key: "all", text: this.text("wt.all") }, ...people.filter((p) => p.key !== own)], data, loadedAt: Date.now(),
				overview: (overview?.value ?? []).map((p) => ({
					...p, targetText: p.started ? clock(p.target) : "–", workText: p.started ? clock(p.work) : "–", balanceText: p.started ? signed(p.balance) : "–", accountText: p.started ? signed(p.account) + (p.outlook.some((o) => o.kind === "cap") ? ` (${this.text("wt.overLimit")})` : "") : "–", accountState: p.outlook.some((o) => o.kind === "cap") ? "Warning" : "None", hintsText: p.hints ? String(p.hints) : "–",
					statusText: this.text(p.started ? `wt.status.${p.status}` : "wt.none"), statusState: p.status === "closed" ? "Success" : p.status === "confirmed" ? "Information" : "None"
				})),
				...(data ? this.present(data) : { balance: "", account: "", stateText: "", average: "", rows: [], payouts: [], reductions: [], outlook: "" })
			});
			this.showNow();
		});
		model.setProperty("/busy", false);
	}
	private monthName(month: string) { return new Intl.DateTimeFormat(document.documentElement.lang || "de", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`)); }

	private hint(h: Hint) {
		const hours = ["REST_SHORT", "AVERAGE_OVER"].includes(h.code) ? clock(h.minutes ?? 0) : String(h.minutes ?? ""), limit = h.limit ?? 0;
		return this.text(`wt.hint.${h.code}`, [hours, String(h.code === "BREAK_SHORT" ? limit : limit / 60)]);
	}
	/** Uhrzeit; liegt sie an einem anderen Tag als erwartet, mit Datum */
	private time(at: string | null, day: string) { return !at ? "" : berlinDay(0, at) === day ? berlinTime(at) : `${berlinTime(at)} (${orderFormatter.shortDay(berlinDay(0, at))})`; }
	private present(m: Month) {
		const t = m.totals, e = m.event, by = e ? [e.by, this.ff.dateTime(e.at)] : [], cut = m.reductions.filter((r) => !r.withdrawn).reduce((n, r) => n + r.minutes, 0);
		const state = m.status !== "open" ? m.status : e?.kind === "changed" || e?.kind === "reopened" ? e.kind : "";
		return {
			balance: m.through ? this.text("wt.balanceLine", [clock(t.target), clock(t.work), clock(t.break), signed(t.balance), orderFormatter.shortDay(m.through)]) : "",
			account: m.account ? [this.text(m.account.paidOut ? "wt.accountPaid" : "wt.accountLine", [signed(m.account.carry), signed(m.account.balance), clock(m.account.paidOut)]), cut && this.text("wt.accountCut", [clock(cut)])].filter(Boolean).join(" ") : "",
			outlook: m.outlook.length ? [...m.outlook.map((o) => this.text(o.kind === "expiry" ? "wt.outlook.expiry" : m.rule!.cap!.cut ? "wt.outlook.cut" : "wt.outlook.report", [clock(o.minutes), this.monthName(o.month), clock(m.rule?.cap?.minutes ?? 0)])), this.text("wt.overtimeLegal")].join("\n") : "",
			reductions: m.reductions.map((r) => ({ text: [this.text(`wt.reduction.${r.kind}${r.after === 1 ? "One" : ""}`, r.kind === "cap" ? [clock(r.minutes), clock(r.limit!)] : [clock(r.minutes), this.monthName(r.origin!), String(r.after)]), r.withdrawn && this.text("wt.reductionWithdrawn")].filter(Boolean).join(" · ") })),
			payouts: m.payouts.map((o) => ({ ...o, text: [this.text("wt.payoutLine", [orderFormatter.shortDay(o.day), clock(o.minutes), o.by]), o.note, o.withdrawnReason && this.text("wt.payoutWithdrawn", [o.withdrawnReason])].filter(Boolean).join(" · ") })),
			stateText: state ? [this.text(`wt.state.${state}`, by), e!.reason].filter(Boolean).join(" ") : "",
			stateType: state === "closed" || state === "confirmed" ? "Success" : "Warning",
			average: m.average ? this.hint(m.average) : "",
			rows: m.rows.map((r) => ({
				...r, open: !!r.shiftId || m.can.edit, dayText: orderFormatter.shortDay(r.day), in: this.time(r.startedAt, r.day) || "–", out: r.running ? this.text("wt.running") : this.time(r.endedAt, r.day) || "–",
				break: r.shiftId ? clock(r.breakMinutes) : "–", work: r.shiftId && r.workMinutes !== null ? clock(r.workMinutes) : "–",
				short: r.shiftId && r.workMinutes !== null ? this.text("wt.short", [clock(r.workMinutes), clock(r.breakMinutes)]) : "",
				hint: [r.note && this.text(`wt.note.${r.note}`) + (r.part && ` (${this.text(`fs.part.${r.part}`)})`) + (r.span && ` (${r.span})`), r.missing && this.text("wt.none"), ...r.hints.map((h) => this.hint(h)), r.corrected && this.text("wt.corrected")].filter(Boolean).join("\n"),
				hintState: r.hints.some((h) => SERIOUS.includes(h.code)) ? "Warning" : r.missing || r.hints.length ? "Information" : "None"
			}))
		};
	}
	private showNow() {
		const model = this.json("w"), now = (model.getProperty("/data") as Month | null)?.now;
		if (!now) { model.setProperty("/now", null); return; }
		const elapsed = Math.floor((Date.now() - (model.getProperty("/loadedAt") as number)) / 60_000), since = now.state === "break" ? now.breakSince! : now.since!;
		model.setProperty("/now", {
			state: now.state, forgotten: now.forgotten, text: now.state === "out" ? this.text("wt.now.out") : this.text(`wt.now.${now.state}`, [this.time(since, berlinDay())]),
			detail: now.state === "out" || now.forgotten ? "" : this.text("wt.now.detail", [clock(now.workMinutes! + (now.state === "in" ? elapsed : 0)), clock(now.breakMinutes! + (now.state === "break" ? elapsed : 0))])
		});
	}

	async onStamp(event: { getSource(): Control }) {
		const kind = String(event.getSource().data("kind"));
		if (await this.run(() => request("POST", `${W}/stamps`, { kind }))) this.toast(`wt.done.${kind}`);
		// Auch nach einem Fehler: Vielleicht wurde an einem anderen Gerät gestempelt
		await this.load();
	}

	// ── Nachtragen und korrigieren ──
	onAdd() { void this.openEntry(null, this.month === berlinDay().slice(0, 7) ? berlinDay() : `${this.month}-01`); }
	onRow(event: { getSource(): Control }) { const r = this.row<Row>(event, "w"); void this.openEntry(r.shiftId, r.day); }
	onLate() { void this.openEntry(this.data().now!.shiftId!, berlinDay()); }
	private async openEntry(id: string | null, day: string) {
		const { can, person } = this.data();
		await this.run(async () => {
			const d = id ? await request<Detail>("GET", `${W}/shifts/${id}`) : null, base = d?.day ?? day, breaks = d?.breaks ?? [];
			const entry: Entry = {
				id: id ?? "", version: d?.version ?? 0, userId: person.id, edit: can.edit, running: !!d && !d.endedAt, day: base, from: d ? berlinTime(d.startedAt) : "", to: d?.endedAt ? berlinTime(d.endedAt) : "", next: "",
				breaks: breaks.map((b) => ({ from: berlinTime(b.from), to: berlinTime(b.to) })), reason: "", known: d ? [d.startedAt, d.endedAt, ...breaks.flatMap((b) => [b.from, b.to])].filter((x): x is string => !!x) : [],
				title: d ? `${this.text("wt.edit")} · ${orderFormatter.shortDay(base)}` : this.text("wt.add"),
				history: d ? [
					...d.stamps.map((s) => ({ title: `${this.text(`wt.${s.kind}`)} ${this.time(s.at, d.day)}`, text: s.receivedAt ? this.text("wt.stampedLater", [this.ff.dateTime(s.receivedAt)]) : this.text("wt.stamped") })),
					...d.corrections.map((c) => ({ title: c.removed ? this.text("wt.removed") : this.text("wt.set", [this.time(c.startedAt, d.day), this.time(c.endedAt, d.day) || "–", c.breaks.map((b) => `${berlinTime(b.from)}–${berlinTime(b.to)}`).join(", ") || "–"]), text: `${c.by}, ${this.ff.dateTime(c.at)}: ${c.reason}` }))
				] : []
			};
			this.setJson("x", entry);
			this.onEntryChange();
			await this.openDialog("WorktimeEntry");
		});
	}
	private entry() { return this.json("x").getData() as Entry; }
	/** Endet die Schicht vor ihrem Beginn, liegt das Ende am Folgetag; das steht dann dabei. */
	onEntryChange() {
		const x = this.entry();
		this.json("x").setProperty("/next", x.day && x.from && x.to && x.to < x.from ? this.text("wt.nextDay", [orderFormatter.shortDay(addDays(x.day, 1))]) : "");
	}
	onBreakAdd() { const x = this.entry(); this.json("x").setProperty("/breaks", [...x.breaks, { from: "", to: "" }]); }
	onBreakRemove(event: { getSource(): Control }) { const b = this.row<Times>(event, "x"), x = this.entry(); this.json("x").setProperty("/breaks", x.breaks.filter((y) => y !== b)); }

	private need(...fields: [string, unknown][]) {
		const errors = fields.filter(([, v]) => !String(v ?? "").trim()).map(([target]) => ({ code: "REQUIRED", message: this.text("fin.required"), target }));
		if (errors.length) throw new ApiError(422, "VALIDATION", errors[0].message, errors);
	}
	private async submit(action: (x: Entry) => Promise<unknown>) {
		const dialog = this.byId("worktimeEntry") as Dialog;
		(document.activeElement as HTMLElement | null)?.blur(); // letzte Eingabe übernehmen
		if (!(await this.run(() => action(this.entry()), dialog))) return;
		dialog.close();
		this.toast();
		await this.load();
	}
	async onEntrySave() {
		await this.submit(async (x) => {
			this.need(["day", x.day], ["startedAt", x.from], ...(x.running ? [] : [["endedAt", x.to] as [string, unknown]]), ["reason", x.reason]);
			// Unveränderte Uhrzeiten behalten ihre Sekunden, sonst entstünden scheinbare Überschneidungen
			const at = (time: string) => { const day = time < x.from ? addDays(x.day, 1) : x.day; return x.known.find((k) => berlinDay(0, k) === day && berlinTime(k) === time) ?? berlinAt(day, time); };
			const body = { startedAt: at(x.from), endedAt: x.to ? at(x.to) : null, breaks: x.breaks.filter((b) => b.from && b.to).map((b) => ({ from: at(b.from), to: at(b.to) })), reason: x.reason };
			if (x.breaks.some((b) => !b.from !== !b.to)) throw new ApiError(422, "VALIDATION", this.text("wt.breakIncomplete"));
			await (x.id ? request("PUT", `${W}/shifts/${x.id}`, body, { "If-Match": `W/"${x.version}"` }) : request("POST", `${W}/shifts`, { ...body, userId: x.userId }));
		});
	}
	async onEntryRemove() {
		await this.submit(async (x) => {
			this.need(["reason", x.reason]);
			await request("POST", `${W}/shifts/${x.id}/remove`, { reason: x.reason }, { "If-Match": `W/"${x.version}"` });
		});
	}

	// ── Monat ──
	private step(action: string, reason = "") {
		const m = this.data();
		return request("POST", `${W}/months/${m.person.id}/${m.month}/${action}`, { reason }, { "If-Match": `W/"${m.etag}"` });
	}
	private async finish(done: Promise<boolean>) { if (await done) { this.toast(); await this.load(); } }
	async onConfirm() {
		const t = this.data().totals;
		if (await this.confirm(this.text("wt.confirmText", [this.monthName(this.month), clock(t.work), signed(t.balance)]), this.text("wt.confirm"))) await this.finish(this.run(() => this.step("confirm")));
	}
	async onCloseMonth() {
		const m = this.data(), name = [m.person.name, this.monthName(this.month)];
		// Was der Abschluss kürzt, steht vor dem Bestätigen da
		const due = m.outlook.filter((o) => o.month === m.month && (o.kind === "expiry" || m.rule!.cap!.cut)).reduce((n, o) => n + o.minutes, 0), cuts = due ? ` ${this.text("wt.closeCuts", [clock(due)])} ${this.text("wt.overtimeLegal")}` : "";
		if (m.status === "confirmed") { if (await this.confirm(this.text("wt.closeText", name) + cuts, this.text("wt.close"))) await this.finish(this.run(() => this.step("close"))); }
		else await this.finish(this.ask({ title: this.text("wt.close"), saveText: this.text("wt.close"), data: { hint: this.text("wt.closeUnconfirmed", name) + cuts, reason: "" }, fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "reason", label: "wt.reason", type: "area", required: true, maxLength: 500 }], save: (v) => this.step("close", v.reason as string) }));
	}
	onReopen() { void this.finish(this.reason(this.text("wt.reopen"), (reason) => this.step("reopen", reason), "wt.reason")); }
	onPayout() {
		const { person, account } = this.data(), today = berlinDay(), end = addDays(`${new Date(Date.UTC(Number(this.month.slice(0, 4)), Number(this.month.slice(5)), 1)).toISOString().slice(0, 10)}`, -1);
		void this.finish(this.ask({
			title: `${this.text("wt.payout")} · ${person.name}`, saveText: this.text("wt.payoutSave"), data: { info: this.text("wt.payoutInfo", [clock(account!.balance)]), minutes: "", day: end < today ? end : today, note: "" },
			fields: [{ name: "info", label: "fin.important", type: "strip", hint: "info" }, { name: "minutes", label: "wt.payoutHours", hint: "wt.payoutHint", required: true, maxLength: 6 }, { name: "day", label: "wt.payoutDay", type: "date", required: true }, { name: "note", label: "wt.payoutNote", maxLength: 500 }],
			save: (v) => {
				const minutes = duration(v.minutes as string) ?? 0;
				if (minutes <= 0) throw new ApiError(422, "VALIDATION", this.text("wt.payoutWrong"), [{ code: "INVALID_VALUE", message: this.text("wt.payoutWrong"), target: "minutes" }]);
				return request("POST", `${W}/payouts`, { userId: person.id, day: v.day, minutes, note: v.note });
			}
		}));
	}
	onPayoutWithdraw(event: { getSource(): Control }) {
		const { id } = this.row<Payout>(event, "w");
		void this.finish(this.reason(this.text("wt.withdraw"), (reason) => request("POST", `${W}/payouts/${id}/withdraw`, { reason }), "wt.reason"));
	}
	onSettings() {
		const { person, settings: s } = this.data();
		void this.finish(this.ask({
			title: `${this.text("wt.settings")} · ${person.name}`, data: { off: !s!.hints, hintsNote: s!.hintsNote, plannedBreak: String(s!.plannedBreak), opening: s!.openingMinutes ? signed(s!.openingMinutes) : "", leftOn: s!.leftOn ?? "" },
			fields: [
				{ name: "plannedBreak", label: "wt.plannedBreak", type: "select", options: [...new Set([0, 15, 30, 45, 60, 75, 90, 120, s!.plannedBreak])].sort((a, b) => a - b).map((n) => ({ key: String(n), text: n ? this.text("wt.minutes", [String(n)]) : this.text("wt.noBreak") })) },
				...(s!.openingFixed ? [] : [{ name: "opening", label: "wt.opening", hint: "wt.openingHint", maxLength: 7 }]),
				{ name: "leftOn", label: "wt.leftOn", type: "date", hint: "wt.leftOnHint" },
				{ name: "off", label: "wt.hintsLabel", type: "check", hint: "wt.hintsSwitch" }, { name: "hintsNote", label: "wt.hintsNote", maxLength: 500, visible: "${r>/off} === true" }
			],
			save: (v) => {
				const opening = duration((v.opening as string) || "0");
				if (opening === null) throw new ApiError(422, "VALIDATION", this.text("wt.openingWrong"), [{ code: "INVALID_VALUE", message: this.text("wt.openingWrong"), target: "opening" }]);
				return request("PUT", `${W}/people/${person.id}`, { hints: !v.off, hintsNote: v.off ? v.hintsNote : "", plannedBreak: Number(v.plannedBreak), leftOn: (v.leftOn as string) || null, ...(s!.openingFixed ? {} : { openingMinutes: opening }) }, { "If-Match": `W/"${String(s!.version)}"` });
			}
		}));
	}
	onExport() { const user = this.user(); void this.openFile(`${W}/export?month=${this.month}${user === "all" ? "&all=true" : `&userId=${user}`}`); }
}
