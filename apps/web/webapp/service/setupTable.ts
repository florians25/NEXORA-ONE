import Button from "sap/m/Button";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import HBox from "sap/m/HBox";
import ObjectIdentifier from "sap/m/ObjectIdentifier";
import ObjectStatus from "sap/m/ObjectStatus";
import OverflowToolbar from "sap/m/OverflowToolbar";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import ToolbarSpacer from "sap/m/ToolbarSpacer";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import { type Field, openRecord, type Values } from "../controller/RecordDialog";
import { request } from "./Api";
import { plain } from "./itsmTools";

type Row = Values & { ID: string; "@odata.etag": string };
export interface SetupConfig {
	/** Kennung des Tabellen-Controls in der View */
	id: string;
	/** OData-Menge mit optionaler Abfrage, z. B. "TicketTags?$expand=…" */
	set: string;
	query?: string;
	title: string;
	add: string;
	hint?: string;
	columns: { label: string; width?: string; low?: boolean; text: (row: Row) => string; sub?: (row: Row) => string }[];
	/** Zusätzliche Spalte „Aktiv“ */
	active?: boolean;
	fields: (row: Values) => Field[] | Promise<Field[]>;
	empty: Values;
	/** Werte des Dialogs in den Rumpf der Anfrage */
	body: (data: Values, isNew: boolean) => object;
	/** Eigenes Speichern statt POST/PATCH auf die Menge */
	save?: (data: Values, row: Row | undefined) => Promise<unknown>;
	write: boolean;
	remove?: boolean;
	/** Eine Schaltfläche je aktiver Zeile */
	action?: { label: string | ((row: Row) => string); press: (row: Row) => void };
	buttons?: () => Control[];
	/** Controls unter den Feldern des Dialogs, gebunden an das Modell „r“ */
	extra?: () => Control[];
	saved?: () => void;
}

/** Kleine Pflegetabelle für Einstellungen: Liste, Anlegen, Ändern und Löschen in einem einheitlichen Dialog. */
export class SetupTable {
	readonly table: Table;
	rows: Row[] = [];
	private readonly owner: BaseController;
	private readonly config: SetupConfig;
	private readonly title: Title;

	constructor(owner: BaseController, config: SetupConfig) {
		this.owner = owner;
		this.config = config;
		const text = (key: string) => owner.text(key);
		this.title = new Title(owner.createId(`${config.id}Title`), { text: text(config.title), level: "H2" });
		this.table = new Table(owner.createId(config.id), {
			autoPopinMode: true, noDataText: text("itm.nothingYet"), ariaLabelledBy: [this.title],
			headerToolbar: new OverflowToolbar({
				content: [this.title, new ToolbarSpacer(), ...(config.buttons?.() ?? []), ...(config.write ? [new Button(owner.createId(`${config.id}Add`), { text: text(config.add), type: "Transparent", press: () => void this.edit() })] : [])]
			}),
			columns: [
				...config.columns.map((c, i) => new Column({ importance: i === 0 ? "High" : c.low ? "Low" : "Medium", width: c.width ?? "", header: new Text({ text: text(c.label) }) })),
				...(config.active === false ? [] : [new Column({ importance: "Medium", width: "7rem", header: new Text({ text: text("status") }) })]),
				...(config.action ? [new Column({ importance: "High", width: "7rem", hAlign: "End", header: new HBox({ items: [new Text({ text: text("actions") })] }) })] : []),
				...(config.remove && config.write ? [new Column({ importance: "High", width: "6rem", hAlign: "End", header: new HBox({ items: [new Text({ text: text("actions") })] }) })] : [])
			]
		});
	}
	async load() {
		const { set, query } = this.config;
		this.rows = (await request<{ value: Row[] }>("GET", `/odata/v4/${set}${query ? `?${query}` : ""}`)).value;
		this.table.destroyItems();
		for (const row of this.rows) this.table.addItem(this.item(row));
		this.title.setText(`${this.owner.text(this.config.title)} (${this.rows.length})`);
	}
	/** Der Spaltenkopf steht in einer HBox, sonst benennt UI5 die Schaltfläche nach ihm statt nach „Löschen" */
	private item(row: Row) {
		const { columns, active, write, remove, action } = this.config;
		const text = (key: string) => this.owner.text(key), label = typeof action?.label === "function" ? action.label(row) : text(action?.label ?? "actions");
		return new ColumnListItem({
			type: write ? "Navigation" : "Inactive", ...(write ? { press: () => void this.edit(row) } : {}),
			cells: [
				...columns.map((c, i) => (i === 0 ? new ObjectIdentifier().setTitle(c.text(row)).setText(c.sub?.(row) ?? "") : plain(c.text(row) || "–"))),
				...(active === false ? [] : [new ObjectStatus({ text: text(row.Active ? "userActive" : "userInactive"), state: row.Active ? "Success" : "None" })]),
				...(action ? [new Button({ text: label, tooltip: `${label}: ${columns[0].text(row)}`, visible: row.Active !== false, press: () => action.press(row) })] : []),
				...(remove && write ? [new Button({ icon: "sap-icon://delete", type: "Transparent", tooltip: text("itm.delete"), press: () => this.confirmRemove(row) })] : [])
			]
		});
	}
	private confirmRemove(row: Row) {
		MessageBox.confirm(this.owner.text("itm.deleteConfirm", [this.config.columns[0].text(row)]), {
			onClose: async (action: string | null) => {
				if (action !== (MessageBox.Action.OK as string)) return;
				await this.owner.run(() => request("DELETE", `/odata/v4/${this.config.set}(${row.ID})`, undefined, { "If-Match": row["@odata.etag"] }));
				await this.done();
			}
		});
	}
	private async done() {
		await this.owner.run(() => this.load());
		this.config.saved?.();
	}
	async edit(row?: Row) {
		const { set, fields, empty, body, save, add, active } = this.config;
		const data: Values = { ...empty, ...(active === false ? {} : { Active: true }), ...(row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? "" : typeof v === "number" ? String(v) : v])) : {}) };
		let list: Field[] = [];
		if (!(await this.owner.run(async () => { list = await fields(data); }))) return;
		if (await openRecord(this.owner, {
			title: row ? this.config.columns[0].text(row) : this.owner.text(add), data,
			fields: [...list, ...(active === false ? [] : [{ name: "Active", label: "status", type: "check" as const, hint: "itm.activeHint" }])],
			...(this.config.extra ? { extra: this.config.extra() } : {}),
			...(list.length > 4 ? { page: true } : {}),
			save: (d) => {
				if (save) return save(d, row);
				const payload = { ...body(d, !row), ...(active === false ? {} : { Active: !!d.Active }) };
				return row ? request("PATCH", `/odata/v4/${set}(${row.ID})`, payload, { "If-Match": row["@odata.etag"] }) : request("POST", `/odata/v4/${set}`, payload);
			}
		})) { MessageToast.show(this.owner.text("saved")); await this.done(); }
	}
}
