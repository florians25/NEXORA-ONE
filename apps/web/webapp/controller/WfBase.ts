import MessageToast from "sap/m/MessageToast";
import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import ObjectStatus from "sap/m/ObjectStatus";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import MessageBox from "sap/m/MessageBox";
import workflowFormatter from "../model/workflowFormatter";
import { request } from "../service/Api";
import type { Catalog } from "../service/workflowTools";
import BaseController from "./BaseController";

export const R = "/api/v1";
/**
 * Gemeinsames der Seiten für Abläufe und Anpassung.
 * @namespace nexora.web.controller
 */
export default class WfBase extends BaseController {
	wf = workflowFormatter;

	may(permission: string) { return this.session().permissions.includes(permission); }
	toast(key = "saved", args?: string[]) { MessageToast.show(this.text(key, args)); }
	catalog() { return request<Catalog>("GET", `${R}/workflows/catalog`); }
	status(prefix: string, key: string) { return new ObjectStatus({ text: this.text(`${prefix}${key}`), state: this.wf.state(key) }); }
	button(id: string, text: string, press: () => void, more: Record<string, unknown> = {}) { return new Button(this.createId(id), { text: this.text(text), type: "Transparent", press, ...more }); }
	iconButton(icon: string, tooltip: string, press: () => void) { return new Button({ icon: `sap-icon://${icon}`, type: "Transparent", tooltip: this.text(tooltip), press }); }
	confirm(text: string): Promise<boolean> { return new Promise((done) => { MessageBox.confirm(text, { onClose: (a: string | null) => done(a === (MessageBox.Action.OK as string)) }); }); }
	/** Anzeigedialog; der Inhalt wird mit dem Dialog zerstört */
	show(title: string, content: Control[], buttons: Button[] = [], width = "48rem") {
		const dialog: Dialog = new Dialog({ contentWidth: width, content: [new VBox({ renderType: "Bare", items: content }).addStyleClass("nxStack sapUiSmallMargin")], buttons: [...buttons, new Button({ text: this.text("close"), press: () => dialog.close() })], afterClose: () => dialog.destroy() });
		dialog.setTitle(title);
		this.getView()!.addDependent(dialog);
		dialog.open();
		return dialog;
	}
	open(object: string, id: string) { this.router().navTo(workflowFormatter.route(object), { id }); }
}
