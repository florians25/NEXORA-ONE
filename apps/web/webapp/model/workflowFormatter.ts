import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import { ValueState } from "sap/ui/core/library";
import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import orderFormatter from "./orderFormatter";

const ROUTES: Record<string, string> = { project: "project", ticket: "ticket", order: "order", contract: "contract", quote: "quote", purchase_order: "purchaseOrder", supplier_invoice: "supplierInvoice", asset: "asset", partner: "partner", item: "product", change: "change" };
const STATES: Record<string, ValueState> = {
	done: ValueState.Success, approved: ValueState.Success, yes: ValueState.Success, delivered: ValueState.Success, active: ValueState.Success, resumed: ValueState.Success,
	failed: ValueState.Error, rejected: ValueState.Error, error: ValueState.Error, waiting: ValueState.Information, running: ValueState.Information, pending: ValueState.Information, queued: ValueState.Information, skipped: ValueState.Warning, warning: ValueState.Warning
};
const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;

export default {
	route: (object: string) => ROUTES[object] ?? "notFound",
	state: (key: string | null) => STATES[key ?? ""] ?? ValueState.None,
	/** Betrag oder Rabatt einer Genehmigung */
	value(value: string | null, measure: string) { return value === null ? "" : measure === "discount" ? `${value.replace(".", ",")} %` : orderFormatter.money(value); }
};

/** Hinweise dieses Moduls in der Glocke */
export function workflowNotice(c: Controller, event: string, data: Record<string, string>): string {
	const b = bundle(c);
	if (event === "workflow_failed") return b.getText("wf.notice.failed", [data.reason])!;
	if (event === "workflow_notice") return b.getText("wf.notice.notice", [data.workflow])!;
	const state = data.state?.split(":")[0] ?? "";
	return b.getText(["approved", "rejected"].includes(state) ? `wf.notice.${state}` : state === "escalated" ? "wf.notice.escalated" : "wf.notice.stage", [data.stage ?? ""])!;
}
