import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import AssetBase, { emptyAsset } from "./AssetBase";

/** Fachlicher Tag in Europe/Berlin, um `days` verschoben, als YYYY-MM-DD */
const berlinDay = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date(Date.now() + days * 86_400_000));

/**
 * @namespace nexora.web.controller
 */
export default class Assets extends AssetBase {
	onInit() {
		this.setJson("filter", { q: "", type: "all", status: "all", expiring: false, count: 0 });
		this.setJson("ci", emptyAsset());
		this.router().getRoute("assets")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.json("filter").setData({ q: query.q ?? "", type: query.type ?? "all", status: query.status ?? "all", expiring: query.expiring === "1" }, true);
			this.applyFilter();
		});
	}

	/** Der Filterzustand steht in der URL. */
	onFilterChange() {
		const { q, type, status, expiring } = this.json("filter").getData() as { q: string; type: string; status: string; expiring: boolean };
		const query = { ...(q ? { q } : {}), ...(type !== "all" ? { type } : {}), ...(status !== "all" ? { status } : {}), ...(expiring ? { expiring: "1" } : {}) };
		this.router().navTo("assets", { "?query": query }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.json("filter").setProperty("/q", event.getParameter("query") ?? ""); this.onFilterChange(); }
	onResetFilter() { this.router().navTo("assets", {}, true); }

	private binding() { return (this.byId("table") as Table).getBinding("items") as ODataListBinding; }
	private applyFilter() {
		const { q, type, status, expiring } = this.json("filter").getData() as { q: string; type: string; status: string; expiring: boolean };
		const filters: Filter[] = [];
		if (type !== "all") filters.push(new Filter("Type", FilterOperator.EQ, type));
		if (status !== "all") filters.push(new Filter("Status", FilterOperator.EQ, status));
		// Ablauf (auch bereits abgelaufen) oder Garantieende innerhalb von 60 Tagen
		if (expiring) filters.push(new Filter({ and: false, filters: [
			new Filter("ExpiresOn", FilterOperator.LE, berlinDay(60)),
			new Filter({ and: true, filters: [new Filter("WarrantyUntil", FilterOperator.GE, berlinDay(0)), new Filter("WarrantyUntil", FilterOperator.LE, berlinDay(60))] })
		] }));
		const binding = this.binding();
		binding.changeParameters({ $search: q.trim() ? q.trim() : undefined });
		binding.filter(filters);
		if (binding.isSuspended()) binding.resume();
		else binding.refresh();
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.json("filter").setProperty("/count", this.binding().getCount() ?? 0); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { void this.openAssetForm(emptyAsset()); }
	protected assetSaved(id: string) {
		this.binding().refresh();
		this.router().navTo("asset", { id });
	}
}
