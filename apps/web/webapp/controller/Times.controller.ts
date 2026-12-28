import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { TimeEntry, TimeSegment } from "../model/orderTypes";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import OrderBase, { R } from "./OrderBase";
import { openRecord } from "./RecordDialog";

const ISO = /^\d{4}-\d\d-\d\d$/;
const add = (day: string, n: number) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** Montag der Woche */
const monday = (day: string) => add(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/**
 * @namespace nexora.web.controller
 */
export default class Times extends OrderBase {
	private entryId = "";

	onInit() {
		this.setJson("w", {
			tab: "week", from: monday(berlinDay()), to: "", user: this.session().id, own: true, days: [], entries: [], totals: {}, people: [], approvals: [], approvalTotals: {}, status: "recorded", period: "week", selected: 0,
			statuses: this.options("time.status.", ["recorded", "released", "rejected"]), periods: this.options("time.period.", ["week", "month"])
		});
		this.setJson("e", {});
		if (this.may("time.track")) this.timer().onChange(() => { if (this.getView()!.getDomRef()) void this.load(); });
		if (this.may("time.read")) request<{ value: object[] }>("GET", `${R}/time/people`).then(({ value }) => this.json("w").setProperty("/people", value), (e) => this.showError(e));
		this.router().getRoute("times")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const q = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			const all = this.may("time.read");
			const user = all && /^[0-9a-f-]{36}$/i.test(q.user ?? "") ? q.user : this.session().id;
			this.patchModel("w", {
				tab: q.tab === "approval" && all ? "approval" : "week", from: monday(ISO.test(q.from ?? "") ? q.from : berlinDay()), user, own: user === this.session().id,
				status: ["released", "rejected"].includes(q.status) ? q.status : "recorded", period: q.period === "month" ? "month" : "week", person: q.person ?? ""
			});
			void this.load();
		});
	}
	private w() { return this.json("w").getData() as Record<string, string>; }
	private range(): [string, string] {
		const { from, period } = this.w();
		return [from, add(from, period === "month" ? 27 : 6)];
	}
	private async load() {
		const { tab, from, user, status, person } = this.w();
		await this.run(async () => {
			if (tab === "approval") {
				const [start, end] = this.range();
				const list = await request<{ value: TimeEntry[]; totals: object }>("GET", `${R}/time-entries?from=${start}&to=${end}&status=${status}${person ? `&userId=${person}` : ""}`);
				(this.byId("approvals") as Table).removeSelections(true);
				this.patchModel("w", { approvals: list.value, approvalTotals: list.totals, selected: 0, to: end });
				this.refreshEntry(list.value);
			} else {
				const [days, list] = await Promise.all([
					request<{ value: { day: string }[] }>("GET", `${R}/time/days?from=${from}&userId=${user}`), request<{ value: TimeEntry[]; totals: object }>("GET", `${R}/time-entries?from=${from}&to=${add(from, 6)}&userId=${user}`)
				]);
				this.patchModel("w", { days: days.value.map((d) => ({ ...d, today: d.day === berlinDay() })), entries: list.value, totals: list.totals, to: add(from, 6) });
				this.refreshEntry(list.value);
			}
		});
	}
	/** Nach jeder Änderung steht im geöffneten Dialog wieder der tatsächliche Stand. */
	private refreshEntry(list: TimeEntry[]) {
		const entry = list.find((x) => x.id === this.entryId);
		if (entry) this.showEntry(entry);
		else if (this.entryId) { this.entryId = ""; (this.byId("timeEntry") as Dialog | undefined)?.close(); }
	}

	onFilterChange() {
		const { tab, from, user, status, period, person } = this.w();
		const query = { ...(tab === "approval" ? { tab, ...(status === "recorded" ? {} : { status }), ...(period === "week" ? {} : { period }), ...(person ? { person } : {}) } : user === this.session().id ? {} : { user }), ...(from === monday(berlinDay()) ? {} : { from }) };
		this.router().navTo("times", { "?query": query }, true);
	}
	onShift(event: Button$PressEvent) {
		const step = this.w().tab === "approval" && this.w().period === "month" ? 28 : 7;
		this.json("w").setProperty("/from", add(this.w().from, step * Number(event.getSource().data("by"))));
		this.onFilterChange();
	}
	onThisWeek() { this.json("w").setProperty("/from", monday(berlinDay())); this.onFilterChange(); }
	/** Dieselben Filter wie in der Liste */
	onExport() {
		const { tab, from, user, status, person } = this.w(), list = tab === "approval", who = list ? person : user;
		window.location.assign(`${R}/time-entries/export?from=${from}&to=${list ? this.range()[1] : add(from, 6)}${list ? `&status=${status}` : ""}${who ? `&userId=${who}` : ""}`);
	}
	onAddTime() { void this.addTime({ label: this.text("time.internal") }).then((saved) => { if (saved) void this.load(); }); }

	// ── Einzelne Buchung ──
	private showEntry(e: TimeEntry) {
		const own = e.userId === this.session().id;
		const approve = this.may("time.approve");
		const change = (approve || own && this.may("time.track")) && ["recorded", "rejected"].includes(e.status);
		this.json("e").setData({ ...e, change, release: approve && e.status === "recorded", withdraw: approve && e.status === "released", segments: e.segments.map((s) => ({ ...s, change: change && s.valid && !!s.endedAt })) });
	}
	onOpenEntry(event: ListItemBase$PressEvent) {
		const entry = event.getSource().getBindingContext("w")!.getObject() as TimeEntry;
		this.entryId = entry.id;
		this.showEntry(entry);
		void this.openDialog("TimeEntry");
	}
	onEntryClosed() { this.entryId = ""; }
	private entry() { return this.json("e").getData() as TimeEntry; }
	private async after(saved: Promise<boolean>) { if (await saved) await this.load(); }
	onEditEntry() { void this.after(this.editTime(this.entry())); }
	onCorrect(event: Button$PressEvent) { void this.after(this.correctTime(this.entry(), event.getSource().getBindingContext("e")!.getObject() as TimeSegment)); }
	onOpenTarget() {
		const e = this.entry();
		(this.byId("timeEntry") as Dialog).close();
		if (e.orderId) this.router().navTo("order", { id: e.orderId });
		else if (e.taskId) this.router().navTo("ticket", { id: e.taskId });
		else if (e.projectId) this.router().navTo("project", { id: e.projectId });
	}

	// ── Freigabe ──
	private decide(e: TimeEntry, decision: string, note = "") { return request("POST", `${R}/time-entries/${e.id}/decision`, { decision, note }, { "If-Match": `W/"${e.version}"` }); }
	private withNote(title: string, save: (note: string) => Promise<unknown>) {
		return this.after(openRecord(this, { title, saveText: title, data: { note: "" }, fields: [{ name: "note", label: "time.decisionNote", type: "area", required: true }], save: (v) => save(v.note as string) }));
	}
	onRelease() {
		const e = this.entry();
		// Auffällig lange Abschnitte verlangen eine bewusste Begründung
		if (e.implausible) void this.withNote(this.text("time.release"), (note) => this.decide(e, "release", note));
		else void this.after(this.run(async () => { await this.decide(e, "release"); this.toast(); }));
	}
	onReject() { const e = this.entry(); void this.withNote(this.text("time.reject"), (note) => this.decide(e, "reject", note)); }
	onWithdraw() { const e = this.entry(); void this.withNote(this.text("time.withdraw"), (note) => this.decide(e, "withdraw", note)); }
	private selection() { return (this.byId("approvals") as Table).getSelectedContexts().map((c) => c.getObject() as TimeEntry); }
	onSelect() { this.json("w").setProperty("/selected", this.selection().length); }
	async onReleaseSelected() {
		const chosen = this.selection();
		const failed: string[] = [];
		let done = 0;
		await this.run(async () => {
			// Einzeln, damit eine auffällige Buchung die übrigen nicht aufhält
			for (const e of chosen) {
				try { await this.decide(e, "release"); done++; }
				catch (error) {
					if (!(error instanceof ApiError)) throw error;
					failed.push(`${e.userName}, ${this.of.day(e.day)}: ${error.message}`);
				}
			}
		});
		const text = this.text("time.releasedCount", [String(done), String(chosen.length)]);
		if (failed.length) MessageBox.warning([text, ...failed].join("\n"));
		else if (done) this.toast();
		await this.load();
	}
}
