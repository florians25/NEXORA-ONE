import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Change } from "../model/ctlFormatter";
import { request } from "../service/Api";
import CtlBase, { C, type Headline } from "./CtlBase";

interface Load { billable: number; other: number; capacity: number; percent: string | null }
interface Cockpit extends Headline {
	today: string; top: Moved[]; deviations: Moved[]; recurring: { mrr: string; arr: string; change: string }; receivable: { open: string; overdue: string }; unbilled: { open: string; blocked: string; periods: string }; bank: string | null;
	utilisation: { team: Load | null; hidden: boolean; count: number; people: (Load & { id: string; name: string })[] | null }; actions: { key: string; severity: string; count: number; amount: string | null; route: string; query: Record<string, string> }[];
}
interface Moved { id: string | null; name: string; revenue: string; contribution: string; before: string; difference: string }
interface Quality { total: { resolved: number; responseMet: number; responseTotal: number; resolutionMet: number; resolutionTotal: number; reopened: number; averageScore: string | null; ratings: number } }

/**
 * Cockpit der Geschäftsführung.
 * @namespace nexora.web.controller
 */
export default class CtlCockpit extends CtlBase {
	onInit() {
		this.setJson("q", this.period({}));
		this.setJson("d", { loading: true, kpis: [], figureRows: [], issues: {}, quality: null });
		this.onRoute("controlling", (_args, query) => { this.json("q").setData(this.period(query)); void this.load(); });
	}
	protected applyPeriod(query: Record<string, string>) { this.router().navTo("controlling", { "?query": query }, true); }
	onRefresh() { void this.load(); }
	private async load() {
		const model = this.json("d"), wanted = this.search();
		model.setProperty("/loading", true);
		await this.run(async () => {
			const { from, to } = this.current(), [d, quality] = await Promise.all([request<Cockpit>("GET", `${C}/cockpit?${wanted}`), this.may("ticket.internal") ? request<Quality>("GET", `/api/v1/itsm/quality?${new URLSearchParams({ from, to, group: "month" })}`) : null]);
			if (wanted !== this.search()) return;
			this.patch(model, { ...d, ...this.headlineView(d), kpis: this.kpis(d), planHint: !d.plan, peopleRows: d.utilisation.people ?? [], quality: quality && this.quality(quality.total), hasPeople: !!d.utilisation.people, unavailable: d.utilisation.hidden });
		});
		model.setProperty("/loading", false);
	}
	private kpis(d: Cockpit) {
		const change = (key: string) => this.text("ctl.vsBefore", [this.cf.change(key, d.compared.changes[key])]), state = (c: Change | null) => (c?.good === false ? "Error" : c?.good ? "Success" : "None"), { money } = this.ff;
		const main = ["revenue", "gross_profit", "contribution"].map((key) => ({ label: this.text(`ctl.m.${key}`), value: money(d.figures[key]), hint: change(key), state: state(d.compared.changes[key]), route: "ctlLines", metric: key }));
		const team = d.utilisation.team;
		return [
			...main, { label: this.text("ctl.mrr"), value: money(d.recurring.mrr), hint: this.text("ctl.mrrHint", [this.cf.signed(d.recurring.change)]), state: "None", route: "ctlRecurring" },
			{ label: this.text("ctl.receivable"), value: money(d.receivable.open), hint: this.text("ctl.overdueHint", [money(d.receivable.overdue)]), state: d.receivable.overdue === "0.00" ? "None" : "Error", route: "finOpenItems" },
			{ label: this.text("ctl.unbilled"), value: money(d.unbilled.open), hint: this.text("ctl.unbilledHint", [money(d.unbilled.periods)]), state: "None", route: "ctlUnbilled" },
			{ label: this.text("ctl.cash"), value: money(d.bank), hint: this.text("ctl.cashHint"), state: "None", route: "ctlCashflow" },
			{ label: this.text("ctl.utilisation"), value: this.cf.percent(team?.percent), hint: team ? this.text("ctl.utilisationHint", [this.cf.hours(team.billable), this.cf.hours(team.capacity)]) : this.text(d.utilisation.hidden ? "ctl.utilisationHidden" : "ctl.none"), state: "None", route: "" }
		];
	}
	private quality(t: Quality["total"]) {
		const share = (met: number, all: number) => (all ? this.cf.percent(String((100 * met) / all)) : "–");
		return { rows: [["itm.q.resolved", String(t.resolved)], ["itm.q.response", share(t.responseMet, t.responseTotal)], ["itm.q.resolution", share(t.resolutionMet, t.resolutionTotal)], ["itm.q.reopened", String(t.reopened)], ["itm.q.score", t.ratings ? this.ff.quantity(t.averageScore) : "–"]].map(([label, value]) => ({ label: this.text(label), value })) };
	}
	onKpi(event: Event<object, Control>) {
		const k = event.getSource().getBindingContext("d")!.getObject() as { route: string; metric?: string };
		if (k.metric) this.toLines(k.metric); else if (k.route) this.go(k.route);
	}
	onAction(event: { getSource(): Control }) { const a = this.row<Cockpit["actions"][number]>(event, "d"); this.go(a.route, a.query); }
	onMonthly() { void this.openFile(`${C}/monthly.pdf?month=${this.current().to.slice(0, 7)}`); }
	onQuality() { const { from, to } = this.current(); this.go("quality", { preset: "own", from, to }); }
}
