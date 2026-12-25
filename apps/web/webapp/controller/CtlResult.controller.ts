import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import type Event from "sap/ui/base/Event";
import type { MatrixCell, MatrixRow } from "../control/Matrix";
import type { Change } from "../model/ctlFormatter";
import { request } from "../service/Api";
import CtlBase, { C, presetRange, type Period } from "./CtlBase";

interface Cell { value: string; share: string | null; compared: string | null; change: Change | null; plan: string | null; planChange: Change | null }
type Cells = Record<string, Cell>;
interface Result {
	range: { from: string; to: string }; compared: { from: string; to: string }; column: string; spread: string; hasPlan: boolean; months: number; runs: number; issues: { unrated: number; uncosted: number };
	columns: { key: string | null; label: string; cells: Cells }[]; other: { count: number; cells: Cells } | null; total: Cells;
}
const COLUMNS = ["month", "partner", "contract", "project", "cost_center", "product_group", "product"], SPREADS = ["revenue", "hours", "direct"], SHOWN = ["value", "share", "change", "plan"];
const ROWS = ["revenue", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal", "allocation", "result"], STEPS = ["gross_profit", "contribution", "result"];
const FILTER: Record<string, string> = { partner: "partnerId", contract: "contractId", project: "projectId", cost_center: "costCenterId", product_group: "productGroupId", product: "productId" };
/** Zeilen mit Belegen dahinter; Gemeinkosten nur, wo sie nicht verteilt sind */
const TRACEABLE = ["revenue", "material", "external", "gross_profit", "labour", "contribution"], DIRECT = ["overhead", "labour_internal"];
type Query = Period & { column: string; spread: string; show: string };

/**
 * Mehrstufige Deckungsbeitragsrechnung als Matrix; jede Zahl mit Belegen führt zu ihnen.
 * @namespace nexora.web.controller
 */
export default class CtlResult extends CtlBase {
	private result: Result | undefined;

	onInit() {
		const list = (prefix: string, keys: string[]) => this.options(prefix, keys);
		this.setJson("q", { ...this.period({}), column: "month", spread: "revenue", show: "value" });
		this.setJson("d", { loading: true, columns: [], rows: [], kpis: [], columnOptions: list("ctl.d.", COLUMNS), spreads: list("ctl.spread.", SPREADS), shown: list("ctl.show.", SHOWN) });
		this.onRoute("ctlResult", (_args, query) => {
			const of = (list: string[], value: string) => (list.includes(value) ? value : list[0]);
			this.json("q").setData({ ...this.period(query, "year"), column: of(COLUMNS, query.column), spread: of(SPREADS, query.spread), show: of(SHOWN, query.show) });
			void this.load();
		});
	}
	private query() { return this.json("q").getData() as Query; }
	protected applyPeriod(query: Record<string, string>) { const { column, spread, show } = this.query(); this.router().navTo("ctlResult", { "?query": { ...query, column, spread, show } }, true); }
	onShow() { if (this.result) this.show(this.result); }
	private async load() {
		const model = this.json("d"), { column, spread } = this.query();
		model.setProperty("/loading", true);
		await this.run(async () => { this.show((this.result = await request<Result>("GET", `${C}/result?${this.search({ column, spread })}`))); });
		model.setProperty("/loading", false);
	}
	private show(r: Result) {
		const { show } = this.query(), { total, column } = r, shareText = (x: Cell) => this.cf.percent(x.share), signed = (c: Change | null): MatrixCell => ({ text: c && this.plain(c.difference) !== "–" ? this.cf.signed(c.difference).replace(/\s?€/, "") : "–", state: this.cf.state(c) });
		const kpi = (key: string, name: string) => ({ label: this.text(name), value: this.ff.money(total[key].value), hint: [total[key].share && key !== "revenue" && this.text("ctl.ofRevenue", [shareText(total[key])]), this.text("ctl.vsBefore", [this.cf.change(key, total[key].change)])].filter(Boolean).join(" · "), state: total[key].value.startsWith("-") ? "Error" : "None" });
		const cell = (x: Cell, press: boolean): MatrixCell => show === "share" ? { text: shareText(x), press } : show === "change" ? signed(x.change) : show === "plan" ? signed(x.planChange) : { text: this.plain(x.value), press: press && x.value !== "0.00" };
		const traceable = (row: string, key: string | null) => TRACEABLE.includes(row) || (DIRECT.includes(row) && (column === "month" || (column === "cost_center" && key !== null))) || (row === "allocation" && key !== null);
		const rows = ROWS.filter((k) => k !== "allocation" || column === "cost_center").map((k): MatrixRow => ({
			key: k, name: this.text(`ctl.row.${k}`), level: STEPS.includes(k) || k === "revenue" ? 0 : 1, strong: STEPS.includes(k),
			cells: [...r.columns.map((x) => cell(x.cells[k], traceable(k, x.key))), ...(r.other ? [cell(r.other.cells[k], false)] : []), { text: this.plain(total[k].value), press: total[k].value !== "0.00" && [...TRACEABLE, ...DIRECT].includes(k) }, { text: shareText(total[k]) }, { text: this.plain(total[k].compared) }, signed(total[k].change), ...(r.hasPlan ? [{ text: this.plain(total[k].plan) }, signed(total[k].planChange)] : [])]
		}));
		const head = (key: string, name: string) => ({ key, name: this.text(name), strong: key === "total" });
		this.patch(this.json("d"), {
			...r, rows, columns: [...r.columns.map((x) => ({ key: x.key ?? "none", name: x.label || this.text("ctl.unassigned"), press: x.key !== null && ["partner", "contract", "project", "cost_center"].includes(column) })), ...(r.other ? [{ key: "other", name: this.text("ctl.others", [String(r.other.count)]) }] : []), head("total", "ctl.sum"), head("share", "ctl.shareOfRevenue"), head("compared", "ctl.before"), head("change", "ctl.change"), ...(r.hasPlan ? [head("plan", "ctl.planned"), head("planChange", "ctl.deviation")] : [])],
			kpis: [kpi("revenue", "ctl.m.revenue"), kpi("gross_profit", "ctl.row.gross_profit"), kpi("contribution", "ctl.row.contribution"), kpi("result", "ctl.row.result")],
			spreadable: !["month", "cost_center"].includes(column), comparedText: this.text("ctl.comparedWith", [this.ff.period(r.compared.from, r.compared.to)]), rangeText: this.ff.period(r.range.from, r.range.to), runsText: column === "cost_center" && this.query().basis === "service" ? this.text("ctl.runsIncluded", [String(r.runs), String(r.months)]) : "",
			trendVisible: column === "month" && r.columns.length > 1, trendLabels: column === "month" ? r.columns.map((x) => x.label) : [], trendSeries: column === "month" ? [this.trend(this.text("ctl.row.contribution"), 1, r.columns.map((x) => x.cells.contribution.value)), this.trend(this.text("ctl.row.result"), 2, r.columns.map((x) => x.cells.result.value))] : []
		});
	}
	onCell(event: Event<{ row: string; column: string }>) {
		const { row, column: key } = event.getParameters(), { column, basis } = this.query(), r = this.result!;
		if (row === "allocation") { this.router().navTo("ctlCenter", { id: key, "?query": { month: r.range.to.slice(0, 7) } }); return; }
		let { from, to } = r.range;
		if (key !== "total" && column === "month") { const month = presetRange("month", `${key}-01`); from = month.from > from ? month.from : from; to = month.to < to ? month.to : to; }
		this.router().navTo("ctlLines", { "?query": { preset: "own", from, to, ...(basis === "booking" ? { basis } : {}), metric: row, ...(key !== "total" && column !== "month" ? { [FILTER[column]]: key } : {}) } });
	}
	onColumn(event: Event<{ column: string }>) {
		const id = event.getParameter("column")!, { column } = this.query();
		if (column === "cost_center") this.router().navTo("ctlCenter", { id, "?query": { month: this.result!.range.to.slice(0, 7) } }); else this.toDetail(column, id);
	}
	onExport(event: MenuItem$PressEvent) { const { column, spread } = this.query(); void this.download(`${C}/result/export?${this.search({ column, spread, format: String(event.getSource().data("format")) })}`); }
}
