import CheckBox from "sap/m/CheckBox";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Input from "sap/m/Input";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import InvisibleText from "sap/ui/core/InvisibleText";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { ApiError } from "../service/Api";
import type BaseController from "./BaseController";
import { openRecord, type Field, type Values } from "./RecordDialog";

export interface PickRow { id: string; name: string; /** offene Menge als Dezimalzahl */ open: string; unit: string; note?: string }
interface Options { title: string; saveText: string; rows: PickRow[]; fields: Field[]; data: Values; /** Mengen eingeben; sonst nur an- und abwählen */ quantities?: boolean; preselect?: boolean; optional?: boolean; save: (picked: { id: string; quantity: string }[], values: Values) => Promise<unknown> }

/** Auswahl von Belegpositionen mit Menge; für Beauftragung, Serviceauftrag, Übergabe und Annahme. */
export function openPick(owner: BaseController, options: Options): Promise<boolean> {
	const { quantities = true, preselect = true } = options;
	const text = (key: string) => owner.text(key);
	// Kopien der Zeile übernehmen den Verweis auf ihre eigene Beschriftung
	const label = new InvisibleText({ text: `${text("sal.quantity")}: {r>name}` });
	const table = new Table({
		ariaLabelledBy: [], autoPopinMode: false, noDataText: text("sal.nothingOpen"),
		columns: [
			new Column({ header: new Text({ text: text("sal.item") }) }),
			...(quantities ? [new Column({ width: "8rem", hAlign: "End", header: new Text({ text: text("sal.openQuantity") }) }), new Column({ width: "8rem", header: new Text({ text: text("sal.quantity") }) })] : [])
		],
		items: {
			path: "r>/rows", templateShareable: false, template: new ColumnListItem({
				// Felder stecken in einer VBox, sonst benennt die Tabelle sie nur nach der Spalte
				cells: [
					new VBox({ renderType: "Bare", items: [new CheckBox({ selected: "{r>picked}", text: "{r>name}", wrapping: true }), new Text({ text: "{r>note}", visible: "{= !!${r>note} }" }).addStyleClass("nxMuted sapUiSmallMarginBegin")] }),
					...(quantities ? [new Text({ text: "{r>openText}" }), new VBox({ renderType: "Bare", items: [label, new Input({ value: "{r>quantity}", textAlign: "End", enabled: "{r>picked}", valueState: "{r>state}", valueStateText: text("sal.quantityHint"), ariaLabelledBy: [label] })] })] : [])
				]
			})
		}
	});
	return openRecord(owner, {
		title: options.title, saveText: options.saveText, fields: options.fields, extra: [table],
		data: { ...options.data, rows: options.rows.map((r) => ({ ...r, picked: preselect, quantity: showDecimal(r.open), openText: `${showDecimal(r.open)} ${r.unit}`, state: "None" })) },
		save: async (values, model) => {
			const rows = values.rows as (PickRow & { picked: boolean; quantity: string })[];
			let bad = false;
			const picked = rows.flatMap((r, i) => {
				if (!r.picked) return [];
				const quantity = quantities ? parseDecimal(r.quantity) : "1";
				const wrong = !quantity || !/[1-9]/.test(quantity) || quantity.startsWith("-");
				model.setProperty(`/rows/${i}/state`, wrong ? "Error" : "None");
				bad ||= wrong;
				return [{ id: r.id, quantity: quantity ?? "" }];
			});
			if (bad) throw new ApiError(422, "VALIDATION", text("sal.quantityHint"));
			if (!picked.length && !options.optional) throw new ApiError(422, "VALIDATION", text("sal.pickOne"));
			await options.save(picked, values);
		}
	});
}
