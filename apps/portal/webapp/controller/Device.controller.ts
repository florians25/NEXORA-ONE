import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

interface Ref { ID: string; Name: string }
interface DeviceData { Name: string; Number: string; Type: string; Status: string; Manufacturer: string; Model: string; SerialNumber: string; InventoryNumber: string; WarrantyUntil: string | null; ExpiresOn: string | null; Site: { Name: string } | null }

/**
 * @namespace nexora.portal.controller
 */
export default class Device extends PortalController {
	onInit() {
		this.page("device", async () => {
			const list = async <T>(path: string) => (await request<{ value: T[] }>("GET", `${O}/ConfigurationItems(${this.id})/${path}`)).value;
			const [device, links, relations, dependents] = await Promise.all([
				request<DeviceData>("GET", `${O}/ConfigurationItems(${this.id})?$expand=Site($select=Name)`),
				this.may("ticket.read") ? list<{ Ticket: { UpdatedAt: string } | null }>("TicketLinks?$expand=Ticket($select=ID,Number,Title,Status,WaitReason,UpdatedAt)&$top=200") : [],
				list<{ Target: Ref | null }>("Relations?$expand=Target($select=ID,Name)"), list<{ Source: Ref | null }>("Dependents?$expand=Source($select=ID,Name)")
			]);
			const facts = ([
				["por.device.type", this.fmt.ciType.call(this, device.Type)], ["por.device.number", device.Number], ["por.device.status", this.fmt.ciStatus.call(this, device.Status)], ["por.new.site", device.Site?.Name],
				["por.device.model", [device.Manufacturer, device.Model].filter(Boolean).join(" ")], ["por.device.serial", device.SerialNumber], ["por.device.inventory", device.InventoryNumber],
				["por.device.warranty", device.WarrantyUntil && this.fmt.day(device.WarrantyUntil)], ["por.device.expires", device.ExpiresOn && this.fmt.day(device.ExpiresOn)]
			] as [string, string | null | undefined][]).filter(([, value]) => value).map(([label, value]) => ({ label: this.text(label), value }));
			const linked = new Map([...relations.map((r) => r.Target), ...dependents.map((r) => r.Source)].filter((d) => d !== null).map((d) => [d.ID, d]));
			return { ...device, facts, linked: [...linked.values()], tickets: links.map((l) => l.Ticket).filter((t) => t !== null).sort((a, b) => Date.parse(b.UpdatedAt) - Date.parse(a.UpdatedAt)).slice(0, 10) };
		}, (d) => d.Name!);
	}
	onReport() { this.router().navTo("ticketNew", { "?query": { device: this.id } }); }
	onTicket(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().getBindingContext("m")!.getProperty("ID") as string }); }
}
