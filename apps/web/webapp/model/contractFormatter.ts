import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import DateFormat from "sap/ui/core/format/DateFormat";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import { ValueState } from "sap/ui/core/library";

interface Owner { getOwnerComponent(): { getModel(name: string): unknown } | undefined }
type Text = string | null | undefined;
const bundle = (o: Owner) => (o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const t = (o: Owner, key: string, args?: string[]) => (bundle(o).hasText(key) ? bundle(o).getText(key, args)! : key.slice(key.lastIndexOf(".") + 1));
const code = (prefix: string) => function (this: Owner, value: Text) { return value ? t(this, prefix + value) : ""; };
const states = (map: Record<string, ValueState>) => (value: Text) => map[value ?? ""] ?? ValueState.None;

const number = (value: Text, digits: number, min = digits) => NumberFormat.getFloatInstance({ minFractionDigits: min, maxFractionDigits: digits }).format(value ?? "0");
/** Beträge bleiben Zeichenketten, auch bei der Ausgabe */
const money = (value: Text) => (value === null || value === undefined ? "–" : `${number(value, 2)} €`);
const day = (value: Text) => (value ? DateFormat.getDateInstance({ style: "medium", UTC: true }).format(new Date(`${value}T00:00:00Z`)) : "–");
/** Minuten als "4:30 h" */
const hours = (value: Text) => {
	if (value === null || value === undefined) return "–";
	const minutes = Math.round(Number(value)), abs = Math.abs(minutes);
	return `${minutes < 0 ? "-" : ""}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")} h`;
};
const amount = (value: Text, unit: Text) => (unit === "time" ? hours(value) : money(value));
const range = (from: Text, to: Text) => (from ? `${day(from)} – ${to ? day(to) : "…"}` : "–");
const negative = (value: Text) => !!value && value.startsWith("-");
const month = (value: Text) => (value ? DateFormat.getDateInstance({ pattern: "LLL yyyy", UTC: true }).format(new Date(`${value.slice(0, 7)}-01T00:00:00Z`)) : "");

export interface AlertData { [name: string]: string | null | undefined }
/** Text einer Warnung aus Auswertung oder Benachrichtigung */
export function describeAlert(o: Owner, kind: Text, data: AlertData | null): string {
	if (!kind || !data) return "";
	return t(o, `con.alert.${kind}.text`, [data.day ? day(data.day) : data.account ?? data.item ?? data.count ?? "", data.free ? amount(data.free, data.unit) : data.from ? range(data.from, data.to) : data.amount ? money(data.amount) : "", data.actual ? money(data.actual) : "", data.planned ? money(data.planned) : ""]);
}

/** Ausgabe für Verträge und Abrechnung; als `cf` am Controller. */
export default {
	money, day, hours, amount, range, month,
	signed: (value: Text, unit: Text) => (negative(value) || !value || /^0*(\.0*)?$/.test(value) ? amount(value, unit) : `+${amount(value, unit)}`),
	amountState: (value: Text) => (negative(value) ? ValueState.Error : ValueState.None),
	quantity: (value: Text) => number(value, 3, 0),
	percent: (value: Text) => (value === null || value === undefined ? "–" : `${number(value, 1, 0)} %`),
	price(this: Owner, value: Text, model: Text, markup: Text) { return model === "cost_plus" ? t(this, "con.costPlusShort", [number(markup, 2, 0)]) : `${number(value, 4, 2)} €`; },
	/** Rabatt und Mindestmenge zur Menge */
	quantityNote(this: Owner, minimum: Text, discount: Text) {
		const set = (v: Text) => !!v && Number(v) > 0;
		return [set(minimum) && t(this, "con.minimum", [number(minimum, 3, 0)]), set(discount) && t(this, "con.discountShort", [number(discount, 2, 0)])].filter(Boolean).join(" · ");
	},
	kind: code("con.kind."),
	status: code("con.status."),
	statusState: states({ active: ValueState.Success, paused: ValueState.Warning, terminated: ValueState.Warning, draft: ValueState.Information }),
	interval(this: Owner, months: number | null) { return months ? (bundle(this).hasText(`con.interval.${months}`) ? t(this, `con.interval.${months}`) : t(this, "con.interval.n", [String(months)])) : ""; },
	timing: code("con.timing."),
	proration: code("con.proration."),
	/** Rhythmus, Fälligkeit und anteilige Regel in einer Zeile */
	billing(this: Owner, months: number | null, timing: Text, proration: Text) {
		return months ? [bundle(this).hasText(`con.interval.${months}`) ? t(this, `con.interval.${months}`) : t(this, "con.interval.n", [String(months)]), t(this, `con.timing.${timing}`), t(this, `con.proration.${proration}`)].join(" · ") : "";
	},
	settlement: code("con.settlement."),
	term(this: Owner, minimum: number | null, renewal: number | null, count: number | null, unit: Text, to: Text) {
		return [
			minimum ? t(this, "con.term.minimum", [String(minimum)]) : t(this, "con.term.none"), renewal ? t(this, "con.term.renewal", [String(renewal)]) : t(this, "con.term.noRenewal"),
			t(this, "con.term.notice", [t(this, `con.noticeUnit.${unit}.n`, [String(count ?? 0)]), t(this, `con.noticeTo.${to}`)])
		].join(" · ");
	},
	coverage: code("con.coverage."),
	coverageState: states({ included: ValueState.Success, quota: ValueState.Information, over_quota: ValueState.Warning, uncovered: ValueState.None, excluded: ValueState.None, mixed: ValueState.Information }),
	entryType: code("con.entry."),
	rule: code("con.rule."),
	entryNote: (type: Text, note: Text, from: Text, to: Text) => [type, from && range(from, to), note].filter(Boolean).join(" · "),
	overdraft: code("con.overdraft."),
	rollover: code("con.rollover."),
	change: code("con.change."),
	runStatus: code("con.run."),
	runState: states({ preview: ValueState.Information, approved: ValueState.Information, running: ValueState.Information, done: ValueState.Success, failed: ValueState.Error }),
	runMessage(this: Owner, message: Text) { return message ? t(this, `con.lineMessage.${message}`) : ""; },
	lineKind: code("con.line."),
	lineStatus(this: Owner, status: Text, withdrawn: Text) { return withdrawn ? t(this, "con.lineStatus.withdrawn") : status ? t(this, `con.lineStatus.${status}`) : ""; },
	lineState: (status: Text, withdrawn: Text) => (withdrawn ? ValueState.Warning : status === "done" ? ValueState.Success : status === "failed" ? ValueState.Error : ValueState.None),
	billable: code("con.billable."),
	bookingStatus: code("con.booking."),
	bookingState: states({ pending: ValueState.Warning, approved: ValueState.Success, rejected: ValueState.Error }),
	method: code("con.method."),
	allocationStatus: code("con.allocation."),
	allocationState: states({ draft: ValueState.Information, approved: ValueState.Success, reversed: ValueState.None }),
	invoiceStatus: code("con.invoice."),
	alertTitle(this: Owner, kind: Text) { return kind ? t(this, `con.alert.${kind}`) : ""; },
	alertText(this: Owner, kind: Text, data: AlertData | null) { return describeAlert(this, kind, data); },
	alertState: (severity: Text) => (severity === "high" ? ValueState.Error : ValueState.Warning),
	surcharge: code("con.surcharge."),
	priceKind: code("con.priceKind."),
	priceMode: code("con.priceMode."),
	/** Geltungsbereich eines Satzes, vom Vertrag zum allgemeinen Satz */
	scope(this: Owner, contract: Text, partner: Text) { return [contract, partner].filter(Boolean).join(" · ") || t(this, "con.scope.all"); },
	window(this: Owner, from: Text, to: Text) { return from && to ? `${from} – ${to}` : t(this, "con.wholeDay"); },
	noticeState: (value: Text) => (!value ? ValueState.None : value <= new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) ? ValueState.Error : value <= new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10) ? ValueState.Warning : ValueState.None)
};
