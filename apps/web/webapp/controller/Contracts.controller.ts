import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { addDays, berlinDay } from "../service/dates";
import { customFields } from "../service/customFilter";
import ListSupport from "../service/ListSupport";
import ContractBase, { etag, KINDS, NONE, O, R } from "./ContractBase";
import { openRecord } from "./RecordDialog";

/**
 * @namespace nexora.web.controller
 */
export default class Contracts extends ContractBase {
	private list: ListSupport;

	onInit() {
		this.setJson("sum", { ready: false });
		const all = { key: "all", text: this.text("view.all") };
		const soon = (path: string, days: number) => [new Filter(path, FilterOperator.GE, berlinDay()), new Filter(path, FilterOperator.LE, addDays(berlinDay(), days))];
		this.list = new ListSupport(this, {
			list: "contracts", route: "contracts", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{
					key: "status", label: "status", kind: "select", initial: "open", options: this.options("con.view.", ["open"]).concat(this.options("con.status.", ["draft", "active", "paused", "terminated", "ended", "cancelled"]), all),
					filter: ([v]) => (v === "all" ? undefined : v === "open" ? ["ended", "cancelled"].map((s) => new Filter("Status", FilterOperator.NE, s)) : new Filter("Status", FilterOperator.EQ, v))
				},
				{ key: "kind", label: "con.kind", kind: "multi", path: "Kind", options: this.options("con.kind.", KINDS) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				...(this.may("ticket.internal") ? [{ key: "owner", label: "con.owner", kind: "select" as const, initial: "all", path: "OwnerID", options: async () => [all, ...await this.pickList("Agents", "DisplayName")] }] : []),
				{ key: "notice", label: "con.noticeSoon", kind: "check", filter: ([v]) => (v ? soon("NoticeBy", 90) : undefined) }, { key: "consumer", label: "con.consumer", kind: "check", path: "Consumer" },
				...customFields(this, "contract")
			],
			sorts: [{ key: "Number", label: "sort.Number", desc: true }, { key: "Title", label: "con.title" }, { key: "MonthlyValue", label: "con.monthly", desc: true }, { key: "NoticeBy", label: "con.noticeBy", filter: new Filter("NoticeBy", FilterOperator.NE, null) }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.cf.status.call(this, r.getProperty("Status") as string) }, { key: "kind", label: "con.kind", path: "Kind", text: (r) => this.cf.kind.call(this, r.getProperty("Kind") as string) }]
		});
		(this.byId("table") as Table).setMode(this.may("contract.write") ? "MultiSelect" : "None");
		this.router().getRoute("contracts")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			request<object>("GET", `${R}/contracts/analytics`).then((s) => this.json("sum").setData({ ...s, ready: true }), (e) => this.showError(e));
			if (query.newFor) {
				this.router().navTo("contracts", {}, true); // Parameter verbrauchen, damit Neuladen den Dialog nicht erneut öffnet
				void this.create(query.newFor);
			}
		});
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); this.onSelection(); }
	onSelection() { this.json("filter").setProperty("/selected", (this.byId("table") as Table).getSelectedItems().length); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("contract", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { if (this.may("contract.write")) void this.create(); }
	private async create(partner?: string) {
		const id = await this.editContract(undefined, partner);
		if (id) this.router().navTo("contract", { id });
	}
	onAnalytics() { this.router().navTo("contractAnalytics"); }
	onPrices() { this.router().navTo("contractPrices"); }

	onRun() { void this.previewRun(); }

	/** Verantwortliche für mehrere Verträge setzen; jeder Vertrag behält seine eigene Versionsprüfung */
	async onAssign(_event: Button$PressEvent) {
		const table = this.byId("table") as Table;
		const items = table.getSelectedItems().map((i) => i.getBindingContext()!.getObject() as Record<string, string>).map((k) => ({ id: k.ID, label: `${k.Number} ${k.Title}`, etag: k["@odata.etag"] }));
		let owners = [NONE], OwnerID = "";
		if (!(await this.run(async () => { owners = [NONE, ...await this.pickList("Agents", "DisplayName")]; }))) return;
		if (!(await openRecord(this, { title: this.text("con.assign"), data: { OwnerID: this.session().id }, fields: [{ name: "OwnerID", label: "con.owner", type: "select", options: owners }], save: async (v) => { OwnerID = v.OwnerID as string; } }))) return;
		await runBulk(this, this.text("con.assign"), items, (i) => request("PATCH", `${O}/Contracts(${i.id})`, { OwnerID: OwnerID || null }, etag(i.etag)));
		table.removeSelections(true);
		this.list.refresh();
	}
}
