import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type { Session } from "../model/types";
import { request } from "../service/Api";
import { leaveFor } from "../service/entry";
import { createPasskey, passkeysSupported, type PasskeyCreation } from "../service/passkey";
import { applyTheme } from "../service/theme";
import BaseController from "./BaseController";

interface Provider { id: string; name: string; linked: boolean }
interface Named { id: string; name: string }

/**
 * Eigenes Konto. Die View bringt die Route "profile" und das Fragment Security mit; Dialoge: Password, Mfa, Passkey.
 * @namespace nexora.ui.controller
 */
export default class AccountBase extends BaseController {
	onInit() {
		this.prepare();
		this.router().getRoute("profile")!.attachPatternMatched(() => void this.loadSecurity());
	}
	protected prepare() {
		this.setJson("sessions", { value: [] });
		this.setJson("sec", { passkeys: [], devices: [], providers: [], loading: true, supported: passkeysSupported() });
		this.setJson("password", {});
		this.setJson("mfa", {});
	}
	protected async loadSecurity() {
		const model = this.json("sec");
		try {
			const [sessions, own] = await Promise.all([request<object>("GET", "/api/v1/me/sessions"), request<object>("GET", "/api/v1/me/security")]);
			this.json("sessions").setData(sessions);
			this.patch(model, own);
		} catch (e) { this.showError(e); }
		model.setProperty("/loading", false);
	}
	private sessionModel() { return this.getOwnerComponent()!.getModel("session") as JSONModel; }
	private rowOf<T>(event: Event<object, Control>, model: string) { return event.getSource().getBindingContext(model)!.getObject() as T; }
	/** Aktion ausführen und den Stand neu laden */
	private async change(action: () => Promise<unknown>, done?: string): Promise<boolean> {
		if (!(await this.run(action))) return false;
		if (done) MessageToast.show(this.text(done));
		await this.loadSecurity();
		return true;
	}
	private confirmed(question: string, action: string): Promise<boolean> {
		return new Promise((resolve) => MessageBox.confirm(question, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen: string | null) => resolve(chosen === action) }));
	}

	async onThemeChange() {
		const { theme } = this.session();
		applyTheme(theme);
		await this.run(() => request("PATCH", "/api/v1/me", { theme }));
	}
	async onLanguageChange() {
		if (await this.run(() => request("PATCH", "/api/v1/me", { language: this.session().language satisfies Session["language"] }))) window.location.reload();
	}

	// ── Passwort ──
	onChangePassword() { this.json("password").setData({ currentPassword: "", newPassword: "", repeat: "" }); void this.openDialog("Password"); }
	async onSavePassword() {
		const { currentPassword, newPassword, repeat } = this.json("password").getData() as Record<string, string>;
		if (newPassword !== repeat) { MessageBox.error(this.text("passwordMismatch")); return; }
		const dialog = this.byId("passwordDialog") as Dialog;
		if (await this.run(() => request("POST", "/api/v1/me/password", { currentPassword, newPassword }), dialog)) {
			dialog.close();
			MessageToast.show(this.text("passwordChanged"));
			void this.loadSecurity();
		}
	}

	// ── Authenticator-App und Wiederherstellungscodes ──
	async onMfa() {
		if (this.json("sec").getProperty("/totp")) {
			if (await this.confirmed(this.text("sec.totpOffConfirm"), this.text("mfaDisable")) && await this.change(() => request("POST", "/api/v1/me/mfa/disable", {}))) this.sessionModel().setProperty("/mfaEnabled", false);
			return;
		}
		if (await this.run(async () => this.json("mfa").setData({ ...(await request<object>("POST", "/api/v1/me/mfa/setup", {})), step: "code", code: "" }))) void this.openDialog("Mfa");
	}
	async onMfaNext() {
		const model = this.json("mfa"), dialog = this.byId("mfaDialog") as Dialog;
		const { step, code } = model.getData() as Record<string, string>;
		if (step === "done") { dialog.close(); return; }
		await this.run(async () => {
			this.showCodes((await request<{ recoveryCodes: string[] }>("POST", "/api/v1/me/mfa/activate", { code })).recoveryCodes, "mfaDone");
			this.sessionModel().setProperty("/mfaEnabled", true);
		}, dialog);
	}
	private showCodes(codes: string[], message: string) { this.json("mfa").setData({ step: "done", codes: codes.join("\n"), message: this.text(message) }); void this.openDialog("Mfa"); }
	/** Nach dem Einrichten eines Faktors; die Einrichtungsseite geht danach zur Anwendung weiter */
	onMfaClosed() { void this.loadSecurity(); }
	async onRecoveryCodes() {
		if (!(await this.confirmed(this.text("sec.codesConfirm"), this.text("sec.codesRenew")))) return;
		await this.run(async () => this.showCodes((await request<{ recoveryCodes: string[] }>("POST", "/api/v1/me/mfa/recovery-codes")).recoveryCodes, "sec.codesNew"));
	}
	async onCopyCodes() {
		try { await navigator.clipboard.writeText(this.json("mfa").getProperty("/codes") as string); MessageToast.show(this.text("copied")); } catch { MessageToast.show(this.text("copyFailed")); }
	}

	// ── Passkeys ──
	onAddPasskey() { this.setJson("passkey", { id: "", name: "" }); void this.openDialog("Passkey"); }
	onRenamePasskey(event: Button$PressEvent) { this.setJson("passkey", { ...this.rowOf<Named>(event, "sec") }); void this.openDialog("Passkey"); }
	async onSavePasskey() {
		const { id, name } = this.json("passkey").getData() as Named, dialog = this.byId("passkeyDialog") as Dialog;
		let codes: string[] | undefined;
		const saved = await this.run(async () => {
			if (id) { await request("PATCH", `/api/v1/me/passkeys/${id}`, { name }); return; }
			const created = await createPasskey(await request<PasskeyCreation>("POST", "/api/v1/me/passkeys/options"));
			codes = (await request<{ recoveryCodes?: string[] }>("POST", "/api/v1/me/passkeys", { ...created, name })).recoveryCodes;
		}, dialog);
		if (!saved) return;
		dialog.close();
		if (codes) this.showCodes(codes, "sec.passkeyDone"); else MessageToast.show(this.text("saved"));
		void this.loadSecurity();
	}
	async onRemovePasskey(event: Button$PressEvent) {
		const { id, name } = this.rowOf<Named>(event, "sec");
		if (await this.confirmed(this.text("sec.passkeyRemoveConfirm", [name]), this.text("sec.remove"))) await this.change(() => request("DELETE", `/api/v1/me/passkeys/${id}`));
	}

	// ── Firmenkonto ──
	async onProvider(event: Button$PressEvent) {
		const { id, name, linked } = this.rowOf<Provider>(event, "sec");
		if (!linked) { await this.run(async () => leaveFor((await request<{ location: string }>("POST", `/api/v1/me/sso/${id}/link`)).location)); return; }
		if (await this.confirmed(this.text("sec.unlinkConfirm", [name]), this.text("sec.unlink"))) await this.change(() => request("DELETE", `/api/v1/me/sso/${id}`));
	}

	// ── Sitzungen und verbundene Apps ──
	onEndSession(event: Button$PressEvent) { const { id } = this.rowOf<Named>(event, "sessions"); void this.change(() => request("DELETE", `/api/v1/me/sessions/${id}`)); }
	onEndOthers() { void this.change(() => request("POST", "/api/v1/me/sessions/end-others"), "sec.othersEnded"); }
	async onRemoveDevice(event: Button$PressEvent) {
		const { id, name } = this.rowOf<Named>(event, "sec");
		if (await this.confirmed(this.text("sec.deviceRemoveConfirm", [name || "App"]), this.text("sec.remove"))) await this.change(() => request("DELETE", `/api/v1/me/devices/${id}`));
	}
}
