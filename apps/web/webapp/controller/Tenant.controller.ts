import MessageToast from "sap/m/MessageToast";
import type Dialog from "sap/m/Dialog";
import { request } from "../service/Api";
import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class Tenant extends BaseController {
	onInit() {
		this.setJson("tenant", {});
		this.setJson("ui", { edit: false });
		this.router().getRoute("tenant")!.attachPatternMatched(() => void this.load());
	}
	private load() {
		this.json("ui").setProperty("/edit", false);
		return this.run(async () => this.json("tenant").setData(await request<object>("GET", "/api/v1/tenant")));
	}
	onEdit() { if (this.session().permissions.includes("tenant.write")) this.json("ui").setProperty("/edit", true); }
	onCancel() { void this.load(); }
	async onSave() {
		if (!this.json("ui").getProperty("/edit")) return;
		const { currency: _c, timeZone: _t, ...body } = this.json("tenant").getData() as Record<string, unknown>;
		// Die Seite verhält sich für Feldfehler wie ein Dialog
		const page = this.byId("page") as unknown as Dialog;
		if (await this.run(async () => this.json("tenant").setData(await request<object>("PATCH", "/api/v1/tenant", { ...body, fiscalYearStartMonth: Number(body.fiscalYearStartMonth) })), page)) {
			this.json("ui").setProperty("/edit", false);
			MessageToast.show(this.text("saved"));
		}
	}
}
