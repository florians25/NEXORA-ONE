import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SupplyList from "./SupplyList";

/**
 * Lieferungen und Retouren.
 * @namespace nexora.web.controller
 */
export default class Deliveries extends SupplyList {
	onInit() {
		this.start({
			list: "deliveries", route: "deliveries",
			fields: [this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("pur.delivery.", ["draft", "picked", "posted", "cancelled"]) }, { key: "kind", label: "pur.kindLabel", kind: "select", initial: "all", path: "Kind", options: this.choice("pur.deliveryKind.", ["delivery", "return"]) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }, { key: "overdue", label: "pur.overdue", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Overdue", FilterOperator.EQ, true) : undefined) }],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "PlannedOn", label: "pur.plannedOn" }, { key: "DeliveredOn", label: "pur.deliveredOn", desc: true }, { key: "PartnerName", label: "customer" }],
			groups: [{ key: "partner", label: "customer", path: "PartnerName", text: (r) => r.getProperty("PartnerName") as string }, { key: "status", label: "status", path: "Status", text: (r) => this.sf.deliveryStatus.call(this, r.getProperty("Status") as string) }]
		}, "delivery");
		this.onShown("deliveries", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onDirect() { const id = await this.supply.direct(); if (id) this.router().navTo("delivery", { id }); }
}
