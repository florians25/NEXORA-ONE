import Input from "sap/m/Input";
import type JSONModel from "sap/ui/model/json/JSONModel";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";

/**
 * @namespace nexora.ui.controller
 */
export default class LoginBase extends BaseController {
	onInit() { this.setJson("form", { email: "", password: "", code: "", needsCode: false, busy: false }); }

	async onLogin() {
		const form = this.json("form");
		const state = this.getOwnerComponent()!.getModel("login") as JSONModel;
		const { email, password, code } = form.getData() as { email: string; password: string; code: string };
		if (!email || !password) {
			state.setProperty("/message", this.text("loginIncomplete"));
			return;
		}
		form.setProperty("/busy", true);
		state.setProperty("/message", "");
		try {
			await request("POST", "/api/v1/auth/login", { email, password, ...(code ? { code } : {}) });
			window.location.reload();
		} catch (e) {
			form.setProperty("/busy", false);
			if (e instanceof ApiError && e.code === "MFA_REQUIRED") {
				form.setProperty("/needsCode", true);
				setTimeout(() => (this.byId("code") as Input).focus());
			} else {
				state.setProperty("/message", e instanceof ApiError ? e.message : this.text("networkError"));
			}
		}
	}
}
