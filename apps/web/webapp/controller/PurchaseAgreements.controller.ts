import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SupplyList from "./SupplyList";

/**
 * Rahmenvereinbarungen mit Lieferanten.
 * @namespace nexora.web.controller
 */
export default class PurchaseAgreements extends SupplyList {
	onInit() {
		this.start({
			list: "purchase-agreements", route: "purchaseAgreements",
			fields: [this.search, { key: "state", label: "status", kind: "multi", path: "State", options: this.options("pur.rv.state.", ["draft", "upcoming", "active", "expiring", "used_up", "expired", "closed"]) }, { key: "replies", label: "pur.reply.new", kind: "check", filter: ([v]) => (v === "1" ? new Filter("NewReplies", FilterOperator.GT, 0) : undefined) }],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "ValidTo", label: "pur.rv.validTo", filter: new Filter("ValidTo", FilterOperator.NE, null) }],
			groups: [{ key: "supplier", label: "pur.supplier", path: "SupplierName", text: (r) => r.getProperty("SupplierName") as string }, { key: "state", label: "status", path: "State", text: (r) => this.sf.agreementState.call(this, r.getProperty("State") as string) }]
		}, "purchaseAgreement");
		this.onShown("purchaseAgreements", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onCreate() { const id = await this.supply.agreement(); if (id) this.router().navTo("purchaseAgreement", { id }); }
}
