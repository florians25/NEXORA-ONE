import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import { ValueState } from "sap/ui/core/library";
import type Component from "sap/ui/core/Component";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { day } from "nexora/ui/model/format";
import DateFormat from "sap/ui/core/format/DateFormat";

interface Owner { getOwnerComponent(): Component | undefined }
type Text = string | null | undefined;
const bundle = (o: Owner) => (o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const t = (o: Owner, key: string, args?: string[]) => bundle(o).getText(key, args)!;
const code = (prefix: string) => function (this: Owner, value: Text) { return value ? (bundle(this).hasText(prefix + value) ? t(this, prefix + value) : value) : ""; };
const states = (map: Record<string, ValueState>) => (value: Text) => map[value ?? ""] ?? ValueState.None;
const zero = (value: Text) => !value || /^-?0*(\.0*)?$/.test(value);

/** Beträge bleiben von der Datenbank bis zur Ausgabe Zeichenketten: hier wird nur dargestellt, nie gerechnet. */
const number = (value: string, digits: number, min: number) => NumberFormat.getFloatInstance({ minFractionDigits: min, maxFractionDigits: digits, groupingEnabled: true }).format(value as never);
const money = (value: Text) => (value === null || value === undefined ? "–" : `${number(value, 2, 2)}\u00a0€`);
const quantity = (value: Text, unit: Text) => (value ? [number(value, 3, 0), unit].filter(Boolean).join("\u00a0") : "");
/** Minuten als "4:30 Std." */
function hours(this: Owner, value: Text) {
	if (value === null || value === undefined) return "–";
	const minutes = Math.round(Number(value)), abs = Math.abs(minutes);
	return t(this, "por.hours", [`${minutes < 0 ? "-" : ""}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`]);
}
/** Betrag oder Zeit, je nachdem, worin ein Vertragskonto geführt wird */
function amount(this: Owner, value: Text, unit: Text) { return unit === "time" ? hours.call(this, value) : money(value); }
const period = (from: Text, to: Text) => (from ? (to && to !== from ? `${day(from)} – ${day(to)}` : day(from)) : "");

/** Ausgabe für Angebote, Rechnungen, Lieferungen und Verträge; als `erp` am Controller. */
export default {
	money, quantity, amount, period, minutes: hours,
	negativeMoney: (value: Text) => (zero(value) ? money(value) : money(`-${value}`)),
	percent: (value: Text) => (value ? `${number(value, 2, 0)}\u00a0%` : ""),
	/** "2 Stück × 98,00 €, 5 % Rabatt" */
	calculation(this: Owner, count: Text, unit: Text, price: Text, discount: Text) {
		if (!count) return "";
		return [price ? `${quantity(count, unit)} × ${number(price, 4, 2)}\u00a0€` : quantity(count, unit), !zero(discount) && t(this, "por.discountOf", [number(discount!, 2, 0)])].filter(Boolean).join(", ");
	},
	taxLabel(this: Owner, rate: Text, base: Text) { return t(this, "por.taxOf", [number(rate ?? "0", 2, 0), money(base)]); },
	month: (value: Text) => (value ? DateFormat.getDateInstance({ pattern: "LLLL yyyy", UTC: true }).format(new Date(`${value}-01T00:00:00Z`)) : ""),
	iban: (value: Text) => (value ?? "").replace(/(.{4})(?=.)/g, "$1 "),
	signed(this: Owner, value: Text, unit: Text) { return `${zero(value) || value!.startsWith("-") ? "" : "+"}${amount.call(this, value, unit)}`; },

	quoteStatus(this: Owner, status: Text, decidable: boolean | null) { return code("por.quoteStatus.").call(this, status === "sent" && decidable ? "decide" : status); },
	quoteState: states({ sent: ValueState.Warning, accepted: ValueState.Success }),
	invoiceKind: code("por.invoiceKind."),
	payState: code("por.payState."),
	payColor: states({ open: ValueState.Warning, partial: ValueState.Warning, overdue: ValueState.Error, settled: ValueState.Success, credit: ValueState.Information }),
	paymentKind: code("por.paymentKind."),
	deliveryKind: code("por.deliveryKind."),
	serials: (list: string[] | null) => (list ?? []).join(", "),
	contractKind: code("por.contractKind."),
	contractStatus: code("por.contractStatus."),
	contractState: states({ active: ValueState.Success, paused: ValueState.Warning, terminated: ValueState.Warning }),
	entryType: code("por.entry."),
	serviceState: code("por.serviceState."),
	interval(this: Owner, months: number | null) { return months ? (bundle(this).hasText(`por.interval.${months}`) ? t(this, `por.interval.${months}`) : t(this, "por.interval.n", [String(months)])) : ""; }
};
