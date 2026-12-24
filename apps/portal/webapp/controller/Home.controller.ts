import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import { WAITING } from "../model/areas";
import PortalController from "./PortalController";

interface HomeData { waiting: { kind: string; id: string }[] }

/**
 * @namespace nexora.portal.controller
 */
export default class Home extends PortalController {
	onInit() {
		this.page("home", async () => {
			const data = await request<HomeData>("GET", "/api/v1/portal/home");
			const n = data.waiting.length;
			return { ...data, greeting: this.text("por.hello", [this.session().displayName]), lead: this.text(n === 0 ? "por.leadNone" : n === 1 ? "por.leadOne" : "por.leadMany", [String(n)]) };
		});
	}
	private row(event: ListItemBase$PressEvent) { return event.getSource().getBindingContext("m")!.getObject() as { id: string; kind: string }; }
	onWaiting(event: ListItemBase$PressEvent) {
		const { kind, id } = this.row(event);
		const target = WAITING[kind];
		if (target) this.router().navTo(target.route, { id });
	}
	onTicket(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: this.row(event).id }); }
	onVisit(event: ListItemBase$PressEvent) { this.router().navTo("visit", { id: this.row(event).id }); }
	onInvoice(event: ListItemBase$PressEvent) { this.router().navTo("invoice", { id: (this.row(event) as unknown as { invoiceId: string }).invoiceId }); }
	onReport() { this.router().navTo("ticketNew"); }
	onOrder() { this.router().navTo("catalog"); }
	onHelp() { this.router().navTo("knowledge"); }
}
