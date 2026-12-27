import type Input from "sap/m/Input";
import type UIComponent from "sap/ui/core/UIComponent";
import type JSONModel from "sap/ui/model/json/JSONModel";
import { ApiError, request } from "../service/Api";
import { takeSso } from "../service/entry";
import { passkeysSupported, usePasskey, type PasskeyRequest } from "../service/passkey";
import { ssoError } from "../service/stepUp";
import BaseController from "./BaseController";

interface Factor { code: boolean; passkey: boolean; request?: PasskeyRequest }
interface Form { email: string; password: string; code: string }

/**
 * Anmeldung mit Passwort und zweitem Faktor, mit Passkey oder über das Firmenkonto.
 * @namespace nexora.ui.controller
 */
export default class LoginBase extends BaseController {
	/** offene Aufforderung an den Passkey; jede gilt einmal */
	private pending: PasskeyRequest | undefined;

	onInit() {
		this.setJson("form", { email: "", password: "", code: "", info: "", needsCode: false, factorPasskey: false, company: false, busy: false, passkeys: passkeysSupported(), sso: false });
		void this.prepare();
	}
	private state() { return this.getOwnerComponent()!.getModel("login") as JSONModel; }
	private async prepare() {
		const returned = takeSso();
		try {
			if (returned === "MFA_REQUIRED") {
				this.json("form").setProperty("/company", true);
				this.askFactor(await request<Factor>("POST", "/api/v1/auth/sso/pending"));
			} else if (returned) this.state().setProperty("/message", this.text(ssoError(returned, this.getOwnerComponent() as UIComponent)));
			this.json("form").setProperty("/sso", (await request<{ sso: boolean }>("GET", "/api/v1/auth/methods")).sso);
		} catch (e) { if (returned) this.state().setProperty("/message", this.message(e)); }
	}
	private askFactor(factor: Factor) {
		const form = this.json("form");
		this.pending = factor.request;
		form.setProperty("/factorPasskey", factor.passkey);
		form.setProperty("/needsCode", true);
		setTimeout(() => (this.byId("code") as Input).focus());
	}
	/** Führt einen Schritt aus; gelingt er, lädt die Seite mit der neuen Sitzung. */
	private async attempt(step: () => Promise<unknown>) {
		const form = this.json("form");
		form.setProperty("/busy", true);
		this.state().setProperty("/message", "");
		try {
			await step();
			window.location.reload();
		} catch (e) {
			form.setProperty("/busy", false);
			if (e instanceof ApiError && e.code === "MFA_REQUIRED") this.askFactor(e.data.factor as Factor);
			else this.state().setProperty("/message", this.message(e));
		}
	}

	async onLogin() {
		const { email, password, code } = this.json("form").getData() as Form;
		if (this.json("form").getProperty("/company")) { await this.attempt(() => request("POST", "/api/v1/auth/sso/complete", { code })); return; }
		if (!email || !password) {
			this.state().setProperty("/message", this.text("loginIncomplete"));
			return;
		}
		await this.attempt(() => request("POST", "/api/v1/auth/login", { email, password, ...(code ? { code } : {}) }));
	}

	async onPasskey() {
		const { email, password, needsCode, company } = this.json("form").getData() as Form & { needsCode: boolean; company: boolean };
		await this.attempt(async () => {
			if (!needsCode) return request("POST", "/api/v1/auth/passkey", await usePasskey(await request<PasskeyRequest>("POST", "/api/v1/auth/passkey/options")));
			const open = this.pending ?? await this.renew(company, email, password);
			this.pending = undefined;
			const passkey = await usePasskey(open);
			return company ? request("POST", "/api/v1/auth/sso/complete", { passkey }) : request("POST", "/api/v1/auth/login", { email, password, passkey });
		});
	}
	private async renew(company: boolean, email: string, password: string): Promise<PasskeyRequest> {
		if (company) return (await request<Factor>("POST", "/api/v1/auth/sso/pending")).request!;
		try { await request("POST", "/api/v1/auth/login", { email, password }); } catch (e) {
			const factor = e instanceof ApiError && e.code === "MFA_REQUIRED" ? e.data.factor as Factor : undefined;
			if (factor?.request) return factor.request;
			throw e;
		}
		throw new ApiError(400, "PASSKEY_ABORTED", "PASSKEY_ABORTED");
	}

	/** Einmal-Link für ein neues Passwort an die eingetragene Adresse */
	async onForgot() {
		const form = this.json("form"), { email } = form.getData() as Form;
		form.setProperty("/info", "");
		this.state().setProperty("/message", email ? "" : this.text("sec.companyNeedsEmail"));
		if (!email) { (this.byId("email") as Input).focus(); return; }
		try {
			await request("POST", "/api/v1/auth/forgot", { email });
			form.setProperty("/info", this.text("forgotSent"));
		} catch (e) { this.state().setProperty("/message", this.message(e)); }
	}

	async onCompany() {
		const { email } = this.json("form").getData() as Form;
		if (!email) {
			this.state().setProperty("/message", this.text("sec.companyNeedsEmail"));
			(this.byId("email") as Input).focus();
			return;
		}
		this.state().setProperty("/message", "");
		try { window.location.assign((await request<{ location: string }>("POST", "/api/v1/auth/sso/lookup", { email })).location); } catch (e) { this.state().setProperty("/message", this.message(e)); }
	}
}
