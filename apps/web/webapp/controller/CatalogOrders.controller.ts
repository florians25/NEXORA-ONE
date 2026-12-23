import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";

interface Order { ticketId: string; number: string; serviceName: string; partner: string; status: string; internalApproval: string; orderedBy: string }
const FINAL = ["resolved", "closed", "rejected", "cancelled"];

/**
 * @namespace nexora.web.controller
 */
export default class CatalogOrders extends BaseController {
	kb = knowledgeFormatter;
	private all: Order[] = [];

	onInit() {
		this.setJson("m", { q: "", view: "open", rows: [], loading: true });
		this.router().getRoute("catalogOrders")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.patch(this.json("m"), { q: query.q ?? "", view: query.view ?? "open" });
			void this.load();
		});
	}
	private async load() {
		try {
			this.all = (await request<{ value: Order[] }>("GET", "/api/v1/catalog/orders")).value;
			const { q, view } = this.json("m").getData() as { q: string; view: string };
			const term = q.trim().toLowerCase();
			this.json("m").setProperty("/rows", this.all.filter((o) =>
				(view === "all" || (view === "approval" ? o.status === "approval" || o.internalApproval === "pending" && !FINAL.includes(o.status) : !FINAL.includes(o.status)))
				&& (!term || `${o.number} ${o.serviceName} ${o.partner} ${o.orderedBy}`.toLowerCase().includes(term))));
		} catch (e) { this.showError(e); }
		finally { this.json("m").setProperty("/loading", false); }
	}
	onFilter() {
		const { q, view } = this.json("m").getData() as { q: string; view: string };
		this.router().navTo("catalogOrders", { "?query": { ...(q ? { q } : {}), ...(view !== "open" ? { view } : {}) } }, true);
	}
	onBack() { this.router().navTo("catalog"); }
	onOpen(event: Event) { this.router().navTo("ticket", { id: ((event.getSource() as Control).getBindingContext("m")!.getObject() as Order).ticketId }); }
}
