import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import HashChanger from "sap/ui/core/routing/HashChanger";
import type { MapEdge, MapNode } from "../control/ServiceMap";
import { flowTree, type FlowRow } from "./flowTree";
import orderFormatter from "../model/orderFormatter";
import { request } from "./Api";

interface Node { key: string; type: string; variant: string | null; id: string | null; depth: number; number: string; title: string; status: string; date: string | null; amount: string | null; route: string | null; readable: boolean }
interface Edge { from: string; to: string; items: { fromItemId: string | null; toItemId: string | null; quantity: string | null }[] }

/** Textpräfix der Statuswerte je Belegtyp. Die Bezeichnung des Typs steht unter `flow.<typ>`. Weitere Module melden sich hier an. */
const STATUS: Record<string, string> = { project: "prj.status.", quote: "sal.status.", order: "sal.status.", service_order: "order.status.", ticket: "ticketStatus.", delivery: "pur.delivery.", purchase_order: "pur.po.", inbound_delivery: "pur.inbound.", supplier_inquiry: "pur.inq.status.", purchase_agreement: "pur.rv.state.", supplier_invoice: "pur.invoice.", invoice: "fin.status.", contract: "con.status.", einvoice_inbound: "fin.inbound.", repair: "rep.status.", payment: "fin.payment.", problem: "itm.state.", change: "itm.state.", major: "itm.state.", dunning: "mc.dunning.", billing_run: "con.run.", fixed_asset: "acc.status.", lead: "sal.leadStatus.", opportunity: "ma.chance.", asset: "status.", serial: "pur.serial.", claim: "clm.status." };
export const FLOW_ICONS: Record<string, string> = {
	ticket: "headset", repair: "wrench", service_order: "technical-object", project: "project-definition-triangle", quote: "sales-quote", order: "sales-order", delivery: "shipping-status", purchase_order: "cart", inbound_delivery: "inbox", supplier_invoice: "receipt", invoice: "monitor-payments", contract: "document-text", asset: "laptop", lead: "lead", opportunity: "opportunity", payment: "payment-approval", dunning: "notification", billing_run: "synchronize", fixed_asset: "building", problem: "sys-help", change: "journey-change", major: "alert", serial: "bar-code", product: "product", goods_receipt: "inventory", supplier_inquiry: "request", purchase_agreement: "document", einvoice_inbound: "email", claim: "undo"
};
/** Bezeichnung von Art und Status eines Vorgangs */
export function flowTexts(owner: BaseController, n: { type: string; variant: string | null; status: string }) {
	const bundle = (owner.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle, text = (key: string, fallback: string) => (bundle.hasText(key) ? bundle.getText(key)! : fallback);
	const typeText = text(`flow.${n.variant ?? n.type}`, n.type), statusText = n.status ? text(`${STATUS[n.type] ?? ""}${n.status}`, n.status) : "";
	// Bei Zahlungen heißt der Stand wie die Art: einmal genügt
	return { typeText, statusText: statusText === typeText ? "" : statusText };
}
/** So viele Vorgänge zeigt „Zusammenhang“ zuerst; für einen einzigen weiteren lohnt kein Knopf */
const SHOWN = 6;
export function registerFlowType(type: string, statusPrefix: string) { STATUS[type] = statusPrefix; }

/**
 * Lädt den Belegfluss in das Modell `flow` der View; dazu gehört das Fragment DocumentFlow.
 * `names` liefert Bezeichnungen zu Positionskennungen des offenen Belegs, damit Mengen lesbar werden.
 */
export async function loadDocumentFlow(owner: BaseController, type: string, id: string, names: Record<string, string> = {}) {
	const flow = await request<{ nodes: Node[]; edges: Edge[]; truncated: boolean }>("GET", `/api/v1/document-flow/${type}/${id}`);
	const self = flow.nodes.find((n) => n.depth === 0)!;
	const quantities = (n: Node) => flow.edges.filter((e) => (e.from === self.key && e.to === n.key) || (e.to === self.key && e.from === n.key)).flatMap((e) => e.items)
		.map((i) => ({ name: names[i.fromItemId ?? ""] ?? names[i.toItemId ?? ""], quantity: i.quantity })).filter((x) => x.name && x.quantity).map((x) => `${orderFormatter.quantity(x.quantity)} × ${x.name}`).join("\n");
	const rows = flow.nodes.map((n) => ({
		...n, ...flowTexts(owner, n), quantities: quantities(n),
		direction: owner.text(n.depth === 0 ? "flow.self" : n.depth < 0 ? "flow.before" : "flow.after")
	}));
	const byKey = new Map(rows.map((r) => [r.key, r]));
	const tree: FlowRow[] = flowTree(flow.nodes, flow.edges).map(({ node: n, lead }) => {
		const r = byKey.get(n.key)!;
		return { name: `${r.typeText} ${n.number || (n.readable && n.status === "draft" ? owner.text("flow.noNumber") : "")}`.trim(), relation: r.direction, title: n.readable ? n.title : owner.text("flow.hidden"), quantities: r.quantities, status: r.statusText,
			date: orderFormatter.day(n.date), amount: n.amount === null ? "" : orderFormatter.money(n.amount), href: n.route && n.depth !== 0 ? `#/${n.route.replace(/^\//, "")}` : "", self: n.depth === 0, readable: n.readable, lead };
	});
	const nodes: MapNode[] = [self, ...flow.nodes.filter((n) => n !== self)].map((n) => {
		const r = byKey.get(n.key)!, long = `${r.typeText} · ${r.statusText}`;
		// Gekürzter Text stünde im Widerspruch zum vorgelesenen Namen; Status und Datum stehen vollständig im Baum
		return { id: n.key, name: n.readable && n.number ? n.number : r.typeText, detail: !n.readable ? owner.text("flow.hidden") : r.statusText && long.length <= 28 ? long : r.typeText, depth: n.depth, css: n.readable ? "" : "nxMapOff", inert: !n.readable };
	});
	const mapEdges: MapEdge[] = flow.edges.map((e) => ({ source: e.from, target: e.to, directed: true, label: e.items.length ? owner.text("flow.items", [String(e.items.length)]) : "" }));
	const heads = ["flow.document", "flow.about", "status", "flow.date", "sal.net"].map((k) => owner.text(k));
	const related = rows.filter((r) => r.depth !== 0).map((r) => ({ ...r, icon: `sap-icon://${FLOW_ICONS[r.type] ?? "document"}`, heading: r.readable ? [r.number, r.title].filter(Boolean).join(" · ") : owner.text("flow.hidden") }));
	owner.setJson("flow", { related, shown: related.length > SHOWN + 1 ? related.slice(0, SHOWN) : related, tree, heads, nodes, edges: mapEdges, truncated: flow.truncated, empty: flow.nodes.length < 2 });
}
/** Stellt den Belegfluss in den Platz `filesHost`; geladen wird er danach mit `loadDocumentFlow`. */
export async function addFlowSection(owner: BaseController) {
	owner.setJson("flow", { related: [], tree: [], heads: [], nodes: [], edges: [], empty: true });
	(owner.byId("filesHost") as VBox).addItem(await owner.loadFragment({ name: "nexora.web.fragment.DocumentFlow", addToDependents: false }) as Control);
}
/** Auswahl in der Grafik */
export function openFlowNode(owner: BaseController, key: string) {
	const route = (owner.json("flow").getProperty("/related") as Node[]).find((n) => n.key === key)?.route;
	if (route) HashChanger.getInstance().setHash(route);
}
