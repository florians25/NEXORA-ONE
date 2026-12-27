import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";
import { address, dateTime, day, relative } from "nexora/ui/model/format";

const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;

/** Übersetzt Schlüssel; unbekannte technische Werte bleiben sichtbar statt verloren zu gehen. */
const lookup = (c: Controller, prefix: string, key: string) => (bundle(c).hasText(prefix + key) ? bundle(c).getText(prefix + key)! : key);

const parse = (value: string | null) => (value ? new Date(value) : null);
/** Minuten als "4 h" oder "1 h 30 min": Geschäftszeit, deshalb bewusst nicht in Tagen. */
const duration = (minutes: number | null) => (minutes ? [Math.floor(minutes / 60) && `${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ") : "–");

function show(value: unknown, c: Controller): string {
	if (value === null || value === undefined || value === "") return "–";
	if (typeof value === "boolean") return lookup(c, "bool.", String(value));
	if (Array.isArray(value)) return value.map((v) => show(v, c)).join(", ") || "–";
	// Zusammengesetzte Werte in einer Zeile; Feldnamen mit Bezeichnung, soweit es eine gibt
	if (typeof value === "object") return Object.entries(value).map(([k, v]) => `${lookup(c, "col.", k)} ${show(v, c)}`).join("; ") || "–";
	const text = String(value as string | number);
	return /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(text) ? dateTime(text) : /^\d{4}-\d\d-\d\d$/.test(text) ? day(text) : text;
}

/** Spalten mit technischen Codes und die Textpräfixe, unter denen ihre Bedeutung steht. */
const CODES: Record<string, string[]> = {
	rollover_rule: ["con.rollover."], overdraft_rule: ["con.overdraft."], mode: ["con.coverage.", "con.priceMode."], method: ["con.method.", "sec.method."], proration: ["con.proration."], timing: ["con.timing."],
	settlement: ["con.settlement."], terminated_by: ["con.by."], status: ["status.", "ticketStatus.", "order.status.", "appt.status.", "time.status.", "con.status.", "con.run.", "con.booking.", "con.allocation.", "pur.po.", "pur.delivery.", "pur.invoice.", "pur.count.", "pur.request.", "pur.serial.", "sal.status.", "fin.status.", "prj.status.", "rep.status.", "doc.job."], kind: ["kind.", "pos.kind.", "time.kind.", "fs.absence.", "con.kind.", "pur.kind.", "pur.deliveryKind.", "pur.receiptKind.", "pur.invoiceKind.", "pur.location."], type: ["con.entry.", "ticketType.", "ciType.", "order.type."], wait_reason: ["waitReason."],
	approval: ["approval."], customer_state: ["appt.customer."], state: ["item.state.", "pur.state."], interval_unit: ["fs.unit."], rounding_mode: ["fs.mode."], channel: ["report.channel."],
	from_state: ["pur.state."], to_state: ["pur.state."], shipping: ["pur.shipping."], condition: ["pur.condition."], inspection: ["pur.inspection."], category: ["pur.category."],
	approval_kind: ["pur.approval."],
	target: ["slaTarget."], priority: ["priority."], impact: ["impact."], urgency: ["urgency."], criticality: ["criticality."]
};
const code = (c: Controller, column: string, raw: unknown) =>
	CODES[column]?.map((prefix) => `${prefix}${String(raw)}`).filter((key) => bundle(c).hasText(key)).map((key) => bundle(c).getText(key)!)[0];

export default {
	status(this: Controller, status: string | null) { return status ? lookup(this, "status.", status) : ""; },
	statusState(status: string | null) { return status === "active" ? ValueState.Success : status === "blocked" ? ValueState.Error : ValueState.None; },
	roles(this: Controller, customer: boolean, supplier: boolean, prospect: boolean) {
		return [customer && "customer", supplier && "supplier", prospect && "prospect"].filter(Boolean).map((r) => lookup(this, "partnerRole.", r as string)).join(", ");
	},
	roleName(this: Controller, key: string) { return lookup(this, "role.", key); },
	roleNames(this: Controller, roles: { key: string; name?: string }[] | null) { return (roles ?? []).map((r) => r.name || lookup(this, "role.", r.key)).join(", "); },
	address,
	siteUse(this: Controller, primary: boolean, billing: boolean, delivery: boolean) {
		return [primary && "primary", billing && "billing", delivery && "delivery"].filter(Boolean).map((r) => lookup(this, "siteUse.", r as string)).join(", ");
	},
	dateTime,
	duration,
	durations: (list: number[] | null) => (list ?? []).map((m, i) => `P${i + 1}: ${duration(m)}`).join(" · "),
	priority(this: Controller, p: number | null) { return p ? lookup(this, "priority.", String(p)) : ""; },
	priorityState: (p: number | null) => (p === 1 ? ValueState.Error : p === 2 ? ValueState.Warning : ValueState.None),
	impact(this: Controller, v: number | null) { return v ? lookup(this, "impact.", String(v)) : ""; },
	urgency(this: Controller, v: number | null) { return v ? lookup(this, "urgency.", String(v)) : ""; },
	ticketType(this: Controller, type: string | null) { return type ? lookup(this, "ticketType.", type) : ""; },
	ticketStatus(this: Controller, status: string | null, reason: string | null) {
		return status === "waiting" && reason ? lookup(this, "waiting.", reason) : status ? lookup(this, "ticketStatus.", status) : "";
	},
	/** Eigener Status des Betriebs vor dem festen */
	ownStatus(this: Controller, status: string | null, reason: string | null, own: string | null): string { return own || (status === "waiting" && reason ? lookup(this, "waiting.", reason) : status ? lookup(this, "ticketStatus.", status) : ""); },
	ticketStatusState: (s: string | null) => (s === "new" ? ValueState.Information : s === "resolved" ? ValueState.Success : s === "waiting" || s === "approval" ? ValueState.Warning : ValueState.None),
	due(this: Controller, dueAt: string | null, status: string | null) {
		if (!dueAt) return status === "waiting" || status === "approval" ? bundle(this).getText("slaPaused")! : "–";
		return parse(dueAt)! < new Date() ? bundle(this).getText("overdueSince", [relative(dueAt)])! : relative(dueAt);
	},
	dueState(dueAt: string | null) {
		const rest = dueAt ? parse(dueAt)!.getTime() - Date.now() : Infinity;
		return rest < 0 ? ValueState.Error : rest < 3_600_000 ? ValueState.Warning : ValueState.None;
	},
	slaTarget(this: Controller, target: string | null) { return target ? lookup(this, "slaTarget.", target) : ""; },
	clockText(this: Controller, due: string | null, paused: string | null, stopped: string | null) {
		if (!due) return "";
		const late = (stopped ?? paused ?? new Date().toISOString()) > due;
		return bundle(this).getText(`clock.${stopped ? "stopped" : paused ? "paused" : "running"}${late ? "Late" : ""}`)!;
	},
	clockState(due: string | null, paused: string | null, stopped: string | null) {
		return due && (stopped ?? paused ?? new Date().toISOString()) > due ? ValueState.Error : stopped ? ValueState.Success : ValueState.None;
	},
	messageKind(this: Controller, visibility: string | null, fromCustomer: boolean) {
		return bundle(this).getText(visibility === "internal" ? "messageInternal" : fromCustomer ? "messageCustomer" : "messageStaff")!;
	},
	approval(this: Controller, state: string | null, by: string | null, at: string | null) {
		return state ? [lookup(this, "approval.", state), by, at && dateTime(at)].filter(Boolean).join(", ") : "";
	},
	contactLine: (first: string | null, last: string | null, phone: string | null) => [[first, last].filter(Boolean).join(" "), phone].filter(Boolean).join(", ") || "–",
	ciType(this: Controller, type: string | null) { return type ? lookup(this, "ciType.", type) : ""; },
	ciKind(this: Controller, kind: string | null) { return kind ? lookup(this, "kind.", kind) : ""; },
	ciKindReverse(this: Controller, kind: string | null) { return kind ? lookup(this, "kindReverse.", kind) : ""; },
	ciState(status: string | null) { return status === "active" ? ValueState.Success : status === "in_repair" ? ValueState.Warning : status === "lost" ? ValueState.Error : status === "stock" ? ValueState.Information : ValueState.None; },
	criticality(this: Controller, value: number | null) { return value ? lookup(this, "criticality.", String(value)) : ""; },
	day,
	fullName: (first: string, last: string) => [first, last].filter(Boolean).join(" "),
	auditAction(this: Controller, action: string | null) { return action ? lookup(this, "action.", action) : ""; },
	auditEntity(this: Controller, entity: string | null) { return entity ? lookup(this, "entity.", entity) : ""; },
	auditChanges(this: Controller, action: string | null, changes: string | null) {
		const entries = Object.entries(JSON.parse(changes || "{}") as Record<string, { old?: unknown; new?: unknown }>)
			.filter(([k, v]) => !k.endsWith("_id") && (action === "update" || ![null, undefined, "", false].includes((v.new ?? v.old) as never)));
		return entries.map(([k, v]) => {
			const label = lookup(this, "col.", k);
			const value = (raw: unknown) => code(this, k, raw) ?? show(raw, this);
			return action === "update" ? `${label}: ${value(v.old)} → ${value(v.new)}` : `${label}: ${value(v.new ?? v.old)}`;
		}).join("\n");
	}
};
