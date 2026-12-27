import MessageToast from "sap/m/MessageToast";
import type BaseController from "../controller/BaseController";
import { R } from "../controller/OrderBase";
import { openRecord } from "../controller/RecordDialog";
import type { Report } from "../model/orderTypes";
import type { SupplierMail } from "../model/supplyTypes";
import { ApiError, request } from "./Api";
import { newId } from "./Timer";
import { sendAnyway } from "./undeliverable";

export interface ReportMails { recipient: string; value: (SupplierMail & { reportId: string })[] }
/** Leistungsnachweis als PDF an den Kunden senden */
export async function mailReport(owner: BaseController, report: Report, recipient: string): Promise<boolean> {
	const operationId = newId();
	let status = "";
	const saved = await openRecord(owner, {
		title: `${owner.text("report.mail")}: ${report.Number}`, saveText: owner.text("pur.mail.sendNow"), data: { recipient, message: "" },
		fields: [{ name: "recipient", label: "pur.mail.recipient", required: true, maxLength: 254 }, { name: "message", label: "pur.mail.message", type: "area", maxLength: 2000 }],
		save: async (v) => {
			if (!(v.recipient as string).trim()) throw new ApiError(422, "VALIDATION", owner.text("pur.checkInput"), [{ code: "REQUIRED", target: "recipient", message: owner.text("pur.required") }]);
			({ status } = await sendAnyway(owner, (confirm) => request<{ status: string }>("POST", `${R}/service-reports/${report.ID}/mail`, { operationId, recipient: v.recipient, message: v.message, ...confirm })));
		}
	});
	if (saved) MessageToast.show(owner.text(status === "recorded" ? "fin.mailRecorded" : status === "suppressed" ? "pur.mail.suppressed" : "fin.mailQueued"));
	return saved;
}
