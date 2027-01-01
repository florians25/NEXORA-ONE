import Button from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import DatePicker from "sap/m/DatePicker";
import DateTimePicker from "sap/m/DateTimePicker";
import Dialog from "sap/m/Dialog";
import Input from "sap/m/Input";
import type { Input$SuggestEvent } from "sap/m/Input";
import Label from "sap/m/Label";
import MessageStrip from "sap/m/MessageStrip";
import MultiComboBox from "sap/m/MultiComboBox";
import Select from "sap/m/Select";
import TextArea from "sap/m/TextArea";
import TimePicker from "sap/m/TimePicker";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import InvisibleText from "sap/ui/core/InvisibleText";
import Item from "sap/ui/core/Item";
import ListItem from "sap/ui/core/ListItem";
import SimpleForm from "sap/ui/layout/form/SimpleForm";
import GridData from "sap/ui/layout/GridData";
import JSONModel from "sap/ui/model/json/JSONModel";
import CoreTitle from "sap/ui/core/Title";
import FormPage from "../control/FormPage";
import ScanButton from "../control/ScanButton";
import CustomerPanel from "../service/CustomerPanel";
import { request } from "../service/Api";
import { takeNumber } from "../service/articles";
import { scanInto } from "../service/camera";
import type BaseController from "./BaseController";

export interface Option { key: string; text: string }
export interface Field {
	name: string;
	/** i18n-Schlüssel */
	label: string;
	type?: "text" | "area" | "number" | "check" | "select" | "multi" | "date" | "month" | "time" | "datetime" | "partner" | "product" | "strip" | "secret";
	required?: boolean;
	options?: Option[];
	/** Ausdruck über das Modell r, z. B. "${r>/ID} === ''" */
	visible?: string;
	maxLength?: number;
	hint?: string;
	/** Textfeld mit Kamerascan: je Code eine Zeile */
	scan?: boolean;
	/** Beginnt auf Eingabeseiten einen neuen Block mit dieser Überschrift (i18n-Schlüssel) */
	group?: string;
	/** Beschriftung aus Daten statt aus den Texten */
	caption?: string;
	/** Schaltfläche neben dem Feld, z. B. eine Suche, die mehrere Felder füllt */
	button?: { text: string; icon: string; press: (model: JSONModel) => Promise<void> };
	/** Artikelfeld: Eigenschaft mit dem Namen des Artikels, wenn ein Dialog mehrere davon hat */
	nameIn?: string;
}
export interface Values { [name: string]: unknown }
export interface RecordOptions {
	title: string;
	fields: Field[];
	data: Values;
	saveText?: string;
	/** Wirft bei Misserfolg; Feldfehler erscheinen am Feld */
	save: (data: Values, model: JSONModel) => Promise<unknown>;
	/** reagiert auf Eingaben, z. B. für abhängige Listen */
	changed?: (name: string, model: JSONModel) => void | Promise<void>;
	remove?: { text: string; action: () => Promise<unknown> };
	extra?: Control[];
	/** Viele Felder oder Positionen: als Eingabeseite mit mehreren Spalten */
	wide?: boolean;
	/** Eingabeseite (true) oder Fenster (false) erzwingen; ohne Angabe entscheidet der Umfang, Anlagen sind immer Seiten */
	page?: boolean;
}

/** Ortszeit für Datumsfelder "yyyy-MM-ddTHH:mm" */
export function toLocal(value: string | number | Date): string {
	const d = new Date(value);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
export const toInstant = (local: unknown): string | undefined => { const d = new Date(String(local)); return local && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined; };

/** Einheitlicher Dialog für kleine Datensätze. Löst mit true auf, wenn gespeichert oder entfernt wurde. */
export function openRecord(owner: BaseController, options: RecordOptions): Promise<boolean> {
	const model = new JSONModel({ ...options.data, partners: [], ...(options.fields.some((f) => f.type === "product") ? { products: [] } : {}) });
	const text = (key: string) => owner.text(key);
	let timer: ReturnType<typeof setTimeout>;
	// Ohne Wartesperre: sie würde beim Weitertippen den Fokus zurückholen
	const changed = (name: string) => () => void (async () => options.changed?.(name, model))().catch((e: unknown) => owner.showError(e));

	const control = (f: Field): Control => {
		const path = `r>/${f.name}`;
		const common = {
			customData: [new CustomData({ key: "field", value: f.name })],
			...(f.visible ? { visible: `{= ${f.visible} }` as const } : {})
		};
		const change = changed(f.name);
		const items = { path: `r>/options/${f.name}`, templateShareable: false, length: 1000, template: new Item({ key: "{r>key}", text: "{r>text}" }) };
		switch (f.type) {
			case "area": return new TextArea({ ...common, value: `{${path}}`, rows: 4, width: "100%", maxLength: f.maxLength ?? 2000, placeholder: f.hint && text(f.hint), change });
			case "check": return new CheckBox({ ...common, selected: `{${path}}`, text: f.hint && text(f.hint), wrapping: true, select: change });
			case "select": return new Select({ ...common, selectedKey: `{${path}}`, forceSelection: false, width: "100%", items, change });
			case "multi": return new MultiComboBox({ ...common, selectedKeys: `{${path}}`, width: "100%", items, selectionFinish: change });
			case "date": return new DatePicker({ ...common, value: `{${path}}`, valueFormat: "yyyy-MM-dd", displayFormat: "medium", change });
			case "month": return new DatePicker({ ...common, value: `{${path}}`, valueFormat: "yyyy-MM", displayFormat: "MM.yyyy", change });
			case "time": return new TimePicker({ ...common, value: `{${path}}`, valueFormat: "HH:mm", displayFormat: "HH:mm", change });
			case "datetime": return new DateTimePicker({ ...common, value: `{${path}}`, valueFormat: "yyyy-MM-dd'T'HH:mm", displayFormat: "EEE, dd.MM.yyyy HH:mm", change });
			case "strip": return new MessageStrip({ ...common, text: `{${path}}`, type: f.hint === "info" ? "Information" : "Warning", showIcon: true });
			case "partner": return new Input({
				...common, value: "{r>/partnerName}", selectedKey: `{${path}}`, showSuggestion: true, startSuggestion: 0, filterSuggests: false, placeholder: text("searchCustomer"), change,
				suggest: (event: Input$SuggestEvent) => {
					const term = (event.getParameter("suggestValue") ?? "").trim();
					clearTimeout(timer);
					timer = setTimeout(async () => {
						try {
							const query = new URLSearchParams({ $select: "ID,Name,Number", $top: "20", $filter: "Status ne 'archived'", ...(term ? { $search: term } : {}) }).toString();
							model.setProperty("/partners", (await request<{ value: object[] }>("GET", `/odata/v4/BusinessPartners?${query}`)).value);
						} catch (e) { owner.showError(e); }
					}, 250);
				},
				suggestionItems: { path: "r>/partners", templateShareable: false, template: new ListItem({ key: "{r>ID}", text: "{r>Name}", additionalText: "{r>Number}" }) }
			});
			// Name steht in productName oder nameIn; `changed` erfährt von der Wahl und übernimmt Vorschläge
			case "product": return new Input({
				...common, selectedKey: `{${path}}`, value: `{r>/${f.nameIn ?? "productName"}}`, showSuggestion: true, startSuggestion: 1, filterSuggests: false, placeholder: f.hint && text(f.hint),
				change: (event: { getSource(): Input }) => {
					const input = event.getSource();
					clearTimeout(timer);
					void takeNumber(input, (_id, x) => Promise.resolve([x]), (products) => model.setProperty("/products", products)).catch((e: unknown) => owner.showError(e)).then(() => change());
				},
				suggest: (event: Input$SuggestEvent) => {
					const term = (event.getParameter("suggestValue") ?? "").trim();
					clearTimeout(timer);
					timer = setTimeout(async () => {
						try {
							const query = new URLSearchParams({ $select: "ID,Name,Number", $top: "20", $filter: "Active eq true", ...(term ? { $search: term } : {}) }).toString();
							model.setProperty("/products", (await request<{ value: object[] }>("GET", `/odata/v4/Products?${query}`)).value);
						} catch (e) { owner.showError(e); }
					}, 250);
				},
				suggestionItems: { path: "r>/products", templateShareable: false, template: new ListItem({ key: "{r>ID}", text: "{r>Name}", additionalText: "{r>Number}" }) }
			});
			// Kein Browser soll das Anmeldekennwort der Person vorschlagen
			case "secret": return new Input({ ...common, value: `{${path}}`, type: "Password", autocomplete: false, maxLength: f.maxLength ?? 200, placeholder: f.hint && text(f.hint), change });
			default: return new Input({ ...common, value: `{${path}}`, maxLength: f.maxLength ?? 200, ...(f.type === "number" ? { textAlign: "End" as const } : {}), placeholder: f.hint && text(f.hint), change });
		}
	};
	model.setProperty("/options", { ...(options.data.options as object | undefined), ...Object.fromEntries(options.fields.filter((f) => f.options).map((f) => [f.name, f.options])) });
	const create = options.saveText === text("create");
	const page = FormPage.possible() && (options.page ?? (!!options.wide || create || options.fields.filter((f) => f.type !== "strip").length > 7));
	const columns = page || !!options.wide;
	// Das mehrspaltige Formular nimmt nur Eingabefelder auf: Hinweise stehen dort über dem Formular
	const strips = columns ? options.fields.filter((f) => f.type === "strip").map((f) => control(f).addStyleClass("nxMaskStrip")) : [];
	const content = options.fields.filter((f) => !columns || f.type !== "strip").flatMap((f) => {
		const field = control(f);
		let action: Button | undefined;
		if (f.button) {
			field.setLayoutData(new GridData({ span: "XL10 L10 M10 S10" }));
			// Das Formular gäbe der Schaltfläche sonst den Namen des Feldes davor
			const name = new InvisibleText({ text: text(f.button.text) });
			action = new Button({ tooltip: text(f.button.text), icon: f.button.icon, layoutData: new GridData({ span: "XL2 L2 M2 S2" }), ariaHasPopup: "Dialog", press: () => void f.button!.press(model).catch((e: unknown) => owner.showError(e)), dependents: name, ...(f.visible ? { visible: `{= ${f.visible} }` as const } : {}) });
			action.addStyleClass("nxFieldAction").addAriaLabelledBy(name.toStatic());
		}
		return [...(f.group && columns ? [new CoreTitle({ text: text(f.group) })] : []), new Label({ text: f.caption ?? text(f.label), wrapping: true, required: f.required ?? false, labelFor: field, ...(f.visible ? { visible: `{= ${f.visible} }` as const } : {}) }), field,
			...(f.scan ? [new ScanButton({ text: text("scan.open"), press: () => void scanInto(owner, () => (model.getProperty(`/${f.name}`) as string) ?? "", (value) => model.setProperty(`/${f.name}`, value)) })] : []),
			...(action ? [action] : [])];
	});

	// Auswahllisten und Vorschläge gehören der Maske, nicht dem Datensatz: der Server lehnt unbekannte Angaben ab
	const values = (): Values => Object.fromEntries(Object.entries(model.getData() as Values).filter(([key]) => !["options", "partners", "products"].includes(key) || options.fields.some((f) => f.name === key)));

	return new Promise((resolve) => {
		let saved = false;
		const act = async (action: () => Promise<unknown>) => {
			(document.activeElement as HTMLElement | null)?.blur(); // letzte Eingabe übernehmen
			if (!(await owner.run(action, dialog))) return;
			saved = true;
			dialog.close();
		};
		const groups = options.fields.filter((f) => f.group).length, short = options.fields.length < 5;
		const form = new SimpleForm({
			editable: true, visible: content.length > 0, layout: columns ? "ColumnLayout" : "ResponsiveGridLayout", labelSpanXL: 12, labelSpanL: 12, labelSpanM: 12, labelSpanS: 12,
			columnsXL: columns ? Math.min(Math.max(groups, 2), 3) : 1, columnsL: columns ? 2 : 1, columnsM: columns ? 2 : 1, content
		});
		const buttons = [
			new Button({ text: options.saveText ?? text("save"), type: "Emphasized", press: () => void act(() => options.save(values(), model)) }),
			...(options.remove ? [new Button({ text: options.remove.text, press: () => void act(options.remove!.action) })] : []),
			new Button({ text: text("cancel"), press: () => dialog.close() })
		];
		const settings = { title: options.title, content: [...strips, form, ...(options.extra ?? [])], buttons, afterClose: () => { clearTimeout(timer); dialog.destroy(); resolve(saved); } };
		const dialog: Dialog | FormPage = page ? new FormPage(settings as object) : new Dialog({ ...settings, contentWidth: options.wide ? "78rem" : short ? "32rem" : "40rem" });
		dialog.setModel(model, "r");
		// Wird ein Kunde gewählt, stehen seine Lage und offenen Vorgänge daneben
		const who = page && options.fields.find((f) => f.type === "partner");
		if (who && CustomerPanel.possible(owner)) {
			const panel = new CustomerPanel(owner), chosen = model.bindProperty(`/${who.name}`);
			const show = () => void panel.show((chosen.getValue() as string | null) ?? "");
			(dialog as FormPage).setAggregation("side", panel.control);
			chosen.attachChange(show);
			show();
		}
		owner.getView()!.addDependent(dialog);
		dialog.open();
	});
}
