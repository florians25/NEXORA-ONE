import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

interface Row { id: string; status: string }

/**
 * @namespace nexora.portal.controller
 */
export default class Repairs extends PortalController {
	onInit() {
		this.page("repairs", async () => {
			const { value } = await request<{ value: Row[] }>("GET", "/api/v1/portal/repairs");
			const done = (r: Row) => ["handed_over", "closed", "cancelled"].includes(r.status);
			return { open: value.filter((r) => !done(r)), done: value.filter(done) };
		});
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("repair", { id: event.getSource().getBindingContext("m")!.getProperty("id") as string }); }
}
