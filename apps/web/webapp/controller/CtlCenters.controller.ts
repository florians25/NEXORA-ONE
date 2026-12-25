import type Event from "sap/ui/base/Event";
import { request } from "../service/Api";
import type { MatrixCell, MatrixRow } from "../control/Matrix";
import CtlBase, { C } from "./CtlBase";
import { centerForm, type Center } from "./CtlCenterForm";

interface Sum { revenue: string; costs: string; allocation: string; result: string; planCosts: string | null; difference: string | null }
interface Row extends Center { valid: boolean; own: Sum; total: Sum; children: number }
interface List { month: string; hasPlan: boolean; allocated: boolean; value: Row[]; unassigned: Sum; sum: Sum; people: { id: string; name: string }[] }

/**
 * Kostenstellen in ihrer Hierarchie mit Kosten, Umlage und Plan eines Monats.
 * @namespace nexora.web.controller
 */
export default class CtlCenters extends CtlBase {
	private list: List | undefined;

	onInit() {
		this.setJson("d", { loading: true, columns: [], rows: [], kpis: [] });
		this.setJson("q", { month: "", view: "total", inactive: false });
		this.onRoute("ctlCenters", (_args, query) => { this.json("q").setProperty("/month", this.monthOf(query)); void this.load(); });
	}
	protected applyPeriod() { void this.load(); }
	onMonth(event: Event<{ valid?: boolean }>) { if (event.getParameter("valid") !== false) this.router().navTo("ctlCenters", { "?query": { month: this.json("q").getProperty("/month") as string } }, true); }
	onShow() { if (this.list) this.show(this.list); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => { this.show((this.list = await request<List>("GET", `${C}/cost-centers?month=${this.json("q").getProperty("/month") as string}`))); });
		this.json("d").setProperty("/loading", false);
	}
	private show(d: List) {
		const { view, inactive } = this.json("q").getData() as { view: "own" | "total"; inactive: boolean }, money = (v: string | null) => this.plain(v);
		const numbers = (s: Sum): MatrixCell[] => [{ text: money(s.revenue) }, { text: money(s.costs) }, ...(d.hasPlan ? [{ text: money(s.planCosts) }, { text: s.difference && money(s.difference) !== "–" ? this.cf.signed(s.difference).replace(/\s?€/, "") : "–", state: !s.difference || money(s.difference) === "–" ? "None" : s.difference.startsWith("-") ? "Success" : "Error" }] : []), { text: money(s.allocation) }, { text: money(s.result), state: s.result.startsWith("-") ? "Error" : "None" }];
		const row = (x: Row): MatrixRow => ({ key: x.id, name: `${x.code} ${x.name}`, detail: [this.text(`ctl.center.${x.kind}`), x.responsible, !x.active ? this.text("ctl.center.inactive") : !x.valid ? this.text("ctl.center.notValid") : ""].filter(Boolean).join(" · "), level: x.level, press: true, cells: numbers(x[view]) });
		this.patch(this.json("d"), {
			allocated: d.allocated, columns: ["ctl.m.revenue", "ctl.costs", ...(d.hasPlan ? ["ctl.planCosts", "ctl.deviation"] : []), "ctl.row.allocation", "ctl.row.result"].map((key) => ({ key, name: this.text(key) })),
			rows: d.value.length ? [...d.value.filter((x) => inactive || x.active).map(row), { key: "none", name: this.text("ctl.noCenter"), cells: numbers(d.unassigned) }, { key: "sum", name: this.text("ctl.sum"), strong: true, cells: numbers(d.sum) }] : [],
			kpis: [{ label: this.text("ctl.centers"), value: String(d.value.filter((x) => x.active).length), hint: this.text("ctl.center.counts", [String(d.value.filter((x) => x.active && x.kind === "main").length), String(d.value.filter((x) => x.active && x.kind === "auxiliary").length)]), state: "None" }, { label: this.text("ctl.costs"), value: this.ff.money(d.sum.costs), hint: d.sum.difference ? this.text("ctl.toPlan", [this.cf.signed(d.sum.difference)]) : this.text("ctl.noPlanYet"), state: "None" },
				{ label: this.text("ctl.center.without"), value: this.ff.money(d.unassigned.costs), hint: this.text("ctl.center.withoutHint"), state: "None" }]
		});
	}
	onCenter(event: Event<{ row: string }>) { this.router().navTo("ctlCenter", { id: event.getParameter("row")!, "?query": { month: this.json("q").getProperty("/month") as string } }); }
	async onAdd() { let id = ""; if (await this.ask(centerForm((k) => this.text(k), this.list!, undefined, (x) => { id = x; }))) { this.toast(); this.router().navTo("ctlCenter", { id, "?query": { month: this.json("q").getProperty("/month") as string } }); } }
}
