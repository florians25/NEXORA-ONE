import CheckBox from "sap/m/CheckBox";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Input from "sap/m/Input";
import MessageToast from "sap/m/MessageToast";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import InvisibleText from "sap/ui/core/InvisibleText";
import type Context from "sap/ui/model/Context";
import type BaseController from "../controller/BaseController";
import { R } from "../controller/OrderBase";
import { openRecord } from "../controller/RecordDialog";
import type { Agreement, Inquiry, PurchaseOrder, SupplierMail } from "../model/supplyTypes";
import { ApiError, request } from "./Api";
import { frame } from "./InquiryTables";
import { etag } from "./SupplyDialogs";
import { newId } from "./Timer";
import { sendAnyway } from "./undeliverable";

interface Result { status: string; recipient: string }
/** Worte und Farbe zum Stand einer Nachricht; ein Rückläufer geht dem Versandstatus vor */
export function mailState(owner: BaseController, m: SupplierMail) {
	if (m.bounce) return { text: owner.text(`mbx.bounce.${m.bounce}`), state: m.bounce === "delayed" ? "Warning" : "Error" };
	return { text: owner.text(`fin.mail.${m.status}`), state: ({ sent: "Success", failed: "Error", suppressed: "Warning", recorded: "Warning" } as Record<string, string>)[m.status] ?? "Information" };
}
/** Unterwegs oder angekommen; nur Aufgezeichnetes, Gesperrtes, Fehlgeschlagenes und Zurückgekommenes zählt nicht */
export const isOut = (m: SupplierMail) => ["queued", "sending", "sent"].includes(m.status) && !["failed", "address"].includes(m.bounce);
/** Im Probebetrieb zählt Aufgezeichnetes wie gesendet, damit sich der ganze Ablauf ansehen lässt */
const reached = (kind: SupplierMail["kind"]) => (m: SupplierMail) => m.kind === kind && (isOut(m) || m.status === "recorded");
/** Der Lieferant hat den Beleg, aber noch keine Absage dazu */
export const owesCancellation = (status: string, mails: SupplierMail[]) => status === "cancelled" && mails.some(reached("document")) && !mails.some(reached("cancelled"));
/** Zeilen für die Tabelle der Versandnachweise */
export const mailRows = (owner: BaseController, number: string, mails: SupplierMail[]) => mails.map((m) => ({ ...m, ...mailState(owner, m), document: `${m.kind === "cancelled" ? `${owner.text("pur.mail.cancelKind")} ` : ""}${m.revision > 1 ? `${number}-${m.revision}` : number}` }));
const done = (owner: BaseController, results: Result[]) => MessageToast.show(owner.text(results.some((r) => r.status === "recorded") ? "fin.mailRecorded" : results.some((r) => r.status === "suppressed") ? "pur.mail.suppressed" : "fin.mailQueued"));
const message = { name: "message", label: "pur.mail.message", type: "area", maxLength: 2000 } as const;
const missing = (owner: BaseController, target: string) => new ApiError(422, "VALIDATION", owner.text("pur.checkInput"), [{ code: "REQUIRED", target, message: owner.text("pur.required") }]);

/** Abgeschlossene Rahmenvereinbarung mit PDF an den Lieferanten senden */
export async function mailAgreement(owner: BaseController, a: Agreement): Promise<boolean> {
	const operationId = newId();
	let result: Result | undefined;
	const saved = await openRecord(owner, {
		title: `${owner.text("pur.mail.send")}: ${a.number}`, saveText: owner.text("pur.mail.sendNow"), data: { recipient: a.mails[0]?.recipient ?? a.supplierEmail, message: "", strip: owner.text("pur.mail.agreementHint") },
		fields: [{ name: "strip", label: "pur.note", type: "strip", hint: "info" }, { name: "recipient", label: "pur.mail.recipient", required: true, maxLength: 254 }, message],
		save: async (v) => {
			if (!(v.recipient as string).trim()) throw missing(owner, "recipient");
			result = await sendAnyway(owner, (confirm) => request<Result>("POST", `${R}/purchase/agreements/${a.id}/mail`, { operationId, recipient: v.recipient, message: v.message, ...confirm }, etag(a.version)));
		}
	});
	if (saved && result) done(owner, [result]);
	return saved;
}

/** Bestellung mit PDF an den Lieferanten senden, nach dem Stornieren die Absage */
export async function mailOrder(owner: BaseController, o: PurchaseOrder): Promise<boolean> {
	const operationId = newId(), cancelled = o.status === "cancelled";
	let result: Result | undefined;
	const saved = await openRecord(owner, {
		title: `${owner.text(cancelled ? "pur.mail.cancelSend" : "pur.mail.send")}: ${o.number}`, saveText: owner.text("pur.mail.sendNow"), data: { recipient: o.mails[0]?.recipient ?? o.supplierEmail, message: "", noticeLink: !cancelled, strip: owner.text(cancelled ? "pur.mail.cancelHint" : "pur.mail.hint") },
		fields: [{ name: "strip", label: "pur.note", type: "strip", ...(cancelled ? {} : { hint: "info" }) }, { name: "recipient", label: "pur.mail.recipient", required: true, maxLength: 254 }, message, ...(cancelled ? [] : [{ name: "noticeLink", label: "pur.notice.mail", type: "check" as const }])],
		save: async (v) => {
			if (!(v.recipient as string).trim()) throw missing(owner, "recipient");
			result = await sendAnyway(owner, (confirm) => request<Result>("POST", `${R}/purchase/orders/${o.id}/mail`, { operationId, recipient: v.recipient, message: v.message, noticeLink: v.noticeLink, ...confirm }, etag(o.version)));
		}
	});
	if (saved && result) done(owner, [result]);
	return saved;
}

/** Je Lieferant ein Häkchen und die Adresse */
function recipientTable(owner: BaseController): Control {
	const title = new Title({ text: owner.text("pur.inq.suppliers"), level: "H3", titleStyle: "H5" }), label = new InvisibleText({ text: owner.text("pur.mail.recipient") });
	return frame(title, [label], new Table({
		ariaLabelledBy: [title],
		columns: [new Column({ header: new Text({ text: owner.text("pur.supplier") }) }), new Column({ width: "22rem", minScreenWidth: "Tablet", demandPopin: true, header: new Text({ text: owner.text("pur.mail.recipient") }) })],
		items: { path: "r>/items", templateShareable: false, factory: (_id: string, context: Context) => new ColumnListItem({ vAlign: "Middle", cells: [
			new CheckBox({ text: "{r>name}", selected: "{r>chosen}", wrapping: true }),
			new Input({ value: "{r>recipient}", maxLength: 254, enabled: "{r>chosen}", ariaLabelledBy: [label], customData: [new CustomData({ key: "field", value: `items/${context.getPath().split("/").pop()}/recipient` })] })
		] }) }
	}));
}
/** Anfrage an mehrere Lieferanten senden, jeder in einer eigenen Nachricht. Vorgewählt ist, wer noch keine bekommen hat. */
export async function mailInquiry(owner: BaseController, q: Inquiry): Promise<boolean> {
	const operationId = newId(), cancelled = q.status === "cancelled";
	let results: Result[] = [];
	const saved = await openRecord(owner, {
		title: `${owner.text(cancelled ? "pur.mail.cancelSend" : "pur.mail.send")}: ${q.number}`, saveText: owner.text("pur.mail.sendNow"), wide: true, fields: [{ name: "strip", label: "pur.note", type: "strip", hint: "info" }, message], extra: [recipientTable(owner)],
		data: { message: "", strip: owner.text(cancelled ? "pur.mail.cancelInquiryHint" : "pur.mail.inquiryHint"), items: q.suppliers.filter((s) => !cancelled || owesCancellation(q.status, s.mails)).map((s) => ({ id: s.id, name: s.name, chosen: cancelled || (s.status === "invited" && !s.mails.some(isOut)), recipient: s.mails[0]?.recipient ?? s.email })) },
		save: async (v) => {
			const chosen = (v.items as { id: string; chosen: boolean; recipient: string }[]).map((x, index) => ({ ...x, index })).filter((x) => x.chosen);
			if (!chosen.length) throw new ApiError(422, "VALIDATION", owner.text("pur.mail.nobody"));
			const empty = chosen.find((x) => !x.recipient.trim());
			if (empty) throw missing(owner, `items/${empty.index}/recipient`);
			try {
				results = (await sendAnyway(owner, (confirm) => request<{ value: Result[] }>("POST", `${R}/purchase/inquiries/${q.id}/mail`, { operationId, message: v.message, recipients: chosen.map((x) => ({ invitationId: x.id, recipient: x.recipient })), ...confirm }, etag(q.version)))).value;
			} catch (e) {
				if (e instanceof ApiError) for (const d of e.details) { const m = /^recipients\/(\d+)\//.exec(d.target); if (m) d.target = `items/${chosen[Number(m[1])].index}/recipient`; }
				throw e;
			}
		}
	});
	if (saved) done(owner, results);
	return saved;
}
