import CheckBox from "sap/m/CheckBox";
import DatePicker from "sap/m/DatePicker";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import Select from "sap/m/Select";
import Text from "sap/m/Text";
import TextArea from "sap/m/TextArea";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import Item from "sap/ui/core/Item";

export interface FormField {
	key: string; label: string; type: string; required: boolean; help: string; options: string[];
	showIf: { field: string; equals: string } | null;
}
export interface Choice { id: string; name: string; number?: string }
export interface Choices { sites: Choice[]; devices: Choice[] }

/** Sichtbare Felder nach derselben Regel wie der Server: Bedingung auf ein früheres, sichtbares Feld. */
export function visibleKeys(fields: FormField[], answers: Record<string, string>): Set<string> {
	const visible = new Set<string>();
	for (const f of fields)
		if (!f.showIf || (visible.has(f.showIf.field) && (answers[f.showIf.field] ?? "") === f.showIf.equals)) visible.add(f.key);
	return visible;
}

/** Baut das Bestellformular aus der Definition; `answers` wird direkt fortgeschrieben. */
export function renderForm(container: VBox, fields: FormField[], answers: Record<string, string>, choices: Choices, texts: { choose: string; yes: string }) {
	container.destroyItems();
	const rows = new Map<string, VBox>();
	const controls = new Map<string, Control>();
	const apply = () => { const shown = visibleKeys(fields, answers); rows.forEach((row, key) => row.setVisible(shown.has(key))); };
	// Wer ein beanstandetes Feld ändert, nimmt die Beanstandung zurück; der Server prüft beim Absenden erneut
	const set = (key: string, value: string) => {
		answers[key] = value;
		(controls.get(key) as { setValueState?: (s: string) => void } | undefined)?.setValueState?.("None");
		apply();
	};
	for (const f of fields) {
		let control: Control;
		const value = answers[f.key] ?? "";
		if (f.type === "textarea") control = new TextArea({ value, rows: 4, width: "100%", maxLength: 4000, liveChange: (e) => set(f.key, (e.getSource() as TextArea).getValue()) });
		else if (f.type === "date") control = new DatePicker({ value, valueFormat: "yyyy-MM-dd", displayFormat: "medium", width: "100%", change: (e) => set(f.key, (e.getSource() as DatePicker).getValue()) });
		else if (f.type === "boolean") {
			answers[f.key] = value || "false";
			control = new CheckBox({ text: texts.yes, selected: value === "true", select: (e) => set(f.key, String(e.getParameter("selected"))) });
		} else if (f.type === "select" || f.type === "ci" || f.type === "site") {
			const items = f.type === "select" ? f.options.map((o) => ({ id: o, name: o })) : f.type === "ci" ? choices.devices : choices.sites;
			control = new Select({
				width: "100%", forceSelection: false, selectedKey: value,
				items: [new Item({ key: "", text: texts.choose }), ...items.map((i) => new Item({ key: i.id, text: i.name }))],
				change: (e) => set(f.key, (e.getSource() as Select).getSelectedKey())
			});
		} else control = new Input({ value, maxLength: f.type === "text" ? 200 : 20, liveChange: (e) => set(f.key, (e.getSource() as Input).getValue()) });
		controls.set(f.key, control);
		control.addCustomData(new CustomData({ key: "field", value: f.key }));
		const label = new Label({ text: f.label, required: f.required, wrapping: true, labelFor: control });
		const row = new VBox({ items: [label, control], renderType: "Bare" });
		if (f.help) row.addItem(new Text({ text: f.help }).addStyleClass("nxHelp"));
		row.addStyleClass("nxField");
		rows.set(f.key, row);
		container.addItem(row);
	}
	apply();
}
