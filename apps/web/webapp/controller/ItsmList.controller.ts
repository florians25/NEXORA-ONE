import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import CustomData from "sap/ui/core/CustomData";
import type Context from "sap/ui/model/odata/v4/Context";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { choices, enumOptions, orNull, searchItems, pick } from "../service/itsmTools";
import ListSupport from "../service/ListSupport";
import ItsmBase from "./ItsmBase";
import { type ItsmListConfig, listConfig } from "./itsmLists";
import { openRecord } from "./RecordDialog";

/**
 * Eine Ansicht für alle ITSM-Listen; welche es ist, sagt die Kennung des Routing-Ziels.
 * @namespace nexora.web.controller
 */
export default class ItsmList extends ItsmBase {
	private list: ListSupport | undefined;
	private config: ItsmListConfig;

	onInit() {
		const key = this.getView()!.getId().split("---").pop()!;
		const c = this.config = listConfig(key, this);
		const allowed = (a?: { permission: string }) => !!a && this.may(a.permission);
		this.setJson("ui", {
			title: this.text(c.title), noData: this.text(c.noData), createText: allowed(c.create) ? this.text(c.create!.text) : "", danger: !!c.create?.danger,
			secondText: allowed(c.second) ? this.text(c.second!.text) : "", secondIcon: c.second?.icon ?? ""
		});
		const table = this.byId("table") as Table;
		c.columns.forEach((col, i) => table.addColumn(new Column({
			importance: i === 0 ? "High" : col.low ? "Low" : "Medium", width: col.width ?? "", visible: !col.hidden, header: new Text({ text: this.text(col.label) }), customData: [new CustomData({ key: "key", value: col.key })]
		})));
		table.bindItems({
			path: `/${c.set}`, suspended: true, templateShareable: false, parameters: { $count: true, ...(c.select ? { $select: c.select } : {}) }, events: { dataReceived: (event: ODataListBinding$DataReceivedEvent) => this.onDataReceived(event) },
			template: new ColumnListItem({ type: "Navigation", press: (event: ListItemBase$PressEvent) => c.open(event.getSource().getBindingContext() as Context), cells: c.columns.map((col) => col.cell()) })
		} as never);
		this.list = new ListSupport(this, { list: key, route: key, bar: "bar", table: "table", toolbar: "toolbar", fields: c.fields, sorts: c.sorts, groups: c.groups ?? [] });
	}
	/** Aktueller Filterwert, auch während des Aufbaus */
	state(key: string) { return this.list?.state[key] ?? ""; }
	private onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list?.updateCount(); }
	onCreate() { if (this.config.create && this.may(this.config.create.permission)) this.config.create.run(); }
	onSecond() { this.config.second?.run(); }

	// ── Lizenzen ──
	async editLicense() {
		let partners: Awaited<ReturnType<ItsmBase["partnerChoices"]>> = [];
		if (!(await this.run(async () => { partners = await this.partnerChoices(); }))) return;
		let id = "";
		if (await openRecord(this, {
			title: this.text("itm.license.create"),
			fields: [{ name: "PartnerID", group: "mc.g.license", label: "customer", type: "select", options: partners, required: true }, { name: "Name", label: "name", required: true }, { name: "Vendor", label: "manufacturer", maxLength: 100 }, { name: "Metric", label: "itm.metric", type: "select", options: enumOptions(this, "itm.metric.", ["user", "device"]) },
				{ name: "Quantity", group: "mc.g.scope", label: "itm.quantity", type: "number", required: true }, { name: "ExpiresOn", label: "expiresOn", type: "date" }, { name: "AutoRenew", label: "itm.renewal", type: "check", hint: "itm.autoRenew" }, { name: "SecretReference", group: "mc.g.more", label: "secretReference", hint: "secretReferenceHint", maxLength: 300 }, { name: "Notes", label: "assetNotes", type: "area", maxLength: 5000 }],
			data: { PartnerID: "", Name: "", Vendor: "", Metric: "user", Quantity: "1", ExpiresOn: "", AutoRenew: false, SecretReference: "", Notes: "" },
			save: async (d) => { id = await this.send("Licenses", undefined, { PartnerID: orNull(d.PartnerID), Name: d.Name, Vendor: d.Vendor, Metric: d.Metric, Quantity: Number(d.Quantity), ExpiresOn: orNull(d.ExpiresOn), AutoRenew: d.AutoRenew, SecretReference: d.SecretReference, Notes: d.Notes }); }
		})) { this.toast(); this.router().navTo("license", { id }); }
	}

	// ── Meldungen ──
	/** Mit Ticket geht es dorthin; ohne wird zuerst ein Kunde zugeordnet. */
	async openAlert(row: Context) {
		const ticketId = row.getProperty("TicketID") as string | null;
		if (ticketId) { this.router().navTo("ticket", { id: ticketId }); return; }
		if (!this.may("ticket.write") || row.getProperty("Status") !== "open") { this.toast("itm.alert.noTicket"); return; }
		let partners: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { partners = await this.partnerChoices(); }))) return;
		const id = row.getProperty("ID") as string, tag = row.getProperty("@odata.etag") as string;
		let partnerId = "", itemId: string | undefined;
		if (!(await openRecord(this, {
			title: this.text("itm.alert.assign"), saveText: this.text("itm.continue"), fields: [{ name: "partnerId", label: "customer", type: "select", options: partners, required: true }, { name: "withDevice", label: "asset", type: "check", hint: "itm.alert.withDevice" }],
			data: { partnerId: (row.getProperty("PartnerID") as string | null) ?? "", withDevice: false },
			save: async (d) => {
				partnerId = d.partnerId as string;
				if (!partnerId) throw Object.assign(new Error(this.text("itm.alert.chooseCustomer")), { status: 422 });
				if (d.withDevice) { [itemId] = await pick(this, { title: this.text("asset"), search: searchItems(this, partnerId) }); }
			}
		}))) return;
		let ticket = { id: "" };
		if (await this.run(async () => { ticket = await request<{ id: string }>("POST", `/api/v1/itsm/alerts/${id}/assign`, { partnerId, ...(itemId ? { itemId } : {}) }, { "If-Match": tag }); })) { this.toast(); this.router().navTo("ticket", { id: ticket.id }); }
		else this.list?.refresh();
	}
}
