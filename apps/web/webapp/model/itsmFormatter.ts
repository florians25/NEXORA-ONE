import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import { ValueState } from "sap/ui/core/library";
import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import formatter from "./formatter";

const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const lookup = (c: Controller, key: string) => (bundle(c).hasText(key) ? bundle(c).getText(key)! : key);

const { Error: BAD, Warning: WARN, Success: GOOD, Information: INFO, None: NONE } = ValueState;
/** Ein Zustand sieht überall gleich aus; der Text steht immer daneben. */
const STATES: Record<string, ValueState> = {
	new: INFO, analysis: WARN, known_error: WARN, resolved: GOOD,
	approval: WARN, approved: GOOD, preapproved: GOOD, pending: WARN, implementing: INFO, review: WARN, rejected: BAD,
	investigating: BAD, identified: WARN, monitoring: INFO,
	operational: GOOD, degraded: WARN, partial: WARN, major: BAD, maintenance: INFO, scheduled: INFO, in_progress: WARN, completed: GOOD,
	success: GOOD, failed: BAD, backed_out: WARN, open: BAD, created: GOOD, updated: INFO, ignored: NONE, unassigned: WARN,
	up: GOOD, slow: WARN, down: BAD, paused: NONE,
	emergency: BAD, freeze: BAD, outside_window: WARN, same_item: BAD, dependent_item: WARN
};

export interface ItsmNotice { [key: string]: string }

export default {
	/** Übersetzt einen Schlüssel: parts: [{value: 'itm.state.'}, 'p>status'] */
	text(this: Controller, prefix: string, key: string | number | null) { return key === null || key === undefined || key === "" ? "" : lookup(this, prefix + key); },
	state: (value: string | null) => STATES[value ?? ""] ?? NONE,
	olaState: (state: string) => (state === "met" ? GOOD : state === "missed" || state === "late" ? BAD : state === "paused" ? NONE : INFO),
	/** 1 hoch, 2 mittel, 3 niedrig */
	riskState: (risk: number | null) => (risk === 1 ? BAD : risk === 2 ? WARN : risk === 3 ? GOOD : NONE),
	/** Schweregrad einer Meldung: 1 kritisch bis 4 gering */
	severityState: (severity: number | null) => (severity === 1 ? BAD : severity === 2 ? WARN : severity === 3 ? INFO : NONE),
	daysState: (days: number | null) => (days === null || days === undefined ? NONE : days < 0 ? BAD : days <= 30 ? WARN : NONE),
	days(this: Controller, days: number | null) {
		if (days === null || days === undefined) return "";
		if (Math.abs(days) === 1) return bundle(this).getText(days < 0 ? "itm.expiredYesterday" : "itm.expiresTomorrow")!;
		return days < 0 ? bundle(this).getText("itm.expiredFor", [-days])! : days === 0 ? bundle(this).getText("itm.expiresToday")! : bundle(this).getText("itm.expiresIn", [days])!;
	},
	span(from: string | null, to: string | null) { return [from, to].filter(Boolean).map((x) => formatter.dateTime(x)).join(" – ") || "–"; },
	percent: (part: number | null, all: number | null) => (all ? `${new Intl.NumberFormat(document.documentElement.lang || "de", { maximumFractionDigits: 1 }).format((100 * (part ?? 0)) / all)} %` : "–"),
	tags: (value: string | null) => (value ?? "").split("|").filter(Boolean).join(", ")
};

/** Kurztext der ITSM-Hinweise im Benachrichtigungszentrum */
export function itsmNotice(c: Controller, event: string, data: ItsmNotice): string {
	const text = (key: string, args: string[]) => bundle(c).getText(key, args)!;
	if (event === "itsm_expiry") {
		const kind = lookup(c, data.kind === "license" ? "itm.license" : `ciType.${data.kind}`);
		return text(Number(data.days) < 0 ? "comm.notice.itsm_expired" : "comm.notice.itsm_expiry", [kind, data.partner, formatter.day(data.due)]);
	}
	if (event === "itsm_monitor") return text(`comm.notice.itsm_monitor_${data.state}`, [data.state === "cert" ? formatter.day(data.due) : data.error ? lookup(c, `itm.mon.failure.${data.error}`) : ""]);
	const state = data.state ? lookup(c, `itm.state.${data.state}`) : "";
	if (event === "itsm_change" && data.state === "approval") return text("comm.notice.itsm_change_approval", [data.actor]);
	return text(`comm.notice.${event}`, [data.actor ?? "", state]);
}
/** Ziel eines Hinweises: Route und Parameter */
export function itsmTarget(data: ItsmNotice): [string, Record<string, string>] | null {
	const routes: Record<string, string> = { change: "change", major: "major", asset: "asset", license: "license", events: "alerts", status: "status", monitor: "monitor" };
	if (data.route === "follow_ups") return ["desk", { "?query": { tab: "followUps" } } as never];
	const route = routes[data.route];
	return route ? [route, data.id && !["alerts", "status"].includes(route) ? { id: data.id } : {}] : null;
}
