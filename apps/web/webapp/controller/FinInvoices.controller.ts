import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { ValueState } from "sap/ui/core/library";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { invoiceActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import ListSupport from "../service/ListSupport";
import FinanceBase, { F, I, total, type List, type OpenItem } from "./FinanceBase";

/**
 * @namespace nexora.web.controller
 */
export default class FinInvoices extends FinanceBase {
	private list: ListSupport;

	onInit() {
		const partnerName = (r: { getProperty(path: string): unknown }) => r.getProperty("Partner/Name") as string;
		this.setJson("sum", { shown: false });
		this.list = new ListSupport(this, {
			list: "invoices", route: "finInvoices", bar: "bar", table: "table", toolbar: "toolbar",
			fields: LISTS.invoices.fields(this, {}), sorts: LISTS.invoices.sorts(this),
			groups: [{ key: "status", label: "status", path: "State", text: (r) => this.ff.state.call(this, r.getProperty("State") as string) }, { key: "partner", label: "customer", path: "Partner/Name", text: partnerName }]
		});
		invoiceActions(this, this.list);
		this.onRoute("finInvoices", (_args, query) => {
			void this.sums();
			if (!query.newFor) return;
			// Parameter verbrauchen, damit Neuladen und Zurück den Dialog nicht erneut öffnen
			this.router().navTo("finInvoices", {}, true);
			this.onCreate();
		});
	}
	/** Summen aus den offenen Posten der Kunden, unabhängig vom Filter der Liste */
	private async sums() {
		if (!this.may("finance.read")) return;
		await this.run(async () => {
			const { value } = await request<List<OpenItem>>("GET", `${F}/open-items?side=receivable`);
			this.json("sum").setData({ shown: true, open: total(value.map((o) => o.open)), overdue: total(value.filter((o) => o.daysOverdue > 0).map((o) => o.open)) });
		});
	}
	onOverdue() { this.router().navTo("finInvoices", { "?query": { status: "overdue" } }); }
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
