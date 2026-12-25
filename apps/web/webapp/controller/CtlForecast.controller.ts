import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { MatrixCell, MatrixRow } from "../control/Matrix";
import type { Change } from "../model/ctlFormatter";
import { request } from "../service/Api";
import CtlBase, { C, presetRange } from "./CtlBase";
import { input, total as add } from "./FinanceBase";

type Sources = Record<string, string>;
interface Scenario { key: string; etag: string; billable: string; contract: string; backlog: string; pipeline: string; minProbability: number; sources: Sources; total: string; change: Change | null }
interface Month { month: string; past: boolean; sources: Sources; total: string; cumulated: string; plan: string | null; planCumulated: string | null; difference: string | null }
interface Item { docType: string; id: string | null }
interface Forecast { today: string; year: number; scenario: string; plan: string | null; excluded: { key: string; count: number; amount: string }[]; scenarios: Scenario[]; months: Month[]; items: Item[] }
const SOURCES = ["booked", "billable", "contract", "backlog", "project", "pipeline"], SCENARIOS = ["cautious", "expected", "optimistic"], WEIGHTS = ["billable", "contract", "backlog", "pipeline"];

/**
 * Hochrechnung des Jahresumsatzes: gebucht, vereinbart und angenommen je Monat gegen den Plan.
 * @namespace nexora.web.controller
 */
export default class CtlForecast extends CtlBase {
	onInit() {
		const year = Number(this.today().slice(0, 4));
		this.setJson("q", { year: String(year), scenario: "expected" });
		this.setJson("d", { loading: true, columns: [], rows: [], kpis: [], items: [], scenarios: [], years: [year + 1, year, year - 1].map((y) => ({ key: String(y), text: String(y) })), scenarioOptions: this.options("ctl.fc.scenario.", SCENARIOS) });
		this.json("d").setSizeLimit(5000);
		this.onRoute("ctlForecast", (_args, query) => {
			const now = Number(this.today().slice(0, 4));
			this.json("q").setData({ year: Math.abs(Number(query.year) - now) <= 1 ? query.year : String(now), scenario: SCENARIOS.includes(query.scenario) ? query.scenario : "expected" });
			void this.load();
		});
	}
	protected applyPeriod() { this.router().navTo("ctlForecast", { "?query": { ...(this.json("q").getData() as { year: string; scenario: string }) } }, true); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => { this.show(await request<Forecast>("GET", `${C}/forecast?${new URLSearchParams(this.json("q").getData() as Record<string, string>)}`)); });
		this.json("d").setProperty("/loading", false);
	}
	private show(f: Forecast) {
		const now = f.scenarios.find((s) => s.key === f.scenario)!, s = now.sources, agreed = add([s.billable, s.contract, s.backlog, s.project]), money = (v: string) => this.ff.money(v);
		const row = (key: string, name: string, value: (m: Month) => string | null, sum: string | null, more: Partial<MatrixRow> = {}, state = false): MatrixRow => ({ key, name, ...more, cells: [...f.months.map(value), sum].map((v): MatrixCell => { const text = this.plain(v); return state && v && text !== "–" ? { text: this.cf.signed(v).replace(/\s?€/, ""), state: v.startsWith("-") ? "Error" : "Success" } : { text }; }) });
		const rows = [
			...SOURCES.map((k) => row(k, this.text(`ctl.fc.src.${k}`), (m) => m.sources[k], s[k], { detail: this.cf.forecastClass.call(this, k === "booked" ? "booked" : k === "pipeline" ? "assumed" : "agreed") })),
			row("total", this.text("ctl.forecast"), (m) => m.total, now.total, { strong: true }), row("cumulated", this.text("ctl.fc.cumulated"), (m) => m.cumulated, null),
			...(f.plan === null ? [] : [row("plan", this.text("ctl.planned"), (m) => m.plan, f.plan), row("difference", this.text("ctl.deviation"), (m) => m.difference, now.change?.difference ?? null, {}, true)])
		];
		// Die Umsatzzeile führt für vergangene und laufende Monate zu den Rechnungen
		rows[0].cells = rows[0].cells.map((c, i) => ({ ...c, press: c.text !== "–" && i < 12 }));
		const kpi = (label: string, value: string, hint: string, state = "None") => ({ label: this.text(label), value, hint, state }), share = (v: string) => (Number(now.total) > 0 ? this.text("ctl.fc.shareOf", [this.cf.percent(((Number(v) / Number(now.total)) * 100).toFixed(1))]) : "");
		this.patch(this.json("d"), {
			...f, rows, columns: [...f.months.map((m) => ({ key: m.month, name: this.ff.month(m.month) })), { key: "sum", name: this.text("ctl.year"), strong: true }],
			kpis: [
				kpi("ctl.fc.yearEnd", money(now.total), this.text(`ctl.fc.scenario.${f.scenario}`)), kpi("ctl.fc.class.booked", money(s.booked), share(s.booked)), kpi("ctl.fc.class.agreed", money(agreed), share(agreed)), kpi("ctl.fc.class.assumed", money(s.pipeline), share(s.pipeline)),
				f.plan === null ? kpi("ctl.planned", "–", this.text("ctl.noPlanYet")) : kpi("ctl.planned", money(f.plan), this.cf.change("revenue", now.change), now.change?.difference.startsWith("-") ? "Error" : "Success")
			],
			scenarios: f.scenarios.map((x) => ({ ...x, name: this.text(`ctl.fc.scenario.${x.key}`), current: x.key === f.scenario })), excludedText: f.excluded.map((x) => this.text(`ctl.fc.excluded.${x.key}`, [String(x.count), money(x.amount)])).join(" "),
			trendLabels: f.months.map((m) => this.ff.month(m.month)), trendSeries: [this.trend(this.text("ctl.forecast"), 1, f.months.map((m) => m.cumulated)), ...(f.plan === null ? [] : [this.trend(this.text("ctl.planned"), 2, f.months.map((m) => m.planCumulated))])], itemsText: this.text("ctl.shown", [String(Math.min(30, f.items.length)), String(f.items.length)])
		});
	}
	onCell(event: Event<{ row: string; column: string }>) { this.router().navTo("ctlLines", { "?query": { preset: "own", ...presetRange("month", `${event.getParameter("column")!}-01`), metric: "revenue" } }); }
	onItem(event: { getSource(): Control }) { const x = this.row<Item>(event, "d"); this.openDocument(x.docType === "order" ? "sales_order" : x.docType, x.id); }
	onScenario(event: { getSource(): Control }) {
		const s = this.row<Scenario & { name: string }>(event, "d");
		if (!this.may("controlling.write")) { this.json("q").setProperty("/scenario", s.key); this.applyPeriod(); return; }
		void this.ask({
			title: this.text("ctl.fc.weights", [s.name]), numbers: [...WEIGHTS, "minProbability"], data: { ...Object.fromEntries(WEIGHTS.map((k) => [k, input(s[k as "billable"]) || "0"])), minProbability: String(s.minProbability) },
			fields: [...WEIGHTS.map((k) => ({ name: k, label: `ctl.fc.weight.${k}`, type: "number" as const, required: true })), { name: "minProbability", label: "ctl.fc.minProbability", type: "number", required: true }],
			save: (v) => request("PUT", `${C}/forecast/scenarios/${s.key}`, { ...Object.fromEntries(WEIGHTS.map((k) => [k, v[k]])), minProbability: Number(v.minProbability) }, { "If-Match": s.etag })
		}).then(async (saved) => { if (saved) { this.toast(); await this.load(); } });
	}
	onPipeline() { this.go("pipeline"); }
}
