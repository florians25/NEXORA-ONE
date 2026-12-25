import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import AccountingBase, { L, type Account, type Choices } from "./AccountingBase";
import { match, type List, type Versioned } from "./FinanceBase";
import { openRecord, type Field, type Values } from "./RecordDialog";

interface Row extends Account, Versioned { active: boolean; note: string; postings: number; opening: string; debit: string; credit: string; closing: string; typeText: string; groupText: string }
const TYPES = ["asset", "liability", "equity", "revenue", "expense"];

/**
 * Kontenplan mit Salden, Pflege und Vorschlägen
 * @namespace nexora.web.controller
 */
export default class FinAccounts extends AccountingBase {
	private all: Row[] = [];

	onInit() {
		this.setJson("d", { ...this.spanOf({}), q: "", type: "", show: "used", rows: [], loading: true, types: [{ key: "", text: this.text("view.all") }, ...this.options("fin.account.", TYPES)] });
		this.onRoute("finAccounts", (_a, q) => { this.patch(this.json("d"), { ...this.spanOf(q), q: q.q ?? "", type: TYPES.includes(q.type) ? q.type : "", show: ["all", "inactive"].includes(q.show) ? q.show : "used" }); this.reload(); });
	}
	private state() { return this.json("d").getData() as { from: string; to: string; q: string; type: string; show: string }; }
	protected reload() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const { from, to } = this.state(), r = await request<{ chart: string | null; value: Row[] }>("GET", `${L}/accounts?from=${from}&to=${to}`);
			this.all = r.value.map((a) => ({ ...a, typeText: this.text(`fin.account.${a.type}`), groupText: this.text(`acc.group.${a.reportGroup}`) }));
			this.patch(this.json("d"), { chart: r.chart, active: !!r.chart });
			this.filter();
		});
		this.json("d").setProperty("/loading", false);
	}
	private filter() {
		const { q, type, show } = this.state(), term = q.trim().toLowerCase();
		this.json("d").setProperty("/rows", this.all.filter((a) => (!type || a.type === type) && (show === "inactive" ? !a.active : a.active || show === "all") && (show !== "used" || !!term || a.postings > 0) && (!term || `${a.number} ${a.name} ${a.groupText}`.toLowerCase().includes(term))));
	}
	onSearch() { this.filter(); }
	onFilter() { const { from, to, q, type, show } = this.state(); this.router().navTo("finAccounts", { "?query": { from, to, ...(q ? { q } : {}), ...(type ? { type } : {}), ...(show !== "used" ? { show } : {}) } }, true); }
	onOpen(event: { getSource(): Control }) { const { from, to } = this.state(); this.router().navTo("finAccount", { id: this.row<Row>(event, "d").id, "?query": { from, to } }); }

	private edit(c: Choices, a?: Row) {
		const groups = (type: string) => this.options("acc.group.", c.groups[type] ?? []), type = a?.type ?? "expense", role = !!a?.role;
		const fields: Field[] = [
			{ name: "number", label: "number", required: true, maxLength: 4 }, { name: "name", label: "name", required: true, maxLength: 100 },
			...(a ? [] : [{ name: "type", label: "fin.accountType", type: "select" as const, options: this.options("fin.account.", TYPES) }]),
			{ name: "reportGroup", label: "acc.line", type: "select", options: groups(type) },
			...(role ? [] : [{ name: "taxKey", label: "acc.defaultTax", type: "select" as const, options: [{ key: "", text: this.text("acc.tax.none") }, ...this.options("acc.tax.", c.taxKeys)], visible: "${r>/type} === 'expense' || ${r>/type} === 'revenue' || ${r>/type} === 'asset'" }]),
			{ name: "costCenterRequired", label: "acc.costCenter", type: "check", hint: "acc.costCenterRequired" }, { name: "note", label: "acc.note", type: "area", maxLength: 1000 },
			...(a && !role ? [{ name: "active", label: "status", type: "check" as const, hint: "fin.active" }] : [])
		];
		this.done(openRecord(this, {
			title: a ? `${a.number} ${a.name}` : this.text("acc.newAccount"), fields, data: { number: a?.number ?? "", name: a?.name ?? "", type, reportGroup: a?.reportGroup ?? groups(type)[0]?.key, taxKey: a?.taxKey ?? "", costCenterRequired: a?.costCenterRequired ?? false, note: a?.note ?? "", active: a?.active ?? true },
			changed: (field, model) => { if (field === "type") { const list = groups(model.getProperty("/type") as string); model.setProperty("/options/reportGroup", list); model.setProperty("/reportGroup", list[0]?.key); model.setProperty("/taxKey", ""); } },
			save: (v) => {
				const body = { name: v.name, reportGroup: v.reportGroup, costCenterRequired: v.costCenterRequired, note: v.note, ...(role ? {} : { taxKey: v.taxKey }) };
				return a ? request("PATCH", `${L}/accounts/${a.id}`, { ...body, ...(v.number === a.number ? {} : { number: v.number }), ...(role ? {} : { active: v.active }) }, match(a)) : request("POST", `${L}/accounts`, { ...body, number: v.number, type: v.type });
			}
		}));
	}
	onCreate() { void this.run(async () => { this.edit(await this.choices(true)); }); }
	onEdit(event: { getSource(): Control }) { const a = this.row<Row>(event, "d"); void this.run(async () => { this.edit(await this.choices(true), a); }); }
	async onSuggestions() {
		await this.run(async () => {
			const { value } = await request<List<{ number: string; name: string }>>("GET", `${L}/accounts/suggestions`);
			if (!value.length) { this.toast("acc.noSuggestions"); return; }
			this.done(openRecord(this, {
				title: this.text("acc.suggestions"), saveText: this.text("acc.takeOver"), data: { hint: this.text("acc.suggestionsHint"), numbers: value.map((s) => s.number) }, fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "numbers", label: "fin.accounts", type: "multi", options: value.map((s) => ({ key: s.number, text: `${s.number} ${s.name}` })) }],
				save: (v: Values) => ((v.numbers as string[]).length ? request("POST", `${L}/accounts/suggestions`, { numbers: v.numbers }) : Promise.resolve())
			}));
		});
	}
}
