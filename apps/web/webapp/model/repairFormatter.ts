import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type UIComponent from "sap/ui/core/UIComponent";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";
import { berlinDay } from "../service/dates";
import orderFormatter from "./orderFormatter";
import { quantity } from "./supplyFormatter";

interface Owner { getOwnerComponent(): unknown }
const bundle = (o: Owner) => ((o.getOwnerComponent() as UIComponent).getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const code = (prefix: string) => function (this: Owner, value: string | null | undefined) { return value ? bundle(this).getText(prefix + value)! : ""; };
const states = (map: Record<string, ValueState>) => (value: string | null | undefined) => map[value ?? ""] ?? ValueState.None;
const { Success, Error: Bad, Warning, Information } = ValueState;

/** Ausgabe für Werkstatt und Wartung; als `rf` am Controller. */
export default {
	quantity,
	status: code("rep.status."),
	statusState: states({ waiting_approval: Warning, parts: Warning, in_repair: Information, external: Information, quality: Information, diagnosis: Information, ready: Success, handed_over: Success, closed: Success }),
	outcome: code("rep.outcome."),
	outcomeState: states({ repaired: Success, no_fault: Information, not_repairable: Bad, declined: Warning }),
	billing: code("rep.billing."),
	backup: code("rep.backup."),
	access: code("rep.access."),
	phase: code("rep.phase."),
	check: code("rep.check."),
	checkState: states({ passed: Success, failed: Bad, not_applicable: Information }),
	laborKind: code("rep.labor."),
	chargeKind: code("rep.charge."),
	estimateStatus: code("rep.estimate."),
	estimateState: states({ sent: Warning, accepted: Success, rejected: Bad, expired: Bad }),
	channel: code("rep.channel."),
	rmaStatus: code("rep.rma."),
	rmaState: states({ requested: Warning, approved: Information, shipped: Information, at_supplier: Information, returning: Information, received: Warning, closed: Success, rejected: Bad }),
	reaction: code("rep.reaction."),
	bearer: code("rep.bearer."),
	disposition: code("rep.disposition."),
	action: code("rep.erase."),
	erasureStatus: code("rep.erasure."),
	erasureState: states({ requested: Warning, approved: Information, rejected: Bad, done: Success }),
	way: code("rep.way."),
	filePhase: code("rep.filePhase."),
	result: code("rep.result."),
	resultState: states({ ok: Success, defects: Warning, failed: Bad }),
	trigger: code("rep.trigger."),
	planEvent: code("rep.planEvent."),
	/** Verlauf: Statuswechsel mit Zielstatus, sonst die Art des Ereignisses */
	/** Was als Nächstes zu tun ist */
	next: code("rep.next."),
	/** „in 4 Tagen“, „heute“ oder „3 Tage überfällig“ */
	due(this: Owner, on: string | null, status: string | null) {
		if (!on || ["ready", "handed_over", "closed", "cancelled"].includes(status ?? "")) return "";
		const days = Math.round((Date.parse(on) - Date.parse(berlinDay())) / 86_400_000), key = days < -1 ? "late" : days === -1 ? "yesterday" : days === 0 ? "today" : days === 1 ? "tomorrow" : "ahead";
		return bundle(this).getText(`rep.due.${key}`, [String(Math.abs(days))])!;
	},
	/** „seit 3 Tagen abholbereit“, gezählt in Kalendertagen */
	readySince(this: Owner, at: string | null) {
		if (!at) return "";
		const day = (d: Date) => Date.parse(d.toLocaleDateString("sv", { timeZone: "Europe/Berlin" })), days = Math.round((day(new Date()) - day(new Date(at))) / 86_400_000);
		return bundle(this).getText(days <= 0 ? "rep.readyToday" : days === 1 ? "rep.readyYesterday" : "rep.readySince", [String(days)])!;
	},
	event(this: Owner, kind: string | null, to: string | null) { return kind === "status" && to ? bundle(this).getText("rep.event.to", [bundle(this).getText(`rep.status.${to}`)!])! : kind ? bundle(this).getText(`rep.event.${kind}`)! : ""; },
	limits(min: string | null, max: string | null, unit: string | null) { return min === null && max === null ? unit ?? "" : `${min === null ? "≤" : quantity(min)}${min !== null && max !== null ? " – " : min === null ? " " : " ≤"}${max === null ? "" : quantity(max)} ${unit ?? ""}`.trim(); },
	measured(value: string | null, unit: string | null) { return value === null || value === undefined ? "" : `${quantity(value)} ${unit ?? ""}`.trim(); },
	days(this: Owner, value: string | null) { return value === null || value === undefined ? "–" : bundle(this).getText("rep.days", [quantity(value)])!; },
	/** Wartungsrhythmus eines Plans */
	rhythm(this: Owner, trigger: string | null, count: number | null, unit: string | null, interval: string | null, meterUnit: string | null, limit?: string | null, below?: boolean | null) {
		if (trigger === "limit") return bundle(this).getText(below ? "rep.whenBelow" : "rep.whenAbove", [quantity(limit ?? null), meterUnit ?? ""])!;
		return trigger === "meter" ? bundle(this).getText("rep.everyMeter", [quantity(interval), meterUnit ?? ""])! : bundle(this).getText("rep.every", [String(count ?? ""), unit ? bundle(this).getText(`fs.unit.${unit}`)! : ""])!;
	},
	nextDue(trigger: string | null, day: string | null, meter: string | null, unit: string | null) { return trigger === "limit" ? "–" : trigger === "meter" ? `${quantity(meter)} ${unit ?? ""}` : orderFormatter.day(day); }
};
