import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SupplyList from "./SupplyList";

/**
 * Lieferantenanfragen.
 * @namespace nexora.web.controller
 */
export default class SupplierInquiries extends SupplyList {
	onInit() {
		this.start({
			list: "supplier-inquiries", route: "supplierInquiries",
			fields: [
				this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("pur.inq.status.", ["draft", "open", "ordered", "cancelled"]) },
				{ key: "overdue", label: "pur.overdue", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Overdue", FilterOperator.EQ, true) : undefined) },
				{ key: "replies", label: "pur.reply.new", kind: "check", filter: ([v]) => (v === "1" ? new Filter("NewReplies", FilterOperator.GT, 0) : undefined) }
			],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "DueOn", label: "pur.inq.dueOn", filter: new Filter("DueOn", FilterOperator.NE, null) }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.sf.inquiryStatus.call(this, r.getProperty("Status") as string) }]
		}, "supplierInquiry");
		this.onShown("supplierInquiries", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onCreate() { const id = await this.supply.inquiry(); if (id) this.router().navTo("supplierInquiry", { id }); }
}
