import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type Component from "sap/ui/core/Component";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import DateFormat from "sap/ui/core/format/DateFormat";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import { ValueState } from "sap/ui/core/library";

interface Owner { getOwnerComponent(): Component | undefined }
const bundle = (o: Owner) => (o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const code = (prefix: string) => function (this: Owner, value: string | number | null | undefined) { return value === null || value === undefined || value === "" ? "" : bundle(this).getText(`${prefix}${value}`)!; };

/** Beträge kommen als exakte Zeichenkette und werden ohne Umweg über Gleitkomma dargestellt. */
const number = (value: string | number, digits: number) => NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: digits, groupingEnabled: true }).format(String(value) as never);
const money = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? "–" : `${number(value, 2)}\u00a0€`);
const day = (value: string | null) => (value ? DateFormat.getDateInstance({ style: "medium", UTC: true }).format(new Date(`${value.slice(0, 10)}T00:00:00Z`)) : "–");
const month = (value: string | null) => (value ? DateFormat.getDateInstance({ pattern: "MMM yy", UTC: true }).format(new Date(`${value.slice(0, 7)}-01T00:00:00Z`)) : "–");
const quantity = (value: string | null) => (value ? NumberFormat.getFloatInstance({ maxFractionDigits: 3, groupingEnabled: true }).format(value as never) : "");

/** Ausgabe für Rechnungen und Finanzen; als `ff` am Controller. */
export default {
	money, day, month, quantity,
	dayOrEmpty: (value: string | null) => (value ? day(value) : ""),
	moneyOrEmpty: (value: string | null) => (value && value !== "0.00" ? money(value) : ""),
	price: (value: string | null) => (value ? `${number(value, 4)}\u00a0€` : "–"),
	percent: (value: string | null) => (value ? `${NumberFormat.getFloatInstance({ maxFractionDigits: 2 }).format(value as never)}\u00a0%` : ""),
	amountState: (value: string | null) => (value?.startsWith("-") ? ValueState.Error : ValueState.None),
	dateTime: (value: string | null) => (value ? DateFormat.getDateTimeInstance({ style: "medium/short" }).format(new Date(value)) : "–"),
	period: (from: string | null, to: string | null) => (from ? (to && to !== from ? `${day(from)} – ${day(to)}` : day(from)) : "–"),
	iban: (value: string | null) => (value ?? "").replace(/(.{4})(?=.)/g, "$1 "),
	kind: code("fin.kind."),
	status: code("fin.status."),
	statusState: (s: string | null) => (s === "issued" ? ValueState.Success : s === "test" ? ValueState.Warning : ValueState.Information),
	/** Stand einer Rechnung in Listen; `status` bindet nur mit, was Sammelaktionen brauchen */
	state: code("fin.state."),
	stateColor: (s: string | null) => (s === "overdue" ? ValueState.Error : s === "paid" ? ValueState.Success : s === "test" ? ValueState.Warning : s === "draft" || s === "partial" ? ValueState.Information : ValueState.None),
	treatment: code("fin.tax."),
	review: code("fin.review."),
	scheme: code("fin.scheme."),
	accounting: code("fin.accounting."),
	paymentKind: code("fin.payment."),
	runStatus: code("fin.run."),
	runState: (s: string | null) => (s === "exported" || s === "released" ? ValueState.Success : s === "cancelled" || s === "discarded" ? ValueState.None : ValueState.Information),
	inbound: code("fin.inbound."),
	inboundState: (s: string | null) => (s === "accepted" ? ValueState.Success : s === "rejected" ? ValueState.Error : ValueState.Information),
	check: code("fin.check."),
	checkState: (s: string | null) => (s === "accepted" ? ValueState.Success : s === "rejected" ? ValueState.Error : ValueState.Warning),
	vatStatus: code("fin.vat."),
	overdue(this: Owner, days: number | null) { return days && days > 0 ? bundle(this).getText("fin.daysOverdue", [days])! : ""; },
	level(this: Owner, level: number | null) { return level ? bundle(this).getText("fin.dunningLevel", [level])! : ""; },
	reasons(this: Owner, list: string[] | null) { return (list ?? []).map((r) => bundle(this).getText(`fin.match.${r}`)!).join(", "); },
	hints(this: Owner, list: string[] | null) { return (list ?? []).map((r) => bundle(this).getText(`fin.hint.${r}`)!).join(" "); },
	treatments(this: Owner, list: string[] | null) { return (list ?? []).map((r) => bundle(this).getText(`fin.tax.${r}`)!).join(", "); },
};
