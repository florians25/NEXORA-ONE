import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import { productGroups, taxClasses } from "../controller/ProductForm";
import { openRecord, type Option } from "../controller/RecordDialog";
import type SalesBase from "../controller/SalesBase";
import type { Values } from "../controller/RecordDialog";
import salesFormatter from "../model/salesFormatter";
import { request } from "./Api";

interface Preview { id: string; name: string; number: string; before: string; after: string; noBasis: boolean }

/** Mehrere Artikel gemeinsam ändern. Neue Preise stehen vor dem Sichern in der Vorschau. */
export async function bulkEdit(owner: SalesBase, items: { id: string; version: number }[]): Promise<boolean> {
	const permissions = owner.session().permissions, costs = permissions.includes("sales.internal") || permissions.includes("purchase.read"), text = (key: string) => owner.text(key);
	const choices = (prefix: string, keys: string[]): Option[] => keys.map((key) => ({ key, text: text(prefix + key) }));
	let groups: Option[] = [], turn = 0;
	if (!(await owner.run(async () => { groups = await productGroups(); }))) return false;
	const price = (v: Values) => ({ price: { basis: v.basis, percent: owner.decimals(v, ["percent"]).percent ?? "0", rounding: v.rounding } });
	const send = (body: object) => request<{ value: Preview[] }>("POST", "/api/v1/products/bulk", { items, ...body });
	const preview = async (model: JSONModel) => {
		const v = model.getData() as Values, mine = ++turn;
		if (v.what !== "price" || !(v.percent as string).trim()) { model.setProperty("/preview", []); return; }
		const { value } = await send({ ...price(v), dryRun: true });
		if (mine === turn) model.setProperty("/preview", value.map((x) => ({ ...x, before: salesFormatter.price(x.before), after: x.noBasis ? text("sal.bulk.noBasis") : salesFormatter.price(x.after) })));
	};
	const title = new Title({ text: text("sal.bulk.preview"), level: "H3", titleStyle: "H5" });
	const table = new Table({
		ariaLabelledBy: [title], columns: [new Column({ header: new Text({ text: text("sal.product") }) }), new Column({ width: "8rem", hAlign: "End", header: new Text({ text: text("sal.bulk.before") }) }), new Column({ width: "8rem", hAlign: "End", header: new Text({ text: text("sal.bulk.after") }) })],
		items: { path: "r>/preview", templateShareable: false, length: 500, template: new ColumnListItem({ cells: [new Text({ text: "{r>name} ({r>number})" }), new Text({ text: "{r>before}" }), new Text({ text: "{r>after}" })] }) }
	});
	const box = new VBox({ renderType: "Bare", items: [title, table], visible: "{= ${r>/what} === 'price' && ${r>/preview/length} > 0 }" });
	box.addStyleClass("nxStack sapUiSmallMarginBeginEnd purEditor");
	return openRecord(owner, {
		title: owner.text("sal.bulk.title", [String(items.length)]), data: { what: "price", basis: "sales", percent: "", rounding: "0.01", GroupID: "", TaxClass: "standard", state: "active", usage: "both", preview: [] },
		fields: [
			{ name: "what", label: "sal.bulk.what", type: "select", options: choices("sal.bulk.what.", ["price", "group", "tax", "usage", "state"]) },
			{ name: "basis", label: "sal.bulk.basis", type: "select", options: choices("sal.bulk.basis.", ["sales", ...(costs ? ["purchase"] : [])]), visible: "${r>/what} === 'price'" }, { name: "percent", label: "sal.bulk.percent", type: "number", required: true, hint: "sal.bulk.percentHint", visible: "${r>/what} === 'price'" },
			{ name: "rounding", label: "sal.bulk.rounding", type: "select", options: ["0.01", "0.1", "1"].map((key) => ({ key, text: salesFormatter.price(key) })), visible: "${r>/what} === 'price'" },
			{ name: "GroupID", label: "sal.group", type: "select", options: groups, visible: "${r>/what} === 'group'" }, { name: "TaxClass", label: "sal.taxClass", type: "select", options: taxClasses(owner), visible: "${r>/what} === 'tax'" },
			{ name: "usage", label: "sal.usageFlags", type: "select", options: choices("sal.usage.", ["both", "shop", "service"]), visible: "${r>/what} === 'usage'" },
			{ name: "state", label: "status", type: "select", options: choices("sal.", ["active", "inactive"]), visible: "${r>/what} === 'state'" }
		],
		extra: [box], changed: (_name, model) => preview(model),
		save: async (v) => {
			if (v.what === "price") { if (!owner.decimals(v, ["percent"]).percent) owner.needed(v, "percent"); await send(price(v)); }
			else await send(v.what === "group" ? { groupId: v.GroupID || null } : v.what === "tax" ? { taxClass: v.TaxClass } : v.what === "usage" ? { usage: v.usage } : { active: v.state === "active" });
		}
	});
}
