import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type Dialog from "sap/m/Dialog";
import type InputBase from "sap/m/InputBase";
import MessageBox from "sap/m/MessageBox";
import BusyIndicator from "sap/ui/core/BusyIndicator";
import type Control from "sap/ui/core/Control";
import { ValueState } from "sap/ui/core/library";
import Controller from "sap/ui/core/mvc/Controller";
import UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import type { Session } from "../model/types";
import { ApiError, REPEAT } from "../service/Api";
import { outageOf, untilBack } from "../service/maintenance";

/**
 * Grundlage aller Controller beider Oberflächen: Texte, Modelle, Fehleranzeige, Dialoge.
 * @namespace nexora.ui.controller
 */
export default class BaseController extends Controller {
	/** Paket der Fragmente, die openDialog lädt */
	protected fragments = "nexora.ui.fragment";

	router() { return UIComponent.getRouterFor(this); }
	text(key: string, args?: string[]): string {
		return ((this.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args)!;
	}
	session(): Session { return (this.getOwnerComponent()!.getModel("session") as JSONModel).getData() as Session; }
	json(name: string): JSONModel { return this.getView()!.getModel(name) as JSONModel; }
	setJson(name: string, data: object): JSONModel {
		const model = new JSONModel(data);
		this.getView()!.setModel(model, name);
		return model;
	}

	/** Setzt einzelne Werte; Listen werden ersetzt (setData mit Zusammenführen mischt sie elementweise). */
	patch(model: JSONModel, values: object) { model.setData({ ...(model.getData() as object), ...values }); }

	/** Meldung zu einem Fehler für Seiten ohne Meldungsfenster (Anmeldung, Einladung) */
	message(error: unknown): string {
		if (!(error instanceof ApiError)) return this.text("networkError");
		if (error.code === REPEAT) return this.text("mnt.again");
		return error.code === "PASSKEY_ABORTED" ? this.text("sec.passkeyAborted") : error.details[0]?.message ?? error.message;
	}

	/** Meldet Fehler verständlich; bei abgelaufener Sitzung geht es zur Anmeldung. */
	showError(error: unknown) {
		const e = error as { status?: number; message?: string; canceled?: boolean; name?: string };
		if (e.canceled) return;
		if (e.status === 401 && !(error instanceof ApiError && error.code !== "AUTH_REQUIRED")) {
			MessageBox.information(this.text("sessionExpired"), { onClose: () => window.location.reload() });
			return;
		}
		if (error instanceof ApiError && error.code === "PASSKEY_ABORTED") { MessageBox.information(this.message(error)); return; }
		if (error instanceof ApiError && error.code === REPEAT) { MessageBox.information(this.text("mnt.again")); return; }
		// Datenbindungen fragen am gemeinsamen Dienst vorbei
		const outage = error instanceof ApiError ? undefined : outageOf(e.status ?? 0);
		if (outage) { void untilBack(outage).then(() => { MessageBox.information(this.text("mnt.again")); }); return; }
		const details = error instanceof ApiError ? error.details.map((d) => d.message) : [];
		const message = error instanceof ApiError || e.status ? e.message! : this.text("networkError");
		MessageBox.error([message, ...new Set(details)].join("\n"));
	}

	/** Führt eine Aktion mit Wartezustand aus und zeigt Fehler an. Liefert false bei Misserfolg. */
	async run(action: () => Promise<unknown>, dialog?: Control): Promise<boolean> {
		const delay = dialog?.getBusyIndicatorDelay();
		const release = () => { if (dialog) { dialog.setBusy(false); dialog.setBusyIndicatorDelay(delay!); } else BusyIndicator.hide(); };
		if (dialog) {
			this.clearFieldErrors(dialog);
			// Ohne Verzögerung: Sonst sperrt OpenUI5 erst nach einer Sekunde, und ein schneller Klick träfe noch den alten Stand
			dialog.setBusyIndicatorDelay(0);
			dialog.setBusy(true);
		} else BusyIndicator.show(300);
		try {
			await action();
			release();
			return true;
		} catch (error) {
			release(); // Vor der Meldung: Ein gesperrtes Feld nähme den Fokus nicht an, sein Hinweis bliebe zu
			if (!(dialog && error instanceof ApiError && this.showFieldErrors(dialog, error))) this.showError(error);
			return false;
		}
	}

	private fields(container: Control): InputBase[] {
		return container.findAggregatedObjects(true, (c) => ["sap.m.InputBase", "sap.m.Select", "sap.m.MultiComboBox"].some((type) => c.isA(type))) as InputBase[];
	}
	private clearFieldErrors(container: Control) { this.fields(container).forEach((f) => f.setValueState(ValueState.None)); }

	/** Ordnet Feldfehler über customData "field" zu; true, wenn jeder Fehler ein Feld fand. */
	private showFieldErrors(container: Control, error: ApiError): boolean {
		const unmatched = error.details.filter((d) => {
			const field = this.fields(container).find((f) => f.data("field") === d.target && f.getVisible());
			field?.setValueState(ValueState.Error).setValueStateText(d.message);
			return !field;
		});
		this.fields(container).find((f) => f.getValueState() === ValueState.Error)?.focus();
		return error.details.length > 0 && unmatched.length === 0;
	}

	private dialogs: Record<string, Promise<Dialog>> = {};
	async openDialog(name: string): Promise<Dialog> {
		const dialog = await (this.dialogs[name] ??= this.loadFragment({ name: `${this.fragments}.${name}` }) as Promise<Dialog>);
		this.clearFieldErrors(dialog);
		dialog.open();
		return dialog;
	}
	onCloseDialog(event: { getSource(): Control }) {
		let control = event.getSource() as unknown as Control | null;
		while (control && !(control.isA(["sap.m.Dialog", "nexora.web.control.FormPage"]) as boolean)) control = (control as Control).getParent() as Control | null;
		(control as Dialog | null)?.close();
	}

	onNavHome() { this.router().navTo("home"); }
}
