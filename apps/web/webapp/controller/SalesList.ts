import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import ListSupport, { type ListConfig } from "../service/ListSupport";
import SalesBase from "./SalesBase";

/**
 * Listenseiten des Vertriebs auf Basis von ListSupport.
 * @namespace nexora.web.controller
 */
export default abstract class SalesList extends SalesBase {
	protected list: ListSupport;
	protected startList(config: Omit<ListConfig, "bar" | "table" | "toolbar">) {
		this.list = new ListSupport(this, { bar: "bar", table: "table", toolbar: "toolbar", ...config });
		this.router().getRoute(config.route)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const newFor = (event.getParameter("arguments") as { "?query"?: Record<string, string> })["?query"]?.newFor;
			this.entered();
			if (!newFor) return;
			this.router().navTo(config.route, {}, true); // Parameter verbrauchen, damit Neuladen den Dialog nicht erneut öffnet
			if (this.may("sales.write")) this.create(newFor === "new" ? {} : { PartnerID: newFor });
		});
	}
	protected entered(): void { /* für abgeleitete Seiten */ }
	protected create(_preset: { PartnerID?: string }): void { /* für abgeleitete Seiten */ }
	protected ownerField() { return { key: "owner", label: "sal.owner", kind: "multi" as const, path: "OwnerID", options: () => this.people() }; }
	protected all(options: { key: string; text: string }[]) { return [{ key: "all", text: this.text("status.all") }, ...options]; }
	protected codes(prefix: string, keys: string[]) { return this.options(prefix, keys); }
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onCreate() { if (this.may("sales.write")) this.create({}); }
	protected rowId(event: ListItemBase$PressEvent) { return event.getSource().getBindingContext()!.getProperty("ID") as string; }
}
