import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { ValueState } from "sap/ui/core/library";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import ListSupport from "../service/ListSupport";
import FinanceBase, { I } from "./FinanceBase";

/**
 * @namespace nexora.web.controller
 */
export default class FinInvoices extends FinanceBase {
	private list: ListSupport;

	onInit() {
		const all = { key: "all", text: this.text("status.all") }, partnerName = (r: { getProperty(path: string): unknown }) => r.getProperty("Partner/Name") as string;
		this.list = new ListSupport(this, {
			list: "invoices", route: "finInvoices", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				{ key: "status", label: "status", kind: "select", initial: "all", path: "Status", options: [all, ...this.options("fin.status.", ["draft", "issued", "test"])] },
				{ key: "kind", label: "fin.kind", kind: "multi", path: "Kind", options: this.options("fin.kind.", ["invoice", "advance", "partial", "final", "correction", "cancellation"]) },
				{ key: "period", label: "fin.date", kind: "period", filter: ([value]) => {
					const [from, to] = value.split("..");
					return [from && new Filter("InvoiceDate", FilterOperator.GE, from), to && new Filter("InvoiceDate", FilterOperator.LE, to)].filter((x): x is Filter => !!x);
				} }
			],
			sorts: [{ key: "CreatedAt", label: "fin.sort.created", desc: true }, { key: "Number", label: "number", desc: true, filter: new Filter("Number", FilterOperator.NE, null) }, { key: "InvoiceDate", label: "fin.date", desc: true, filter: new Filter("InvoiceDate", FilterOperator.NE, null) }, { key: "DueOn", label: "fin.due", filter: new Filter("DueOn", FilterOperator.NE, null) }, { key: "GrossTotal", label: "fin.gross", desc: true }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.ff.status.call(this, r.getProperty("Status") as string) }, { key: "partner", label: "customer", path: "Partner/Name", text: partnerName }]
		});
		this.onRoute("finInvoices", (_args, query) => {
			if (!query.newFor) return;
			// Parameter verbrauchen, damit Neuladen und Zurück den Dialog nicht erneut öffnen
			this.router().navTo("finInvoices", {}, true);
			this.onCreate();
		});
	}
	dueState = (due: string | null, open: string | number | null) => (due && due < berlinDay() && Number(open) > 0 ? ValueState.Error : ValueState.None);
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("finInvoice", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() {
		if (!this.may("invoice.write")) return;
		let id = "";
		void this.ask({
			title: this.text("fin.invoice.create"), saveText: this.text("create"), data: { partnerId: "", partnerName: "", kind: "invoice", title: "" },
			fields: [{ name: "partnerId", label: "customer", type: "partner", required: true }, { name: "kind", label: "fin.kind", type: "select", options: this.options("fin.kind.", ["invoice", "advance", "partial", "final"]) }, { name: "title", label: "fin.subject" }],
			save: async (v) => { ({ id } = await request<{ id: string }>("POST", I, { partnerId: v.partnerId, kind: v.kind, title: v.title })); }
		}).then((saved) => { if (saved) this.router().navTo("finInvoice", { id }); });
	}
}
