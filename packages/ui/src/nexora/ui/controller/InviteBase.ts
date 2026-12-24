import type { Button$PressEvent } from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import { request } from "../service/Api";
import BaseController from "./BaseController";

/**
 * @namespace nexora.ui.controller
 */
export default class InviteBase extends BaseController {
	onInit() {
		this.setJson("form", { password: "", repeat: "", message: "", busy: false, providers: [] });
		// Ist der Link ungültig, sagt es die Antwort beim Absenden
		void request<{ value: object[] }>("POST", "/api/v1/auth/sso/invite", { token: this.token() }).then(({ value }) => this.json("form").setProperty("/providers", value)).catch(() => undefined);
	}
	private token() { return (this.getOwnerComponent()!.getModel("invite") as JSONModel).getProperty("/token") as string; }

	/** Einladung ohne Passwort über das Firmenkonto annehmen */
	async onCompany(event: Button$PressEvent) {
		const form = this.json("form"), id = event.getSource().getBindingContext("form")!.getProperty("id") as string;
		form.setProperty("/message", "");
		try { window.location.assign((await request<{ location: string }>("POST", `/api/v1/auth/sso/${id}/invite`, { token: this.token() })).location); } catch (e) { form.setProperty("/message", this.message(e)); }
	}

	async onSubmit() {
		const form = this.json("form");
		const { password, repeat } = form.getData() as { password: string; repeat: string };
		if (password !== repeat) {
			form.setProperty("/message", this.text("passwordMismatch"));
			return;
		}
		form.setProperty("/busy", true);
		form.setProperty("/message", "");
		try {
			await request("POST", "/api/v1/auth/accept-invite", { token: this.token(), password });
			MessageBox.success(this.text("passwordSet"), { onClose: () => window.location.reload() });
		} catch (e) {
			form.setProperty("/message", this.message(e));
		} finally {
			form.setProperty("/busy", false);
		}
	}
}
