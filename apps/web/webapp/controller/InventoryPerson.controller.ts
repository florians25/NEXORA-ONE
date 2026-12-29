import type { Link$PressEvent } from "sap/m/Link";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import inventoryFormatter from "../model/inventoryFormatter";
import { INV, openHandover, type HandoverItem, type HandoverLicense } from "../service/InventoryDialogs";
import { request } from "../service/Api";
import { openRecord } from "./RecordDialog";
import { O } from "./OrderBase";
import SupplyBase from "./SupplyBase";

interface Person { id: string; name: string; partnerId: string; devices: (HandoverItem & { status: string; present: boolean })[]; licenses: HandoverLicense[]; tickets: { status: string }[]; repairs: { status: string }[] }
interface Free { ID: string; Name: string; Number: string; "@odata.etag": string }

/**
 * Alles, was eine Person beim Kunden hat: für Ausgabe, Austritt und Rückfragen.
 * @namespace nexora.web.controller
 */
export default class InventoryPerson extends SupplyBase {
	inv = inventoryFormatter;

	onInit() {
		this.workPage("inventoryPerson", ["personCard"], [], false);
		this.page("inventoryPerson", "inventory/people", (p: Person) => ({
			tickets: p.tickets.map((t) => ({ ...t, statusText: this.text(`ticketStatus.${t.status}`) })), repairs: p.repairs.map((r) => ({ ...r, statusText: this.text(`rep.status.${r.status}`) }))
		}));
	}
	onNavBack() { this.router().navTo("partner", { id: this.doc<Person>().partnerId }); }
	onReturn() { const d = this.doc<Person>(); void this.after(openHandover(this, "return", { partnerId: d.partnerId, contactId: d.id }, d.devices, d.licenses)); }
	/** Freie Geräte des Kunden zur Auswahl, danach das Protokoll */
	async onIssue() {
		const d = this.doc<Person>();
		let free: Free[] = [], chosen: string[] = [];
		const filter = `PartnerID eq ${d.partnerId} and Present eq true and ContactID eq null and Status ne 'in_repair'`;
		if (!(await this.run(async () => { free = (await request<{ value: Free[] }>("GET", `${O}/ConfigurationItems?$select=ID,Name,Number&$orderby=Name&$top=500&$filter=${encodeURIComponent(filter)}`)).value; }))) return;
		if (!(await openRecord(this, {
			title: this.text("inv.issue"), saveText: this.text("inv.next"), data: { items: [] }, fields: [{ name: "items", label: "inv.freeDevices", type: "multi", required: true, options: free.map((f) => ({ key: f.ID, text: `${f.Name} · ${f.Number}` })) }],
			save: (v) => { chosen = v.items as string[]; if (!chosen.length) throw this.supply.invalid("items"); return Promise.resolve(); }
		}))) return;
		await this.after(openHandover(this, "issue", { partnerId: d.partnerId, contactId: d.id }, free.filter((f) => chosen.includes(f.ID)).map((f) => ({ id: f.ID, name: f.Name, number: f.Number, version: Number(/\d+/.exec(f["@odata.etag"])![0]) }))));
	}
	onDevice(event: ListItemBase$PressEvent) { const x = this.row<{ id: string; ciId?: string }>(event.getSource()); this.router().navTo("asset", { id: x.ciId ?? x.id }); }
	onLicense(event: ListItemBase$PressEvent) { this.router().navTo("license", { id: this.row<{ licenseId: string }>(event.getSource()).licenseId }); }
	onProtocol(event: Link$PressEvent) { window.open(`${INV}/protocols/${this.row<{ id: string }>(event.getSource()).id}/pdf`, "_blank", "noopener"); }
}
