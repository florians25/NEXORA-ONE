import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import BusyIndicator from "sap/ui/core/BusyIndicator";
import Fragment from "sap/ui/core/Fragment";
import type UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ApiError, onStepUp, request } from "./Api";
import { leaveFor } from "./entry";
import { passkeysSupported, usePasskey, type PasskeyRequest } from "./passkey";

interface Means { fresh: boolean; minutes: number; password: boolean; code: boolean; passkey: boolean; sso: { id: string; name: string }[] }

let owner: UIComponent;
let running: Promise<boolean> | undefined;
const text = (key: string, args?: unknown[]) => ((owner.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args as string[])!;

/** Fragt erneut nach der Person. Mehrere gleichzeitige Anfragen teilen sich einen Dialog. */
const confirmPerson = (): Promise<boolean> => (running ??= ask().finally(() => { running = undefined; }));

/** Für Downloads, die der Browser selbst lädt: vorher bestätigen, weil sich die Anfrage nicht wiederholen lässt. */
export async function ensureConfirmed(): Promise<boolean> {
	return (await request<Means>("GET", "/api/v1/me/confirm")).fresh || confirmPerson();
}

async function ask(): Promise<boolean> {
	BusyIndicator.hide(); // liegt sonst über dem Dialog
	const means = await request<Means>("GET", "/api/v1/me/confirm");
	const passkey = means.passkey && passkeysSupported();
	const model = new JSONModel({ ...means, passkey, hint: text("sec.confirmHint", [means.minutes]), pass: "", value: "", message: "", busy: false });
	return new Promise((resolve) => {
		let confirmed = false;
		const run = async (body: () => Promise<object>) => {
			model.setProperty("/busy", true);
			model.setProperty("/message", "");
			try {
				await request("POST", "/api/v1/me/confirm", await body());
				confirmed = true;
				dialog.close();
			} catch (e) {
				model.setProperty("/message", e instanceof ApiError ? (e.code === "PASSKEY_ABORTED" ? text("sec.passkeyAborted") : e.message) : text("networkError"));
				model.setProperty("/value", "");
			}
			model.setProperty("/busy", false);
		};
		let dialog: Dialog;
		const controller = {
			onConfirm: () => void run(async () => {
				const { pass, value } = model.getData() as { pass: string; value: string };
				return { ...(pass ? { password: pass } : {}), ...(value.trim() ? { code: value.trim() } : {}) };
			}),
			onPasskey: () => void run(async () => ({ passkey: await usePasskey(await request<PasskeyRequest>("POST", "/api/v1/me/confirm/passkey")) })),
			onCompany: async (event: Button$PressEvent) => {
				try { leaveFor((await request<{ location: string }>("POST", "/api/v1/me/confirm/sso", { id: event.getSource().getBindingContext("confirm")!.getProperty("id") as string })).location); } catch (e) { model.setProperty("/message", e instanceof ApiError ? e.message : text("networkError")); }
			},
			onCancel: () => dialog.close()
		};
		void Fragment.load({ id: "nxConfirm", name: "nexora.ui.fragment.Confirm", controller: controller as never }).then((control) => {
			dialog = control as Dialog;
			dialog.setModel(owner.getModel("i18n"), "i18n");
			dialog.setModel(model, "confirm");
			dialog.attachAfterClose(() => { dialog.destroy(); resolve(confirmed); });
			dialog.open();
		});
	});
}

/** Einmal je Anwendung nach der Anmeldung aufrufen; zeigt auch das Ergebnis einer Rückkehr vom Firmenkonto. */
export function installStepUp(component: UIComponent, returned?: string) {
	owner = component;
	onStepUp(confirmPerson);
	if (returned === "confirmed") MessageToast.show(text("sec.confirmed"));
	else if (returned) MessageBox.error(text(ssoError(returned, component)));
}

/** Textschlüssel zu einem Fehler der Firmenanmeldung */
export function ssoError(code: string, component: UIComponent): string {
	const bundle = (component.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
	return bundle.hasText(`sec.sso.${code}`) ? `sec.sso.${code}` : "sec.sso.SSO_REJECTED";
}
