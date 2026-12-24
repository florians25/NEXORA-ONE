import MessageBox from "sap/m/MessageBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";

/**
 * @namespace nexora.ui.controller
 */
export default class InviteBase extends BaseController {
	onInit() { this.setJson("form", { password: "", repeat: "", message: "", busy: false }); }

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
			const token = (this.getOwnerComponent()!.getModel("invite") as JSONModel).getProperty("/token") as string;
			await request("POST", "/api/v1/auth/accept-invite", { token, password });
			MessageBox.success(this.text("passwordSet"), { onClose: () => window.location.reload() });
		} catch (e) {
			form.setProperty("/message", e instanceof ApiError ? (e.details[0]?.message ?? e.message) : this.text("networkError"));
		} finally {
			form.setProperty("/busy", false);
		}
	}
}
