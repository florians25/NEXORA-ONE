import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { Picker } from "../service/pick";
import { runBulk } from "../service/bulk";
import { customFields } from "../service/customFilter";
import { LISTS } from "../service/listFields";
import ListSupport from "../service/ListSupport";
import ContractBase, { etag, NONE, O, R } from "./ContractBase";
import { openRecord } from "./RecordDialog";

/**
 * @namespace nexora.web.controller
 */
export default class Contracts extends ContractBase {
	private list: ListSupport;
	private picker: Picker;

	onInit() {
		this.setJson("sum", { ready: false });
		this.list = new ListSupport(this, {
			list: "contracts", route: "contracts", bar: "bar", table: "table", toolbar: "toolbar",
			fields: LISTS.contracts.fields(this, { custom: customFields(this, "contract") }), sorts: LISTS.contracts.sorts(this),
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.cf.status.call(this, r.getProperty("Status") as string) }, { key: "kind", label: "con.kind", path: "Kind", text: (r) => this.cf.kind.call(this, r.getProperty("Kind") as string) }]
		});
		this.picker = new Picker(this, this.list, "toolbar", (count) => this.json("filter").setProperty("/selected", count));
		(this.byId("table") as Table).setMode(this.may("contract.write") ? "MultiSelect" : "None");
		this.router().getRoute("contracts")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			request<object>("GET", `${R}/contracts/analytics`).then((s) => this.json("sum").setData({ ...s, ready: true }), (e) => this.showError(e));
			if (query.newFor) {
				this.router().navTo("contracts", {}, true); // Parameter verbrauchen, damit Neuladen den Dialog nicht erneut öffnet
				void (query.newFor.startsWith("doc:") ? this.createFrom(query.newFor.slice(4)) : this.create(query.newFor));
			}
		});
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("contract", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { if (this.may("contract.write")) void this.create(); }
	private async create(partner?: string) {
		const id = await this.editContract(undefined, partner);
		if (id) this.router().navTo("contract", { id });
	}
	/** Vertrag aus einem Angebot oder Kundenauftrag; beide bleiben über den Belegfluss verbunden */
	private async createFrom(documentId: string) {
		await this.run(async () => {
			const d = await request<{ kind: "quote" | "order"; title: string; customerReference: string; partner: { id: string } }>("GET", `${R}/sales/documents/${documentId}`);
			const id = await this.editContract(undefined, d.partner.id, { Title: d.title, CustomerReference: d.customerReference });
			if (!id) return;
			await request("POST", `${R}/contracts/${id}/source`, { type: d.kind, id: documentId });
			this.router().navTo("contract", { id });
		});
	}
	onAnalytics() { this.router().navTo("contractAnalytics"); }
	onPrices() { this.router().navTo("contractPrices"); }

	onRun() { void this.previewRun(); }

	/** Verantwortliche für mehrere Verträge setzen; jeder Vertrag behält seine eigene Versionsprüfung */
	async onAssign(_event: Button$PressEvent) {
		const items = this.picker.rows().map((k) => ({ id: k.ID, label: `${k.Number as string} ${k.Title as string}`, etag: k["@odata.etag"] }));
		let owners = [NONE], OwnerID = "";
		if (!(await this.run(async () => { owners = [NONE, ...await this.pickList("Agents", "DisplayName")]; }))) return;
		if (!(await openRecord(this, { title: this.text("con.assign"), data: { OwnerID: this.session().id }, fields: [{ name: "OwnerID", label: "con.owner", type: "select", options: owners }], save: async (v) => { OwnerID = v.OwnerID as string; } }))) return;
		await runBulk(this, this.text("con.assign"), items, (i) => request("PATCH", `${O}/Contracts(${i.id})`, { OwnerID: OwnerID || null }, etag(i.etag)));
		this.picker.clear();
		this.list.refresh();
	}
}
