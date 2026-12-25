import { request } from "../service/Api";
import CtlBase, { C } from "./CtlBase";

interface Check { key: string; left: string; right: string; explained: string; difference: string; scope: string; available: boolean }
const METRICS = ["revenue", "advance", "material", "external", "gross_profit", "labour", "contribution", "contribution_percent", "overhead", "labour_internal", "hours", "projectMargin", "contractMargin", "utilisation", "unbilled", "receivable", "mrr", "cashflow", "plan", "db1", "db2", "allocation", "db3", "planCosts", "forecast", "abc", "concentration", "rate"];

/**
 * Erklärung jeder Kennzahl und Abgleich mit den Fachmodulen.
 * @namespace nexora.web.controller
 */
export default class CtlMetrics extends CtlBase {
	onInit() {
		this.setJson("q", this.period({}));
		this.setJson("d", { loading: true, checks: [], metrics: METRICS.map((key) => ({ name: this.text(`ctl.m.${key}`), formula: this.text(`ctl.def.${key}`), source: this.text(`ctl.srcOf.${key}`) })) });
		this.onRoute("ctlMetrics", (_args, query) => { this.json("q").setData({ ...this.period(query, "last_12"), simple: true }); void this.load(); });
	}
	protected applyPeriod(query: Record<string, string>) { this.router().navTo("ctlMetrics", { "?query": query }, true); }
	private async load() {
		const model = this.json("d"), { from, to } = this.current();
		model.setProperty("/loading", true);
		await this.run(async () => {
			const { value } = await request<{ value: Check[] }>("GET", `${C}/reconciliation?${new URLSearchParams({ from, to })}`);
			model.setProperty("/checks", value.map((c) => ({ ...c, name: this.text(`ctl.check.${c.key}`), against: this.text(`ctl.against.${c.key}`), scopeText: c.scope === "all" ? this.text("ctl.allTime") : this.ff.period(from, to), ok: c.difference === "0.00", explainedText: c.explained === "0.00" ? "" : this.text("ctl.explained", [this.ff.money(c.explained)]) })));
		});
		model.setProperty("/loading", false);
	}
}
