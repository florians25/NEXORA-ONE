import ManagedObject from "sap/ui/base/ManagedObject";
import Button from "sap/m/Button";
import Input from "sap/m/Input";
import MultiComboBox from "sap/m/MultiComboBox";
import Select from "sap/m/Select";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import HBox from "sap/m/HBox";
import Item from "sap/ui/core/Item";
import InvisibleText from "sap/ui/core/InvisibleText";
import type BaseController from "../controller/BaseController";
import { readAll } from "./itsmTools";
import { type Catalog, type CatalogField, type CatalogObject, type Expr, isMany, needsValue } from "./workflowTools";

/** Namen vom Mandanten nie als Bindung lesen */
const escape = (value: string) => ManagedObject.escapeSettingsValue(value) as string;
type Group = { all: Expr[] } | { any: Expr[] };
type Leaf = { field: string; op: string; value?: string | string[] };
const listOf = (g: Group) => ("all" in g ? g.all : g.any);

/** Bedingungen als verschachtelte Zeilen: Feld, Vergleich, Wert. Liefert mit `value` den Ausdrucksbaum oder null für „immer“. */
export class ConditionEditor {
	readonly content = new VBox({ renderType: "Bare" }).addStyleClass("nxStack");
	private root: Group;
	private readonly owner: BaseController;
	private readonly catalog: Catalog;
	private readonly object: CatalogObject;
	private partners: { key: string; text: string }[] | undefined;

	constructor(owner: BaseController, catalog: Catalog, object: CatalogObject, start: Expr | null) {
		this.owner = owner; this.catalog = catalog; this.object = object;
		const copy = start ? JSON.parse(JSON.stringify(start)) as Expr : null;
		this.root = copy ? ("field" in copy ? { all: [copy] } : copy) : { all: [] };
		this.draw();
	}
	value(): Expr | null {
		// Leere Gruppen fallen weg; unvollständige Zeilen meldet die Prüfung
		const tidy = (e: Expr): Expr | null => {
			if ("field" in e) return needsValue(e.op) ? e : { field: e.field, op: e.op };
			const list = listOf(e).map(tidy).filter((x): x is Expr => !!x);
			return list.length ? ("all" in e ? { all: list } : { any: list }) : null;
		};
		return tidy(this.root);
	}
	private t(key: string) { return this.owner.text(key); }
	private draw(focus = false) {
		this.content.destroyItems();
		this.content.addItem(this.group(this.root, null, 0));
		if (!listOf(this.root).length) this.content.insertItem(new Text({ text: this.t("wf.noCondition") }).addStyleClass("nxMuted"), 0);
		if (focus) setTimeout(() => (this.content.findAggregatedObjects(true, (c) => c.isA("sap.m.Select")).pop() as Select | undefined)?.focus(), 50);
	}
	private group(g: Group, remove: (() => void) | null, depth: number): VBox {
		const list = listOf(g), box = new VBox({ renderType: "Bare" }).addStyleClass("wfGroup"), label = (key: string) => new InvisibleText({ text: this.t(key) }).toStatic();
		const mode = new Select({ selectedKey: "all" in g ? "all" : "any", items: [new Item({ key: "all", text: this.t("wf.allOf") }), new Item({ key: "any", text: this.t("wf.anyOf") })], ariaLabelledBy: [label("wf.groupMode")] });
		mode.attachChange(() => {
			const next = mode.getSelectedKey() === "all" ? { all: list } : { any: list };
			for (const k of ["all", "any"]) delete (g as Record<string, unknown>)[k];
			Object.assign(g, next);
		});
		box.addItem(new HBox({ wrap: "Wrap", alignItems: "Center", items: [mode, ...(remove ? [new Button({ icon: "sap-icon://delete", type: "Transparent", tooltip: this.t("wf.removeGroup"), press: remove })] : [])] }).addStyleClass("nxRow"));
		list.forEach((e, i) => {
			const drop = () => { list.splice(i, 1); this.draw(); };
			box.addItem("field" in e ? this.line(e, drop) : this.group(e, drop, depth + 1));
		});
		box.addItem(new HBox({
			wrap: "Wrap", items: [
				new Button({ text: this.t("wf.addCondition"), icon: "sap-icon://add", type: "Transparent", press: () => { const f = this.object.fields[0]; list.push({ field: f.key, op: this.catalog.operators[f.type][0] }); this.draw(true); } }),
				...(depth < 2 ? [new Button({ text: this.t("wf.addGroup"), type: "Transparent", press: () => { list.push("all" in g ? { any: [] } : { all: [] }); this.draw(); } })] : [])
			]
		}));
		return box;
	}
	private line(e: Leaf, remove: () => void): HBox {
		const label = (key: string) => new InvisibleText({ text: this.t(key) }).toStatic(), field = this.object.fields.find((f) => f.key === e.field);
		const fields = new Select({ width: "14rem", selectedKey: e.field, forceSelection: false, ariaLabelledBy: [label("wf.field")], items: this.object.fields.map((f) => new Item({ key: f.key, text: escape(f.label) })) });
		fields.attachChange(() => { e.field = fields.getSelectedKey(); const next = this.object.fields.find((f) => f.key === e.field)!; e.op = this.catalog.operators[next.type][0]; delete e.value; this.draw(); });
		const row = new HBox({ wrap: "Wrap", alignItems: "Center", items: [fields] }).addStyleClass("nxRow wfCondition");
		if (field) {
			const ops = new Select({ width: "13rem", selectedKey: e.op, ariaLabelledBy: [label("wf.comparison")], items: this.catalog.operators[field.type].map((o) => new Item({ key: o, text: this.t(`wf.op.${o}`) })) });
			ops.attachChange(() => { const before = isMany(e.op); e.op = ops.getSelectedKey(); if (!needsValue(e.op) || before !== isMany(e.op)) delete e.value; this.draw(); });
			row.addItem(ops);
			if (needsValue(e.op)) row.addItem(this.input(field, e));
			if (needsValue(e.op) && ["date", "datetime"].includes(field.type)) row.addItem(new Text({ text: this.t(field.type === "date" ? "wf.days" : "wf.hours") }));
		} else row.addItem(new Text({ text: this.t("wf.unknown") }));
		row.addItem(new Button({ icon: "sap-icon://decline", type: "Transparent", tooltip: this.t("wf.removeCondition"), press: remove }));
		return row;
	}
	private input(field: CatalogField, e: Leaf) {
		const ariaLabelledBy = [new InvisibleText({ text: escape(`${field.label}: ${this.t("wf.value")}`) }).toStatic()];
		if (isMany(e.op)) {
			const options = field.type === "tags" ? this.catalog.lists.tag.map((x) => ({ key: x.text, text: x.text })) : field.ref === "partner" ? this.partners : field.ref ? this.catalog.lists[field.ref] : field.options;
			const box = new MultiComboBox({ width: "18rem", ariaLabelledBy, items: (options ?? []).map((o) => new Item({ key: escape(o.key), text: escape(o.text) })) });
			box.setSelectedKeys((e.value as string[] | undefined) ?? []);
			box.attachSelectionFinish(() => { e.value = box.getSelectedKeys(); });
			if (field.ref === "partner" && !this.partners) void readAll<{ ID: string; Name: string }>("/odata/v4/BusinessPartners?$select=ID,Name&$orderby=Name").then((rows) => { this.partners = rows.map((r) => ({ key: r.ID, text: r.Name })); this.draw(); }, (x: unknown) => this.owner.showError(x));
			return box;
		}
		const input = new Input({ width: "12rem", ariaLabelledBy, maxLength: 200 });
		input.setValue(String(e.value ?? ""));
		input.attachLiveChange(() => { const v = input.getValue().trim(); e.value = field.type === "number" ? v.replace(",", ".") : v; });
		return input;
	}
}
