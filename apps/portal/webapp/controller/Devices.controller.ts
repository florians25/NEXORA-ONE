import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

interface Device { id: string; name: string; number: string; type: string; status: string; manufacturer: string; model: string; serial: string; inventory: string; site: string | null; room: string; person: string | null }
const GONE = ["lost", "retired", "disposed"];

/**
 * @namespace nexora.portal.controller
 */
export default class Devices extends PortalController {
	onInit() {
		this.setJson("f", { q: "", site: "", gone: false });
		this.page("devices", async () => {
			const { value } = await request<{ value: Device[] }>("GET", "/api/v1/portal/inventory");
			const names = [...new Set(value.map((d) => d.site).filter((s) => !!s))].sort() as string[];
			return { value, shown: this.filtered(value), sites: [{ key: "", name: this.text("por.inv.allSites") }, ...names.map((name) => ({ key: name, name }))], hasGone: value.some((d) => GONE.includes(d.status)) };
		});
	}
	private filtered(value: Device[]) {
		const { q, site, gone } = this.json("f").getData() as { q: string; site: string; gone: boolean }, term = q.trim().toLowerCase();
		const text = (d: Device) => [d.name, d.number, this.fmt.ciType.call(this, d.type), d.manufacturer, d.model, d.serial, d.inventory, d.site, d.room, d.person].join(" ").toLowerCase();
		return value.filter((d) => (gone || !GONE.includes(d.status)) && (!site || d.site === site) && text(d).includes(term));
	}
	onFilter() { const model = this.json("m"); model.setProperty("/shown", this.filtered(model.getProperty("/value") as Device[])); }
	where(site: string | null, room: string | null) { return [site, room].filter(Boolean).join(", "); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("device", { id: event.getSource().getBindingContext("m")!.getProperty("id") as string }); }
}
