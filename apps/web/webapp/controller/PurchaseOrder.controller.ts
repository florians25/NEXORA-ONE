import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { PurchaseItem, PurchaseOrder as Order } from "../model/supplyTypes";
import { ApiError, request } from "../service/Api";
import linesEditor, { lineOptions, type LineField } from "../service/LinesEditor";
import { etag, splitSerials } from "../service/SupplyDialogs";
import { showUrl } from "../service/Signing";
import { isOut, mailOrder, mailRows, owesCancellation } from "../service/SupplyMail";
import { newId } from "../service/Timer";
import { path } from "../service/docPage";
import { R } from "./OrderBase";
import PurchaseLines from "./PurchaseLines";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";
import { RecordExtras } from "../service/recordExtras";

const zero = (v: string) => /^0(\.0+)?$/.test(v);

/**
 * Bestellung mit Freigabe, Bestätigung, Eingängen und Rechnungen.
 * @namespace nexora.web.controller
 */
export default class PurchaseOrder extends SupplyBase {
	private approval: RecordExtras | undefined;
	lines: PurchaseLines;
	onInit() {
		this.workPage("purchase", ["supplierCard", "moneyCard", "supplyCard", "infoCard"], [
			{ id: "announce", text: this.text("pur.inbound.create"), model: "d", path: "/mayAnnounce", press: () => void this.onAnnounce() },
			{ id: "invoice", text: this.text("pur.invoice.create"), model: "d", path: "/mayInvoice", press: () => void this.onInvoice() }
		]);
		this.lines = new PurchaseLines(this);
		this.page("purchaseOrder", "purchase/orders", (o: Order) => ({
			...this.messages(o), steps: o.status === "cancelled" ? null : this.steps(o), mayAnnounce: this.may("stock.write") && o.status === "ordered", mayInvoice: this.may("purchase.write") && ["ordered", "completed"].includes(o.status), mailed: o.mails.some((m) => m.revision === o.revision && isOut(m)),
			mailRows: mailRows(this, o.number, o.mails), cancelMail: this.may("purchase.write") && owesCancellation(o.status, o.mails),
			agreementOffers: o.status === "draft" ? [...new Map(o.items.flatMap((i) => (i.agreementOffer ? [[i.agreementOffer.id, i.agreementOffer] as const] : []))).values()] : [],
			agreementId: o.items.find((i) => i.agreementId)?.agreementId, agreementNumbers: [...new Set(o.items.flatMap((i) => i.agreementNumber ?? []))].join(", "),
			references: o.items.flatMap((i) => i.references), nextInbound: o.inbound.find((d) => d.status === "announced"), hasAnnounced: o.items.some((i) => !zero(i.announced)), nextOn: o.announcedOn ?? o.confirmedOn ?? o.expectedOn, mayReturn: o.items.some((i) => i.stocked && toInput(i.received) !== toInput(i.returned)),
			items: o.items.map((i) => ({
				...i, done: zero(i.open), reduced: !zero(i.discountPercent), info: [i.references.length || o.items.some((x) => x.references.length) ? `${this.text("pur.purpose.short")} ${this.sf.purpose.call(this, i.references)}` : "", i.supplierNumber, i.manufacturerNumber && this.text("pur.mpn", [i.manufacturerNumber]), i.description.split("\n")[0]].filter(Boolean).join(" · "),
				summary: `${this.sf.amount(i.quantity, i.unit)} × ${this.sf.price(i.unitPrice)}${o.status === "ordered" ? ` · ${this.text("pur.openQuantity")} ${this.sf.quantity(i.open)}` : ""}`,
				deviates: (!!i.confirmedPrice && toInput(i.confirmedPrice) !== toInput(i.unitPrice)) || (!!i.confirmedQuantity && toInput(i.confirmedQuantity) !== toInput(i.quantity)), cut: !zero(i.closedQuantity), date: i.confirmedOn ?? i.expectedOn ?? o.confirmedOn ?? o.expectedOn
			}))
		}), "purchase_order");
		const load = this.reload;
		this.reload = async () => { 
			await load();
			if (this.json("d").getProperty("/state") !== "ready") return;
			const o = this.order();
			this.lines.show(o, o.status === "draft" && this.may("purchase.write"));
			void (this.approval ??= new RecordExtras(this, "purchase_order", "side", () => this.reload())).load(this.key);
		};
	}
	private steps(o: Order & { approvedBy: string | null }) {
		const ordered = !["draft", "approval", "approved"].includes(o.status), announced = o.announcedOn !== null || o.inbound.some((d) => d.status !== "cancelled");
		const names = ["draft", "approval", ordered ? "placed" : "place", "announce", "supply", "bill"].map((x) => this.text(`mb.po.step.${x}`)), billed = o.items.length > 0 && o.items.every((i) => Number(i.invoiced) >= Number(i.received) && Number(i.received) > 0);
		// Die Kette bleibt beim letzten Ereignis stehen: angekündigt, bis wirklich Ware gebucht ist
		const at = { draft: 0, approval: 1, approved: 2, ordered: o.receivedPercent === 100 ? 5 : o.receipts.length ? 4 : announced ? 3 : 2 }[o.status] ?? (billed ? 6 : 5);
		return path(names, at, [...(at > 1 && !o.approvedBy ? [1] : []), ...(at > 3 && !announced ? [3] : [])]);
	}
	order() { return this.doc<Order>(); }
	refreshOrder() { return this.reload(); }
	private act(path: string, body?: object) { const o = this.doc<Order>(); return this.post(`purchase/orders/${o.id}/${path}`, body, o.version); }

	// ── Positionen: Handler löst UI5 schon beim Aufbau der View auf, der Editor entsteht erst danach ──
	onLineNumber(event: Parameters<PurchaseLines["onNumber"]>[0]) { void this.lines.onNumber(event); }
	onLineSearch(event: Parameters<NonNullable<PurchaseLines["onSearch"]>>[0]) { this.lines.onSearch(event); }
	onLineNext() { this.lines.onNext(); }
	onLineAddFree() { this.lines.onAddFree(); }
	onLineReprice() { void this.lines.onReprice(); }
	onLineDrop(event: Parameters<PurchaseLines["onDrop"]>[0]) { this.lines.onDrop(event); }
	onLineChange() { this.lines.onChange(); }
	onLineDetail(event: ListItemBase$PressEvent) { this.lines.onDetail(event); }
	onItemDetail(event: ListItemBase$PressEvent) { this.lines.openStored(this.row<PurchaseItem>(event.getSource()).id); }
	onLineMenu(event: Parameters<PurchaseLines["onMenu"]>[0]) { this.lines.onMenu(event); }
	onLineSave() { void this.lines.onSave(); }
	onLineDiscard() { void this.lines.onDiscard(); }

	onNavBack() { this.router().navTo("purchaseOrders"); }
	onNextInbound() { this.go("inbound_delivery", this.json("d").getProperty("/nextInbound/id") as string); }
	onSupplier() { this.go("partner", this.doc<Order>().supplierId); }
	onAgreement() { this.go("purchase_agreement", this.json("d").getProperty("/agreementId") as string); }
	async onEdit() {
		if (!(await this.lines.settled())) return;
		const before = this.order();
		await this.after(this.supply.purchaseOrder(before));
		if (this.order().id !== before.id || this.order().supplierId === before.supplierId || !this.order().items.some((i) => i.productId)) return;
		if (await this.confirm(this.text("pur.line.newSupplier"), this.text("sal.reprice"))) await this.lines.onReprice();
	}
	async onPdf() { if (await this.lines.settled()) this.open(`${R}/purchase/orders/${this.key}/pdf`); }
	/** Bestellen in einem Zug; nur über der Freigabegrenze hält die Bestellung davor an */
	async onSubmit() {
		if (!(await this.lines.settled()) || !(await this.confirm(this.text("pur.po.submitConfirm"), this.text("pur.po.order")))) return;
		await this.change(() => this.act("submit"));
		if (this.order().status === "approved") await this.change(() => this.act("order"));
	}
	onApprove() {
		const own = this.doc<Order>().createdBy === this.session().displayName;
		void this.after(this.supply.reason(this.text("pur.po.approve"), (note) => this.act("approve", { note }), { required: false, label: "pur.approvalNote", warning: own ? this.text("pur.selfApproval") : undefined }));
	}
	onReject() { void this.after(this.supply.reason(this.text("pur.po.reject"), (reason) => this.act("reject", { reason }))); }
	async onPlace() { if (await this.confirm(this.text("pur.po.orderConfirm"), this.text("pur.po.order"))) await this.change(() => this.act("order")); }
	async onMail() { if (await mailOrder(this, this.order())) await this.reload(); }
	async onRevise() { if (await this.confirm(this.text("pur.po.reviseConfirm"), this.text("pur.po.revise"))) await this.change(() => this.act("revise")); }
	async onCancel() {
		await this.after(this.supply.reason(this.text("pur.po.cancel"), (reason) => this.act("cancel", { reason })));
		// Wer die Bestellung bekommen hat, soll auch das Storno erfahren
		if (owesCancellation(this.order().status, this.order().mails)) await this.onMail();
	}
	onOffer() { this.router().navTo("purchaseAgreement", { id: this.json("d").getProperty("/agreementOffers/0/id") as string }); }
	onClose() { void this.after(this.supply.reason(this.text("pur.po.closeRest"), (reason) => this.act("close-items", { reason }), { hint: "pur.po.closeHint" })); }
	onCloseSelected() {
		const table = this.byId("items") as Table, itemIds = table.getSelectedItems().map((i) => this.row<PurchaseItem>(i)).filter((i) => !zero(i.open)).map((i) => i.id);
		if (!itemIds.length) { this.showError(new ApiError(422, "", this.text("pur.po.selectOpen"))); return; }
		void this.after(this.supply.reason(this.text("pur.po.closeSelected"), (reason) => this.act("close-items", { reason, itemIds }), { hint: "pur.po.closeHint" }).then((ok) => { if (ok) table.removeSelections(true); return ok; }));
	}
	/** Link, über den der Lieferant seine Lieferung selbst meldet */
	async onSupplierLink() {
		let url = "";
		if (await this.run(async () => { ({ url } = await request<{ url: string }>("POST", `${R}/purchase/orders/${this.key}/supplier-link`, {})); }))
			await showUrl(this, { title: this.text("pur.notice.link"), label: this.text("pur.notice.for", [this.order().supplierName]), url, hint: this.text("pur.notice.hint") });
	}
	async onAnnounce() { const id = await this.supply.inbound(this.key); if (id) this.router().navTo("inboundDelivery", { id }); }
	async onReceive() { const id = await this.supply.receipt(this.key); if (id) this.router().navTo("goodsReceipt", { id }); }
	async onInvoice() { const id = await this.supply.invoice(undefined, { supplierId: this.doc<Order>().supplierId }); if (id) this.router().navTo("supplierInvoice", { id }); }
	onConfirmation() {
		const o = this.doc<Order>();
		const fields: LineField[] = [{ name: "orderedText", label: "pur.ordered", type: "info" }, { name: "quantity", label: "pur.confirmedQuantity", type: "number" }, { name: "on", label: "pur.confirmedOn", type: "date" }, { name: "price", label: "pur.confirmedPrice", type: "number" }];
		void this.after(openRecord(this, {
			title: `${this.text("pur.po.confirm")}: ${o.number}`, wide: true,
			data: { confirmationNumber: o.confirmationNumber, confirmedOn: o.confirmedOn ?? "", announcedOn: o.announcedOn ?? "", items: o.items.map((i) => ({ id: i.id, position: i.position, name: i.name, orderedText: `${this.sf.amount(i.quantity, i.unit)} · ${this.sf.price(i.unitPrice)}`, quantity: toInput(i.confirmedQuantity ?? i.quantity), on: i.confirmedOn ?? "", price: toInput(i.confirmedPrice ?? i.unitPrice, 2) })) },
			fields: [{ name: "confirmationNumber", label: "pur.confirmationNumber", maxLength: 100 }, { name: "confirmedOn", label: "pur.confirmedOn", type: "date" }, { name: "announcedOn", label: "pur.announcedOn", type: "date" }],
			extra: [linesEditor(this, { path: "items", title: "positions", heading: "{r>position}. {r>name}", fields })],
			save: (v) => request("PUT", `${R}/purchase/orders/${o.id}/confirmation`, {
				confirmationNumber: v.confirmationNumber, confirmedOn: v.confirmedOn || null, announcedOn: v.announcedOn || null, items: (v.items as Record<string, string>[]).map((i) => ({ id: i.id, quantity: i.quantity ? toDecimal(i.quantity) : null, on: i.on || null, price: i.price ? toDecimal(i.price) : null }))
			}, etag(o.version))
		}));
	}
	/** Rücksendung an den Lieferanten */
	async onReturn() {
		const o = this.doc<Order>(), operationId = newId(), items = o.items.filter((i) => i.stocked && toInput(i.received) !== toInput(i.returned));
		let places: Option[] = [], id = "";
		if (!(await this.run(async () => { places = await this.supply.locations(); }))) return;
		const fields: LineField[] = [
			{ name: "receivedText", label: "pur.received", type: "info" }, { name: "quantity", label: "pur.returnQuantity", type: "number", required: true }, { name: "locationId", label: "pur.from", type: "select", options: places, required: true }, { name: "state", label: "pur.stateLabel", type: "select", options: this.options("pur.state.", ["defective", "blocked", "available"]) },
			{ name: "serials", label: "pur.serials", type: "area", scan: true, required: true, wide: true, hint: "pur.serialsHint", maxLength: 20000, visible: "${r>tracking} === 'serial'" }, { name: "batchNumber", label: "pur.batch", required: true, visible: "${r>tracking} === 'batch'" }, { name: "reason", label: "pur.reason", required: true, wide: true }
		];
		const saved = await openRecord(this, {
			title: `${this.text("pur.supplierReturn")}: ${o.number}`, saveText: this.text("pur.book"), wide: true,
			data: { replacement: true, supplierNote: "", options: lineOptions("items", fields), items: items.map((i) => ({ ...i, receivedText: this.sf.amount(i.received, i.unit), quantity: items.length === 1 ? "1" : "0", locationId: places[0]?.key ?? "", state: "defective", serials: "", batchNumber: "", reason: "" })) },
			fields: [{ name: "replacement", label: "pur.replacement", type: "check", hint: "pur.replacementHint" }, { name: "supplierNote", label: "pur.returnNote", maxLength: 100 }],
			extra: [linesEditor(this, { path: "items", title: "positions", heading: "{r>position}. {r>name}", fields })],
			save: async (v) => {
				const used = (v.items as Record<string, string>[]).map((x, index) => ({ x, index })).filter(({ x }) => !["", "0"].includes(toDecimal(x.quantity)));
				if (!used.length) throw new ApiError(422, "VALIDATION", this.text("pur.noQuantity"));
				await this.supply.mapped(used.map((u) => u.index), async () => {
					id = (await request<{ id: string }>("POST", `${R}/purchase/orders/${o.id}/returns`, { operationId, replacement: v.replacement, supplierNote: v.supplierNote, items: used.map(({ x }) => ({
						orderItemId: x.id, quantity: toDecimal(x.quantity), locationId: x.locationId, state: x.state, reason: x.reason, ...(x.tracking === "serial" ? { serials: splitSerials(x.serials) } : {}), ...(x.tracking === "batch" ? { batch: { number: x.batchNumber } } : {})
					})) })).id;
				});
			}
		});
		if (saved) this.router().navTo("goodsReceipt", { id });
	}
}
