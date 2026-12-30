import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";
import fileFormatter from "nexora/ui/model/fileFormatter";
import { berlinSpan, relative } from "nexora/ui/model/format";
import { describeAlert } from "./contractFormatter";
import financeFormatter from "./financeFormatter";
import formatter from "./formatter";
import { itsmNotice } from "./itsmFormatter";
import { workflowNotice } from "./workflowFormatter";

export interface Notice { id: string; event: string; ticketId: string | null; data: Record<string, string>; readAt: string | null; createdAt: string }

const duration = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
export const monthText = (month: string) => new Intl.DateTimeFormat(document.documentElement.lang || "de", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
/** Übersetzt technische Werte; Unbekanntes bleibt sichtbar. */
const lookup = (c: Controller, prefix: string, key: string | null | undefined) => (key ? (bundle(c).hasText(prefix + key) ? bundle(c).getText(prefix + key)! : key) : "");

const NOTICE_ICONS: Record<string, string> = {
	ticket_created: "add-document", supplier_notice: "shipping-status", supplier_reply: "email", parts_ready: "product", expense_refund: "money-bills", worktime_overtime: "time-overtime", time_sheet_due: "time-entry-request", device_sync: "synchronize", ticket_reply: "discussion-2", ticket_status: "status-in-process", ticket_assigned: "employee", sla_escalation: "alert", ola_overdue: "alert", einvoice_received: "receipt", ticket_note: "notes", ticket_file: "attachment", mail_review: "email", mail_bounce: "email", mail_reauth: "locked", contract_alert: "document-text", sales_decision: "sales-quote", sales_followup: "appointment",
	workflow_notice: "process", workflow_approval: "accept", workflow_failed: "error",
	itsm_change: "accept", itsm_major: "alert", itsm_alert: "marketing-campaign", itsm_monitor: "status-in-process", itsm_expiry: "date-time", follow_up_due: "outgoing-call", ticket_escalated: "alert", ticket_held: "date-time", itsm_status: "status-in-process", doc_alarm: "alert", doc_privacy: "shield", system_alert: "stethoscope",
	project_acceptance: "accept", security: "locked", repair_decision: "wrench", maintenance_overdue: "alert", estimate_overrun: "alert", parts_to_order: "cart", report_ready: "pdf-attachment", visit: "appointment-2", inventory_due: "date-time", decision_needed: "accept", order_ready: "cart-approval", knowledge_due: "education"
};

function noticeText(this: Controller, event: string | null, data: Notice["data"] | null): string {
	if (!event || !data) return "";
	if (event.startsWith("workflow_")) return workflowNotice(this, event, data);
	if (event.startsWith("doc_")) return lookup(this, "doc.notice.", data.reason);
	if (event === "system_alert") return bundle(this).getText(data.resolved ? "ops.notice.resolved" : "ops.notice.open", [lookup(this, "ops.kind.", data.reason) + (data.subject ? `: ${lookup(this, "comm.job.", data.subject)}` : "")])!;
	if (event === "security") return bundle(this).getText(`comm.notice.security.${data.kind}`, [data.detail])!;
	if (event.startsWith("itsm_")) return itsmNotice(this, event, data);
	if (event === "ola_overdue") return bundle(this).getText(`comm.notice.ola_${data.target}`, [data.queue])!;
	if (event === "sla_escalation") return bundle(this).getText(data.overdue ? "comm.notice.overdue" : "comm.notice.due", [lookup(this, "slaTarget.", data.target), formatter.dateTime(data.due)])!;
	if (event === "contract_alert") return `${lookup(this, "con.alert.", data.alert)}: ${describeAlert(this, data.alert, data)}`;
	if (event === "ticket_created") return bundle(this).getText(data.partner ? "comm.notice.ticket_created" : "comm.notice.ticket_created_own", [data.actor, data.partner])!;
	if (event === "sales_decision") return bundle(this).getText(`comm.notice.${data.subject === "cost_estimate" ? "estimate" : "sales"}_${data.accepted ? "accepted" : "rejected"}`, [data.partner])!;
	if (event === "repair_decision") return bundle(this).getText(data.accepted ? "comm.notice.repair_accepted" : "comm.notice.repair_rejected", [data.partner, bundle(this).getText(`rep.decided.${data.subject}`)!])!;
	if (event === "visit") return bundle(this).getText(`comm.notice.visit.${data.kind}`, [data.partner, berlinSpan(data.startsAt, data.endsAt)])!;
	if (event === "inventory_due") return ["replace", "lease", "warranty"].filter((k) => data[k]).map((k) => bundle(this).getText(`ntf.due.${k}`, [data[k]])!).join(", ");
	if (event === "decision_needed") return bundle(this).getText(`comm.notice.decision_${data.type}`, [data.actor, data.partner ?? ""])!;
	if (event === "order_ready") return bundle(this).getText(Number(data.count) > 1 ? "comm.notice.order_ready_more" : Number(data.count) === 1 ? "comm.notice.order_ready" : "comm.notice.order_ready_none", [data.partner, data.task, Number(data.count) - 1])!;
	if (event === "knowledge_due") return bundle(this).getText(Number(data.count) === 1 ? "comm.notice.knowledge_due_one" : "comm.notice.knowledge_due", [data.count])!;
	if (event === "device_sync") return data.error ? bundle(this).getText("comm.notice.device_sync_failed", [lookup(this, "dev.error.", data.error)])! : bundle(this).getText(Number(data.count) === 1 ? "comm.notice.device_sync_one" : "comm.notice.device_sync", [data.count])!;
	if (event === "parts_ready") return bundle(this).getText("comm.notice.parts_ready")!;
	if (event === "supplier_notice") return bundle(this).getText("comm.notice.supplier_notice", [data.partner, data.title])!;
	if (event === "supplier_reply") return bundle(this).getText(data.reason === "review" ? "comm.notice.supplier_reply_check" : "comm.notice.supplier_reply", [data.actor])!;
	if (event === "expense_refund") return bundle(this).getText("comm.notice.expense_refund", [financeFormatter.money(String(data.total ?? "")), financeFormatter.day(String(data.day ?? ""))])!;
	if (event === "estimate_overrun" && data.minutes) return bundle(this).getText("comm.notice.estimate_time", [`${Math.floor(Number(data.minutes) / 60)}:${String(Number(data.minutes) % 60).padStart(2, "0")} h`])!;
	if (event === "estimate_overrun") return data.percent ? bundle(this).getText("comm.notice.estimate_overrun", [data.percent])! : bundle(this).getText("comm.notice.estimate_overrun_plain")!;
	if (event === "worktime_overtime") return bundle(this).getText(`comm.notice.worktime_${data.kind}`, [duration(Number(data.minutes)), monthText(String(data.month))])!;
	if (event === "time_sheet_due") return bundle(this).getText("comm.notice.time_sheet_due", [monthText(String(data.month))])!;
	if (event === "parts_to_order") return bundle(this).getText("comm.notice.parts_to_order", [String(data.count ?? "")])!;
	if (event === "maintenance_overdue") return bundle(this).getText("comm.notice.maintenance_overdue", [data.partner])!;
	if (event === "project_acceptance") return bundle(this).getText(`comm.notice.project_${data.result === "accepted" ? "accepted" : data.result === "rejected" ? "rejected" : "defects"}`, [data.partner])!;
	if (event === "report_ready") return bundle(this).getText("comm.notice.report_ready")!;
	if (event === "ticket_escalated") return bundle(this).getText(`comm.notice.ticket_escalated_${data.kind === "customer" ? "customer" : "team"}`, [data.actor])!;
	if (event === "ticket_held") return bundle(this).getText(`tf.held.${data.reason}`)!;
	if (event === "follow_up_due") return bundle(this).getText(`comm.notice.follow_up_${data.kind === "callback" ? "callback" : "reminder"}`, [data.partner ?? ""])!;
	if (event === "sales_followup") return bundle(this).getText("comm.notice.sales_followup")!;
	return bundle(this).getText(`comm.notice.${event}`, [data.actor, data.status ? lookup(this, "ticketStatus.", data.status) : data.file])!;
}

export default {
	noticeIcon: (event: string | null) => `sap-icon://${NOTICE_ICONS[event ?? ""] ?? "bell"}`,
	noticeTitle: (data: Notice["data"] | null) => [data?.number, data?.title].filter(Boolean).join(" · "),
	noticeText,
	noticeLine(this: Controller, event: string | null, data: Notice["data"] | null, createdAt: string | null): string {
		return [noticeText.call(this, event, data), createdAt && relative(createdAt)].filter(Boolean).join(" · ");
	},
	event(this: Controller, event: string | null) { return lookup(this, "comm.event.", event); },
	bellLabel(this: Controller, unread: number | null) { return bundle(this).getText(unread ? "comm.bellUnread" : "comm.notifications", [unread ?? 0])!; },

	...fileFormatter,

	bounce(this: Controller, bounce: string | null) { return lookup(this, "mbx.bounce.", bounce); },
	jobKind(this: Controller, kind: string | null) { return lookup(this, "comm.job.", kind); },
	jobStatus(this: Controller, status: string | null) { return lookup(this, "comm.jobStatus.", status); },
	jobState: (status: string | null) => (status === "failed" ? ValueState.Error : status === "done" ? ValueState.Success : status === "running" ? ValueState.Information : ValueState.None),
	mailStatus(this: Controller, status: string | null, detail: string | null, bounce?: string | null) {
		if (bounce) return lookup(this, "mbx.bounce.", bounce);
		return [lookup(this, "comm.mailStatus.", status), detail && lookup(this, "comm.mailDetail.", detail)].filter(Boolean).join(": ");
	},
	customerNotice(this: Controller, key: string | null) { return lookup(this, "ntf.event.", key); },
	mailState: (status: string | null, bounce?: string | null) => (bounce === "delayed" ? ValueState.Warning : bounce || status === "failed" ? ValueState.Error : status === "sent" ? ValueState.Success : status === "suppressed" ? ValueState.Warning : status === "recorded" ? ValueState.Information : ValueState.None),
	accountStatus(this: Controller, status: string | null, smtp: string | null, imap: string | null) {
		return status ? bundle(this).getText(`mbx.status.${status === "connected" ? (smtp && imap ? "verified" : "unverified") : status}`)! : "";
	},
	accountState: (status: string | null, smtp: string | null, imap: string | null) => (status === "connected" ? (smtp && imap ? ValueState.Success : ValueState.Warning) : status === "reauth" ? ValueState.Error : status === "suspended" ? ValueState.Warning : ValueState.None),
	accountError(this: Controller, error: string | null) { return bundle(this).getText(error === "invalid_client" ? "mbx.error.secret" : "mbx.error.reauth", [error])!; },
	verified(this: Controller, server: string | null, at: string | null) { return `${server ?? ""} · ${at ? bundle(this).getText("mbx.verifiedAt", [formatter.dateTime(at)])! : bundle(this).getText("mbx.notVerified")!}`; },
	template(this: Controller, key: string | null) { return lookup(this, "comm.template.", key); },
	inboundStatus(this: Controller, status: string | null) { return lookup(this, "comm.inboundStatus.", status); },
	inboundState: (status: string | null) => (status === "accepted" ? ValueState.Success : status === "review" ? ValueState.Warning : ValueState.None),
	reason(this: Controller, reason: string | null) { return lookup(this, "comm.reason.", reason); },
	person: (name: string | null, address: string | null) => (name && name !== address ? `${name} (${address})` : address ?? ""),
	offset(this: Controller, minutes: number | null) {
		if (minutes === null || minutes === undefined) return "";
		return minutes === 0 ? bundle(this).getText("comm.offset.at")! : bundle(this).getText(minutes < 0 ? "comm.offset.before" : "comm.offset.after", [formatter.duration(Math.abs(minutes))])!;
	},
	recipients(this: Controller, list: string[] | null) { return (list ?? []).map((r) => lookup(this, "comm.recipient.", r)).join(", "); }
};
