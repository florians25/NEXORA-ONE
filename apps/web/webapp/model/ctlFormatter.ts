import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type Component from "sap/ui/core/Component";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import { ValueState } from "sap/ui/core/library";
import financeFormatter from "./financeFormatter";

export interface Change { difference: string; percent: string | null; good: boolean | null }
interface Owner { getOwnerComponent(): Component | undefined }
const bundle = (o: Owner) => (o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const { money } = financeFormatter;
const float = (value: number | string, digits: number) => NumberFormat.getFloatInstance({ minFractionDigits: digits, maxFractionDigits: digits, groupingEnabled: true }).format(value as never);
export const HOURS = ["hours", "hours_internal"];
const hours = (minutes: number | string | null | undefined) => (minutes === null || minutes === undefined ? "–" : `${float(Number(minutes) / 60, 1)}\u00a0h`);
const percent = (value: string | null | undefined) => (value === null || value === undefined ? "–" : `${float(value, 1)}\u00a0%`);
const metric = (key: string | null, value: string | null | undefined) => (value === null || value === undefined ? "–" : HOURS.includes(key ?? "") ? hours(value) : key === "contribution_percent" ? percent(value) : money(value));
const signed = (text: string, raw: string) => (raw.startsWith("-") || /^0(\.0+)?$/.test(raw) ? text : `+${text}`);
const code = (prefix: string) => function (this: Owner, value: string | null | undefined) { return value ? bundle(this).getText(prefix + value)! : ""; };

/** Ausgabe des Controllings; als `cf` am Controller. */
export default {
	metric, hours, percent, money,
	name: code("ctl.m."),
	change: (key: string | null, change: Change | null) => (change ? [signed(metric(key, change.difference), change.difference), change.percent && `(${signed(percent(change.percent), change.percent)})`].filter(Boolean).join(" ") : "–"),
	/** günstig oder ungünstig; das Vorzeichen steht immer im Text */
	state: (change: Change | null) => (change?.good === true ? ValueState.Success : change?.good === false ? ValueState.Error : ValueState.None),
	signed: (value: string | null) => (value ? signed(money(value), value) : "–"),
	amountState: (value: string | null) => (value?.startsWith("-") ? ValueState.Error : ValueState.None),
	action: code("ctl.a."), severity: (s: string | null) => (s === "high" ? ValueState.Error : s === "medium" ? ValueState.Warning : ValueState.Information),
	doc: code("ctl.doc."), certainty: code("ctl.cash."), certaintyState: (s: string | null) => (s === "firm" ? ValueState.Success : s === "planned" ? ValueState.Information : ValueState.Warning),
	key: code("ctl.key."), centerKind: code("ctl.center."), runStatus: code("ctl.run."), forecastSource: code("ctl.fc.src."), forecastClass: code("ctl.fc.class."), forecastState: (s: string | null) => (s === "booked" ? ValueState.Success : s === "agreed" ? ValueState.Information : ValueState.Warning),
	weight: (basis: string | null, value: string | null) => (basis === "percent" ? percent(value) : basis === "revenue" ? money(value) : basis === "hours" ? hours(value) : value === null ? "" : float(value, 1)), partOf: (value: string | null) => (value === null || value === "100.00" ? "" : percent(value)),
	source: code("ctl.src."), plan: code("ctl.plan."), planState: (s: string | null) => (s === "active" ? ValueState.Success : s === "draft" ? ValueState.Information : ValueState.None),
	mrrType: (before: string | null, after: string | null) => (!before || before === "0.00" ? "new" : !after || after === "0.00" ? "churn" : Number(after) > Number(before) ? "expansion" : "contraction"),
	issue(this: Owner, issue: string | null) { return issue ? bundle(this).getText(`ctl.issue.${issue}`)! : ""; },
	unassigned(this: Owner, name: string | null) { return name || bundle(this).getText("ctl.unassigned")!; },
	every(this: Owner, months: number | null) { return months ? bundle(this).getText(`ctl.every.${months}`)! : ""; }
};
