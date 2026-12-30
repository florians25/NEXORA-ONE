import MessageToast from "sap/m/MessageToast";
import type JSONModel from "sap/ui/model/json/JSONModel";
import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class Failed extends BaseController {
	onReload() { window.location.reload(); }
	async onCopy() {
		const model = this.getOwnerComponent()!.getModel("failure") as JSONModel;
		try { await navigator.clipboard.writeText(model.getProperty("/detail") as string); MessageToast.show(this.text("copied")); } catch { MessageToast.show(this.text("copyFailed")); }
	}
	onHome() { window.location.assign("/"); }
}
