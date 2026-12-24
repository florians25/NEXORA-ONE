import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import AccountBase from "nexora/ui/controller/AccountBase";
import { request } from "nexora/ui/service/Api";
import formatter from "../model/portalFormatter";

interface Preference { event: string; app: boolean; email: boolean }

/**
 * @namespace nexora.portal.controller
 */
export default class Account extends AccountBase {
	fmt = formatter;

	onInit() {
		super.onInit();
		this.setJson("m", { state: "ready" });
		this.setJson("prefs", { value: [] });
		this.router().getRoute("profile")!.attachPatternMatched(() => void this.loadPreferences());
	}
	onRetry() { void this.loadPreferences(); }
	private async loadPreferences() {
		try { this.json("prefs").setData(await request<object>("GET", "/api/v1/me/notification-preferences")); } catch (e) { this.showError(e); }
	}
	async onPreference(event: CheckBox$SelectEvent) {
		const { event: name, app, email } = event.getSource().getBindingContext("prefs")!.getObject() as Preference;
		if (!(await this.run(() => request("PUT", `/api/v1/me/notification-preferences/${name}`, { app, email })))) await this.loadPreferences();
	}
	async onTenantChange() {
		if (await this.run(() => request("POST", "/api/v1/auth/switch-tenant", { tenantId: this.session().tenant.id }))) window.location.href = window.location.pathname;
		else window.location.reload();
	}
}
