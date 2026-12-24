import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

interface Ref { ID: string; Name: string }
interface DeviceData {
	name: string; number: string; type: string; status: string; manufacturer: string; model: string; serial: string; inventory: string; site: string | null; room: string; personId: string | null; person: string | null;
	ownership: string; ownershipUntil: string | null; purchasedOn: string | null; warrantyUntil: string | null; expiresOn: string | null; replaceOn: string | null; value: string | null; specs: Record<string, string>;
	protocols: { id: string; number: string; kind: string; person: string; at: string }[];
}
const KINDS = ["holder", "lost", "returned", "other"];

/**
 * @namespace nexora.portal.controller
 */
export default class Device extends PortalController {
	onInit() {
		this.page("device", async () => {
			const list = async <T>(path: string) => (await request<{ value: T[] }>("GET", `${O}/ConfigurationItems(${this.id})/${path}`)).value;
			const [device, links, relations, dependents] = await Promise.all([
				request<DeviceData>("GET", `/api/v1/portal/inventory/${this.id}`),
				this.may("ticket.read") ? list<{ Ticket: { UpdatedAt: string } | null }>("TicketLinks?$expand=Ticket($select=ID,Number,Title,Status,WaitReason,UpdatedAt)&$top=200") : [],
				list<{ Target: Ref | null }>("Relations?$expand=Target($select=ID,Name)"), list<{ Source: Ref | null }>("Dependents?$expand=Source($select=ID,Name)")
			]);
			const day = (value: string | null) => value && this.fmt.day(value), own = device.ownership === "customer" ? null : [this.text(`por.inv.own.${device.ownership}`), device.ownershipUntil && this.text("por.inv.until", [this.fmt.day(device.ownershipUntil)])].filter(Boolean).join(", ");
			const rows = (list: [string, string | null | undefined][]) => list.filter(([, value]) => value).map(([label, value]) => ({ label: this.text(label), value }));
			const facts = rows([
				["por.device.type", this.fmt.ciType.call(this, device.type)], ["por.device.number", device.number], ["por.device.status", this.fmt.ciStatus.call(this, device.status)], ["por.new.site", device.site], ["por.inv.room", device.room], ["por.inv.person", device.person],
				["por.device.model", [device.manufacturer, device.model].filter(Boolean).join(" ")], ["por.device.serial", device.serial], ["por.device.inventory", device.inventory], ["por.inv.ownership", own], ["por.inv.purchased", day(device.purchasedOn)],
				["por.device.warranty", day(device.warrantyUntil)], ["por.device.expires", day(device.expiresOn)], ["por.inv.replace", day(device.replaceOn)], ["por.inv.value", device.value && this.erp.money(device.value)]
			]);
			const specs = rows(Object.entries(device.specs).map(([key, value]) => [`por.inv.spec.${key}`, value]));
			const linked = new Map([...relations.map((r) => r.Target), ...dependents.map((r) => r.Source)].filter((d) => d !== null).map((d) => [d.ID, d]));
			return { ...device, Name: device.name, facts, specs, protocols: device.protocols.map((x) => ({ ...x, title: this.text(`por.inv.kind.${x.kind}`, [x.person]) })), linked: [...linked.values()], tickets: links.map((l) => l.Ticket).filter((t) => t !== null).sort((a, b) => Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt)).slice(0, 10) };
		}, (d) => d.Name!);
	}
	onReport() { this.router().navTo("ticketNew", { "?query": { device: this.id } }); }
	onProtocol(event: ListItemBase$PressEvent) { this.open(`/api/v1/portal/inventory-protocols/${event.getSource().getBindingContext("m")!.getProperty("id") as string}/pdf`); }
	/** Eine Meldung ändert das Gerät nicht; das Team prüft sie als Anliegen. */
	async onChange() {
		this.setJson("rep", { kind: "holder", person: "", note: "", kinds: KINDS.map((key) => ({ key, text: this.text(`por.inv.report.${key}`) })) });
		await this.openDialog("DeviceReport");
	}
	async onSendChange() {
		const { kind, person, note } = this.json("rep").getData() as Record<string, string>, dialog = this.byId("deviceReport") as Dialog;
		const missing = kind === "holder" && !person.trim() ? "person" : kind === "other" && !note.trim() ? "note" : "";
		if (missing) { this.markMissing(dialog, [missing]); return; }
		let number = "";
		if (!(await this.run(async () => { number = (await request<{ number: string }>("POST", `/api/v1/portal/inventory/${this.id}/report`, { kind, note, ...(kind === "holder" ? { person } : {}) })).number; }, dialog))) return;
		dialog.close();
		this.announce(this.text("por.inv.sent", [number]));
		await this.reload();
	}
	onTicket(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().getBindingContext("m")!.getProperty("ID") as string }); }
}
