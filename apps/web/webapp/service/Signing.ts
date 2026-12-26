import Button from "sap/m/Button";
import CheckBox, { type CheckBox$SelectEvent } from "sap/m/CheckBox";
import Dialog from "sap/m/Dialog";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import VBox from "sap/m/VBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import SignaturePad from "../control/SignaturePad";
import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { ApiError, request } from "./Api";
import { sendAnyway } from "./undeliverable";

/** Stand der Unterschrift, wie ihn Voranschlag und Angebot mitliefern */
export interface Signature {
	request: { status: "open" | "signed" | "declined" | "withdrawn" | "expired"; name: string; createdAt: string; openedAt: string | null; expiresAt: string } | null;
	signed: { name: string; channel: string; at: string } | null;
}
export interface Signable {
	/** Pfad des Dokuments, z. B. /api/v1/repair-estimates/<id> */
	path: string; sha256: string; pdf: string; /** Hinweis über der Unterschrift; gross ist der Endbetrag mit den gewählten Optionen */
	heading: (gross?: string) => string; name: string; email: string;
	options?: { id: string; text: string; selected: boolean }[];
}
interface Link { url: string; expiresAt: string; mailed: boolean }

/** Ein Satz zum Stand; leer, wenn kein Link aussteht. Die Unterschrift selbst steht schon bei der Entscheidung. */
export function signatureText(owner: BaseController, s: Signature | undefined): string {
	const r = s?.request;
	if (!r || s.signed || (r.status !== "open" && r.status !== "expired")) return "";
	const when = (value: string) => owner.formatter.dateTime(value);
	return r.status === "expired" ? owner.text("sig.expired", [r.name]) : r.openedAt ? owner.text("sig.opened", [r.name, when(r.openedAt)]) : owner.text("sig.sent", [r.name, when(r.createdAt)]);
}

/** Unterschrift am eigenen Bildschirm: Der Kunde sieht das PDF, zeichnet und nimmt damit an. */
export function signHere(owner: BaseController, doc: Signable): Promise<boolean> {
	const pad = new SignaturePad(), options = doc.options ?? [];
	pad.setProperty("label", owner.text("pur.signaturePad"));
	const ids = (chosen: boolean[]) => options.filter((_, i) => chosen[i]).map((x) => x.id);
	// Unterschrieben wird nur, was als Endbetrag dasteht: Sichern wartet auf die letzte Berechnung
	let turn = 0, counting: Promise<void> = Promise.resolve();
	const recount = (event: CheckBox$SelectEvent) => {
		const model = event.getSource().getModel("r") as JSONModel, mine = ++turn;
		counting = request<{ gross: string }>("POST", `${doc.path}/sign-total`, { selectedItemIds: ids(model.getProperty("/chosen") as boolean[]) }).then(({ gross }) => { if (mine === turn) model.setProperty("/info", doc.heading(gross)); });
		counting.catch(() => undefined);
	};
	return openRecord(owner, {
		title: owner.text("sig.here"), saveText: owner.text("sig.accept"), data: { info: doc.heading(), name: doc.name, chosen: options.map((x) => x.selected) },
		fields: [{ name: "info", label: "sig.document", type: "strip" }, { name: "name", label: "sig.name", required: true, maxLength: 200 }],
		extra: [new VBox({ renderType: "Bare", items: [
			new Button({ text: owner.text("sig.view"), icon: "sap-icon://pdf-attachment", press: () => { window.open(doc.pdf, "_blank", "noopener"); } }),
			...(options.length ? [new Label({ text: owner.text("sig.options") }), ...options.map((x, i) => new CheckBox({ text: x.text, wrapping: true, selected: `{r>/chosen/${i}}`, select: recount }))] : []),
			new Label({ text: owner.text("sig.signature"), required: true }), pad, new Button({ text: owner.text("pur.signatureClear"), type: "Transparent", press: () => pad.clear() })
		] }).addStyleClass("nxStack sapUiSmallMarginBeginEnd")],
		save: async (v) => {
			await counting;
			const signature = pad.image(), name = (v.name as string).trim();
			if (!name) throw new ApiError(422, "VALIDATION", owner.text("pur.checkInput"), [{ code: "REQUIRED", target: "name", message: owner.text("pur.required") }]);
			if (!signature) throw new ApiError(422, "VALIDATION", owner.text("sig.missing"));
			return request("POST", `${doc.path}/sign`, { name, signature, sha256: doc.sha256, ...(options.length ? { selectedItemIds: ids(v.chosen as boolean[]) } : {}) });
		}
	});
}

/** Persönlichen Link erstellen und zeigen. Er erscheint nur dieses eine Mal; gespeichert wird allein seine Prüfsumme. */
export async function signByLink(owner: BaseController, doc: Signable): Promise<boolean> {
	let link: Link | undefined, asked = false;
	const saved = await openRecord(owner, {
		title: owner.text("sig.link"), saveText: owner.text("sig.linkCreate"), data: { info: owner.text("sig.linkHint"), name: doc.name, email: doc.email, mail: !!doc.email },
		fields: [{ name: "info", label: "sig.document", type: "strip" }, { name: "name", label: "sig.recipient", maxLength: 200 }, { name: "mail", label: "sig.byMail", type: "check" }, { name: "email", label: "email", maxLength: 254, visible: "!!${r>/mail}" }],
		save: async (v) => {
			asked = v.mail as boolean;
			link = await sendAnyway(owner, (confirm) => request<Link>("POST", `${doc.path}/signature-request`, { name: v.name, ...(asked ? { email: v.email, mail: true } : {}), ...confirm }));
		}
	});
	if (saved) await showLink(owner, link!, asked);
	return saved;
}

const showLink = (owner: BaseController, link: Link, asked: boolean) => showUrl(owner, {
	title: owner.text("sig.link"), label: owner.text("sig.linkFor", [owner.formatter.dateTime(link.expiresAt)]), url: link.url, hint: owner.text(asked ? (link.mailed ? "sig.mailed" : "sig.notMailed") : "sig.copyHint"), warning: asked && !link.mailed
});
/** Zeigt eine Adresse zum Kopieren */
export const showUrl = (owner: BaseController, link: { title: string; label: string; url: string; hint: string; warning?: boolean }) => new Promise<void>((resolve) => {
	const field = new Input({ value: link.url, editable: false, width: "100%" });
	const dialog = new Dialog({
		title: link.title, contentWidth: "36rem",
		content: [new VBox({ renderType: "Bare", items: [new MessageStrip({ text: link.hint, type: link.warning ? "Warning" : "Information", showIcon: true }), new Label({ text: link.label, labelFor: field, wrapping: true }), field] }).addStyleClass("nxStack sapUiSmallMargin")],
		beginButton: new Button({ text: owner.text("sig.copy"), type: "Emphasized", press: () => { navigator.clipboard.writeText(link.url).then(() => MessageToast.show(owner.text("copied")), () => { field.focus(); MessageToast.show(owner.text("sig.copyFailed")); }); } }),
		endButton: new Button({ text: owner.text("close"), press: () => dialog.close() }), afterClose: () => { dialog.destroy(); resolve(); }
	});
	owner.getView()!.addDependent(dialog);
	dialog.open();
});

export const withdrawLink = (path: string) => request("POST", `${path}/signature-request/withdraw`);
