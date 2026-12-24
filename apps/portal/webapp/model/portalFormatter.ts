import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import { ValueState } from "sap/ui/core/library";
import type Controller from "sap/ui/core/mvc/Controller";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { address, berlinSpan, dateTime, day, relative, span } from "nexora/ui/model/format";
import { WAITING } from "./areas";

interface Owner { getOwnerComponent(): ReturnType<Controller["getOwnerComponent"]> }
const bundle = (c: Owner) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
/** Übersetzt technische Werte; Unbekanntes bleibt sichtbar. */
const lookup = (c: Owner, prefix: string, key: string | null | undefined) => (key ? (bundle(c).hasText(prefix + key) ? bundle(c).getText(prefix + key)! : key) : "");

export interface Service { durationDays: number | null; price: string | null; priceNote: string; approvalCustomer: boolean; approvalInternal: boolean }
const CI_ICONS: Record<string, string> = { workstation: "sys-monitor", server: "it-host", vm: "it-instance", network: "connected", printer: "print", mobile: "iphone", cloud_service: "cloud", domain: "globe", certificate: "key", software: "source-code", service: "action-settings" };

export default {
	address, dateTime, day, relative, span,
	/** Status in Worten, die sagen, wer am Zug ist */
	status(this: Owner, status: string | null, waitReason: string | null) {
		return lookup(this, "por.status.", status === "waiting" ? (waitReason === "customer" ? "waiting_customer" : "waiting") : status);
	},
	statusState: (status: string | null, waitReason: string | null) =>
		(status === "approval" || status === "resolved" || (status === "waiting" && waitReason === "customer") ? ValueState.Warning
			: status === "in_progress" ? ValueState.Information : status === "closed" ? ValueState.Success : ValueState.None),
	type(this: Owner, type: string | null) { return lookup(this, "por.type.", type); },
	ciType(this: Owner, type: string | null) { return lookup(this, "ciType.", type); },
	ciStatus(this: Owner, status: string | null) { return lookup(this, "por.ciStatus.", status); },
	ciIcon: (type: string | null) => `sap-icon://${CI_ICONS[type ?? ""] ?? "product"}`,
	role(this: Owner, key: string | null) { return lookup(this, "role.", key); },
	roles(this: Owner, keys: string[] | null, names?: Record<string, string> | null) { return (keys ?? []).map((k) => names?.[k] ?? lookup(this, "role.", k)).join(", "); },
	event(this: Owner, key: string | null) { return lookup(this, "comm.event.", key); },
	waitingIcon: (kind: string | null) => `sap-icon://${WAITING[kind ?? ""]?.icon ?? "bell"}`,
	waiting(this: Owner, kind: string | null) { return lookup(this, "por.waiting.", kind); },
	/** Zweite Zeile: Termin, Frist oder nur die Nummer */
	waitingMeta(this: Owner, number: string | null, startsAt: string | null, until: string | null) {
		return startsAt ? dateTime(startsAt) : until ? `${number} · ${bundle(this).getText("por.validUntil", [day(until)])!}` : number ?? "";
	},
	visitStatus(this: Owner, status: string | null) { return lookup(this, "por.visitStatus.", status); },
	projectStatus(this: Owner, status: string | null) { return lookup(this, "por.prj.status.", status); },
	projectState: (status: string | null) => (status === "completed" ? ValueState.Success : status === "on_hold" ? ValueState.Warning : ValueState.Information),
	/** Stand eines Termins aus Sicht des Kunden */
	appointment(this: Owner, status: string | null, customerState: string | null, endsAt: string | null) {
		return lookup(this, "por.appointment.", status !== "planned" ? status : customerState === "open" && endsAt && Date.parse(endsAt) < Date.now() ? "past" : customerState);
	},
	appointmentState: (status: string | null, customerState: string | null) =>
		(status !== "planned" ? ValueState.None : customerState === "confirmed" ? ValueState.Success : customerState === "proposed" ? ValueState.Information : ValueState.Warning),
	repairStatus(this: Owner, status: string | null) { return lookup(this, "por.repairStatus.", status); },
	repairState: (status: string | null) => (status === "waiting_approval" ? ValueState.Warning : status === "ready" || status === "handed_over" || status === "closed" ? ValueState.Success : status === "cancelled" ? ValueState.None : ValueState.Information),
	repairOutcome(this: Owner, outcome: string | null) { return lookup(this, "por.repairOutcome.", outcome); },
	repairBackup(this: Owner, duty: string | null) { return lookup(this, "por.repairBackup.", duty); },
	erasure(this: Owner, action: string | null) { return lookup(this, "por.erasure.", action); },
	erasureStatus(this: Owner, status: string | null) { return lookup(this, "por.erasureStatus.", status); },
	money: (amount: string | null) => (amount ? `${NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 2 }).format(amount as unknown as number)} €` : ""),
	quantity: (amount: string | null) => (amount ? NumberFormat.getFloatInstance({ maxFractionDigits: 3 }).format(amount as unknown as number) : ""),
	/** Preis und Hinweis; der Betrag kommt als Zeichenkette und wird nur dargestellt */
	price(this: Owner, price: string | null, note: string | null) {
		const amount = price ? NumberFormat.getCurrencyInstance({ currencyCode: false } as object).format(price as unknown as number, "EUR") : "";
		return [amount, note].filter(Boolean).join(" ") || bundle(this).getText("por.priceOnRequest")!;
	},
	duration(this: Owner, days: number | null) { return days ? bundle(this).getText(days === 1 ? "por.oneDay" : "por.days", [days])! : ""; },
	notice(this: Owner, event: string | null, data: Record<string, string> | null, createdAt: string | null) {
		if (!event || !data) return "";
		if (event === "security") return [bundle(this).getText(`comm.notice.security.${data.kind}`, [data.detail ?? ""])!, createdAt && relative(createdAt)].filter(Boolean).join(" · ");
		if (event === "visit" || event === "repair_update") return [bundle(this).getText(`comm.notice.${event}.${data.kind}`, [event === "visit" ? berlinSpan(data.startsAt, data.endsAt) : ""])!, createdAt && relative(createdAt)].filter(Boolean).join(" · ");
		const key = event === "ticket_created" ? "comm.notice.ticket_created_own" : `comm.notice.${event}`;
		return [bundle(this).getText(key, [data.actor ?? "", data.status ? lookup(this, "por.status.", data.status) : event === "itsm_status" ? lookup(this, "por.status.service.", data.state) : data.file ?? ""])!, createdAt && relative(createdAt)].filter(Boolean).join(" · ");
	},
	noticeTitle: (data: Record<string, string> | null) => [data?.number, data?.title].filter(Boolean).join(" · ")
};
