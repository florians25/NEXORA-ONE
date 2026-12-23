import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import { request } from "nexora/ui/service/Api";
import type { Card } from "../control/CardList";
import type { Service } from "../model/portalFormatter";
import PortalController from "./PortalController";

type Entry = Service & { id: string; name: string; summary: string; category: string | null; icon: string };

/**
 * @namespace nexora.portal.controller
 */
export default class Catalog extends PortalController {
	onInit() {
		this.page("catalog", async () => {
			const [{ services }, orders] = await Promise.all([request<{ services: Entry[] }>("GET", "/api/v1/catalog"), request<{ value: object[] }>("GET", "/api/v1/catalog/orders")]);
			const cards = services.map((s): Card => ({
				title: s.name, text: s.summary, icon: s.icon || "sap-icon://cart", href: `#/catalog/${s.id}`,
				meta: [s.category, this.fmt.price.call(this, s.price, null), this.fmt.duration.call(this, s.durationDays)].filter(Boolean).join(" · ")
			}));
			return { cards, shown: cards, orders: orders.value };
		});
	}
	onSearch(event: SearchField$LiveChangeEvent) {
		const q = (event.getParameter("newValue") ?? "").trim().toLowerCase();
		const model = this.json("m");
		model.setProperty("/shown", (model.getProperty("/cards") as Card[]).filter((c) => `${c.title} ${c.text} ${c.meta}`.toLowerCase().includes(q)));
	}
	onOrder(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().getBindingContext("m")!.getProperty("ticketId") as string }); }
}
