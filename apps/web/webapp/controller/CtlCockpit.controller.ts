import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C, type Headline } from "./CtlBase";
import { negate, total as add } from "./FinanceBase";

interface Load { billable: number; other: number; capacity: number; percent: string | null }
interface Cockpit extends Headline {
	today: string; top: Moved[]; deviations: Moved[]; recurring: { mrr: string; arr: string; change: string }; receivable: { open: string; overdue: string }; unbilled: { open: string; blocked: string; periods: string }; bank: string | null;
	utilisation: { team: Load | null; hidden: boolean; count: number; people: (Load & { id: string; name: string })[] | null }; actions: { key: string; severity: string; count: number; amount: string | null; route: string; query: Record<string, string> }[];
}
type Certainty = Record<"firm" | "planned" | "estimated", string>;
interface Cash { weeks: { incoming: Certainty; outgoing: Certainty }[] }
interface Moved { id: string | null; name: string; revenue: string; contribution: string; before: string; difference: string }
interface Quality { total: { resolved: number; responseMet: number; responseTotal: number; resolutionMet: number; resolutionTotal: number; reopened: number; averageScore: string | null; ratings: number } }

/**
 * Cockpit der Geschäftsführung.
 * @namespace nexora.web.controller
 */
export default class CtlCockpit extends CtlBase {
	onInit() {
		this.setJson("q", this.period({}));
		this.setJson("d", { loading: true, answers: [], figureRows: [], issues: {}, quality: null });
		this.onRoute("controlling", (_args, query) => { this.json("q").setData(this.period(query)); void this.load(); });
	}
	protected applyPeriod(query: Record<string, string>) { this.router().navTo("controlling", { "?query": query }, true); }
	onRefresh() { void this.load(); }
	private async load() {
		const model = this.json("d"), wanted = this.search();
		model.setProperty("/loading", true);
		await this.run(async () => {
			const { from, to } = this.current(), [d, cash, quality] = await Promise.all([request<Cockpit>("GET", `${C}/cockpit?${wanted}`), request<Cash>("GET", `${C}/cashflow`), this.may("ticket.internal") ? request<Quality>("GET", `/api/v1/itsm/quality?${new URLSearchParams({ from, to, group: "month" })}`) : null]);
			if (wanted !== this.search()) return;
			this.patch(model, { ...d, ...this.headlineView(d), answers: this.answers(d, cash), teamText: this.cf.percent(d.utilisation.team?.percent), planHint: !d.plan, peopleRows: d.utilisation.people ?? [], quality: quality && this.quality(quality.total), hasPeople: !!d.utilisation.people, unavailable: d.utilisation.hidden });
		});
		model.setProperty("/loading", false);
	}
	/** Die vier Fragen der Geschäftsführung, jede mit einem Betrag und dem Weg zu den Einzelheiten */
	private answers(d: Cockpit, cash: Cash) {
		const { money } = this.ff, change = d.compared.changes.contribution, sum = (side: "incoming" | "outgoing") => add(cash.weeks.flatMap((w) => Object.values(w[side])));
		const row = (key: string, value: string, detail: string[], route: string, state = "None", query: Record<string, string> = {}) => ({ question: this.text(`ctl.answer.${key}`), value: money(value), detail: detail.join(" · "), route, state, query });
		return [
			row("earned", d.figures.contribution ?? "0.00", [this.text("ctl.answer.earnedDetail", [money(d.figures.revenue)]), this.text("ctl.vsBefore", [this.cf.change("contribution", change)])], "ctlResult", d.figures.contribution?.startsWith("-") ? "Error" : "None", this.periodQuery(this.current())),
			row("unbilled", add([d.unbilled.open, d.unbilled.periods]), [this.text("ctl.answer.unbilledDetail", [money(d.unbilled.open)]), this.text("ctl.answer.periodsDetail", [money(d.unbilled.periods)])], "ctlUnbilled"),
			row("unpaid", d.receivable.open, [this.text("ctl.overdueHint", [money(d.receivable.overdue)])], "finOpenItems"),
			row("coming", sum("incoming"), [this.text("ctl.answer.comingDetail", [String(cash.weeks.length)]), this.text("ctl.answer.outgoing", [money(negate(sum("outgoing")))]), this.text("ctl.answer.mrr", [money(d.recurring.mrr)])], "ctlCashflow")
		];
	}
	private quality(t: Quality["total"]) {
		const share = (met: number, all: number) => (all ? this.cf.percent(String((100 * met) / all)) : "–");
		return { rows: [["itm.q.resolved", String(t.resolved)], ["itm.q.response", share(t.responseMet, t.responseTotal)], ["itm.q.resolution", share(t.resolutionMet, t.resolutionTotal)], ["itm.q.reopened", String(t.reopened)], ["itm.q.score", t.ratings ? this.ff.quantity(t.averageScore) : "–"]].map(([label, value]) => ({ label: this.text(label), value })) };
	}
	onAnswer(event: { getSource(): Control }) { const a = this.row<{ route: string; query: Record<string, string> }>(event, "d"); this.go(a.route, a.query); }
	onAction(event: { getSource(): Control }) { const a = this.row<Cockpit["actions"][number]>(event, "d"); this.go(a.route, a.query); }
	onMonthly() { void this.openFile(`${C}/monthly.pdf?month=${this.current().to.slice(0, 7)}`); }
	onQuality() { const { from, to } = this.current(); this.go("quality", { preset: "own", from, to }); }
}
