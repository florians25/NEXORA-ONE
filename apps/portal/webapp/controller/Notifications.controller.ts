import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const N = "/api/v1/notifications";
interface Notice { id: string; event: string; ticketId: string | null; readAt: string | null; data?: { route?: string } }

/**
 * @namespace nexora.portal.controller
 */
export default class Notifications extends PortalController {
	onInit() {
		this.page("notifications", async () => {
			const filter = this.query.filter === "unread" ? "unread" : "all";
			return { ...(await request<object>("GET", `${N}?limit=100${filter === "unread" ? "&unread=true" : ""}`)), filter };
		});
	}
	onFilter() {
		const filter = this.json("m").getProperty("/filter") as string;
		this.router().navTo("notifications", { "?query": filter === "unread" ? { filter } : {} }, true);
	}
	async onReadAll() {
		await this.run(() => request("POST", `${N}/read`, {}));
		this.refreshBell();
		await this.reload();
	}
	async onOpen(event: ListItemBase$PressEvent) {
		const { id, event: kind, ticketId, readAt, data } = event.getSource().getBindingContext("m")!.getObject() as Notice;
		if (!readAt && !(await this.run(() => request("POST", `${N}/read`, { ids: [id] })))) return;
		this.refreshBell();
		if (ticketId) this.router().navTo("ticket", { id: ticketId });
		else if (data?.route === "status") this.router().navTo("status");
		else if (kind === "visit" || kind === "repair_update") this.router().navTo(kind === "visit" ? "visit" : "repair", { id: data!.route!.split("/")[1] });
		else if (kind === "security") this.router().navTo("profile");
		else await this.reload();
	}
}
