import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import ListSupport, { type ListConfig, type ListField, type Option } from "../service/ListSupport";
import SupplyBase from "./SupplyBase";

/**
 * Listen für Einkauf und Lager: Filterleiste, URL-Zustand, Ansichten.
 * @namespace nexora.web.controller
 */
export default abstract class SupplyList extends SupplyBase {
	protected list: ListSupport;
	/** Route der Einzelseite */
	protected detail = "";

	protected start(config: Pick<ListConfig, "list" | "route" | "fields" | "sorts" | "groups" | "extra" | "tableActive" | "onState">, detail = "") {
		this.detail = detail;
		this.list = new ListSupport(this, { ...config, bar: "bar", table: "table", toolbar: "toolbar" });
	}
	protected choice(prefix: string, keys: string[]): Option[] { return [{ key: "all", text: this.text("status.all") }, ...this.options(prefix, keys)]; }
	protected readonly search: ListField = { key: "q", label: "search", kind: "search" };
	/** Bei jedem Anzeigen neu laden, was nicht zur Liste gehört */
	protected onShown(route: string, action: () => Promise<unknown>) {
		this.router().getRoute(route)!.attachPatternMatched(() => void action().catch((e: unknown) => this.showError(e)));
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo(this.detail, { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	/** Gewählte Zeilen der Haupttabelle */
	protected selected() { return this.list.table().getSelectedContexts(true); }
}
