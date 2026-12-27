import type { IconTabBar$SelectEvent } from "sap/m/IconTabBar";
import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import type { MatrixCell } from "../control/Matrix";
import { cycleForm, statisticForm, type Catalog, type Cycle, type Statistic } from "./CtlAllocForms";
import CtlBase, { C } from "./CtlBase";
import { total } from "./FinanceBase";

interface Sums { overhead: string; internal: string; primary: string; steps: string[]; allocated: string; after: string }
interface Run { id: string; etag: string; month: string; revision: number; status: string; note: string; createdBy: string; createdAt: string; reversedBy: string; reversedAt: string | null; reverseReason: string; amount: string }
interface Bab { steps: { id: string; name: string }[]; rows: (Sums & { id: string | null; code: string; name: string; kind: string | null })[]; total: Sums }
interface Sheet { month: string; ended?: boolean; run: Run | null; drift?: { centers: number; amount: string } | null; problems?: { key: string; cycle: string; center: string; blocking: boolean }[]; cycles?: number; fingerprint?: string | null; lines: object[]; sheet: Bab }
interface Planned { year: number; plan: { name: string; revision: number } | null; problems: { key: string; cycle: string }[]; sheet: Bab }
const TABS = ["sheet", "plan", "cycles", "statistics", "runs"];

/**
 * Umlagen: Vorschau und festgeschriebener Lauf als Betriebsabrechnungsbogen, Zyklen, Kennzahlen und Läufe.
 * @namespace nexora.web.controller
 */
export default class CtlAllocations extends CtlBase {
	private catalog: Catalog | undefined;
	private saved = "";

	onInit() {
		this.setJson("d", { loading: true, columns: [], rows: [], kpis: [], lines: [], problems: [], plan: {}, cycles: [], statistics: [], runs: [], write: false });
		this.setJson("q", { month: "", tab: "sheet" });
		this.onRoute("ctlAllocations", (_args, query) => {
			this.json("q").setData({ month: this.monthOf(query), tab: TABS.includes(query.tab) ? query.tab : "sheet" });
			this.saved = query.run ?? "";
			void this.load();
		});
	}
	private month() { return this.json("q").getProperty("/month") as string; }
	protected applyPeriod() { this.router().navTo("ctlAllocations", { "?query": { month: this.month(), tab: this.json("q").getProperty("/tab") as string } }, true); }
	onMonth(event: Event<{ valid?: boolean }>) { if (event.getParameter("valid") !== false) this.applyPeriod(); }
	onTab(event: IconTabBar$SelectEvent) { this.json("q").setProperty("/tab", event.getParameter("key")); this.applyPeriod(); }
	private async load() {
		const model = this.json("d");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const [sheet, catalog, runs, planned] = await Promise.all([request<Sheet>("GET", this.saved ? `${C}/allocations/runs/${this.saved}` : `${C}/allocations?month=${this.month()}`), request<Catalog>("GET", `${C}/allocations/cycles`), request<{ value: Run[] }>("GET", `${C}/allocations/runs`), request<Planned>("GET", `${C}/allocations/plan?year=${this.month().slice(0, 4)}`)]);
			this.catalog = catalog;
			const name = (id: string) => { const x = catalog.centers.find((z) => z.id === id); return x ? `${x.code} ${x.name}` : ""; };
			this.patch(model, {
				...this.sheetView(sheet), plan: { ...this.matrixOf(planned.sheet), title: this.text("ctl.planSheetOf", [String(planned.year)]), info: planned.plan ? this.text("ctl.planSheetInfo", [planned.plan.name, String(planned.plan.revision)]) : this.text("ctl.noPlanYet"), problems: planned.problems.map((x) => ({ type: x.key === "hours" ? "Information" : "Warning", text: this.text(x.key === "hours" ? "ctl.problem.planHours" : "ctl.problem.basis", [x.cycle]) })) }, write: this.may("controlling.write"), runs: runs.value.map((r) => ({ ...r, monthText: this.ff.month(r.month) })), centersReady: catalog.centers.length > 1,
				cycles: catalog.value.map((x) => ({ ...x, sender: name(x.senderId), keyText: x.basis === "statistic" ? `${this.text("ctl.key.statistic")}: ${x.statistic}` : this.text(`ctl.key.${x.basis}`), receiverText: x.receivers.map((r) => `${name(r.costCenterId)}${r.percent ? ` (${this.cf.percent(r.percent)})` : ""}`).join(", "), validText: `${this.ff.month(x.validFrom)} – ${x.validTo ? this.ff.month(x.validTo) : "…"}` })),
				statistics: catalog.statistics.map((s) => { const latest = new Map([...s.values].sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1)).map((v) => [v.costCenterId, v])); return { ...s, valueText: [...latest].map(([id, v]) => `${name(id)}: ${v.value.replace(".", ",")}`).join(", "), since: [...latest.values()].map((v) => v.validFrom).sort().at(-1) ?? "" }; })
			});
		});
		model.setProperty("/loading", false);
	}
	private matrixOf(s: Bab) {
		const cells = (r: Sums): MatrixCell[] => [{ text: this.plain(r.overhead) }, { text: this.plain(r.internal) }, { text: this.plain(r.primary) }, ...r.steps.map((x) => ({ text: this.plain(x) === "–" ? "–" : this.cf.signed(x).replace(/\s?€/, "") })), { text: this.plain(r.after) }];
		return {
			columns: [{ key: "overhead", name: this.text("ctl.row.overhead") }, { key: "internal", name: this.text("ctl.row.labour_internal") }, { key: "primary", name: this.text("ctl.primary"), strong: true }, ...s.steps.map((x) => ({ key: x.id, name: x.name })), { key: "after", name: this.text("ctl.afterAllocation"), strong: true }],
			rows: s.rows.length ? [...s.rows.map((r) => ({ key: r.id ?? "none", name: r.id ? `${r.code} ${r.name}` : this.text("ctl.noCenter"), detail: r.kind ? this.text(`ctl.center.${r.kind}`) : "", press: !!r.id, cells: cells(r) })), { key: "sum", name: this.text("ctl.sum"), strong: true, cells: cells(s.total) }] : []
		};
	}
	private sheetView(s: Sheet) {
		const posted = s.run?.status === "posted", blocked = (s.problems ?? []).some((p) => p.blocking), problems = (s.problems ?? []).map((p) => ({ text: this.text(`ctl.problem.${p.key}`, [p.cycle, p.center]), type: p.blocking ? "Error" : "Warning" }));
		if (s.run === null && s.ended === false) problems.push({ text: this.text("ctl.problem.open"), type: "Information" });
		if (s.drift?.centers) problems.push({ text: this.text("ctl.problem.drift", [String(s.drift.centers), this.cf.signed(s.drift.amount)]), type: "Warning" });
		return {
			month: s.month, run: s.run, drift: s.drift ?? null, problems, lines: s.lines, fingerprint: s.fingerprint ?? null, saved: !!this.saved,
			canPost: !s.run && s.ended === true && !blocked && s.lines.length > 0, canReverse: posted, statusText: s.run ? this.text(posted ? "ctl.run.postedAs" : "ctl.run.reversedAs", [String(s.run.revision)]) : this.text("ctl.run.preview"), statusState: posted ? "Success" : s.run ? "Error" : "Information",
			byText: s.run ? this.text("ctl.run.by", [s.run.createdBy, this.ff.dateTime(s.run.createdAt)]) : "", sheetTitle: this.text("ctl.sheetOf", [this.ff.month(s.month)]),
			...this.matrixOf(s.sheet),
			kpis: [{ label: this.text("ctl.primary"), value: this.ff.money(s.sheet.total.primary), hint: this.text("ctl.primaryHint"), state: "None" }, { label: this.text("ctl.onMain"), value: this.ff.money(total(s.sheet.rows.filter((r) => r.kind === "main").map((r) => r.after))), hint: this.text("ctl.onMainHint"), state: "None" },
				{ label: this.text("ctl.rest"), value: this.ff.money(total(s.sheet.rows.filter((r) => r.kind === "auxiliary").map((r) => r.after))), hint: this.text("ctl.restHint"), state: "None" }]
		};
	}
	onCenter(event: Event<{ row: string }>) { this.router().navTo("ctlCenter", { id: event.getParameter("row")!, "?query": { month: this.json("d").getProperty("/month") as string } }); }
	onExport(event: MenuItem$PressEvent) { void this.download(`${C}/allocations/export?month=${this.month()}&format=${String(event.getSource().data("format"))}`); }
	async onPost() {
		const { month, fingerprint } = this.json("d").getData() as { month: string; fingerprint: string };
		if (await this.ask({
			title: this.text("ctl.run.post"), saveText: this.text("ctl.run.post"), data: { info: this.text("ctl.run.postHint", [this.ff.month(month)]), note: "" }, fields: [{ name: "info", label: "ctl.run.effect", type: "strip" }, { name: "note", label: "ctl.note", type: "area", maxLength: 500, hint: "ctl.run.noteHint" }],
			save: (v) => request("POST", `${C}/allocations/runs`, { month, fingerprint, note: v.note ?? "" })
		})) this.toast("ctl.run.done");
		await this.load();
	}
	async onReverse() {
		const run = this.json("d").getProperty("/run") as Run;
		if (await this.reason(this.text("ctl.run.reverse"), (reason) => request("POST", `${C}/allocations/runs/${run.id}/reverse`, { reason }, { "If-Match": run.etag }))) { this.toast("ctl.run.reversedDone"); this.saved = ""; await this.load(); }
	}
	onRun(event: { getSource(): Control }) { const run = this.row<Run>(event, "d"); this.router().navTo("ctlAllocations", { "?query": { month: run.month, tab: "sheet", ...(run.status === "posted" ? {} : { run: run.id }) } }); }
	onCurrent() { this.applyPeriod(); }
	onAddCycle() { void this.done(cycleForm(this, this.catalog!, undefined, this.today())); }
	onCycle(event: { getSource(): Control }) { void this.done(cycleForm(this, this.catalog!, this.row<Cycle>(event, "d"), this.today())); }
	onDeleteCycle(event: { getSource(): Control }) { void this.remove(this.row<Cycle>(event, "d"), "allocations/cycles"); }
	onAddStatistic() { void this.done(statisticForm(this, this.catalog!, undefined, this.today())); }
	onStatistic(event: { getSource(): Control }) { void this.done(statisticForm(this, this.catalog!, this.row<Statistic>(event, "d"), this.today())); }
	onDeleteStatistic(event: { getSource(): Control }) { void this.remove(this.row<Statistic>(event, "d"), "statistics"); }
	private async done(saved: Promise<boolean>) { if (await saved) { this.toast(); await this.load(); } }
	private async remove(x: { id: string; etag: string; name: string }, path: string) {
		if (!(await this.confirm(this.text("ctl.deleteAsk", [x.name]), this.text("delete")))) return;
		if (await this.run(() => request("DELETE", `${C}/${path}/${x.id}`, undefined, { "If-Match": x.etag }))) { this.toast("ctl.deleted"); await this.load(); }
	}
}
