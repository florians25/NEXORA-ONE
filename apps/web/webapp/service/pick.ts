import Button from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import OverflowToolbarLayoutData from "sap/m/OverflowToolbarLayoutData";
import type Table from "sap/m/Table";
import type { ListBase$UpdateFinishedEvent } from "sap/m/ListBase";
import type Toolbar from "sap/m/Toolbar";
import type Context from "sap/ui/model/odata/v4/Context";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";
import type ListSupport from "./ListSupport";

export interface Row { ID: string; "@odata.etag": string; [name: string]: unknown }
/** So viele Einträge lassen sich auf einmal ändern */
export const PICK_LIMIT = 500;

/**
 * Auswahl in einer Liste, auf Wunsch über alle Treffer des Filters statt nur über die geladenen Zeilen.
 * Beim Wählen aller Treffer steht fest, welche es sind; spätere Änderungen fängt die Versionsprüfung je Eintrag ab.
 */
export class Picker {
	private everything: Row[] | undefined;
	private readonly button: Button;
	private readonly owner: BaseController;
	private readonly list: ListSupport;
	private readonly changed: (count: number) => void;

	constructor(owner: BaseController, list: ListSupport, toolbar: string, changed: (count: number) => void) {
		this.owner = owner;
		this.list = list;
		this.changed = changed;
		this.button = new Button(owner.getView()!.createId("pickAll"), { type: "Transparent", visible: false, press: () => void this.takeAll(), layoutData: new OverflowToolbarLayoutData({ priority: "NeverOverflow" }) });
		(owner.byId(toolbar) as Toolbar).insertContent(this.button, 1);
		const table = this.table();
		table.attachSelectionChange(() => { this.everything = undefined; this.show(); });
		table.attachUpdateFinished((event: ListBase$UpdateFinishedEvent) => {
			// Beim Nachladen bleibt die Auswahl aller Treffer bestehen, bei neuem Inhalt nicht
			if (this.everything && event.getParameter("reason") === "Growing") table.selectAll();
			else if (this.everything) { this.clear(); return; }
			this.show();
		});
	}
	private table(): Table { return this.list.table(); }
	private total() { const binding = this.list.binding(); return (!binding.isSuspended() && binding.getCount()) || 0; }
	private loaded() { return this.table().getItems().filter((i) => i.getBindingContext()).length; }
	private show() {
		const total = this.total(), marked = this.table().getSelectedItems().length;
		this.button.setVisible(!this.everything && marked > 0 && marked === this.loaded() && total > marked);
		this.button.setText(this.owner.text("ls.pickAll", [String(total)]));
		this.changed(this.everything?.length ?? marked);
	}
	private async takeAll() {
		if (this.total() > PICK_LIMIT) { MessageToast.show(this.owner.text("ls.pickLimit", [String(PICK_LIMIT)])); return; }
		await this.owner.run(async () => {
			const rows: Row[] = [];
			// Dieselbe Abfrage wie die Liste, nur ohne Seitengrenze
			for (let url: string | undefined = (await this.list.binding().requestDownloadUrl()) as unknown as string; url;) {
				const page: { value: Row[]; "@odata.nextLink"?: string } = await request("GET", url);
				rows.push(...page.value);
				url = page["@odata.nextLink"] && new URL(page["@odata.nextLink"], new URL("/odata/v4/", window.location.href)).href;
			}
			if (rows.length > PICK_LIMIT) { MessageToast.show(this.owner.text("ls.pickLimit", [String(PICK_LIMIT)])); return; }
			this.everything = rows;
			this.table().selectAll();
			this.show();
			// Der Knopf verschwindet; der Fokus soll nicht verloren gehen
			this.table().focus();
		});
	}
	rows(): Row[] { return this.everything ?? this.table().getSelectedItems().map((i) => (i.getBindingContext() as Context).getObject() as unknown as Row); }
	clear() {
		this.everything = undefined;
		this.table().removeSelections(true);
		this.show();
	}
}
