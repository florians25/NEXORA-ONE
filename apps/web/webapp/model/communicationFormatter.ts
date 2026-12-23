import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import DateFormat from "sap/ui/core/format/DateFormat";
import FileSizeFormat from "sap/ui/core/format/FileSizeFormat";
import { ValueState } from "sap/ui/core/library";
import formatter from "./formatter";

export interface Notice { id: string; event: string; ticketId: string | null; data: Record<string, string>; readAt: string | null; createdAt: string }

const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
/** Übersetzt technische Werte; Unbekanntes bleibt sichtbar. */
const lookup = (c: Controller, prefix: string, key: string | null | undefined) => (key ? (bundle(c).hasText(prefix + key) ? bundle(c).getText(prefix + key)! : key) : "");
const relative = (value: string) => DateFormat.getDateTimeInstance({ relative: true, relativeScale: "auto", relativeStyle: "short" } as object).format(new Date(value));

const NOTICE_ICONS: Record<string, string> = {
	ticket_created: "add-document", ticket_reply: "discussion-2", ticket_status: "status-in-process", ticket_assigned: "employee", sla_escalation: "alert", ticket_note: "notes", ticket_file: "attachment", mail_review: "email", sales_decision: "sales-quote", sales_followup: "appointment"
};
const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const isImage = (mimeType: string | null, scanStatus: string | null) => IMAGES.includes(mimeType ?? "") && (scanStatus === "clean" || scanStatus === "unscanned");

function noticeText(this: Controller, event: string | null, data: Notice["data"] | null): string {
	if (!event || !data) return "";
	if (event === "sla_escalation") return bundle(this).getText(data.overdue ? "comm.notice.overdue" : "comm.notice.due", [lookup(this, "slaTarget.", data.target), formatter.dateTime(data.due)])!;
	if (event === "ticket_created") return bundle(this).getText(data.partner ? "comm.notice.ticket_created" : "comm.notice.ticket_created_own", [data.actor, data.partner])!;
	if (event === "sales_decision") return bundle(this).getText(data.accepted ? "comm.notice.sales_accepted" : "comm.notice.sales_rejected", [data.partner])!;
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

	size: (bytes: number | null) => (bytes === null || bytes === undefined ? "" : FileSizeFormat.getInstance({ binaryFilesize: false, maxFractionDigits: 1 } as object).format(bytes)),
	isImage,
	thumbnail: (id: string | null, mimeType: string | null, scanStatus: string | null, size: number | null) =>
		(id && isImage(mimeType, scanStatus) && (size ?? 0) < 3_000_000 ? `/api/v1/attachments/${id}/content` : ""),
	fileIcon(mimeType: string | null) {
		const type = mimeType ?? "";
		const icon = type.startsWith("image/") ? "attachment-photo" : type.startsWith("video/") ? "attachment-video" : type === "application/pdf" ? "pdf-attachment" : /zip|gzip|7z/.test(type) ? "attachment-zip-file"
			: /word|opendocument\.text/.test(type) ? "doc-attachment" : /excel|spreadsheet|csv/.test(type) ? "excel-attachment" : /presentation|powerpoint/.test(type) ? "ppt-attachment" : type.startsWith("text/") ? "attachment-text-file" : "document";
		return `sap-icon://${icon}`;
	},
	downloadable: (scanStatus: string | null) => scanStatus === "clean" || scanStatus === "unscanned",
	scanText(this: Controller, status: string | null) { return lookup(this, "comm.scan.", status); },
	scanState: (status: string | null) => (status === "clean" ? ValueState.Success : status === "infected" ? ValueState.Error : status === "pending" ? ValueState.Information : ValueState.None),

	jobKind(this: Controller, kind: string | null) { return lookup(this, "comm.job.", kind); },
	jobStatus(this: Controller, status: string | null) { return lookup(this, "comm.jobStatus.", status); },
	jobState: (status: string | null) => (status === "failed" ? ValueState.Error : status === "done" ? ValueState.Success : status === "running" ? ValueState.Information : ValueState.None),
	mailStatus(this: Controller, status: string | null, detail: string | null) {
		return [lookup(this, "comm.mailStatus.", status), detail && lookup(this, "comm.mailDetail.", detail)].filter(Boolean).join(": ");
	},
	mailState: (status: string | null) => (status === "failed" ? ValueState.Error : status === "sent" ? ValueState.Success : status === "suppressed" ? ValueState.Warning : status === "recorded" ? ValueState.Information : ValueState.None),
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
