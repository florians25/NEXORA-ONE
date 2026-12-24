import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";
import contractFormatter from "./contractFormatter";

interface Owner { getOwnerComponent(): { getModel(name: string): unknown } | undefined }
type Text = string | null | undefined;
const t = (o: Owner, key: string, args?: string[]) => ((o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args)!;
const code = (prefix: string) => function (this: Owner, value: Text) { return value ? t(this, prefix + value) : ""; };
const states = (map: Record<string, ValueState>) => (value: Text) => map[value ?? ""] ?? ValueState.None;
const hours = (minutes: number | null | undefined) => contractFormatter.hours(minutes === null || minutes === undefined ? null : String(minutes));

/** Ausgabe für Projekte; als `pf` am Controller. */
export default {
	hours, day: contractFormatter.day, money: contractFormatter.money,
	status: code("prj.status."), billing: code("prj.billing."), kind: code("prj.kind."), itemStatus: code("prj.item."), health: code("prj.health."), result: code("prj.result."), channel: code("prj.channel."), riskKind: code("prj.riskKind."), riskStatus: code("prj.riskStatus."),
	issueStatus: code("prj.issueStatus."), changeStatus: code("prj.changeStatus."), linkType: code("flow."), costKind: code("prj.costKind."), source: code("prj.source."), budgetState: code("prj.budgetState."), rateStatus: code("prj.rateStatus."), dependency: code("prj.dep."),
	statusState: states({ active: ValueState.Success, on_hold: ValueState.Warning, completed: ValueState.Information, cancelled: ValueState.Error }), healthState: states({ green: ValueState.Success, yellow: ValueState.Warning, red: ValueState.Error }),
	itemState: states({ in_progress: ValueState.Information, blocked: ValueState.Error, done: ValueState.Success }), resultState: states({ accepted: ValueState.Success, accepted_with_defects: ValueState.Warning, rejected: ValueState.Error }),
	riskStatusState: states({ open: ValueState.Warning, occurred: ValueState.Error, mitigated: ValueState.Success, closed: ValueState.None }), changeState: states({ open: ValueState.Warning, approved: ValueState.Success, rejected: ValueState.Error }), issueState: states({ open: ValueState.Warning, done: ValueState.Success }),
	budgetStateState: states({ ok: ValueState.Success, warn: ValueState.Warning, over: ValueState.Error, unplanned: ValueState.Warning }), rateState: states({ planned: ValueState.None, billed: ValueState.Success }),
	healthIcon: (value: Text) => ({ green: "sap-icon://status-positive", yellow: "sap-icon://status-critical", red: "sap-icon://status-negative" })[value ?? ""] ?? "",
	kindIcon: (value: Text) => ({ phase: "sap-icon://folder-blank", package: "sap-icon://product", task: "sap-icon://task", milestone: "sap-icon://flag" })[value ?? ""] ?? "",
	level(this: Owner, score: number | null) { return score === null ? "" : `${score} · ${t(this, `prj.level.${score >= 15 ? "high" : score >= 6 ? "medium" : "low"}`)}`; },
	levelState: (score: number | null) => (score === null ? ValueState.None : score >= 15 ? ValueState.Error : score >= 6 ? ValueState.Warning : ValueState.Success),
	/** "12:00 h von 40:00 h" */
	hoursOf(this: Owner, actual: number, planned: number) { return t(this, "prj.of", [hours(actual), hours(planned)]); },
	end(this: Owner, planned: Text, due: Text) { return !due ? "" : planned && planned > due ? t(this, "prj.late", [contractFormatter.day(due)]) : t(this, "prj.dueOn", [contractFormatter.day(due)]); },
	endState: (planned: Text, due: Text) => (due && planned && planned > due ? ValueState.Error : ValueState.None),
	slack(this: Owner, slack: number | null, critical: boolean, status: Text) { return status === "done" || slack === null ? "–" : critical ? t(this, "prj.critical") : t(this, "prj.days", [String(slack)]); },
	/** 0 bis 1 für die Einrückung */
	indent: (depth: number) => `${"\u2003".repeat(depth)}`,
	percent: (value: number | null) => `${value ?? 0} %`
};
