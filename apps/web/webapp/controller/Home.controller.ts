import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { GenericTile$PressEvent } from "sap/m/GenericTile";
import { request } from "../service/Api";
import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class Home extends BaseController {
	onInit() {
		this.setJson("home", { counts: {}, favorites: [], recent: [], loading: true });
		this.router().getRoute("home")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		try { this.json("home").setData(await request<object>("GET", "/api/v1/home")); }
		catch (e) { this.showError(e); }
		finally { this.json("home").setProperty("/loading", false); }
	}
	onTile(event: GenericTile$PressEvent) { this.router().navTo("partners", { "?query": { view: event.getSource().data("view") as string } }); }
	onOpen(event: ListItemBase$PressEvent) {
		this.router().navTo("partner", { id: event.getSource().getBindingContext("home")!.getProperty("id") as string });
	}
}
