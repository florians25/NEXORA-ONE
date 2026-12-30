import MessageToast from "sap/m/MessageToast";
import Button from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import DatePicker from "sap/m/DatePicker";
import Input from "sap/m/Input";
import type { Input$SuggestEvent } from "sap/m/Input";
import Label from "sap/m/Label";
import Select from "sap/m/Select";
import Text from "sap/m/Text";
import TextArea from "sap/m/TextArea";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import Item from "sap/ui/core/Item";
import ListItem from "sap/ui/core/ListItem";
import type Context from "sap/ui/model/Context";
import JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import type { Option, Values } from "../controller/RecordDialog";
import ScanButton from "../control/ScanButton";
import { request } from "./Api";
import { takeNumber } from "./articles";
import { scanInto } from "./camera";

export interface LineField {
	/** Name wie im Rumpf der Schnittstelle: Feldfehler "items/0/quantity" erscheinen am Feld */
	name: string;
	/** i18n-Schlüssel */
	label: string;
	/** info: nur Anzeige · product: Artikelsuche, Schlüssel in `<name>Id` */
	type?: "text" | "number" | "area" | "date" | "select" | "check" | "info" | "product";
	required?: boolean;
	/** Ausdruck über die Zeile, z. B. "${r>tracking} === 'serial'" */
	visible?: string;
	/** feste Auswahl; ohne Angabe liest das Feld `<name>Options` der Zeile */
	options?: Option[];
	wide?: boolean;
	hint?: string;
	/** Textfeld mit Kamerascan: je Code eine Zeile */
	scan?: boolean;
	maxLength?: number;
	/** Artikelsuche über alle aktiven Artikel statt nur über Lagerware, also auch Dienstleistungen und Pauschalen */
	allProducts?: boolean;
}
export interface LinesOptions {
	/** Eigenschaft im Dialogmodell mit der Liste */
	path: string;
	title: string;
	/** Ausdruck für die Überschrift der Zeile */
	heading: string;
	fields: LineField[];
	add?: { text: string; line: () => Values };
	removable?: boolean;
	changed?: (name: string, line: Values, model: JSONModel, path: string) => void | Promise<void>;
}
export interface Product { ID: string; Number: string; Name: string; Unit: string; Tracking: string; Available: number }

/**
 * Bearbeitung von Positionen in einem Dialog. Jede Position ist eine Zeile mit Nummer, beschrifteten Feldern und Löschen:
 * das bricht auf dem Telefon um, ohne dass Spalten verrutschen.
 */
export default function linesEditor(owner: BaseController, options: LinesOptions): Control {
	const text = (key: string) => owner.text(key);
	const root = `r>/${options.path}`;
	let timer: ReturnType<typeof setTimeout>;

	const cell = (f: LineField, index: number): VBox => {
		const path = `r>${f.name}`, field = { customData: [new CustomData({ key: "field", value: `${options.path}/${index}/${f.name}` })] };
		const change = (event: { getSource(): unknown }) => void (async () => {
			const context = (event.getSource() as Control).getBindingContext("r") as Context;
			await options.changed?.(f.name, context.getObject() as Values, context.getModel() as JSONModel, context.getPath());
		})().catch((e: unknown) => owner.showError(e));
		const control = ((): Control => {
			switch (f.type) {
				case "info": return new Text({ text: `{${path}}` });
				case "area": return new TextArea({ ...field, value: `{${path}}`, rows: 2, growing: true, growingMaxLines: 8, width: "100%", maxLength: f.maxLength ?? 2000, placeholder: f.hint && text(f.hint), change });
				case "check": return new CheckBox({ ...field, selected: `{${path}}`, text: text(f.label), select: change });
				case "date": return new DatePicker({ ...field, value: `{${path}}`, valueFormat: "yyyy-MM-dd", displayFormat: "medium", change });
				case "select": return new Select({ ...field, selectedKey: `{${path}}`, forceSelection: false, width: "100%", change,
					items: { path: f.options ? `r>/options/${options.path}.${f.name}` : `r>${f.name}Options`, templateShareable: false, length: 1000, template: new Item({ key: "{r>key}", text: "{r>text}" }) } });
				case "product": {
					// Jede Zeile hat ihre eigenen Treffer: Teilten sie sich eine Liste, leerte die Suche in einer Zeile den Artikel der anderen
					const hits = new JSONModel([]);
					const found = (input: Input, products: Product[]) => {
						hits.setData(products);
						const model = input.getModel("r") as JSONModel, known = (model.getProperty("/products") as Product[] | undefined) ?? [];
						model.setProperty("/products", [...products, ...known.filter((k) => !products.some((x) => x.ID === k.ID))]);
					};
					const input = new Input({
					...field, selectedKey: `{r>${f.name}Id}`, value: `{${path}}`, showSuggestion: true, startSuggestion: 1, filterSuggests: false, maxLength: 200, placeholder: f.hint && text(f.hint),
					change: (event: { getSource(): Input }) => {
						const input = event.getSource(), set = f.allProducts ? "Products" : "StockProducts", select = `ID,Number,Name,Unit,Tracking${f.allProducts ? "" : ",Available"}`;
						clearTimeout(timer);
						void takeNumber(input, async (id) => (await request<{ value: Product[] }>("GET", `/odata/v4/${set}?${new URLSearchParams({ $select: select, $filter: `ID eq ${id}` }).toString()}`)).value,
							(products) => { found(input, products as Product[]); }).catch((e: unknown) => owner.showError(e)).then(() => {
								// Sonst stünde die Nummer unbemerkt als Bezeichnung in der Position
								if (!input.getSelectedKey() && /^\d{6}$/.test(input.getValue().trim())) MessageToast.show(text("pur.unknownNumber").replace("{0}", input.getValue().trim()));
								change(event);
							});
					},
					suggest: (event: Input$SuggestEvent) => {
						const input = event.getSource(), term = (event.getParameter("suggestValue") ?? "").trim();
						clearTimeout(timer);
						timer = setTimeout(async () => {
							try {
								const query = new URLSearchParams({ $select: `ID,Number,Name,Unit,Tracking${f.allProducts ? "" : ",Available"}`, $top: "20", $filter: "Active eq true", ...(term ? { $search: term } : {}) }).toString();
								found(input, (await request<{ value: Product[] }>("GET", `/odata/v4/${f.allProducts ? "Products" : "StockProducts"}?${query}`)).value);
							} catch (e) { owner.showError(e); }
						}, 250);
					},
					suggestionItems: { path: "hit>/", templateShareable: false, template: new ListItem({ key: "{hit>ID}", text: "{hit>Name}", additionalText: "{hit>Number}" }) }
				});
					input.setModel(hits, "hit");
					return input;
				}
				default: return new Input({ ...field, value: `{${path}}`, maxLength: f.maxLength ?? 200, ...(f.type === "number" ? { textAlign: "End" as const } : {}), placeholder: f.hint && text(f.hint), change });
			}
		})();
		const label = new Label({ text: f.type === "check" ? "" : text(f.label), required: f.required ?? false, ...(f.type === "check" || f.type === "info" ? {} : { labelFor: control }) });
		const scan = f.scan ? [new ScanButton({ text: text("scan.open"), press: (event) => {
			const at = (event.getSource() as Control).getBindingContext("r") as Context, model = at.getModel() as JSONModel, target = `${at.getPath()}/${f.name}`;
			void scanInto(owner, () => (model.getProperty(target) as string) ?? "", (value) => model.setProperty(target, value));
		} })] : [];
		const box = new VBox({ renderType: "Bare", items: [label, control, ...scan], ...(f.visible ? { visible: `{= ${f.visible} }` as const } : {}) });
		box.addStyleClass("purCell");
		if (f.wide) box.addStyleClass("purWide");
		return box;
	};

	const list = new VBox({
		renderType: "Bare",
		items: {
			path: root, templateShareable: false,
			factory: (_id: string, context: Context) => {
				const index = Number(context.getPath().split("/").pop());
				// Steht die Bezeichnung schon als Feld in der Zeile, genügt die Nummer
				const named = options.fields.some((f) => f.type !== "info" && f.name === /^\{= \$\{r>(\w+)\} \|\||^\{r>(\w+)\}$/.exec(options.heading)?.slice(1).find(Boolean));
				const head = new Title({ text: named ? String(index + 1) : options.heading, level: "H4", titleStyle: "H6", wrapping: true });
				const remove = options.removable ? [new Button({ icon: "sap-icon://delete", type: "Transparent", tooltip: text("pur.removeLine"), press: (event) => {
						const at = (event.getSource() as Control).getBindingContext("r") as Context, model = at.getModel() as JSONModel;
						model.setProperty(`/${options.path}`, (model.getProperty(`/${options.path}`) as object[]).filter((x) => x !== at.getObject()));
				} })] : [];
				const grid = new VBox({ renderType: "Bare", items: options.fields.map((f) => cell(f, index)) });
				grid.addStyleClass("purGrid");
				const card = new VBox({ renderType: "Bare", items: [head, grid, ...remove] });
				card.addStyleClass("purLine");
				if (named) card.addStyleClass("purNamed");
				return card;
			}
		}
	});
	list.addStyleClass("purLines");
	const box = new VBox({ renderType: "Bare", items: [
		new Title({ text: text(options.title), level: "H3", titleStyle: "H5" }), list,
		...(options.add ? [new Button({ text: options.add.text, icon: "sap-icon://add", press: (event) => {
			const model = (event.getSource() as Control).getModel("r") as JSONModel;
			model.setProperty(`/${options.path}`, [...(model.getProperty(`/${options.path}`) as object[]), options.add!.line()]);
		} })] : [])
	] });
	box.addStyleClass("purEditor nxStack sapUiSmallMarginBeginEnd");
	return box;
}
/** Feste Auswahllisten der Positionen für das Dialogmodell */
export const lineOptions = (path: string, fields: LineField[]) => Object.fromEntries(fields.filter((f) => f.options).map((f) => [`${path}.${f.name}`, f.options]));
/** Der gewählte Artikel eines Suchfelds. Steht dort anderer Text als sein Name, gilt keine Auswahl: das Feld wird geleert. */
export function chosenProduct(model: JSONModel, idPath: string, namePath: string): Product | undefined {
	const id = model.getProperty(idPath) as string, product = (model.getProperty("/products") as Product[] | undefined)?.find((p) => p.ID === id && p.Name === model.getProperty(namePath));
	if (!product) { model.setProperty(idPath, ""); model.setProperty(namePath, ""); }
	return product;
}
