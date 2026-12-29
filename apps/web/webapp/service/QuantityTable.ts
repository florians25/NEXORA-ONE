import Button from "sap/m/Button";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import FlexBox from "sap/m/FlexBox";
import HBox from "sap/m/HBox";
import Input from "sap/m/Input";
import MultiComboBox from "sap/m/MultiComboBox";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import InvisibleText from "sap/ui/core/InvisibleText";
import Item from "sap/ui/core/Item";
import type Context from "sap/ui/model/Context";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { toDecimal, toInput } from "../model/supplyFormatter";

/** Zeile mit Mengenfeld: `maximum` ist die höchste sinnvolle Menge, `values` füllt die Spalten der Reihe nach. `extra`: Zusatzangebot, das „Alles“ nicht mitnimmt. */
export interface QuantityRow { name: string; info: string; unit: string; maximum: string; quantity: string; values: string[]; extra?: boolean; /** Exemplare zur Auswahl; die Menge folgt dann der Auswahl in `picked` */ serials?: string[]; picked?: string[] }

/**
 * Kompakte Positionsliste für Dialoge, die nur Mengen abfragen: teilen, liefern, ankündigen, schließen.
 * Feldfehler des Servers ("items/0/quantity") erscheinen am Mengenfeld der Zeile.
 */
export default function quantityTable(owner: BaseController, options: { title: string; columns: string[]; quantity: string }): Control {
	const text = (key: string) => owner.text(key), title = new Title({ text: text(options.title), level: "H3", titleStyle: "H5" }), label = new InvisibleText({ text: text(options.quantity) }), serialLabel = new InvisibleText({ text: text("pur.serials") });
	const fill = (all: boolean) => (event: { getSource(): Button }) => {
		const model = event.getSource().getModel("r") as JSONModel;
		model.setProperty("/items", (model.getProperty("/items") as QuantityRow[]).map((x) => ({ ...x, quantity: !all ? "0" : x.extra ? x.quantity : toInput(x.maximum), ...(x.serials?.length ? { picked: all ? x.serials.slice(0, Number(x.maximum)) : [] } : {}) })));
	};
	const strong = (path: string) => { const t = new Text({ text: path, wrapping: false }); t.addStyleClass("salStrong"); return t; };
	const muted = (path: string, more = "") => { const t = new Text({ text: path, wrapping: more !== "nxLineInfo" }); t.addStyleClass(`nxMuted ${more}`); return t; };
	const column = (key: string, end: boolean, width?: string, screen?: string) => new Column({ hAlign: end ? "End" : "Begin", ...(width ? { width } : {}), ...(screen ? { minScreenWidth: screen } : {}), header: new Text({ text: text(key) }) });
	const table = new Table({
		ariaLabelledBy: [title], noDataText: text("pur.noLines"),
		columns: [column("pur.product", false), ...options.columns.map((key) => column(key, true, "6.5rem", "Tablet")), column(options.quantity, true, "8.5rem")],
		items: {
			path: "r>/items", templateShareable: false,
			factory: (_id: string, context: Context) => {
				const index = Number(context.getPath().split("/").pop());
				const top = new HBox({ renderType: "Bare", items: [strong("{r>name}"), muted("{r>info}", "nxLineInfo")] });
				top.addStyleClass("salLineTop");
				const name = new VBox({ renderType: "Bare", items: [top, muted("{r>summary}", "salLineSum")] });
				name.addStyleClass("salLine");
				const serials = (context.getObject() as QuantityRow).serials ?? [], picks = serials.length > 0;
				if (picks) name.addItem(new MultiComboBox({
					width: "100%", maxWidth: "24rem", placeholder: text("pur.split.choose"), ariaLabelledBy: [serialLabel], selectedKeys: "{r>picked}", items: serials.map((x) => new Item().setKey(x).setText(x)),
					selectionChange: (event) => { const box = event.getSource(), at = box.getBindingContext("r")!; (box.getModel("r") as JSONModel).setProperty(`${at.getPath()}/quantity`, String(box.getSelectedKeys().length)); },
					customData: [new CustomData({ key: "field", value: `items/${index}/serials` })]
				}));
				return new ColumnListItem({ vAlign: "Middle", cells: [
					name, ...options.columns.map((_key, i) => new Text({ text: `{r>values/${i}}`, wrapping: false })),
					new Input({ value: "{r>quantity}", editable: !picks, textAlign: "End", description: "{r>unit}", fieldWidth: "55%", ariaLabelledBy: [label], customData: [new CustomData({ key: "field", value: `items/${index}/quantity` })] })
				] });
			}
		}
	});
	table.addStyleClass("salLines nxForm");
	const bar = new FlexBox({ renderType: "Bare", items: [title, new Button({ text: text("pur.fillAll"), type: "Transparent", press: fill(true) }).addStyleClass("salEnd"), new Button({ text: text("pur.fillNone"), type: "Transparent", press: fill(false) })] });
	bar.addStyleClass("salEditBar");
	const box = new VBox({ renderType: "Bare", items: [label, serialLabel, bar, table] });
	box.addStyleClass("nxStack sapUiSmallMarginBeginEnd purEditor");
	return box;
}
/** Zeilen fürs Dialogmodell; auf dem Telefon stehen die Spaltenwerte unter dem Namen */
export const quantityRows = <T extends object>(owner: BaseController, columns: string[], rows: (T & QuantityRow)[]) => rows.map((r) => ({ ...r, summary: columns.map((key, i) => `${owner.text(key)} ${r.values[i]}`).join(" · ") }));
/** Nur Zeilen mit Menge; `rows` nennt ihre Stelle im Dialog, damit Feldfehler dort ankommen */
export function entered<T extends object>(items: unknown): { rows: number[]; items: (T & { quantity: string })[] } {
	const used = (items as (T & { quantity: string })[]).map((x, index) => ({ index, x: { ...x, quantity: toDecimal(x.quantity) } })).filter(({ x }) => !["", "0"].includes(x.quantity));
	return { rows: used.map((u) => u.index), items: used.map((u) => u.x) };
}
