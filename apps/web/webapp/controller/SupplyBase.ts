import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import supplyFormatter from "../model/supplyFormatter";
import { ApiError, request } from "../service/Api";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import SupplyDialogs, { etag } from "../service/SupplyDialogs";
import OrderBase, { R } from "./OrderBase";

/** Belegarten und ihre Seiten; das nötige Leserecht entscheidet, ob ein Verweis führt. */
export const PAGES: Record<string, { route: string; permission: string }> = {
	purchase_agreement: { route: "purchaseAgreement", permission: "purchase.read" }, purchase_order: { route: "purchaseOrder", permission: "purchase.read" }, supplier_inquiry: { route: "supplierInquiry", permission: "purchase.read" }, goods_receipt: { route: "goodsReceipt", permission: "stock.read" }, inbound_delivery: { route: "inboundDelivery", permission: "stock.read" }, delivery: { route: "delivery", permission: "stock.read" }, delivery_return: { route: "delivery", permission: "stock.read" },
	service_order: { route: "order", permission: "order.read" }, stock_count: { route: "stockCount", permission: "stock.read" }, supplier_invoice: { route: "supplierInvoice", permission: "purchase.read" }, order: { route: "fulfilment", permission: "stock.read" },
	sales_document: { route: "fulfilment", permission: "stock.read" }, product: { route: "stockProduct", permission: "stock.read" }, serial: { route: "stockSerial", permission: "stock.read" }, asset: { route: "asset", permission: "ci.read" }, configuration_item: { route: "asset", permission: "ci.read" }, partner: { route: "partner", permission: "partner.read" }, repair: { route: "repair", permission: "repair.read" }
};

/**
 * Gemeinsames für die Seiten von Einkauf und Lager: Formatierer, Dialoge, Laden und Ändern eines Belegs.
 * @namespace nexora.web.controller
 */
export default abstract class SupplyBase extends OrderBase {
	sf = supplyFormatter;
	supply = new SupplyDialogs(this);
	protected key = "";

	/** Lädt den Beleg der Route in das Modell "d"; `flow` nennt seinen Typ im Belegfluss. */
	protected page(route: string, path: string, extend: (data: never) => object | Promise<object> = () => ({}), flow?: string) {
		const section = flow ? addFlowSection(this) : undefined;
		this.setJson("d", { state: "loading" });
		this.reload = async () => {
			const id = this.key;
			if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("d").setData({ state: "missing" }); return; }
			try {
				const data = await request<object>("GET", `${R}/${path}/${id}`);
				const more = await extend(data as never);
				if (id !== this.key) return;
				this.json("d").setData({ ...data, ...more, state: "ready" });
				if (!flow) return;
				await section;
				const items = (data as { items?: { id: string; name: string }[] }).items ?? [];
				await loadDocumentFlow(this, flow, id, Object.fromEntries(items.map((i) => [i.id, i.name])));
			} catch (e) {
				if (e instanceof ApiError && [400, 404].includes(e.status)) this.json("d").setData({ state: "missing" });
				else this.showError(e);
			}
		};
		this.router().getRoute(route)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.key) this.json("d").setData({ state: "loading" });
			this.key = id;
			void this.reload();
		});
	}
	protected reload: () => Promise<void> = () => Promise.resolve();
	protected doc<T>() { return this.json("d").getData() as T; }
	protected row<T>(source: Control, model = "d") { return source.getBindingContext(model)!.getObject() as T; }
	/** Führt eine Änderung aus und zeigt danach immer den tatsächlichen Stand. */
	protected async change(action: () => Promise<unknown>) {
		const ok = await this.run(action);
		if (ok) this.toast();
		await this.refresh();
		return ok;
	}
	protected async after(saved: Promise<unknown>) { if (await saved) await this.refresh(); }
	/** Nach einer Änderung ist die Seite bis zum neuen Stand gesperrt; der nächste Klick träfe sonst eine veraltete Fassung. */
	private async refresh() {
		const view = this.getView()!;
		view.setBusyIndicatorDelay(0).setBusy(true);
		try { await this.reload(); } finally { view.setBusy(false); }
	}
	protected post(path: string, body?: object, version?: number) { return request("POST", `${R}/${path}`, body, version === undefined ? {} : etag(version)); }
	go(type: string, id: string | null | undefined) {
		const page = PAGES[type];
		if (page && id && this.may(page.permission)) this.router().navTo(page.route, { id });
	}
	/** Verweise in Tabellen: Zieltyp und Kennung stehen als customData am Steuerelement. */
	onLink(event: { getSource(): Control }) { this.go(event.getSource().data("type") as string, event.getSource().data("id") as string); }
	onRow(event: ListItemBase$PressEvent) { this.onLink(event); }
}
