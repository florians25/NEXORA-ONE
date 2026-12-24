import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import Label from "sap/m/Label";
import Text from "sap/m/Text";
import TextArea from "sap/m/TextArea";
import VBox from "sap/m/VBox";
import { request } from "../service/Api";
import type BaseController from "./BaseController";
import { match, type Versioned } from "./FinanceBase";

export interface Paper extends Versioned { title: string; hint: string; body: string; gaps: number; documentId: string | null }

/** Bearbeitet den Text einer Vorlage oder eines Abschnitts; `[AUSFÜLLEN: …]` kennzeichnet offene Angaben. */
export function openPaper(owner: BaseController, paper: Paper): Promise<boolean> {
	return new Promise((resolve) => {
		let saved = false;
		const area = new TextArea({ rows: 22, width: "100%", maxLength: 100000, showExceededText: false });
		area.setValue(paper.body); // nicht als Bindung lesen
		const dialog: Dialog = new Dialog({
			title: paper.title, contentWidth: "56rem", contentHeight: "80%",
			content: [new VBox({ renderType: "Bare", items: [new Text({ text: owner.text("doc.paperHint") }), new Label({ text: owner.text("doc.text"), labelFor: area }), area] }).addStyleClass("nxStack sapUiSmallMargin")],
			buttons: [
				new Button({ text: owner.text("save"), type: "Emphasized", press: () => void owner.run(() => request("PATCH", `/api/v1/documents/papers/${paper.id}`, { body: area.getValue() }, match(paper)), dialog).then((ok) => { if (ok) { saved = true; dialog.close(); } }) }),
				new Button({ text: owner.text("cancel"), press: () => dialog.close() })
			],
			afterClose: () => { dialog.destroy(); resolve(saved); }
		});
		owner.getView()!.addDependent(dialog);
		dialog.open();
	});
}
