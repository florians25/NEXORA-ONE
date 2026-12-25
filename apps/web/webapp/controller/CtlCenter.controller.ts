import type Event from "sap/ui/base/Event";
import { request } from "../service/Api";
import type { MatrixCell } from "../control/Matrix";
import type { Change } from "../model/ctlFormatter";
import CtlBase, { C, presetRange } from "./CtlBase";
import { centerForm, type Center, type CenterLists } from "./CtlCenterForm";

interface Cell { value: string; compared: string | null; change: Change | null; plan: string | null; planChange: Change | null }
interface Sheet {
	center: Center; month: string; children: boolean; count: number; parent: { id: string; code: string; name: string } | null; below: object[]; range: { from: string; to: string }; year: { from: string; to: string }; monthCells: Record<string, Cell>; yearCells: Record<string, Cell>;
	trend: { month: string; revenue: string; costs: string }[]; allocations: object[]; outside: unknown; valid: boolean; statistics: object[];
}
const ROWS = ["revenue", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal", "allocation", "result"], STEPS = ["gross_profit", "contribution", "result"], LINES = ["revenue", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal"];

/**
 * Kostenstellenblatt: Ist, Plan und Abweichung für Monat und Jahr, Umlagen und Stammdaten.
 * @namespace nexora.web.controller
 */
export default class CtlCenter extends CtlBase {
	private id = "";

	onInit() {
		this.setJson("d", { loading: true, columns: [], rows: [], center: null });
		this.setJson("q", { month: "", children: true });
		this.onRoute("ctlCenter", (args, query) => { this.id = args.id; this.json("q").setData({ month: this.monthOf(query), children: query.children !== "false" }); void this.load(); });
	}
	private query() { return this.json("q").getData() as { month: string; children: boolean }; }
	protected applyPeriod() { const { month, children } = this.query(); this.router().navTo("ctlCenter", { id: this.id, "?query": { month, ...(children ? {} : { children: "false" }) } }, true); }
	onMonth(event: Event<{ valid?: boolean }>) { if (event.getParameter("valid") !== false) this.applyPeriod(); }
	onChildren() { this.applyPeriod(); }
	private async load() {
		const { month, children } = this.query();
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const s = await request<Sheet>("GET", `${C}/cost-centers/${this.id}?month=${month}&children=${children}`), planned = Object.values(s.monthCells).some((x) => x.plan !== null), signed = (c: Change | null): MatrixCell => ({ text: c && this.plain(c.difference) !== "–" ? this.cf.signed(c.difference).replace(/\s?€/, "") : "–", state: this.cf.state(c) });
			// Belege lassen sich nur für eine einzelne Kostenstelle filtern
			const press = !s.children || s.count === 0;
			const part = (row: string, x: Cell, all: boolean): MatrixCell[] => [{ text: this.plain(x.value), press: press && LINES.includes(row) && this.plain(x.value) !== "–" }, ...(planned ? [{ text: this.plain(x.plan) }, signed(x.planChange)] : []), ...(all ? [{ text: this.plain(x.compared) }] : [])];
			const kpi = (key: string, label: string) => ({ label: this.text(label), value: this.ff.money(s.monthCells[key].value), hint: this.text("ctl.vsBefore", [this.cf.change(key, s.monthCells[key].change)]), state: s.monthCells[key].value.startsWith("-") && key === "result" ? "Error" : "None" });
			this.patch(this.json("d"), {
				...s, title: `${s.center.code} ${s.center.name}`, statusText: this.text(!s.center.active ? "ctl.center.inactive" : s.valid ? "ctl.center.isActive" : "ctl.center.notValid"), statusState: !s.center.active ? "None" : s.valid ? "Success" : "Warning", validText: s.center.validFrom || s.center.validTo ? [s.center.validFrom ? this.ff.day(s.center.validFrom) : "…", s.center.validTo ? this.ff.day(s.center.validTo) : "…"].join(" – ") : this.text("ctl.unlimited"), kindText: this.text(`ctl.center.${s.center.kind}`), hasBelow: s.below.length > 0,
				kpis: [kpi("revenue", "ctl.m.revenue"), kpi("contribution", "ctl.row.contribution"), kpi("allocation", "ctl.row.allocation"), kpi("result", "ctl.row.result")],
				columns: [["m", "ctl.actual"], ...(planned ? [["mp", "ctl.planned"], ["md", "ctl.deviation"]] : []), ["mb", "ctl.beforeMonth"], ["y", "ctl.yearActual"], ...(planned ? [["yp", "ctl.yearPlan"], ["yd", "ctl.deviation"]] : [])].map(([key, name]) => ({ key, name: this.text(name) })),
				rows: ROWS.map((k) => ({ key: k, name: this.text(`ctl.row.${k}`), level: STEPS.includes(k) || k === "revenue" ? 0 : 1, strong: STEPS.includes(k), cells: [...part(k, s.monthCells[k], true), ...part(k, s.yearCells[k], false)] })),
				trendLabels: s.trend.map((x) => this.ff.month(x.month)), trendSeries: [this.trend(this.text("ctl.m.revenue"), 1, s.trend.map((x) => x.revenue)), this.trend(this.text("ctl.costs"), 2, s.trend.map((x) => x.costs))]
			});
		});
		this.json("d").setProperty("/loading", false);
	}
	onCell(event: Event<{ row: string; column: string }>) {
		const { row, column } = event.getParameters(), s = this.json("d").getData() as Sheet, range = column === "y" ? s.year : presetRange("month", `${s.month}-01`);
		this.router().navTo("ctlLines", { "?query": { preset: "own", ...range, metric: row, costCenterId: this.id } });
	}
	onBelow(event: { getSource(): unknown }) { this.open(this.row<{ id: string }>(event, "d").id); }
	onParent() { this.open((this.json("d").getData() as Sheet).parent!.id); }
	private open(id: string) { this.router().navTo("ctlCenter", { id, "?query": { month: this.query().month } }); }
	onList() { this.go("ctlCenters", { month: this.query().month }); }
	onAllocations() { this.go("ctlAllocations", { month: this.query().month }); }
	async onEdit() {
		let lists: CenterLists | undefined;
		if (!(await this.run(async () => { lists = await request<CenterLists>("GET", `${C}/cost-centers?month=${this.query().month}`); }))) return;
		if (await this.ask(centerForm((k) => this.text(k), lists!, (this.json("d").getData() as Sheet).center, () => undefined))) { this.toast(); await this.load(); }
	}
}
