import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import DatePicker from "sap/m/DatePicker";
import Input from "sap/m/Input";
import Select from "sap/m/Select";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import InvisibleText from "sap/ui/core/InvisibleText";
import Item from "sap/ui/core/Item";
import type Context from "sap/ui/model/Context";
import type BaseController from "../controller/BaseController";

const strong = (text: string) => { const t = new Text({ text }); t.addStyleClass("salStrong"); return t; };
const muted = (text: string) => { const t = new Text({ text }); t.addStyleClass("nxMuted"); return t; };
const nameCell = () => new VBox({ renderType: "Bare", items: [strong("{r>name}"), muted("{r>amount}")] });

export function frame(title: Title, labels: Control[], table: Table): Control {
	table.addStyleClass("salLines nxForm");
	const box = new VBox({ renderType: "Bare", items: [...labels, title, table], visible: "{= !${r>/declined} }" });
	box.addStyleClass("nxStack sapUiSmallMarginBeginEnd purEditor");
	return box;
}
/** Angebot erfassen: je Position Preis und Liefertag, leer heißt nicht angeboten */
export function priceTable(owner: BaseController): Control {
	const text = (key: string) => owner.text(key), title = new Title({ text: text("positions"), level: "H3", titleStyle: "H5" });
	const price = new InvisibleText({ text: text("pur.inq.price") }), on = new InvisibleText({ text: text("pur.inq.availableOn") });
	return frame(title, [price, on], new Table({
		ariaLabelledBy: [title],
		columns: [new Column({ header: new Text({ text: text("pur.product") }) }), new Column({ width: "9rem", hAlign: "End", header: new Text({ text: text("pur.inq.price") }) }), new Column({ width: "10rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: text("pur.inq.availableOn") }) })],
		items: {
			path: "r>/items", templateShareable: false,
			factory: (_id: string, context: Context) => new ColumnListItem({ vAlign: "Middle", cells: [
				nameCell(), new Input({ value: "{r>unitPrice}", textAlign: "End", ariaLabelledBy: [price], customData: [new CustomData({ key: "field", value: `items/${context.getPath().split("/").pop()}/unitPrice` })] }),
				new DatePicker({ value: "{r>availableOn}", valueFormat: "yyyy-MM-dd", displayFormat: "medium", ariaLabelledBy: [on] })
			] })
		}
	}));
}
/** Bestellen: je Position der Lieferant, vorbelegt aus der Auswahl darüber */
export function awardTable(owner: BaseController): Control {
	const text = (key: string) => owner.text(key), title = new Title({ text: text("positions"), level: "H3", titleStyle: "H5" }), label = new InvisibleText({ text: text("pur.supplier") });
	return frame(title, [label], new Table({
		ariaLabelledBy: [title],
		columns: [new Column({ header: new Text({ text: text("pur.product") }) }), new Column({ width: "24rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: text("pur.supplier") }) })],
		items: { path: "r>/items", templateShareable: false, template: new ColumnListItem({ vAlign: "Middle", cells: [
			nameCell(), new Select({ selectedKey: "{r>pick}", width: "100%", forceSelection: false, ariaLabelledBy: [label], items: { path: "r>options", templateShareable: false, template: new Item({ key: "{r>key}", text: "{r>text}" }) } })
		] }) }
	}));
}
