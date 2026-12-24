import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type { Session } from "../model/types";
import { request } from "../service/Api";
import { applyTheme } from "../service/theme";
import BaseController from "./BaseController";

/**
 * Eigenes Konto. Die View bringt die Route "profile" und die Kennungen aus den Fragmenten Password und Mfa mit.
 * @namespace nexora.ui.controller
 */
export default class AccountBase extends BaseController {
	onInit() {
		this.setJson("sessions", { value: [] });
		this.setJson("password", {});
		this.setJson("mfa", {});
		this.router().getRoute("profile")!.attachPatternMatched(() => void this.loadSessions());
	}
	private async loadSessions() {
		try { this.json("sessions").setData(await request<object>("GET", "/api/v1/me/sessions")); } catch (e) { this.showError(e); }
	}
	private sessionModel() { return this.getOwnerComponent()!.getModel("session") as JSONModel; }

	async onThemeChange() {
		const { theme } = this.session();
		applyTheme(theme);
		await this.run(() => request("PATCH", "/api/v1/me", { theme }));
	}
	async onLanguageChange() {
		if (await this.run(() => request("PATCH", "/api/v1/me", { language: this.session().language satisfies Session["language"] }))) window.location.reload();
	}

	onChangePassword() { this.json("password").setData({ currentPassword: "", newPassword: "", repeat: "" }); void this.openDialog("Password"); }
	async onSavePassword() {
		const { currentPassword, newPassword, repeat } = this.json("password").getData() as Record<string, string>;
		if (newPassword !== repeat) { MessageBox.error(this.text("passwordMismatch")); return; }
		const dialog = this.byId("passwordDialog") as Dialog;
		if (await this.run(() => request("POST", "/api/v1/me/password", { currentPassword, newPassword }), dialog)) {
			dialog.close();
			MessageToast.show(this.text("passwordChanged"));
			void this.loadSessions();
		}
	}

	onMfa() { this.json("mfa").setData({ step: this.session().mfaEnabled ? "disable" : "password", password: "", code: "" }); void this.openDialog("Mfa"); }
	async onMfaNext() {
		const model = this.json("mfa");
		const { step, password, code } = model.getData() as Record<string, string>;
		const dialog = this.byId("mfaDialog") as Dialog;
		if (step === "done") { dialog.close(); return; }
		await this.run(async () => {
			if (step === "password") model.setData({ ...(await request<object>("POST", "/api/v1/me/mfa/setup", { password })), step: "code", password: "", code: "" });
			else if (step === "code") {
				const { recoveryCodes } = await request<{ recoveryCodes: string[] }>("POST", "/api/v1/me/mfa/activate", { code });
				model.setData({ step: "done", codes: recoveryCodes.join("\n") });
				this.sessionModel().setProperty("/mfaEnabled", true);
			} else {
				await request("POST", "/api/v1/me/mfa/disable", { password });
				this.sessionModel().setProperty("/mfaEnabled", false);
				dialog.close();
			}
		}, dialog);
	}
	async onEndSession(event: Button$PressEvent) {
		const id = event.getSource().getBindingContext("sessions")!.getProperty("id") as string;
		if (await this.run(() => request("DELETE", `/api/v1/me/sessions/${id}`))) void this.loadSessions();
	}
}
