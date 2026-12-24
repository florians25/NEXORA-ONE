import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import linesEditor, { lineOptions, type LineField } from "../service/LinesEditor";
import { etag } from "../service/SupplyDialogs";
import { O, R, type List } from "./OrderBase";
import { openRecord, type Field, type Option } from "./RecordDialog";
import SupplyList from "./SupplyList";

interface Spare {
	id: string; version: number; productId: string; name: string; number: string; category: string; note: string; depositAmount: string | null; returnRequired: boolean; active: boolean;
	models: { manufacturer: string; model: string; quantity: string }[]; alternatives: { id: string; note: string }[]; usage: { id: string; number: string; device: string; quantity: string }[];
}

/**
 * Ersatzteilkatalog mit passenden Gerätemodellen und Alternativen.
 * @namespace nexora.web.controller
 */
export default class SpareParts extends SupplyList {
	onInit() {
		this.start({
			list: "spare-parts", route: "spareParts",
			fields: [this.search, { key: "state", label: "status", kind: "select", initial: "active", options: [{ key: "active", text: this.text("rep.activeParts") }, { key: "all", text: this.text("status.all") }], filter: ([v]) => (v === "active" ? new Filter("Active", FilterOperator.EQ, true) : undefined) },
				{ key: "empty", label: "rep.withoutStock", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Available", FilterOperator.LE, 0) : undefined) }],
			sorts: [{ key: "Name", label: "name" }, { key: "Category", label: "rep.category" }, { key: "Available", label: "rep.available" }], groups: [{ key: "category", label: "rep.category", path: "Category", text: (r) => (r.getProperty("Category") as string) || "–" }]
		});
		this.onShown("spareParts", () => { this.list.refresh(); return Promise.resolve(); });
	}
	onCreate() { void this.edit(); }
	onOpenPart(event: ListItemBase$PressEvent) {
		const id = event.getSource().getBindingContext()!.getProperty("ID") as string;
		void this.run(async () => {
			const spare = await request<Spare>("GET", `${R}/spare-parts/${id}`);
			if (this.may("product.write")) await this.edit(spare);
			else { this.setJson("s", spare); await this.openDialog("SparePart"); }
		});
	}
	private async edit(spare?: Spare) {
		let others: Option[] = [];
		if (!(await this.run(async () => { others = (await request<List<{ ID: string; Name: string; Number: string }>>("GET", `${O}/SpareParts?$select=ID,Name,Number&$filter=Active%20eq%20true&$orderby=Name&$top=500`)).value.filter((x) => x.ID !== spare?.id).map((x) => ({ key: x.ID, text: `${x.Name} (${x.Number})` })); }))) return;
		const models: LineField[] = [{ name: "manufacturer", label: "manufacturer", required: true, maxLength: 100 }, { name: "model", label: "assetModel", required: true, maxLength: 100 }, { name: "quantity", label: "rep.perDevice", type: "number", required: true }];
		const alternatives: LineField[] = [{ name: "id", label: "rep.sparePart", type: "select", options: others, required: true }, { name: "note", label: "pur.remark", maxLength: 300 }];
		const product: LineField[] = [{ name: "name", label: "pur.product", type: "product", required: true, wide: true, hint: "rep.stockedHint" }];
		const fields: Field[] = [{ name: "category", label: "rep.category", maxLength: 100 }, { name: "note", label: "pur.remark", type: "area" }, { name: "returnRequired", label: "rep.returnRequired", type: "check", hint: "rep.returnRequiredHint" }, { name: "depositAmount", label: "rep.deposit", type: "number" }, { name: "active", label: "fs.active", type: "check" }];
		if (await openRecord(this, {
			title: spare ? `${spare.name} (${spare.number})` : this.text("rep.spareCreate"), wide: true, fields,
			data: { category: spare?.category ?? "", note: spare?.note ?? "", returnRequired: spare?.returnRequired ?? false, depositAmount: toInput(spare?.depositAmount, 2), active: spare?.active ?? true, products: [], product: [{ name: "", nameId: "" }], models: (spare?.models ?? [{ manufacturer: "", model: "", quantity: "1" }]).map((m) => ({ ...m, quantity: toInput(m.quantity) })), alternatives: spare?.alternatives.map((a) => ({ id: a.id, note: a.note })) ?? [], options: lineOptions("alternatives", alternatives) },
			extra: [...(spare ? [] : [linesEditor(this, { path: "product", title: "pur.product", heading: "{r>name}", fields: product })]),
				linesEditor(this, { path: "models", title: "rep.models", heading: "{r>manufacturer} {r>model}", fields: models, removable: true, add: { text: this.text("rep.addModel"), line: () => ({ manufacturer: "", model: "", quantity: "1" }) } }),
				...(others.length ? [linesEditor(this, { path: "alternatives", title: "rep.alternatives", heading: "{r>note}", fields: alternatives, removable: true, add: { text: this.text("rep.addAlternative"), line: () => ({ id: others[0].key, note: "" }) } })] : [])],
			save: (v) => {
				const productId = spare?.productId ?? (v.product as { nameId: string }[])[0].nameId;
				if (!productId) throw this.supply.invalid("product/0/name");
				const body = { productId, category: v.category, note: v.note, returnRequired: v.returnRequired, depositAmount: v.depositAmount ? toDecimal(v.depositAmount) : null, active: v.active, models: (v.models as Spare["models"]).map((m) => ({ ...m, quantity: toDecimal(m.quantity) })), alternatives: v.alternatives };
				return spare ? request("PUT", `${R}/spare-parts/${spare.id}`, body, etag(spare.version)) : request("POST", `${R}/spare-parts`, body);
			}
		})) { this.toast(); this.list.refresh(); }
	}
}
