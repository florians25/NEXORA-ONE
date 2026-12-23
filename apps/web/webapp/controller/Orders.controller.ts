import Column from "sap/m/Column";
import type ColumnListItem from "sap/m/ColumnListItem";
import type { GenericTile$PressEvent } from "sap/m/GenericTile";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import ObjectStatus from "sap/m/ObjectStatus";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import type { AggregationBindingInfo } from "sap/ui/base/ManagedObject";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import Sorter from "sap/ui/model/Sorter";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import OrderBase, { R } from "./OrderBase";

const SETTLED = ["completed", "closed", "cancelled"];
const DEFAULTS: Record<string, string> = { q: "", view: "open", type: "all", sort: "CreatedAt" };

/**
 * @namespace nexora.web.controller
 */
export default class Orders extends OrderBase {
	private internal: boolean;

	onInit() {
		this.internal = this.may("order.internal");
		this.setJson("filter", {
			...DEFAULTS, count: 0, summary: {}, views: this.options("order.view.", ["open", ...(this.internal ? ["mine", "overdue"] : []), "new", "scheduled", "in_progress", "on_hold", "completed", "closed", "cancelled", "all"]),
			types: [{ key: "all", text: this.text("view.all") }, ...this.options("order.type.", ["onsite", "remote", "installation", "maintenance", "project"])], sorts: this.options("order.sort.", ["CreatedAt", "DueOn", ...(this.internal ? ["Priority"] : []), "Number"])
		});
		if (this.internal) this.addInternalColumns();
		this.router().getRoute("orders")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.patchModel("filter", Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, query[k] ?? DEFAULTS[k]])));
			this.applyFilter();
			request<object>("GET", `${R}/service-orders/summary`).then((s) => this.json("filter").setProperty("/summary", s), (e) => this.showError(e));
			if (query.newFor || query.newForTicket) {
				// Parameter verbrauchen, damit Neuladen und Zurück den Dialog nicht erneut öffnen
				this.router().navTo("orders", {}, true);
				void this.create(query.newForTicket ? { TicketID: query.newForTicket } : { PartnerID: query.newFor });
			}
		});
	}
	/** Nur mit Recht binden; die Bindung allein würde sonst abgelehnte Anfragen auslösen. */
	private addInternalColumns() {
		const table = this.byId("table") as Table;
		const item = (table.getBindingInfo("items") as AggregationBindingInfo).template as ColumnListItem;
		const add = (key: string, width: string, cell: ObjectStatus | Text) => {
			table.addColumn(new Column({ importance: "Medium", width, header: new Text({ text: this.text(key) }) }));
			item.addCell(cell);
		};
		const priority = { path: "Priority", targetType: "any" };
		add("priority", "7rem", new ObjectStatus({ text: { ...priority, formatter: this.formatter.priority.bind(this) }, state: { ...priority, formatter: this.formatter.priorityState } }));
		add("order.lead", "9rem", new Text({ text: { path: "Lead/DisplayName" } }));
	}

	onFilterChange() {
		const data = this.json("filter").getData() as Record<string, string>;
		this.router().navTo("orders", { "?query": Object.fromEntries(Object.keys(DEFAULTS).filter((k) => data[k] !== DEFAULTS[k]).map((k) => [k, data[k]])) }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.json("filter").setProperty("/q", event.getParameter("query") ?? ""); this.onFilterChange(); }
	onResetFilter() { this.router().navTo("orders", {}, true); }
	onTile(event: GenericTile$PressEvent) { this.json("filter").setProperty("/view", event.getSource().data("view")); this.onFilterChange(); }
	onDispatch() { this.router().navTo("dispatch"); }

	private applyFilter() {
		const { q, view, type, sort } = this.json("filter").getData() as Record<string, string>;
		const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);
		const open = SETTLED.map((s) => new Filter("Status", FilterOperator.NE, s));
		const filters = view === "open" ? open : view === "all" ? [] : view === "mine" && this.internal ? [...open, eq("LeadID", this.session().id)]
			: view === "overdue" && this.internal ? [...open, new Filter("DueOn", FilterOperator.LT, new Date().toISOString().slice(0, 10))] : [eq("Status", view)];
		if (sort === "DueOn") filters.push(new Filter("DueOn", FilterOperator.NE, null));
		const binding = this.listBinding();
		binding.changeParameters({ $search: q.trim() || undefined });
		binding.filter([...filters, ...(type === "all" ? [] : [eq("Type", type)])]);
		binding.sort(new Sorter(sort, sort === "CreatedAt" || sort === "Number"));
		if (binding.isSuspended()) binding.resume();
		else binding.refresh();
	}
	private listBinding() { return (this.byId("table") as Table).getBinding("items") as ODataListBinding; }
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.json("filter").setProperty("/count", this.listBinding().getCount() ?? 0); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("order", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { if (this.may("order.write")) void this.create(); }
	private async create(preset?: { PartnerID?: string; TicketID?: string }) {
		const id = await this.editOrder(undefined, preset);
		if (id) this.router().navTo("order", { id });
	}
}
