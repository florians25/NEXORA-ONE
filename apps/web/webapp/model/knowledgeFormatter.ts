import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import { ValueState } from "sap/ui/core/library";
import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";

const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const text = (c: Controller, key: string, args?: unknown[]) => bundle(c).getText(key, args as string[])!;

export default {
	status(this: Controller, value: string | null) { return value ? text(this, `kb.status.${value}`) : ""; },
	statusState: (s: string | null) => (s === "published" ? ValueState.Success : s === "review" ? ValueState.Warning : s === "draft" ? ValueState.Information : ValueState.None),
	visibility(this: Controller, value: string | null) { return value ? text(this, `kb.visibility.${value}`) : ""; },
	tags: (list: string[] | null) => (list ?? []).join(", "),
	version(this: Controller, no: number | null) { return no ? text(this, "kb.versionNo", [no]) : "–"; },
	/** Preishinweis; der Betrag bleibt eine Zeichenkette mit zwei Nachkommastellen. */
	price(this: Controller, price: string | null, note: string | null) {
		if (price === null || price === undefined) return note || "–";
		const amount = NumberFormat.getCurrencyInstance({ parseAsString: true }).format(price as unknown as number, "EUR");
		return note ? `${amount} (${note})` : amount;
	},
	days(this: Controller, days: number | null) { return days === null || days === undefined ? "–" : text(this, days === 1 ? "cat.day" : "cat.days", [days]); },
	approvals(this: Controller, customer: boolean, internal: boolean) {
		return [internal && text(this, "cat.approvalInternal"), customer && text(this, "cat.approvalCustomer")].filter(Boolean).join(", ") || text(this, "cat.noApproval");
	},
	internalApproval(this: Controller, state: string | null) { return state && state !== "none" ? text(this, `cat.internal.${state}`) : "–"; },
	approvalState: (s: string | null) => (s === "approved" ? ValueState.Success : s === "rejected" ? ValueState.Error : s === "pending" ? ValueState.Warning : ValueState.None),
	progress: (done: number | null, steps: number | null) => (steps ? Math.round(((done ?? 0) / steps) * 100) : 0),
	progressText: (done: number | null, steps: number | null) => (steps ? `${done ?? 0} / ${steps}` : "–")
};
