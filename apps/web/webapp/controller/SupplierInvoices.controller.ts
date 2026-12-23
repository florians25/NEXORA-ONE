import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SupplyList from "./SupplyList";

/**
 * Eingangsrechnungen und Gutschriften.
 * @namespace nexora.web.controller
 */
export default class SupplierInvoices extends SupplyList {
	onInit() {
		const flag = (key: string, label: string, path: string, value: boolean) => ({ key, label, kind: "check" as const, filter: ([v]: string[]) => (v === "1" ? new Filter(path, FilterOperator.EQ, value) : undefined) });
		this.start({
			list: "supplier-invoices", route: "supplierInvoices",
			fields: [
				this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("pur.invoice.", ["received", "review", "approved", "rejected", "cancelled"]) }, { key: "kind", label: "pur.invoiceKind", kind: "select", initial: "all", path: "Kind", options: this.choice("pur.invoiceKind.", ["invoice", "credit_note"]) },
				{ key: "supplier", label: "pur.supplier", kind: "select", initial: "all", path: "SupplierID", options: async () => [{ key: "all", text: this.text("status.all") }, ...await this.supply.suppliers()] }, flag("overdue", "pur.overdue", "Overdue", true), flag("nofile", "pur.withoutFile", "HasFile", false)
			],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "DueOn", label: "pur.dueOn", filter: new Filter("DueOn", FilterOperator.NE, null) }, { key: "GrossTotal", label: "pur.grossTotal", desc: true }, { key: "SupplierName", label: "pur.supplier" }],
			groups: [{ key: "supplier", label: "pur.supplier", path: "SupplierName", text: (r) => r.getProperty("SupplierName") as string }, { key: "status", label: "status", path: "Status", text: (r) => this.sf.invoiceStatus.call(this, r.getProperty("Status") as string) }]
		}, "supplierInvoice");
		this.onShown("supplierInvoices", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onCreate() { const id = await this.supply.invoice(); if (id) this.router().navTo("supplierInvoice", { id }); }
}
