import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C } from "./CtlBase";

interface Recurring { mrr: string; arr: string; months: { month: string; day: string; contracts: number; start: string; new: string; expansion: string; contraction: string; churn: string; end: string }[]; changes: { contractId: string }[] }

/**
 * Wiederkehrender Umsatz mit Bewegungen je Monat.
 * @namespace nexora.web.controller
 */
export default class CtlRecurring extends CtlBase {
	onInit() {
		this.setJson("q", { months: "12" });
		this.setJson("d", { loading: true, kpis: [], rows: [], changes: [] });
		this.onRoute("ctlRecurring", () => void this.load());
	}
	protected applyPeriod() { void this.load(); }
	private async load() {
		const model = this.json("d");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const d = await request<Recurring>("GET", `${C}/recurring?months=${this.json("q").getProperty("/months")}`), now = d.months.at(-1)!, { money } = this.ff;
			this.patch(model, {
				kpis: [{ label: this.text("ctl.mrr"), value: money(d.mrr), hint: this.text("ctl.mrrContracts", [String(now.contracts)]) }, { label: this.text("ctl.arr"), value: money(d.arr), hint: this.text("ctl.arrHint") }, { label: this.text("ctl.mrr.new"), value: money(now.new), hint: this.text("ctl.thisMonth") }, { label: this.text("ctl.mrr.churn"), value: money(now.churn), hint: this.text("ctl.thisMonth") }],
				labels: d.months.map((m) => this.ff.month(m.month)), series: [this.trend(this.text("ctl.mrr"), 1, d.months.map((m) => m.end))], rows: [...d.months].reverse(), changes: d.changes
			});
		});
		model.setProperty("/loading", false);
	}
	onContract(event: { getSource(): Control }) { this.router().navTo("ctlDetail", { type: "contract", id: this.row<{ contractId: string }>(event, "d").contractId }); }
	kindText(before: string | null, after: string | null) { return before === null && after === null ? "" : this.text(`ctl.mrr.${this.cf.mrrType(before, after)}`); }
}
