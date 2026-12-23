import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type UIComponent from "sap/ui/core/UIComponent";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import DateFormat from "sap/ui/core/format/DateFormat";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import { ValueState } from "sap/ui/core/library";

interface Owner { getOwnerComponent(): UIComponent | undefined }
const t = (o: Owner, key: string, args?: string[]) => ((o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args)!;
const code = (prefix: string) => function (this: Owner, value: string | number | null | undefined) { return value === null || value === undefined || value === "" ? "" : t(this, prefix + value); };

/** Sekunden als "1:05 h" */
const clock = (seconds: number | null | undefined) => {
	const m = Math.floor((seconds ?? 0) / 60);
	return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")} h`;
};
const time = (value: string | Date) => DateFormat.getTimeInstance({ style: "short" }).format(new Date(value));
const dayTime = (value: string | null) => (value ? DateFormat.getDateTimeInstance({ pattern: "EEE, dd.MM.yyyy HH:mm" }).format(new Date(value)) : "–");
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
const span = (from: string | null, to: string | null) => (from && to ? `${dayTime(from)} – ${sameDay(from, to) ? time(to) : dayTime(to)}` : "–");

/** Ausgabe für Aufträge, Termine und Zeiten; als `of` am Controller. */
export default {
	clock, span,
	minutes: (m: number | null) => clock((m ?? 0) * 60),
	timeSpan: (from: string | null, to: string | null) => (from ? `${time(from)} – ${to ? time(to) : "…"}` : ""),
	day: (value: string | null) => (value ? DateFormat.getDateInstance({ style: "medium", UTC: true }).format(new Date(`${value}T00:00:00Z`)) : "–"),
	weekday: (value: string | null) => (value ? DateFormat.getDateInstance({ pattern: "EEEE, d. MMMM", UTC: true }).format(new Date(`${value}T00:00:00Z`)) : ""),
	shortDay: (value: string | null) => (value ? DateFormat.getDateInstance({ pattern: "EEE, dd.MM.", UTC: true }).format(new Date(`${value}T00:00:00Z`)) : ""),
	absence: code("fs.absence."),
	roundingMode: code("fs.mode."),
	interval(this: Owner, count: number | null, unit: string | null) { return unit ? t(this, "fs.every", [String(count), t(this, `fs.unit.${unit}`)]) : ""; },
	type: code("order.type."),
	status: code("order.status."),
	statusState: (s: string | null) => (s === "new" ? ValueState.Information : s === "completed" || s === "closed" ? ValueState.Success : s === "on_hold" ? ValueState.Warning : s === "cancelled" ? ValueState.None : ValueState.None),
	apptStatus: code("appt.status."),
	customerState: code("appt.customer."),
	customerStateState: (s: string | null) => (s === "confirmed" ? ValueState.Success : s === "proposed" ? ValueState.Warning : ValueState.None),
	positionKind: code("pos.kind."),
	timeKind: code("time.kind."),
	entryStatus: code("time.status."),
	entryState: (s: string | null) => (s === "released" ? ValueState.Success : s === "rejected" ? ValueState.Error : s === "running" || s === "paused" ? ValueState.Information : ValueState.None),
	dueState: (day: string | null, status: string | null) => (day && !["completed", "closed", "cancelled"].includes(status ?? "") && day < new Date().toISOString().slice(0, 10) ? ValueState.Error : ValueState.None),
	names: (list: { Name: string }[] | null) => (list ?? []).map((x) => x.Name).join(", ") || "–",
	/** Wofür eine Zeit gebucht ist */
	target(this: Owner, order: string | null, orderTitle: string | null, ticket: string | null, ticketTitle: string | null) {
		return order ? `${order} ${orderTitle}` : ticket ? `${ticket} ${ticketTitle}` : t(this, "time.internal");
	},
	flags(this: Owner, corrected: boolean, late: boolean, implausible: boolean, manual: string | null) {
		return [implausible && "time.flag.implausible", corrected && "time.flag.corrected", manual === "manual" ? "time.flag.manual" : late && "time.flag.late"].filter(Boolean).map((k) => t(this, k as string)).join(" · ");
	},
	percent: (done: number, total: number) => (total ? Math.min(100, Math.round((done / total) * 100)) : 0),
	/** Beträge bleiben Zeichenketten, auch bei der Ausgabe */
	money: (amount: string | null) => (amount === null ? "–" : `${NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 2 }).format(amount)} €`),
	quantity: (amount: string | null) => NumberFormat.getFloatInstance({ maxFractionDigits: 3 }).format(amount ?? "")
};
