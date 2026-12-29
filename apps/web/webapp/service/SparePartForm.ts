import type BaseController from "../controller/BaseController";
import { O, R, type List } from "../controller/OrderBase";
import { openRecord, type Field, type Option } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "./Api";
import { block } from "./formBlocks";
import linesEditor, { lineOptions, type LineField } from "./LinesEditor";
import SupplyDialogs, { etag } from "./SupplyDialogs";

export interface Spare {
	id: string; version: number; productId: string; name: string; number: string; category: string; note: string; depositAmount: string | null; returnRequired: boolean; active: boolean;
	models: { manufacturer: string; model: string; quantity: string }[]; alternatives: { id: string; note: string }[]; usage: { id: string; number: string; device: string; quantity: string }[];
}

/** Ersatzteil mit passenden Modellen und Alternativen pflegen; `product` legt den Artikel fest. */
export async function editSpare(owner: BaseController, spare?: Spare, product?: { id: string; name: string }): Promise<boolean> {
	let others: Option[] = [];
	if (!(await owner.run(async () => { others = (await request<List<{ ID: string; Name: string; Number: string }>>("GET", `${O}/SpareParts?$select=ID,Name,Number&$filter=Active%20eq%20true&$orderby=Name&$top=500`)).value.filter((x) => x.ID !== spare?.id).map((x) => ({ key: x.ID, text: `${x.Name} (${x.Number})` })); }))) return false;
	const models: LineField[] = [{ name: "manufacturer", label: "manufacturer", required: true, maxLength: 100 }, { name: "model", label: "assetModel", required: true, maxLength: 100 }, { name: "quantity", label: "rep.perDevice", type: "number", required: true }];
	const alternatives: LineField[] = [{ name: "id", label: "rep.sparePart", type: "select", options: others, required: true }, { name: "note", label: "pur.remark", maxLength: 300 }];
	const article: LineField[] = [{ name: "name", label: "pur.product", type: "product", required: true, wide: true, hint: "rep.stockedHint" }];
	const fields: Field[] = [...block("rep.sparePart", [{ name: "category", label: "rep.category", maxLength: 100 }, { name: "note", label: "pur.remark", type: "area" }, { name: "active", label: "fs.active", type: "check" }]), ...block("rep.oldPart", [{ name: "returnRequired", label: "rep.returnRequired", type: "check", hint: "rep.returnRequiredHint" }, { name: "depositAmount", label: "rep.deposit", type: "number" }])];
	return openRecord(owner, {
		title: spare ? `${spare.name} (${spare.number})` : product?.name ?? owner.text("rep.spareCreate"), wide: true, fields,
		data: { category: spare?.category ?? "", note: spare?.note ?? "", returnRequired: spare?.returnRequired ?? false, depositAmount: toInput(spare?.depositAmount, 2), active: spare?.active ?? true, products: [], product: [{ name: "", nameId: "" }], models: (spare?.models ?? [{ manufacturer: "", model: "", quantity: "1" }]).map((m) => ({ ...m, quantity: toInput(m.quantity) })), alternatives: spare?.alternatives.map((a) => ({ id: a.id, note: a.note })) ?? [], options: lineOptions("alternatives", alternatives) },
		extra: [...(spare || product ? [] : [linesEditor(owner, { path: "product", title: "pur.product", heading: "{r>name}", fields: article })]),
			linesEditor(owner, { path: "models", title: "rep.models", heading: "{r>manufacturer} {r>model}", fields: models, removable: true, add: { text: owner.text("rep.addModel"), line: () => ({ manufacturer: "", model: "", quantity: "1" }) } }),
			...(others.length ? [linesEditor(owner, { path: "alternatives", title: "rep.alternatives", heading: "{r>note}", fields: alternatives, removable: true, add: { text: owner.text("rep.addAlternative"), line: () => ({ id: others[0].key, note: "" }) } })] : [])],
		save: (v) => {
			const productId = spare?.productId ?? product?.id ?? (v.product as { nameId: string }[])[0].nameId;
			if (!productId) throw new SupplyDialogs(owner).invalid("product/0/name");
			const body = { productId, category: v.category, note: v.note, returnRequired: v.returnRequired, depositAmount: v.depositAmount ? toDecimal(v.depositAmount) : null, active: v.active, models: (v.models as Spare["models"]).map((m) => ({ ...m, quantity: toDecimal(m.quantity) })), alternatives: v.alternatives };
			return spare ? request("PUT", `${R}/spare-parts/${spare.id}`, body, etag(spare.version)) : request("POST", `${R}/spare-parts`, body);
		}
	});
}
