import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SupplyList from "./SupplyList";

/**
 * Bestellungen.
 * @namespace nexora.web.controller
 */
export default class PurchaseOrders extends SupplyList {
	onInit() {
		this.start({
			list: "purchase-orders", route: "purchaseOrders",
			fields: [
				this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("pur.po.", ["draft", "approval", "approved", "ordered", "completed", "cancelled"]) },
				{ key: "supplier", label: "pur.supplier", kind: "select", initial: "all", path: "SupplierID", options: async () => [{ key: "all", text: this.text("status.all") }, ...await this.supply.suppliers()] },
				{ key: "overdue", label: "pur.overdue", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Overdue", FilterOperator.EQ, true) : undefined) },
				{ key: "replies", label: "pur.reply.new", kind: "check", filter: ([v]) => (v === "1" ? new Filter("NewReplies", FilterOperator.GT, 0) : undefined) }
			],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "ExpectedOn", label: "pur.expectedOn", filter: new Filter("ExpectedOn", FilterOperator.NE, null) }, { key: "SupplierName", label: "pur.supplier" }, { key: "NetTotal", label: "pur.netTotal", desc: true }],
			groups: [{ key: "supplier", label: "pur.supplier", path: "SupplierName", text: (r) => r.getProperty("SupplierName") as string }, { key: "status", label: "status", path: "Status", text: (r) => this.sf.orderStatus.call(this, r.getProperty("Status") as string) }]
		}, "purchaseOrder");
		this.onShown("purchaseOrders", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onCreate() { const id = await this.supply.purchaseOrder(); if (id) this.router().navTo("purchaseOrder", { id }); }
}
