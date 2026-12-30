import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type UIComponent from "sap/ui/core/UIComponent";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";

export interface Hit { type: string; id: string; partnerId: string | null; number: string; title: string; subtitle: string; status: string; exact: boolean }
export interface Results { value: Hit[]; groups: { type: string; count: number; more: boolean }[]; types: string[] }

interface Kind { icon: string; route: string; /** Textpräfix des Status */ status?: string }
const KINDS: Record<string, Kind> = {
	partner: { icon: "building", route: "partner", status: "status." }, contact: { icon: "person-placeholder", route: "partner" }, site: { icon: "map", route: "partner" },
	ticket: { icon: "customer-and-contacts", route: "ticket", status: "ticketStatus." }, order: { icon: "wrench", route: "order", status: "order.status." }, project: { icon: "gantt-bars", route: "project", status: "prj.status." },
	repair: { icon: "technical-object", route: "repair", status: "rep.status." }, asset: { icon: "it-host", route: "asset", status: "status." }, quote: { icon: "sales-quote", route: "quote", status: "sal.status." },
	salesOrder: { icon: "sales-order", route: "salesOrder", status: "sal.status." }, contract: { icon: "document-text", route: "contract", status: "con.status." }, invoice: { icon: "money-bills", route: "finInvoice", status: "fin.status." },
	purchaseOrder: { icon: "supplier", route: "purchaseOrder", status: "pur.po." }, supplierInquiry: { icon: "offsite-work", route: "supplierInquiry", status: "pur.inq.status." }, claim: { icon: "undo", route: "claim", status: "clm.status." }, product: { icon: "product", route: "product" }, document: { icon: "documents", route: "document" }, article: { icon: "education", route: "article", status: "kb.status." }
};
/** Ziel eines Treffers; Ansprechpartner und Standorte stehen am Geschäftspartner. */
export const target = (hit: Pick<Hit, "type" | "id" | "partnerId">) => ({ route: KINDS[hit.type].route, id: KINDS[hit.type].route === "partner" ? hit.partnerId! : hit.id });

/** Seite zu einem gescannten Beleg. Lieferung, Wareneingang und Ähnliches heißen wie ihre Seite. */
export const scanRoute = (type: string): string => KINDS[type]?.route ?? type;

/** Art zu einer Detailseite; `ticketSplit` ist das Ticket neben der Liste */
export const typeOf = (route: string): string | undefined => Object.keys(KINDS).find((k) => KINDS[k].route === (route === "ticketSplit" ? "ticket" : route));

interface Owner { getOwnerComponent(): unknown }
const bundle = (o: Owner) => ((o.getOwnerComponent() as UIComponent).getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const DONE = ["archived", "retired", "closed", "cancelled", "completed", "superseded", "expired", "ended"], GOOD = ["active", "published", "accepted", "issued", "resolved", "ready", "handed_over", "approved"], WARN = ["blocked", "waiting", "approval", "on_hold", "waiting_approval", "paused", "in_repair"];

/** Ausgabe der globalen Suche; als `sf` am Controller. */
export default {
	icon: (type: string | null) => (type ? `sap-icon://${KINDS[type].icon}` : ""),
	type(this: Owner, type: string | null) { return type ? bundle(this).getText(`search.type.${type}`)! : ""; },
	about(this: Owner, type: string | null, subtitle: string | null) { return type ? [bundle(this).getText(`search.type.${type}`), subtitle].filter(Boolean).join(" · ") : subtitle ?? ""; },
	key: (type: string | null, id: string | null, partnerId: string | null) => { if (!type) return ""; const t = target({ type, id: id!, partnerId }); return `${t.route}/${t.id}`; },
	status(this: Owner, type: string | null, status: string | null) { const prefix = type && KINDS[type].status; return prefix && status ? bundle(this).getText(prefix + status)! : ""; },
	statusState: (status: string | null) => (WARN.includes(status ?? "") ? ValueState.Warning : GOOD.includes(status ?? "") ? ValueState.Success : DONE.includes(status ?? "") ? ValueState.None : ValueState.Information)
};
