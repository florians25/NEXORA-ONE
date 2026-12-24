import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C, type Figures, type Headline } from "./CtlBase";

interface Margin { revenue: string; cost: string; margin: string; marginPercent: string | null }
type Group = Figures & { id: string | null; name: string };
interface Entity extends Headline {
	name: string; partnerId: string | null; contracts?: Group[]; projects?: Group[]; partners?: Group[]; receivable?: { open: string; overdue: string }; unbilled?: { open: string; drafted: string; blocked: string } | null; mrr?: string;
	margin?: Margin & { from: string; to: string; labour: string; afterLabour: Margin }; monthlyValue?: string;
	budget?: { total: { plan: string; actual: string; committed: string; forecast: string; usedPercent: string | null; state: string }; rows: { name: string; plan: string; actual: string; committed: string; forecast: string; state: string }[] };
	utilisation?: { people: { percent: string | null; billable: number; other: number; capacity: number }[] | null };
}
const FILTER: Record<string, string> = { partner: "partnerId", contract: "contractId", project: "projectId", user: "userId" };

/**
 * Kunde, Vertrag, Projekt oder Person im Controlling.
 * @namespace nexora.web.controller
 */
export default class CtlDetail extends CtlBase {
	private entity = { type: "partner", id: "" };

	onInit() {
		this.setJson("q", this.period({}));
		this.setJson("d", { loading: true, figureRows: [], issues: {}, facts: [], groups: [], budgetRows: [] });
		this.onRoute("ctlDetail", (args, query) => { this.entity = { type: args.type, id: args.id }; this.json("q").setData(this.period(query, "last_12")); void this.load(); });
	}
	protected applyPeriod(query: Record<string, string>) { this.router().navTo("ctlDetail", { ...this.entity, "?query": query }, true); }
	protected scope() { return { [FILTER[this.entity.type]]: this.entity.id }; }
	private async load() {
		const model = this.json("d"), { type, id } = this.entity, wanted = `${type}/${id}?${this.search()}`;
		model.setProperty("/loading", true);
		await this.run(async () => {
			const d = await request<Entity>("GET", `${C}/entities/${wanted}`);
			if (wanted !== `${this.entity.type}/${this.entity.id}?${this.search()}`) return;
			const group = (title: string, kind: string, rows?: Group[]) => (rows ? [{ title: this.text(title), rows: rows.map((r) => ({ ...r, kind })) }] : []);
			this.patch(model, {
				...d, type, ...this.headlineView(d), typeText: this.text(`ctl.type.${type}`), facts: this.facts(d), budgetRows: d.budget?.rows.map((r) => ({ ...r, name: r.name || this.text("ctl.noPhase") })) ?? [], hasBudget: !!d.budget,
				groups: [...group("con.nav", "contract", d.contracts), ...group("prj.nav", "project", d.projects), ...group("customers", "partner", d.partners)]
			});
		});
		model.setProperty("/loading", false);
	}
	private facts(d: Entity) {
		const { money } = this.ff, fact = (key: string, value: string, ...hint: string[]) => ({ label: this.text(`ctl.k.${key}`), value, hint: this.text(`ctl.k.${key}.hint`, hint) }), own = d.utilisation?.people?.[0];
		return [
			...(d.mrr === undefined ? [] : [fact("mrr", money(d.mrr))]),
			...(d.receivable ? [fact("receivable", money(d.receivable.open), money(d.receivable.overdue)), fact("unbilled", money(d.unbilled?.open ?? "0.00"), money(d.unbilled?.blocked ?? "0.00"))] : []),
			...(d.margin ? [fact("monthly", money(d.monthlyValue)), fact("margin", money(d.margin.margin), this.cf.percent(d.margin.marginPercent), this.ff.period(d.margin.from, d.margin.to)), fact("afterLabour", money(d.margin.afterLabour.margin), this.cf.percent(d.margin.afterLabour.marginPercent), money(d.margin.labour))] : []),
			...(d.budget ? [fact("budget", money(d.budget.total.plan)), fact("spent", money(d.budget.total.actual), money(d.budget.total.committed)), fact("forecast", money(d.budget.total.forecast), this.cf.percent(d.budget.total.usedPercent))] : []),
			...(own ? [fact("load", this.cf.percent(own.percent), this.cf.hours(own.billable), this.cf.hours(own.capacity)), fact("other", this.cf.hours(own.other))] : [])
		];
	}
	onRecord() {
		const { type, id } = this.entity;
		this.router().navTo(type, { id });
	}
	onPartner() { this.toDetail("partner", this.json("d").getProperty("/partnerId") as string); }
	onGroup(event: Event<object, Control>) { const r = event.getSource().getBindingContext("d")!.getObject() as { kind: string; id: string | null }; this.toDetail(r.kind, r.id); }
}
