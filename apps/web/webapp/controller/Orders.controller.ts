import Column from "sap/m/Column";
import type ColumnListItem from "sap/m/ColumnListItem";
import type { GenericTile$PressEvent } from "sap/m/GenericTile";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import ObjectStatus from "sap/m/ObjectStatus";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import type { AggregationBindingInfo } from "sap/ui/base/ManagedObject";
import CustomData from "sap/ui/core/CustomData";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { customFields } from "../service/customFilter";
import { berlinDay } from "../service/dates";
import ListSupport from "../service/ListSupport";
import OrderBase, { R } from "./OrderBase";

const SETTLED = ["completed", "closed", "cancelled"];

/**
 * @namespace nexora.web.controller
 */
export default class Orders extends OrderBase {
	private internal: boolean;
	private list: ListSupport;

	onInit() {
		this.internal = this.may("order.internal");
		this.setJson("sum", {});
		if (this.internal) this.addInternalColumns(); // vor der Liste, damit die Spaltenauswahl sie kennt
		const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value), open = SETTLED.map((s) => new Filter("Status", FilterOperator.NE, s));
		const views: Record<string, Filter[]> = { all: [], open, ...(this.internal ? { mine: [...open, eq("LeadID", this.session().id)], overdue: [...open, new Filter("DueOn", FilterOperator.LT, berlinDay())] } : {}) };
		this.list = new ListSupport(this, {
			list: "orders", route: "orders", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{ key: "view", label: "status", kind: "select", initial: "open", options: this.options("order.view.", ["open", ...(this.internal ? ["mine", "overdue"] : []), "new", "scheduled", "in_progress", "on_hold", "completed", "closed", "cancelled", "all"]), filter: ([v]) => views[v] ?? eq("Status", v) },
				{ key: "type", label: "order.type", kind: "select", initial: "all", path: "Type", options: [{ key: "all", text: this.text("view.all") }, ...this.options("order.type.", ["onsite", "remote", "installation", "maintenance", "project"])] },
				{ key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				...customFields(this, "order")
			],
			sorts: [
				{ key: "CreatedAt", label: "sort.CreatedAt", desc: true }, { key: "DueOn", label: "order.sort.DueOn", filter: new Filter("DueOn", FilterOperator.NE, null) },
				...(this.internal ? [{ key: "Priority", label: "order.sort.Priority" }] : []), { key: "Number", label: "order.sort.Number", desc: true }
			]
		});
		this.router().getRoute("orders")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			request<object>("GET", `${R}/service-orders/summary`).then((s) => this.json("sum").setData(s), (e) => this.showError(e));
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
			table.addColumn(new Column({ importance: "Medium", width, header: new Text({ text: this.text(key) }), customData: [new CustomData({ key: "key", value: key })] }));
			item.addCell(cell);
		};
		const priority = { path: "Priority", targetType: "any" };
		add("priority", "7rem", new ObjectStatus({ text: { ...priority, formatter: this.formatter.priority.bind(this) }, state: { ...priority, formatter: this.formatter.priorityState } }));
		add("order.lead", "9rem", new Text({ text: { path: "Lead/DisplayName" } }));
	}

	onTile(event: GenericTile$PressEvent) { this.list.set({ view: event.getSource().data("view") as string }); }
	onDispatch() { this.router().navTo("dispatch"); }

	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("order", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { if (this.may("order.write")) void this.create(); }
	private async create(preset?: { PartnerID?: string; TicketID?: string }) {
		const id = await this.editOrder(undefined, preset);
		if (id) this.router().navTo("order", { id });
	}
}
