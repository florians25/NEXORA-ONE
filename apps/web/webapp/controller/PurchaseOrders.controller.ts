import { purchaseActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import SupplyList from "./SupplyList";

/**
 * Bestellungen.
 * @namespace nexora.web.controller
 */
export default class PurchaseOrders extends SupplyList {
	onInit() {
		this.start({
			list: "purchase-orders", route: "purchaseOrders",
			fields: LISTS["purchase-orders"].fields(this, {}), sorts: LISTS["purchase-orders"].sorts(this),
			groups: [{ key: "supplier", label: "pur.supplier", path: "SupplierName", text: (r) => r.getProperty("SupplierName") as string }, { key: "status", label: "status", path: "Status", text: (r) => this.sf.orderStatus.call(this, r.getProperty("Status") as string) }]
		}, "purchaseOrder");
		purchaseActions(this, this.list);
		this.onShown("purchaseOrders", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onCreate() { const id = await this.supply.purchaseOrder(); if (id) this.router().navTo("purchaseOrder", { id }); }
}
