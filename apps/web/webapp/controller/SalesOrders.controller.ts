import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { berlinDay } from "../service/dates";
import SalesList from "./SalesList";

const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);

/**
 * @namespace nexora.web.controller
 */
export default class SalesOrders extends SalesList {
	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.startList({
			list: "sales-orders", route: "salesOrders",
			fields: [
				{ key: "q", label: "search", kind: "search" }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				{ key: "status", label: "status", kind: "select", initial: "open", options: this.codes("sal.status.", ["open", "completed", "cancelled"]).concat({ key: "overdue", text: this.text("sal.view.overdue") }, { key: "all", text: this.text("status.all") }), filter: ([v]) => this.byStatus(v) }, this.ownerField()
			],
			sorts: [{ key: "DocumentDate", label: "sal.sort.newest", desc: true }, { key: "DeliveryDate", label: "sal.deliveryDate", filter: new Filter("DeliveryDate", FilterOperator.NE, null) }, { key: "NetTotal", label: "sal.net", desc: true }, { key: "Number", label: "sort.Number" }],
			groups: [{ key: "partner", label: "customer", path: "Partner/Name", text: (r) => r.getProperty("Partner/Name") as string }]
		});
	}
	private byStatus(value: string): Filter[] {
		const kind = eq("Kind", "order");
		return value === "all" ? [kind] : value === "overdue" ? [kind, eq("Status", "open"), new Filter("DeliveryDate", FilterOperator.LT, berlinDay())] : [kind, eq("Status", value)];
	}
	protected entered() {
		this.overview<{ orders: { open: number; value: string | null; overdue: number } }>().then(({ orders }) => this.json("kpi").setProperty("/tiles", [
			{ label: this.text("sal.kpi.openOrders"), value: String(orders.open), state: "None", view: "open" }, ...(orders.value === null ? [] : [{ label: this.text("sal.kpi.orderValue"), value: this.sf.whole(orders.value), state: "None", view: "open" }]),
			{ label: this.text("sal.kpi.overdueOrders"), value: String(orders.overdue), state: orders.overdue ? "Error" : "None", view: "overdue" }
		]), (e) => this.showError(e));
	}
	onKpi(event: Event) { this.list.set({ status: (event.getSource() as Control).getBindingContext("kpi")!.getProperty("view") as string }); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("salesOrder", { id: this.rowId(event) }); }
	protected create(preset: { PartnerID?: string }) { void this.editDocument("order", undefined, preset).then((id) => { if (id) this.router().navTo("salesOrder", { id }); }); }
}
