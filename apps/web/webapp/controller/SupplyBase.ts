import type List from "sap/m/List";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import fileFormatter from "nexora/ui/model/fileFormatter";
import docFormatter from "../model/docFormatter";
import supplyFormatter from "../model/supplyFormatter";
import type { PendingReply, Replies, ReplyFile } from "../model/supplyTypes";
import { ApiError, request } from "../service/Api";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { download, preview } from "../service/documents";
import { addRelated, type NextStep } from "../service/related";
import { DocPage } from "../service/docPage";
import SupplyDialogs, { etag } from "../service/SupplyDialogs";
import OrderBase, { R } from "./OrderBase";
import { openRecord } from "./RecordDialog";

/** Belegarten und ihre Seiten; das nötige Leserecht entscheidet, ob ein Verweis führt. */
export const PAGES: Record<string, { route: string; permission: string }> = {
	purchase_agreement: { route: "purchaseAgreement", permission: "purchase.read" }, purchase_order: { route: "purchaseOrder", permission: "purchase.read" }, supplier_inquiry: { route: "supplierInquiry", permission: "purchase.read" }, goods_receipt: { route: "goodsReceipt", permission: "stock.read" }, inbound_delivery: { route: "inboundDelivery", permission: "stock.read" }, delivery: { route: "delivery", permission: "stock.read" }, delivery_return: { route: "delivery", permission: "stock.read" },
	service_order: { route: "order", permission: "order.read" }, stock_count: { route: "stockCount", permission: "stock.read" }, supplier_invoice: { route: "supplierInvoice", permission: "purchase.read" }, order: { route: "salesOrder", permission: "sales.read" },
	sales_document: { route: "salesOrder", permission: "sales.read" }, product: { route: "stockProduct", permission: "stock.read" }, serial: { route: "stockSerial", permission: "stock.read" }, asset: { route: "asset", permission: "ci.read" }, configuration_item: { route: "asset", permission: "ci.read" }, partner: { route: "partner", permission: "partner.read" }, repair: { route: "repair", permission: "repair.read" }, claim: { route: "claim", permission: "stock.read" }
};

/**
 * Gemeinsames für die Seiten von Einkauf und Lager: Formatierer, Dialoge, Laden und Ändern eines Belegs.
 * @namespace nexora.web.controller
 */
export default abstract class SupplyBase extends OrderBase {
	sf = supplyFormatter;
	replyFiles = fileFormatter;
	supply = new SupplyDialogs(this);
	protected key = "";

	protected work: DocPage | undefined;
	/** Rechte Spalte und Reiter der Seite; `related` nur bei Belegen mit Belegfluss, davor steht der Aufruf vor `page` */
	protected workPage(name: string, cards: string[], steps: NextStep[] = [], related = true) {
		this.work = new DocPage(this, name, cards);
		if (related) addRelated(this, 0, steps);
	}
	/** Lädt den Beleg der Route in das Modell "d"; `flow` nennt seinen Typ im Belegfluss. */
	protected page(route: string, path: string, extend: (data: never) => object | Promise<object> = () => ({}), flow?: string) {
		const section = flow ? addFlowSection(this) : undefined;
		this.setJson("d", { state: "loading" });
		this.reload = async () => {
			const id = this.key;
			if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("d").setData({ state: "missing" }); return; }
			try {
				const data = await request<object>("GET", `${R}/${path}/${id}`);
				const more = await extend(data as never) as { work?: boolean };
				if (id !== this.key) return;
				this.json("d").setData({ ...data, ...more, state: "ready" });
				// Zu prüfende Belege beginnen beim Abgleich, wo er einen eigenen Reiter hat; sonst stehen die Positionen unter den Daten
				const own = ["supplierInvoice", "supplierInquiry"].includes(route) && (more.work || (data as { status?: string }).status === "draft");
				this.work?.settle(id, own ? "items" : undefined);
				if (!flow) return;
				await section;
				const items = (data as { items?: { id: string; name: string }[] }).items ?? [];
				try { await loadDocumentFlow(this, flow, id, Object.fromEntries(items.map((i) => [i.id, i.name]))); } catch (e) {
					// Die Seite ist offen, ihr Vorgang liegt aber in einem Bereich ohne Leserecht, z. B. der Auftrag für das Lager
					if (!(e instanceof ApiError && e.status === 403)) throw e;
					(this.byId("related") as List | undefined)?.setNoDataText(this.text("flow.hidden"));
				}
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
		let ok = false;
		await this.locked(async () => {
			ok = await this.run(action);
			if (ok) this.toast();
			await this.reload();
		});
		return ok;
	}
	protected async after(saved: Promise<unknown>) { if (await saved) await this.locked(() => this.reload()); }
	/** Vom Senden bis zum neuen Stand ist die Seite gesperrt; der nächste Klick träfe sonst eine veraltete Fassung und meldete eine fremde Änderung. */
	private async locked(work: () => Promise<unknown>) {
		const view = this.getView()!;
		view.setBusyIndicatorDelay(0).setBusy(true);
		try { await work(); } finally { view.setBusy(false); }
	}
	protected post(path: string, body?: object, version?: number) { return request("POST", `${R}/${path}`, body, version === undefined ? {} : etag(version)); }

	// ── Nachrichten: Antworten des Lieferanten und solche, die erst geprüft werden ──
	/** Zeilen für das Fragment SupplyReplies; `names` nennt bei Anfragen den Lieferanten je Einladung. */
	protected messages(x: Replies, names?: Record<string, string>) {
		const write = this.may("purchase.write"), quote = !!names && write && this.may("document.write");
		const line = (m: { ref: string; from: string; fromName: string; receivedAt: string }) => ({ person: m.fromName || m.from, info: [names?.[m.ref], m.fromName ? m.from : "", this.formatter.dateTime(m.receivedAt)].filter(Boolean).join(" · ") });
		const reason = (key: string) => (["sender_mismatch", "invalid_token", "subject_only"].includes(key) ? this.text(`pur.reply.reason.${key}`) : this.text(`comm.reason.${key}`));
		const fresh = x.replies.filter((r) => !r.readAt).length + x.pendingReplies.length;
		return {
			newMessages: fresh ? this.text(fresh === 1 ? "pur.reply.new" : "pur.reply.newCount", [String(fresh)]) : "",
			messages: [
				...x.pendingReplies.map((m) => ({ ...m, ...line(m), mark: this.text("pur.reply.check"), markState: "Warning", problem: reason(m.reason), files: [], held: m.attachmentCount ? this.text("pur.reply.held", [String(m.attachmentCount)]) : "", mayDecide: write })),
				...x.replies.map((r) => ({ ...r, ...line(r), mark: r.readAt ? "" : this.text("pur.reply.new"), markState: "Information", mayRead: write && !r.readAt, files: r.files.map((f) => ({ ...f, mayQuote: quote && !f.documentId && fileFormatter.downloadable(f.scanStatus) })) }))
			]
		};
	}
	onShowMessages() { this.work!.show("messages"); }
	onReplyFile(event: { getSource(): Control }) {
		const f = this.row<ReplyFile>(event.getSource()), url = `${R}/purchase/replies/files/${f.id}/content`;
		if (docFormatter.previewable(f.mimeType, f.scanStatus)) preview(this, { ...f, title: f.fileName }, url); else download(url);
	}
	onReplyQuote(event: { getSource(): Control }) { const f = this.row<ReplyFile>(event.getSource()); void this.change(() => this.post(`purchase/replies/files/${f.id}/quote`)); }
	onReplyRead(event: { getSource(): Control }) { const r = this.row<PendingReply>(event.getSource()); void this.change(() => this.post(`purchase/replies/${r.id}/read`, undefined, r.version)); }
	onReplyAccept(event: { getSource(): Control }) {
		const m = this.row<PendingReply & { problem: string }>(event.getSource());
		void this.after(openRecord(this, {
			title: this.text("pur.reply.accept"), saveText: this.text("pur.reply.accept"), data: { strip: this.text("pur.reply.acceptHint", [m.from]), createContact: false },
			fields: [{ name: "strip", label: "pur.note", type: "strip" }, ...(this.may("partner.write") ? [{ name: "createContact", label: "contact", type: "check" as const, hint: "pur.reply.createContact" }] : [])],
			save: (v) => this.post(`purchase/replies/pending/${m.id}/accept`, { createContact: v.createContact === true }, m.version)
		}));
	}
	async onReplyDiscard(event: { getSource(): Control }) {
		const m = this.row<PendingReply>(event.getSource());
		if (await this.confirm(this.text("comm.discardConfirm"), this.text("comm.discard"))) await this.change(() => this.post(`purchase/replies/pending/${m.id}/discard`, undefined, m.version));
	}
	go(type: string, id: string | null | undefined) {
		const known = PAGES[type], page = known?.route === "salesOrder" && !this.may(known.permission) ? { route: "fulfilment", permission: "stock.read" } : known; // ohne Vertriebsrecht bleibt die Lagersicht
		if (page && id && this.may(page.permission)) this.router().navTo(page.route, { id });
	}
	/** Verweise in Tabellen: Zieltyp und Kennung stehen als customData am Steuerelement. */
	onLink(event: { getSource(): Control }) { this.go(event.getSource().data("type") as string, event.getSource().data("id") as string); }
	onRow(event: ListItemBase$PressEvent) { this.onLink(event); }
}
