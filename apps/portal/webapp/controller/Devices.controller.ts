import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

interface Device { ID: string; Name: string; Number: string; Type: string; Manufacturer: string; Model: string; SerialNumber: string; InventoryNumber: string; Site: { Name: string } | null }

/**
 * @namespace nexora.portal.controller
 */
export default class Devices extends PortalController {
	onInit() {
		this.page("devices", async () => {
			const value: Device[] = [];
			// Ein Kunde hat selten mehr als eine Seite; dennoch alle holen, damit die Suche nichts auslässt
			for (;;) {
				const part = await request<{ value: Device[] }>("GET", `${O}/ConfigurationItems?$expand=Site($select=Name)&$orderby=Name&$top=200&$skip=${value.length}`);
				value.push(...part.value);
				if (part.value.length < 200 || value.length >= 5000) break;
			}
			return { value, shown: value };
		});
	}
	onSearch(event: SearchField$LiveChangeEvent) {
		const q = (event.getParameter("newValue") ?? "").trim().toLowerCase();
		const model = this.json("m");
		const text = (d: Device) => [d.Name, d.Number, this.fmt.ciType.call(this, d.Type), d.Manufacturer, d.Model, d.SerialNumber, d.InventoryNumber, d.Site?.Name].join(" ").toLowerCase();
		model.setProperty("/shown", (model.getProperty("/value") as Device[]).filter((d) => text(d).includes(q)));
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("device", { id: event.getSource().getBindingContext("m")!.getProperty("ID") as string }); }
}
