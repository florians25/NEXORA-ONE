import type UIComponent from "sap/ui/core/UIComponent";
import type BaseController from "../controller/BaseController";
import formatter from "../model/formatter";
import orderFormatter from "../model/orderFormatter";
import repairFormatter from "../model/repairFormatter";

export interface HistoryEntry { kind: string; id: string; number: string; title: string; status: string; note: string; at: string; endedAt: string | null }
export interface HistoryRow extends HistoryEntry { what: string; heading: string; statusText: string; state: string; icon: string; route: string }
const ICON: Record<string, string> = { ticket: "sap-icon://message-information", repair: "sap-icon://wrench", order: "sap-icon://technical-object", delivery: "sap-icon://shipping-status", issue: "sap-icon://person-placeholder", return: "sap-icon://undo", status: "sap-icon://history" };
const ROUTE: Record<string, string> = { ticket: "ticket", repair: "repair", order: "order", delivery: "delivery" };

/** Ein Vorgang der Gerätehistorie in Worten; jede Art mit ihren eigenen Statusbezeichnungen */
export function historyRow(owner: BaseController, e: HistoryEntry): HistoryRow {
	const [statusText, state] = e.kind === "ticket" ? [formatter.ticketStatus.call(owner, e.status, null), formatter.ticketStatusState(e.status)]
		: e.kind === "repair" ? [repairFormatter.status.call(owner, e.status), repairFormatter.statusState(e.status)]
			: e.kind === "order" ? [orderFormatter.status.call(owner as BaseController & { getOwnerComponent(): UIComponent }, e.status), orderFormatter.statusState(e.status)]
				: e.kind === "status" ? [formatter.status.call(owner, e.status), formatter.ciState(e.status)] : ["", "None"];
	const heading = e.kind === "status" && !e.title ? owner.text("fd.recorded") : e.kind === "delivery" ? owner.text("fd.delivered", [e.title]) : e.title;
	return { ...e, what: owner.text(`fd.kind.${e.kind}`), heading, statusText, state, icon: ICON[e.kind], route: ROUTE[e.kind] ?? "" };
}
