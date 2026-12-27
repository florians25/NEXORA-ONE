import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { MatrixCell, MatrixRow } from "../control/Matrix";
import type { Change } from "../model/ctlFormatter";
import { request } from "../service/Api";
import CtlBase, { C, presetRange } from "./CtlBase";
import { input, total as add } from "./FinanceBase";

type Sources = Record<string, string>;
interface Sum { total: string; change: Change | null }
interface Scenario extends Sum { key: string; etag: string; billable: string; contract: string; backlog: string; pipeline: string; minProbability: number; sources: Sources; costs: Sum & { sources: Sources }; result: Sum }
interface Line { total: string; cumulated: string; plan: string | null; planCumulated: string | null; difference: string | null }
interface Month extends Line { month: string; past: boolean; sources: Sources; costs: Line & { sources: Sources }; result: Line }
interface Item { docType: string; id: string | null; source: string; kind?: string; label: string }
interface Excluded { key: string; count: number; amount: string }
interface Forecast { today: string; year: number; scenario: string; plan: string | null; planCosts: string | null; planResult: string | null; excluded: Excluded[]; costExcluded: Excluded[]; personnelMissing: boolean; scenarios: Scenario[]; months: Month[]; items: Item[]; costItems: Item[] }
const SCENARIOS = ["cautious", "expected", "optimistic"], WEIGHTS = ["billable", "contract", "backlog", "pipeline"], VIEWS = ["revenue", "costs", "result"];
const SOURCES: Record<string, string[]> = { revenue: ["booked", "billable", "contract", "backlog", "project", "pipeline"], costs: ["booked", "invoice", "purchase_order", "contract", "recurring", "backlog", "plan"], result: [] };
const CLASS: Record<string, Record<string, string>> = { revenue: { booked: "booked", pipeline: "assumed" }, costs: { booked: "booked", backlog: "assumed", plan: "assumed" } };
interface Query extends Record<string, string> { year: string; scenario: string; view: string }

/**
 * Prognose von Umsatz, Kosten und Ergebnis: gebucht, vereinbart und angenommen je Monat gegen den Plan.
 * @namespace nexora.web.controller
 */
export default class CtlForecast extends CtlBase {
	onInit() {
		const year = Number(this.today().slice(0, 4));
		this.setJson("q", { year: String(year), scenario: "expected", view: "revenue" });
		this.setJson("d", { loading: true, columns: [], rows: [], kpis: [], items: [], scenarios: [], projects: [], views: this.options("ctl.fc.view.", VIEWS), years: [year + 1, year, year - 1].map((y) => ({ key: String(y), text: String(y) })), scenarioOptions: this.options("ctl.fc.scenario.", SCENARIOS) });
		this.json("d").setSizeLimit(5000);
		this.onRoute("ctlForecast", (_args, query) => {
			const now = Number(this.today().slice(0, 4));
			this.json("q").setData({ year: Math.abs(Number(query.year) - now) <= 1 ? query.year : String(now), scenario: SCENARIOS.includes(query.scenario) ? query.scenario : "expected", view: VIEWS.includes(query.view) ? query.view : "revenue" });
			void this.load();
		});
	}
	protected applyPeriod() { this.router().navTo("ctlForecast", { "?query": { ...this.query() } }, true); }
	private query() { return this.json("q").getData() as Query; }
	private async load() {
		const model = this.json("d"), { view, ...q } = this.query();
		model.setProperty("/loading", true);
		await this.run(async () => {
			const [f, projects] = await Promise.all([request<Forecast>("GET", `${C}/forecast?${new URLSearchParams(q)}`), view === "result" ? request<{ value: object[] }>("GET", `${C}/forecast/projects`) : { value: [] }]);
			this.show(f, view);
			model.setProperty("/projects", projects.value);
		});
		model.setProperty("/loading", false);
	}
	private show(f: Forecast, view: string) {
		const costs = view === "costs", result = view === "result", now = f.scenarios.find((s) => s.key === f.scenario)!, of = (s: Scenario): Sum & { sources: Sources } => (costs ? s.costs : result ? { ...s.result, sources: {} } : s), at = (m: Month): Line => (costs ? m.costs : result ? m.result : m), sourcesOf = (m: Month) => (costs ? m.costs.sources : m.sources);
		const sum = of(now), s = sum.sources, plan = costs ? f.planCosts : result ? f.planResult : f.plan, money = (v: string) => this.ff.money(v), classOf = (k: string) => CLASS[view][k] ?? "agreed", inClass = (name: string) => add(SOURCES[view].filter((k) => classOf(k) === name).map((k) => s[k]));
		const row = (key: string, name: string, value: (m: Month) => string | null, sum: string | null, more: Partial<MatrixRow> = {}, state = false): MatrixRow => ({ key, name, ...more, cells: [...f.months.map(value), sum].map((v): MatrixCell => { const text = this.plain(v); return state && v && text !== "–" ? { text: this.cf.signed(v).replace(/\s?€/, ""), state: v.startsWith("-") === costs ? "Success" : "Error" } : { text }; }) });
		const name = (k: string) => this.text(`ctl.fc.${costs ? "cost" : "src"}.${k}`), total = this.text(result ? "ctl.fc.result" : "ctl.forecast");
		const rows = [
			...(result ? [row("revenue", this.text("ctl.row.revenue"), (m) => m.total, now.total), row("costs", this.text("ctl.fc.view.costs"), (m) => m.costs.total, now.costs.total)] : SOURCES[view].map((k) => row(k, name(k), (m) => sourcesOf(m)[k], s[k], { detail: this.cf.forecastClass.call(this, classOf(k)) }))),
			row("total", total, (m) => at(m).total, sum.total, { strong: true }), row("cumulated", this.text("ctl.fc.cumulated"), (m) => at(m).cumulated, null),
			...(plan === null ? [] : [row("plan", this.text("ctl.planned"), (m) => at(m).plan, plan), row("difference", this.text("ctl.deviation"), (m) => at(m).difference, sum.change?.difference ?? null, {}, true)])
		];
		// Die Umsatzzeile führt für vergangene und laufende Monate zu den Rechnungen
		if (view === "revenue") rows[0].cells = rows[0].cells.map((c, i) => ({ ...c, press: c.text !== "–" && i < 12 }));
		const kpi = (label: string, value: string, hint: string, state = "None") => ({ label: this.text(label), value, hint, state }), share = (v: string) => (Number(sum.total) > 0 ? this.text("ctl.fc.shareOf", [this.cf.percent(((Number(v) / Number(sum.total)) * 100).toFixed(1))]) : "");
		const scenario = this.text(`ctl.fc.scenario.${f.scenario}`), title = this.text(`ctl.fc.trend.${view}`);
		this.patch(this.json("d"), {
			...f, view, rows, title: this.text(`ctl.fc.months.${view}`), hint: this.text(`ctl.fc.hint.${view}`), trendTitle: title, columns: [...f.months.map((m) => ({ key: m.month, name: this.ff.month(m.month) })), { key: "sum", name: this.text("ctl.year"), strong: true }],
			kpis: [
				...(result ? [kpi("ctl.fc.resultEnd", money(sum.total), scenario, sum.total.startsWith("-") ? "Error" : "None"), kpi("ctl.fc.revenueEnd", money(now.total), ""), kpi("ctl.fc.costsEnd", money(now.costs.total), "")]
					: [kpi(costs ? "ctl.fc.costsEnd" : "ctl.fc.yearEnd", money(sum.total), scenario), ...["booked", "agreed", "assumed"].map((k) => { const v = inClass(k); return kpi(`ctl.fc.class.${k}`, money(v), share(v)); })]),
				plan === null ? kpi("ctl.planned", "–", this.text("ctl.noPlanYet")) : kpi("ctl.planned", money(plan), this.cf.change("revenue", sum.change), this.cf.state(sum.change))
			],
			scenarios: f.scenarios.map((x) => ({ ...x, name: this.text(`ctl.fc.scenario.${x.key}`), current: x.key === f.scenario, shown: of(x).total, shownChange: of(x).change })), totalTitle: this.text(result ? "ctl.fc.resultEnd" : costs ? "ctl.fc.costsEnd" : "ctl.fc.yearEnd"),
			excludedText: [...(costs ? [] : f.excluded), ...(view === "revenue" ? [] : f.costExcluded)].map((x) => this.text(`ctl.fc.excluded.${x.key}`, [String(x.count), money(x.amount)])).join(" "), warnPersonnel: f.personnelMissing && view !== "revenue",
			trendLabels: f.months.map((m) => this.ff.month(m.month)), trendSeries: [this.trend(total, 1, f.months.map((m) => at(m).cumulated)), ...(plan === null ? [] : [this.trend(this.text("ctl.planned"), 2, f.months.map((m) => at(m).planCumulated))])],
			items: result ? [] : (costs ? f.costItems : f.items).map((x) => ({ ...x, sourceText: name(x.source), label: x.label || this.text(`ctl.fc.fill.${x.source}`), kindText: x.kind ? this.text(`ctl.fc.kind.${x.kind}`) : "" }))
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
	onProject(event: { getSource(): Control }) { this.openDocument("project", this.row<Item>(event, "d").id); }
	onRecurring() { this.go("ctlCashflow"); }
	onPipeline() { this.go("pipeline"); }
}
