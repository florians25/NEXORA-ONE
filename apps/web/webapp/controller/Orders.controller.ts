import Column from "sap/m/Column";
import type ColumnListItem from "sap/m/ColumnListItem";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import ObjectStatus from "sap/m/ObjectStatus";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import type { AggregationBindingInfo } from "sap/ui/base/ManagedObject";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { customFields } from "../service/customFilter";
import { orderActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import ListSupport from "../service/ListSupport";
import OrderBase, { R } from "./OrderBase";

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
		this.list = new ListSupport(this, {
			list: "orders", route: "orders", bar: "bar", table: "table", toolbar: "toolbar",
			fields: LISTS.orders.fields(this, { custom: customFields(this, "order") }), sorts: LISTS.orders.sorts(this)
		});
		orderActions(this, this.list);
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

	onTile(event: Event<object, Control>) { this.list.set({ view: event.getSource().data("view") as string }); }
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
