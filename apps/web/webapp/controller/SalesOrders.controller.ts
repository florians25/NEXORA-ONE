import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { salesOrderActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import SalesList from "./SalesList";

/**
 * @namespace nexora.web.controller
 */
export default class SalesOrders extends SalesList {
	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.startList({
			list: "sales-orders", route: "salesOrders",
			fields: LISTS["sales-orders"].fields(this, {}), sorts: LISTS["sales-orders"].sorts(this),
			groups: [{ key: "partner", label: "customer", path: "Partner/Name", text: (r) => r.getProperty("Partner/Name") as string }]
		});
		salesOrderActions(this, this.list);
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
