import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

interface Quote { id: string; status: string; validUntil: string; decidedAt: string | null; sentAt: string; documentDate: string }

/**
 * @namespace nexora.portal.controller
 */
export default class Quotes extends PortalController {
	onInit() {
		this.page("quotes", async () => {
			const { value } = await request<{ value: Quote[] }>("GET", "/api/v1/portal/quotes");
			const rows = value.map((q) => ({ ...q, meta: q.status === "sent" ? this.text("por.validUntil", [this.fmt.day(q.validUntil)]) : this.fmt.day(q.documentDate) }));
			return {
				open: rows.filter((q) => q.status === "sent").sort((a, b) => a.validUntil.localeCompare(b.validUntil)), past: rows.filter((q) => q.status !== "sent"),
				empty: value.length ? null : { icon: "sap-icon://sales-quote", title: this.text("por.noQuotes"), text: this.text("por.noQuotesText") }
			};
		});
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("quote", { id: event.getSource().getBindingContext("m")!.getProperty("id") as string }); }
}
