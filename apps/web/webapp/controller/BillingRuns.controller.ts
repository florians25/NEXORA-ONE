import type { Button$PressEvent } from "sap/m/Button";
import type { Link$PressEvent } from "sap/m/Link";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import ListSupport from "../service/ListSupport";
import ContractBase, { etag, R, type List } from "./ContractBase";
import { openRecord } from "./RecordDialog";

interface OpenService { id: string; etag: string; partner: string; number: string | null; orderId: string | null; ticketId: string | null }

/**
 * @namespace nexora.web.controller
 */
export default class BillingRuns extends ContractBase {
	private list: ListSupport;

	onInit() {
		this.setJson("open", { value: [], selected: 0 });
		this.list = new ListSupport(this, {
			list: "billing-runs", route: "billingRuns", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{ key: "status", label: "status", kind: "select", initial: "all", options: [{ key: "all", text: this.text("view.all") }, ...this.options("con.run.", ["preview", "approved", "running", "done", "failed", "cancelled"])], filter: ([v]) => (v === "all" ? undefined : new Filter("Status", FilterOperator.EQ, v)) },
				{ key: "partner", label: "customer", kind: "partner", path: "PartnerID" }
			],
			sorts: [{ key: "Number", label: "sort.Number", desc: true }, { key: "AsOf", label: "con.run.asOf", desc: true }, { key: "InvoiceTotal", label: "con.run.invoice", desc: true }]
		});
		this.router().getRoute("billingRuns")!.attachPatternMatched(() => void this.loadOpen());
	}
	private async loadOpen() {
		if (!this.may("billing.run")) return;
		try { this.json("open").setData({ ...await request<List>("GET", `${R}/service-settlements/open`), selected: 0 }); } catch (e) { this.showError(e); }
		(this.byId("open") as Table).removeSelections(true);
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("billingRun", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { void this.previewRun(); }

	private selected() { return (this.byId("open") as Table).getSelectedItems().map((i) => i.getBindingContext("open")!.getObject() as OpenService); }
	onSelection() { this.json("open").setProperty("/selected", this.selected().length); }
	onOpenService(event: Link$PressEvent) {
		const s = event.getSource().getBindingContext("open")!.getObject() as OpenService;
		if (s.orderId) this.router().navTo("order", { id: s.orderId });
		else if (s.ticketId) this.router().navTo("ticket", { id: s.ticketId });
	}
	async onResolve(event: Button$PressEvent) {
		const action = event.getSource().data("action") as string, title = this.text(`con.clear.${action}`);
		const items = this.selected().map((s) => ({ id: s.id, label: [s.partner, s.number].filter(Boolean).join(" · "), etag: s.etag }));
		let reason = "";
		if (!(await openRecord(this, { title, saveText: title, data: { reason: "" }, fields: [{ name: "reason", label: "con.reason", type: "area", required: true }], save: async (v) => { this.require(v, "reason"); reason = v.reason as string; } }))) return;
		await runBulk(this, title, items, (i) => request("POST", `${R}/service-settlements/${i.id}/resolve`, { action, reason }, etag(i.etag)));
		await this.loadOpen();
	}
}
