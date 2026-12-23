import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { BarRow } from "../control/BarList";
import type { BudgetRow, Rate } from "../model/projectTypes";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { decimal, fromMinutes, input } from "./ContractBase";
import { etag, integer, minutes, NONE, R, type List } from "./ProjectBase";
import ProjectPlanning from "./ProjectPlanning";
import { openRecord } from "./RecordDialog";

interface CostLine { kind: string; name: string; day: string; amount: string | null; source: string; reference: string; type: string; id: string }
interface Commitment extends CostLine { linkId: string; etag: string }
interface Budget { rows: BudgetRow[]; total: Record<string, string>; lines: CostLine[]; commitments: Commitment[]; missing: { rate: boolean; cost: number } }
interface CostSource { id: string; number: string; name: string; amount: string; supplier: string }

/**
 * Raten, Budget und Kosten der Projektseite. Beträge liefert der Server nur mit internem Recht.
 * @namespace nexora.web.controller
 */
export default abstract class ProjectFinance extends ProjectPlanning {
	protected async loadBudget() {
		const b = await request<Budget>("GET", `${R}/projects/${this.projectId}/budget`), write = this.may("project.write");
		const reversed = new Set(b.lines.filter((l) => l.source === "manual" && l.amount?.startsWith("-")).map((l) => l.name));
		const bars: BarRow[] = b.rows.filter((r) => Number(r.forecast) > 0).map((r) => {
			const [actual, committed, forecast] = [r.actual, r.committed, r.forecast].map((x) => Math.max(0, Math.round(Number(x))));
			return { label: r.name || this.text("prj.budget.general"), end: this.pf.money(r.forecast), segments: [{ value: actual, css: "nxFillP2", label: this.text("prj.budget.actual") }, { value: committed, css: "nxFillP4", label: this.text("prj.budget.committed") }, { value: Math.max(0, forecast - actual - committed), css: "nxFillWait", label: this.text("prj.budget.rest") }] };
		});
		this.json("g").setSizeLimit(1000);
		this.json("g").setData({
			...b, bars, negative: b.total.margin.startsWith("-"),
			lines: [...b.commitments.map((l) => ({ ...l, source: "order", mayUndo: write })), ...b.lines.map((l) => ({ ...l, mayUndo: write && l.source === "manual" && !l.amount?.startsWith("-") && !reversed.has(`Storno: ${l.name}`.slice(0, 200)) }))]
		});
	}
	protected phases() { return [{ key: "", text: this.text("prj.budget.general") }, ...this.plan().items.filter((i) => i.kind === "phase").map((i) => ({ key: i.id, text: i.name }))]; }
	private tasks() { return [NONE, ...this.plan().rows.map((i) => ({ key: i.id, text: `${i.number} ${i.name}` }))]; }

	onBudgetRow(event: ListItemBase$PressEvent) { this.editBudget(event.getSource().getBindingContext("g")!.getObject() as BudgetRow); }
	onBudgetGeneral() { this.editBudget((this.json("g").getData() as Budget).rows.find((r) => !r.phaseId)); }
	private editBudget(row?: BudgetRow) {
		void this.after(openRecord(this, {
			title: `${this.text("prj.budget")}: ${row?.name || this.text("prj.budget.general")}`,
			data: { minutes: fromMinutes(String(row?.plannedMinutes ?? 0)), labour: input(row?.planned.labour ?? "0"), material: input(row?.planned.material ?? "0"), external: input(row?.planned.external ?? "0"), revenue: input(row?.revenue ?? "0") },
			fields: [{ name: "minutes", label: "prj.budget.hours", type: "number", hint: "prj.effortHint" }, { name: "labour", label: "prj.budget.labour", type: "number" }, { name: "material", label: "prj.costKind.material", type: "number" }, { name: "external", label: "prj.costKind.external", type: "number" }, { name: "revenue", label: "prj.budget.revenue", type: "number" }],
			save: (v) => {
				const money = (name: string) => decimal(v[name]) || "0";
				return request("PUT", `${R}/projects/${this.projectId}/budget`, { itemId: row?.phaseId ?? null, minutes: minutes(v.minutes), labour: money("labour"), material: money("material"), external: money("external"), revenue: money("revenue") }, row?.etag ? etag(row.etag) : {});
			}
		}).then((ok) => this.done(ok)));
	}
	onAddCost() {
		void this.after(openRecord(this, {
			title: this.text("prj.cost.add"), data: { kind: "external", name: "", amount: "", day: berlinDay(), itemId: "" },
			fields: [
				{ name: "kind", label: "prj.cost.kind", type: "select", options: this.options("prj.costKind.", ["material", "external"]) }, { name: "name", label: "prj.cost.name", required: true }, { name: "amount", label: "prj.cost.net", type: "number", required: true },
				{ name: "day", label: "time.day", type: "date", required: true }, { name: "itemId", label: "prj.kind.phase", type: "select", options: this.phases() }
			],
			save: (v) => { this.require(v, "name", "amount", "day"); return request("POST", `${R}/projects/${this.projectId}/costs`, { kind: v.kind, name: v.name, amount: decimal(v.amount), day: v.day, itemId: v.itemId || null }); }
		}).then((ok) => this.done(ok)));
	}
	/** Bestellung vormerken oder Eingangsrechnung zuordnen; beide Belege entstehen in Einkauf und Finanzen */
	async onAssignCost() {
		let sources: { orders: CostSource[]; invoices: CostSource[] } = { orders: [], invoices: [] };
		if (!(await this.run(async () => { sources = await request("GET", `${R}/projects/${this.projectId}/cost-sources`); }))) return;
		const invoices = this.may("purchase.approve") ? sources.invoices : [];
		const label = (type: string, s: CostSource) => `${this.text(`flow.${type}`)} ${s.number} · ${s.name} · ${s.supplier} · ${this.pf.money(s.amount)}`;
		const options = [...invoices.map((s) => ({ key: `i:${s.id}`, text: label("supplier_invoice", s) })), ...sources.orders.map((s) => ({ key: `o:${s.id}`, text: label("purchase_order", s) }))];
		if (!options.length) { await this.run(() => Promise.reject(new Error(this.text("prj.cost.noSource")))); return; }
		void this.after(openRecord(this, {
			title: this.text("prj.cost.assign"), data: { source: options[0].key, amount: "", itemId: "", kind: "external" },
			fields: [
				{ name: "source", label: "prj.cost.source", type: "select", required: true, options }, { name: "amount", label: "prj.cost.part", type: "number", hint: "prj.cost.partHint", visible: "${r>/source}.startsWith('i:')" },
				{ name: "kind", label: "prj.cost.kind", type: "select", options: this.options("prj.costKind.", ["material", "external"]), visible: "${r>/source}.startsWith('o:')" }, { name: "itemId", label: "prj.kind.phase", type: "select", options: this.phases() }
			],
			save: (v) => {
				const [type, id] = String(v.source).split(":");
				return type === "i" ? request("POST", `${R}/projects/${this.projectId}/allocations`, { invoiceItemId: id, itemId: v.itemId || null, ...(v.amount ? { amount: decimal(v.amount) } : {}) }) : request("POST", `${R}/projects/${this.projectId}/commitments`, { orderItemId: id, itemId: v.itemId || null, kind: v.kind });
			}
		}).then((ok) => this.done(ok)));
	}
	async onUndoCost(event: Button$PressEvent) {
		const line = this.buttonRow<Commitment>(event, "g"), order = line.source === "order";
		if (!(await this.confirm(this.text(order ? "prj.cost.releaseText" : "prj.cost.reverseText", [line.name]), this.text(order ? "prj.cost.release" : "prj.cost.reverse")))) return;
		await this.change(() => (order ? request("DELETE", `${R}/project-commitments/${line.linkId}`, undefined, etag(line.etag)) : request("POST", `${R}/projects/${this.projectId}/costs`, { reversesId: line.id })));
	}

	// ── Raten ──
	protected billing(r: Rate) {
		const write = this.may("project.write"), done = r.milestoneStatus === "done", accepted = !r.acceptanceRequired || r.acceptance === "accepted" || r.acceptance === "accepted_with_defects", ready = done && accepted, live = ["active", "on_hold", "completed"].includes(this.data().status);
		const state = r.status === "billed" ? `billed${r.billableStatus === "invoiced" ? "Invoiced" : ""}` : !done ? "waiting" : ready ? "ready" : "acceptance";
		return {
			...r, stateText: this.text(`prj.rateState.${state}`), stateState: { billed: "Success", billedInvoiced: "Success", waiting: "None", ready: "Information", acceptance: "Warning" }[state], salesText: r.salesItem ? `${input(r.percent)} % ${this.text("prj.rates.of")} ${r.salesItem}` : "",
			mayBill: write && live && r.status === "planned" && ready, mayWithdraw: write && r.status === "billed" && !["invoiced", "drafted"].includes(r.billableStatus ?? ""), mayRemove: write && r.status === "planned"
		};
	}
	async onAddBilling() {
		const milestones = this.plan().rows.filter((r) => r.kind === "milestone" && r.status !== "cancelled").map((r) => ({ key: r.id, text: r.name })), order = !!this.data().sourceId;
		let items: { key: string; text: string }[] = [];
		if (!milestones.length) { await this.run(() => Promise.reject(new Error(this.text("prj.rates.noMilestone")))); return; }
		if (order && this.may("sales.read") && !(await this.run(async () => {
			const d = await request<{ items: { id: string; name: string; kind: string }[] }>("GET", `${R}/sales/documents/${this.data().sourceId}`);
			items = d.items.filter((i) => i.kind === "item").map((i) => ({ key: i.id, text: i.name }));
		}))) return;
		void this.after(openRecord(this, {
			title: this.text("prj.rates.add"), saveText: this.text("create"), data: { itemId: milestones[0].key, name: "", percent: "", amount: "", salesItemIds: [] },
			fields: [
				{ name: "itemId", label: "prj.kind.milestone", type: "select", required: true, options: milestones }, { name: "name", label: "prj.rates.name", hint: "prj.rates.nameHint" },
				...(order ? [{ name: "percent", label: "prj.rates.percent", type: "number" as const, required: true }, ...(items.length ? [{ name: "salesItemIds", label: "prj.rates.items", type: "multi" as const, options: items, hint: "prj.rates.itemsHint" }] : [])] : [{ name: "amount", label: "prj.cost.net", type: "number" as const, required: true }])
			],
			save: (v) => {
				this.require(v, "itemId", order ? "percent" : "amount");
				const chosen = v.salesItemIds as string[];
				return request("POST", `${R}/projects/${this.projectId}/billings`, { itemId: v.itemId, ...(v.name ? { name: v.name } : {}), ...(order ? { percent: decimal(v.percent), ...(chosen.length ? { salesItemIds: chosen } : {}) } : { amount: decimal(v.amount) }) });
			}
		}).then((ok) => this.done(ok)));
	}
	private rate(event: Button$PressEvent) { return this.buttonRow<Rate>(event, "m"); }
	async onBill(event: Button$PressEvent) { const r = this.rate(event); if (await this.confirm(this.text("prj.rates.billText", [r.name]), this.text("prj.rates.bill"))) await this.change(() => request("POST", `${R}/project-billings/${r.id}/bill`, {}, etag(r.etag))); }
	onWithdraw(event: Button$PressEvent) { const r = this.rate(event); void this.change(() => request("POST", `${R}/project-billings/${r.id}/withdraw`, undefined, etag(r.etag))); }
	async onRemoveBilling(event: Button$PressEvent) { const r = this.rate(event); if (await this.confirm(this.text("prj.rates.removeText", [r.name]), this.text("delete"))) await this.change(() => request("DELETE", `${R}/project-billings/${r.id}`, undefined, etag(r.etag))); }

	/** Ticket oder Serviceauftrag des Kunden zuordnen */
	async onAddLink() {
		let options: { key: string; text: string }[] = [];
		if (!(await this.run(async () => { options = (await request<List<Record<string, string>>>("GET", `${R}/projects/${this.projectId}/link-targets`)).value.map((t) => ({ key: `${t.type}:${t.id}`, text: `${this.text(`flow.${t.type}`)} ${t.number} ${t.title}` })); if (!options.length) throw new Error(this.text("prj.links.noTarget")); }))) return;
		void this.after(openRecord(this, {
			title: this.text("prj.links.add"), data: { target: options[0].key, itemId: "", hint: this.text("prj.links.hint") }, fields: [{ name: "hint", label: "prj.billing", type: "strip" }, { name: "target", label: "prj.links.target", type: "select", required: true, options }, { name: "itemId", label: "prj.links.item", type: "select", options: this.tasks() }],
			save: (v) => { const [type, targetId] = String(v.target).split(":"); return request("POST", `${R}/projects/${this.projectId}/links`, { type, targetId, itemId: v.itemId || null }); }
		}).then((ok) => this.done(ok)));
	}
	protected number(value: unknown) { return integer(value); }
}
