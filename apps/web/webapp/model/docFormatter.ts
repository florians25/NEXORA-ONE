import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type Component from "sap/ui/core/Component";
import { ValueState } from "sap/ui/core/library";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import fileFormatter from "nexora/ui/model/fileFormatter";
import { berlinDay } from "../service/dates";
import financeFormatter from "./financeFormatter";

interface Owner { getOwnerComponent(): Component | undefined }
const bundle = (o: Owner) => (o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const lookup = (o: Owner, key: string, fallback: string) => (bundle(o).hasText(key) ? bundle(o).getText(key)! : fallback);
/** Übersetzt technische Werte; Unbekanntes bleibt sichtbar. */
const code = (prefix: string) => function (this: Owner, value: string | null | undefined) { return value ? lookup(this, `doc.${prefix}.${value}`, value) : ""; };
const states = (map: Record<string, ValueState>) => (value: string | null | undefined) => map[value ?? ""] ?? ValueState.None;
const { Error: bad, Success: good, Warning: warn, Information: info } = ValueState;
const PREVIEW = ["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"];
const day = financeFormatter.day;
const years = function (this: Owner, value: number | null | undefined) { return value ? bundle(this).getText("doc.years", [value])! : bundle(this).getText("doc.noPeriod")!; };

/** Ausgabe für Dokumente, Aufbewahrung und Datenschutz; als `df` am Controller. */
export default {
	day, years, dateTime: financeFormatter.dateTime, size: fileFormatter.size, icon: fileFormatter.fileIcon, scan: fileFormatter.scanText, scanState: fileFormatter.scanState,
	previewable: (mimeType: string | null, scanStatus: string | null) => PREVIEW.includes(mimeType ?? "") && fileFormatter.downloadable(scanStatus),
	downloadable: fileFormatter.downloadable,
	source: code("source"), object: code("object"), holdKind: code("holdKind"), holdScope: code("holdScope"), verification: code("verification"), period: code("period"),
	textState: code("text"), verificationState: states({ official: good, unchecked: warn }),
	run: code("run"), runState: states({ proposed: warn, approved: info, done: good }), result: code("result"), resultState: states({ deleted: good, blocked: warn }),
	job: code("job"), jobState: states({ queued: info, ok: good, ready: good, deviation: bad, failed: bad }), trigger: code("trigger"),
	area: code("area"), finding: code("finding"), chain: code("chain"),
	request: code("request"), requestStatus: code("requestStatus"), requestStatusState: states({ open: info, answered: good }), identity: code("identity"), identityState: states({ open: warn, verified: good, doubtful: bad }), channel: code("channel"),
	role: code("role"), entry: code("entry"), entryState: states({ draft: warn, planned: warn, active: good }), transfer: code("transfer"),
	risk: code("risk"), riskState: states({ unknown: warn, risk: warn, high: bad }), decision: code("decision"), decisionState: states({ open: warn, report: info }), notify: code("notify"), category: code("breach"),
	categories(this: Owner, value: string[] | null) { return (value ?? []).map((v) => lookup(this, `doc.breach.${v}`, v)).join(", ") || "–"; },
	event: code("event"), person: code("person"), treatment: code("treatment"), treatmentState: states({ erase: good, anonymise: good, keep: warn }),
	/** Grund der Aufbewahrung mit Frist und Rechtsgrundlage */
	why(this: Owner, reason: string | null, period: number | null, basis: string | null) {
		return [reason && lookup(this, `doc.why.${reason}`, reason), period && years.call(this, period), basis].filter(Boolean).join(" · ");
	},
	retention(this: Owner, end: string | null, period: number | null, hold: boolean | null) {
		return hold ? bundle(this).getText("doc.onHold")! : end ? bundle(this).getText("doc.until", [day(end)])! : bundle(this).getText(period ? "doc.periodOpen" : "doc.noPeriod")!;
	},
	retentionState: (end: string | null, hold: boolean | null) => (hold ? warn : end && end < berlinDay() ? info : ValueState.None),
	visibility(this: Owner, shared: boolean | null) { return bundle(this).getText(shared ? "doc.visibility.customer" : "doc.visibility.internal")!; },
	/** Tage bis zur Frist, auch überschritten in Worten */
	left(this: Owner, days: number | null, status: string | null) {
		if (status !== "open" || days === null || days === undefined) return "";
		return days < 0 ? bundle(this).getText("doc.late", [-days])! : days === 0 ? bundle(this).getText("doc.dueToday")! : bundle(this).getText("doc.daysLeft", [days])!;
	},
	leftState: (days: number | null, status: string | null) => (status !== "open" || days === null || days === undefined ? ValueState.None : days < 0 ? bad : days <= 7 ? warn : ValueState.None),
	hours(this: Owner, at: string | null, status: string | null) {
		if (!at || status !== "open") return "";
		const left = Math.floor((new Date(at).getTime() - Date.now()) / 3_600_000);
		return left < 0 ? bundle(this).getText("doc.hoursLate", [-left])! : bundle(this).getText("doc.hoursLeft", [left])!;
	},
	hoursState: (at: string | null, status: string | null) => { const left = at && status === "open" ? new Date(at).getTime() - Date.now() : Infinity; return left < 0 ? bad : left < 86_400_000 ? warn : ValueState.None; },
	/** Frühere Angaben eines Dokuments: je Feld eine Zeile */
	changes(this: Owner, value: Record<string, { old: unknown; new: unknown }> | null) {
		const show = (k: string, v: unknown) => (Array.isArray(v) ? v.join(", ") || "–" : v === null || v === undefined || v === "" ? "–" : k === "visibility" ? lookup(this, `doc.visibility.${String(v as string)}`, "") : /^\d{4}-\d\d-\d\d$/.test(String(v as string)) ? day(String(v as string)) : String(v as string));
		return Object.entries(value ?? {}).map(([k, v]) => (k.endsWith("_id") ? lookup(this, `doc.changed.${k}`, k) : `${lookup(this, `col.${k}`, k)}: ${show(k, v.old)} → ${show(k, v.new)}`)).join("\n");
	},
	list: (value: string[] | null) => (value ?? []).join(", ") || "–",
	shortHash: (value: string | null) => (value ? `${value.slice(0, 16)}…` : ""),
	orDash: (value: string | number | null) => (value === null || value === undefined || value === "" ? "–" : String(value))
};
