import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C } from "./CtlBase";
import { input, total } from "./FinanceBase";
import type { Option } from "./RecordDialog";

type Certainty = Record<"firm" | "planned" | "estimated", string>;
interface Settings { etag: string; weeks: number; openingBalance: string | null; openingOn: string | null; delayDays: number; oldPercent: string; invoiceDays: number; netDays: number; taxPercent: string; teamMinimum: number }
interface Cash {
	opening: string; openingSource: string; openingOn: string | null; weeks: { week: string; incoming: Certainty; outgoing: Certainty; balance: string }[]; lowest: { week: string; balance: string }; lines: { type: string; id: string | null }[];
	sources: { source: string; certainty: string; count: number; amount: string }[]; excluded: { doubtful: string; blockedPayables: string; blockedBillables: string; blockedCount: number }; settings: Settings;
}
interface Cost { ID: string; "@odata.etag": string; Name: string; Amount: string; IntervalMonths: number; FirstOn: string; LastOn: string | null; CostCenterID: string | null; SupplierID: string | null; TaxPercent: string; Note: string }
const COSTS = "/odata/v4/RecurringCosts";

/**
 * Cashflow-Vorschau mit sichtbaren, änderbaren Annahmen.
 * @namespace nexora.web.controller
 */
export default class CtlCashflow extends CtlBase {
	onInit() {
		this.setJson("d", { loading: true, kpis: [], weekRows: [], sources: [], lines: [], costs: [], assumptions: [] });
		this.onRoute("ctlCashflow", () => void this.load());
	}
	protected applyPeriod() { void this.load(); }
	private async load() {
		const model = this.json("d");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const [d, costs] = await Promise.all([request<Cash>("GET", `${C}/cashflow`), request<{ value: Cost[] }>("GET", `${COSTS}?$top=200`)]), { money, day } = this.ff, s = d.settings, end = d.weeks.at(-1)!.balance;
			const state = (v: string) => (v.startsWith("-") ? "Error" : "None"), sum = (c: Certainty) => total(Object.values(c)), assume = (key: string, value: string) => ({ label: this.text(`ctl.s.${key}`), value });
			model.setSizeLimit(1000);
			this.patch(model, {
				...d, costs: costs.value, shownLines: d.lines.slice(0, 200), moreLines: d.lines.length > 200,
				kpis: [{ label: this.text("ctl.c.opening"), value: money(d.opening), hint: this.text(`ctl.c.opening.${d.openingSource}`, [day(d.openingOn)]), state: d.openingSource === "none" ? "Warning" : "None" }, { label: this.text("ctl.c.lowest"), value: money(d.lowest.balance), hint: this.text("ctl.c.weekOf", [day(d.lowest.week)]), state: state(d.lowest.balance) }, { label: this.text("ctl.c.end"), value: money(end), hint: this.text("ctl.c.afterWeeks", [String(s.weeks)]), state: state(end) }],
				labels: d.weeks.map((w) => day(w.week).slice(0, 6)), series: [this.trend(this.text("ctl.c.balance"), 1, d.weeks.map((w) => w.balance))], weekRows: d.weeks.map((w) => ({ ...w, in: sum(w.incoming), out: sum(w.outgoing), sure: total([w.incoming.firm, w.outgoing.firm]) })),
				excludedText: this.text("ctl.c.excluded", [money(d.excluded.doubtful), money(d.excluded.blockedPayables), money(d.excluded.blockedBillables)]),
				assumptions: [assume("weeks", String(s.weeks)), assume("openingBalance", s.openingBalance === null ? this.text("ctl.s.fromBank") : `${money(s.openingBalance)} (${day(s.openingOn)})`), assume("delayDays", String(s.delayDays)), assume("oldPercent", this.ff.percent(s.oldPercent)), assume("invoiceDays", String(s.invoiceDays)), assume("netDays", String(s.netDays)), assume("taxPercent", this.ff.percent(s.taxPercent)), assume("teamMinimum", String(s.teamMinimum))]
			});
		});
		model.setProperty("/loading", false);
	}
	async onAssumptions() {
		const s = this.json("d").getProperty("/settings") as Settings, whole = ["weeks", "delayDays", "invoiceDays", "netDays", "teamMinimum"] as const;
		const field = (name: string, type: "number" | "date" = "number", required = true) => ({ name, label: `ctl.s.${name}`, type, required });
		if (await this.ask({
			title: this.text("ctl.c.assumptions"), numbers: [...whole, "openingBalance", "oldPercent", "taxPercent"], data: { ...s, ...Object.fromEntries(whole.map((k) => [k, String(s[k])])), openingBalance: input(s.openingBalance), openingOn: s.openingOn ?? "", oldPercent: input(s.oldPercent), taxPercent: input(s.taxPercent) },
			fields: [field("weeks"), field("openingBalance", "number", false), field("openingOn", "date", false), field("delayDays"), field("oldPercent"), field("invoiceDays"), field("netDays"), field("taxPercent"), field("teamMinimum")],
			save: (v) => request("PATCH", `${C}/settings`, { ...Object.fromEntries(whole.map((k) => [k, Number(v[k])])), openingBalance: v.openingBalance || null, openingOn: v.openingOn || null, oldPercent: v.oldPercent, taxPercent: v.taxPercent }, { "If-Match": s.etag })
		})) { this.toast(); await this.load(); }
	}
	onAddCost() { void this.editCost(); }
	onCost(event: { getSource(): Control }) { void this.editCost(this.row<Cost>(event, "d")); }
	private async editCost(cost?: Cost) {
		let centers: Option[] = [], suppliers: Option[] = [];
		if (!(await this.run(async () => {
			centers = this.pick((await this.loadOptions()).costCenters, this.text("ctl.unassigned"));
			suppliers = [{ key: "", text: this.text("ctl.c.noSupplier") }, ...(await request<{ value: { ID: string; Name: string }[] }>("GET", "/odata/v4/BusinessPartners?$filter=IsSupplier eq true&$select=ID,Name&$orderby=Name&$top=500")).value.map((x) => ({ key: x.ID, text: x.Name }))];
		}))) return;
		const match = { "If-Match": cost?.["@odata.etag"] ?? "" };
		if (await this.ask({
			title: this.text(cost ? "ctl.c.costEdit" : "ctl.c.costAdd"), numbers: ["Amount", "TaxPercent"], data: { Name: "", IntervalMonths: "1", LastOn: "", CostCenterID: "", CostType: "overhead", SupplierID: "", Note: "", ...cost, ...(cost ? { IntervalMonths: String(cost.IntervalMonths), CostCenterID: cost.CostCenterID ?? "", SupplierID: cost.SupplierID ?? "", LastOn: cost.LastOn ?? "" } : {}), Amount: input(cost?.Amount), TaxPercent: input(cost?.TaxPercent) || "0", FirstOn: cost?.FirstOn ?? this.today() },
			fields: [{ name: "Name", group: "mc.g.cost", label: "name", required: true, maxLength: 100 }, { name: "Amount", label: "ctl.c.costAmount", type: "number", required: true }, { name: "CostType", label: "ctl.c.costType", type: "select", options: this.options("ctl.costType.", ["overhead", "personnel", "none", "open"]), hint: "ctl.c.costTypeHint" }, { name: "TaxPercent", label: "ctl.c.taxPercent", type: "number" }, { name: "SupplierID", label: "ctl.c.supplier", type: "select", options: suppliers, hint: "ctl.c.supplierHint" }, { name: "IntervalMonths", group: "mc.g.rhythm", label: "ctl.c.interval", type: "select", options: this.options("ctl.every.", ["1", "2", "3", "6", "12"]) }, { name: "FirstOn", label: "ctl.c.first", type: "date", required: true }, { name: "LastOn", label: "ctl.c.last", type: "date" }, { name: "CostCenterID", group: "mc.g.assignment", label: "ctl.f.costCenterId", type: "select", options: centers }, { name: "Note", label: "ctl.note", type: "area", maxLength: 500 }],
			save: (v) => {
				const body = { Name: v.Name, Amount: v.Amount, IntervalMonths: Number(v.IntervalMonths), FirstOn: v.FirstOn, LastOn: v.LastOn || null, CostCenterID: v.CostCenterID || null, CostType: v.CostType, TaxPercent: v.TaxPercent || "0", SupplierID: v.SupplierID || null, Note: v.Note };
				return cost ? request("PATCH", `${COSTS}(${cost.ID})`, body, match) : request("POST", COSTS, body);
			}
		})) { this.toast(); await this.load(); }
	}
	async onDeleteCost(event: { getSource(): Control }) {
		const cost = this.row<Cost>(event, "d");
		if (!(await this.confirm(this.text("ctl.c.costDelete", [cost.Name]), this.text("delete")))) return;
		if (await this.run(() => request("DELETE", `${COSTS}(${cost.ID})`, undefined, { "If-Match": cost["@odata.etag"] }))) { this.toast("ctl.deleted"); await this.load(); }
	}
}
