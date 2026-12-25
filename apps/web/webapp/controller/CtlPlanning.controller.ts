import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import CtlBase, { C } from "./CtlBase";
import { input, total } from "./FinanceBase";
import type { Option } from "./RecordDialog";

interface Plan { id: string; etag: string; year: number; revision: number; name: string; status: string; activatedBy: string | null }
interface Value { month: number; metric: string; costCenterId: string | null; costCenter?: string; amount: string }
interface Row { metric: string; costCenterId: string | null; costCenter: string; months: string[]; year: string }
const METRICS = ["revenue", "material", "external", "labour", "overhead", "labour_internal"], MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/**
 * Planwerte je Monat, Kennzahl und Kostenstelle mit Fassungen.
 * @namespace nexora.web.controller
 */
export default class CtlPlanning extends CtlBase {
	onInit() {
		this.setJson("d", { loading: true, plans: [], rows: [], plan: null });
		this.onRoute("ctlPlanning", (_args, query) => void this.load(query.plan));
	}
	protected applyPeriod() { void this.load(); }
	private plan() { return this.json("d").getProperty("/plan") as Plan; }
	private rows() { return this.json("d").getProperty("/rows") as Row[]; }
	private async load(id?: string) {
		const model = this.json("d");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const plans = (await request<{ value: Plan[] }>("GET", `${C}/plans`)).value.map((p) => ({ ...p, text: `${p.year} · ${p.name} (${this.text("ctl.revision", [String(p.revision)])}, ${this.text(`ctl.plan.${p.status}`)})` }));
			const chosen = plans.find((p) => p.id === id) ?? plans.find((p) => p.status === "active") ?? plans[0], plan = chosen ? await request<Plan & { values: Value[] }>("GET", `${C}/plans/${chosen.id}`) : null;
			const groups = new Map<string, Value[]>();
			for (const v of plan?.values ?? []) { const key = `${v.metric}/${v.costCenterId ?? ""}`; groups.set(key, [...(groups.get(key) ?? []), v]); }
			const rows = [...groups.values()].map((list): Row => {
				const months = MONTHS.map((m) => list.find((v) => v.month === m)?.amount ?? "0.00");
				return { metric: list[0].metric, costCenterId: list[0].costCenterId, costCenter: list[0].costCenter ?? "", months, year: total(months) };
			}).sort((a, b) => METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric));
			const editable = plan?.status === "draft" && this.may("controlling.write"), quarter = (r: Row, q: number) => total(r.months.slice(q * 3, q * 3 + 3));
			this.patch(model, { plans, plan, planId: plan?.id ?? "", editable, canActivate: !!plan && plan.status !== "active" && this.may("controlling.write"), rows: rows.map((r) => ({ ...r, q: [0, 1, 2, 3].map((q) => quarter(r, q)) })) });
		});
		model.setProperty("/loading", false);
	}
	onPlan() { this.router().navTo("ctlPlanning", { "?query": { plan: this.json("d").getProperty("/planId") as string } }, true); }
	onCreate() { void this.create(); }
	onCopy() { void this.create(this.plan()); }
	private async create(from?: Plan) {
		let id = "";
		if (await this.ask({
			title: this.text(from ? "ctl.copyPlan" : "ctl.newPlan"), saveText: this.text("create"), numbers: ["year"], data: { year: String(from?.year ?? this.today().slice(0, 4)), name: from?.name ?? this.text("ctl.planName") },
			fields: [{ name: "year", label: "ctl.year", type: "number", required: true }, { name: "name", label: "name", required: true, maxLength: 100 }],
			save: async (v) => { id = (await request<{ id: string }>("POST", `${C}/plans`, { year: Number(v.year), name: v.name, ...(from ? { copyFrom: from.id } : {}) })).id; }
		})) this.router().navTo("ctlPlanning", { "?query": { plan: id } }, true);
	}
	onAddRow() { void this.editRow(); }
	onRow(event: { getSource(): Control }) { void this.editRow(this.row<Row>(event, "d")); }
	private async editRow(row?: Row) {
		const plan = this.plan(), others = this.rows().filter((r) => r !== row);
		let centers: Option[] = [];
		if (!(await this.run(async () => { centers = this.pick((await this.loadOptions()).costCenters, this.text("ctl.noCenter")); }))) return;
		const months = MONTHS.map((m) => ({ name: `m${m}`, label: `ctl.month.${m}`, type: "number" as const }));
		if (await this.ask({
			title: row ? `${this.text(`ctl.m.${row.metric}`)}${row.costCenter ? ` · ${row.costCenter}` : ""}` : this.text("ctl.addValues"), numbers: ["even", ...months.map((m) => m.name)],
			data: { metric: row?.metric ?? "revenue", costCenterId: row?.costCenterId ?? "", even: "", ...Object.fromEntries(MONTHS.map((m, i) => [`m${m}`, input(row?.months[i])])) },
			fields: [...(row ? [] : [{ name: "metric", label: "ctl.metric", type: "select" as const, options: this.options("ctl.m.", METRICS) }, { name: "costCenterId", label: "ctl.f.costCenterId", type: "select" as const, options: centers }]), { name: "even", label: "ctl.even", type: "number", hint: "ctl.evenHint" }, ...months],
			save: (v) => {
				const metric = row?.metric ?? (v.metric as string), costCenterId = row ? row.costCenterId : (v.costCenterId as string) || null;
				if (others.some((r) => r.metric === metric && r.costCenterId === costCenterId)) throw new ApiError(409, "EXISTS", this.text("ctl.valuesExist"));
				const own = MONTHS.map((m) => ({ month: m, metric, costCenterId, amount: ((v.even as string) || (v[`m${m}`] as string) || "0") }));
				return this.store(plan, [...others.flatMap(values), ...own]);
			}
		})) { this.toast(); await this.load(plan.id); }
	}
	private store(plan: Plan, list: Value[]) { return request("PUT", `${C}/plans/${plan.id}`, { name: plan.name, values: list.filter((v) => !/^-?0+(\.0+)?$/.test(v.amount)) }, { "If-Match": plan.etag }); }
	async onDeleteRow(event: { getSource(): Control }) {
		const row = this.row<Row>(event, "d"), plan = this.plan();
		if (await this.run(() => this.store(plan, this.rows().filter((r) => r !== row).flatMap(values)))) { this.toast(); await this.load(plan.id); }
	}
	async onActivate() {
		const plan = this.plan();
		if (!(await this.confirm(this.text("ctl.activateAsk", [String(plan.year)]), this.text("ctl.activate")))) return;
		if (await this.run(() => request("POST", `${C}/plans/${plan.id}/activate`, {}, { "If-Match": plan.etag }))) { this.toast(); await this.load(plan.id); }
	}
	async onDeletePlan() {
		const plan = this.plan();
		if (!(await this.confirm(this.text("ctl.deletePlanAsk", [plan.name]), this.text("delete")))) return;
		if (await this.run(() => request("DELETE", `${C}/plans/${plan.id}`, undefined, { "If-Match": plan.etag }))) { this.toast("ctl.deleted"); await this.load(); }
	}
}
const values = (r: Row): Value[] => r.months.map((amount, i) => ({ month: i + 1, metric: r.metric, costCenterId: r.costCenterId, amount }));
