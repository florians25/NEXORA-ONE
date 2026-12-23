import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { GenericTile$PressEvent } from "sap/m/GenericTile";
import { request } from "../service/Api";
import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class Home extends BaseController {
	onInit() {
		this.setJson("home", { counts: {}, tickets: {}, favorites: [], recent: [], loading: true });
		this.router().getRoute("home")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		try {
			const [home, tickets] = await Promise.all([
				request<object>("GET", "/api/v1/home"),
				this.session().permissions.includes("ticket.read") ? request<object>("GET", "/api/v1/tickets/summary") : {}
			]);
			this.json("home").setData({ ...home, tickets });
		}
		catch (e) { this.showError(e); }
		finally { this.json("home").setProperty("/loading", false); }
	}
	onTile(event: GenericTile$PressEvent) { this.router().navTo("partners", { "?query": { view: event.getSource().data("view") as string } }); }
	onTicketTile(event: GenericTile$PressEvent) { this.router().navTo("tickets", { "?query": { view: event.getSource().data("view") as string } }); }
	onReport() { this.router().navTo("tickets", { "?query": { newFor: "me" } }); }
	onOpen(event: ListItemBase$PressEvent) {
		this.router().navTo("partner", { id: event.getSource().getBindingContext("home")!.getProperty("id") as string });
	}
}
