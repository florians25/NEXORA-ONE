import type Table from "sap/m/Table";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { PurchaseItem, PurchaseOrder as Order } from "../model/supplyTypes";
import { ApiError, request } from "../service/Api";
import linesEditor, { lineOptions, type LineField } from "../service/LinesEditor";
import { etag, splitSerials } from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import { R } from "./OrderBase";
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
	onInit() {
		this.page("purchaseOrder", "purchase/orders", (o: Order) => ({
			nextOn: o.announcedOn ?? o.confirmedOn ?? o.expectedOn, mayReturn: o.items.some((i) => i.stocked && toInput(i.received) !== toInput(i.returned)),
			items: o.items.map((i) => {
				const x = i as PurchaseItem & { closedQuantity: string; closeReason: string };
				return {
					...i, done: zero(i.open), offer: i.confirmedPrice && toInput(i.confirmedPrice) !== toInput(i.unitPrice) ? `${this.text("pur.confirmed")}: ${this.sf.price(i.confirmedPrice)}` : zero(i.discountPercent) ? "" : `− ${this.sf.quantity(i.discountPercent)} %`,
					dates: this.of.day(i.confirmedOn ?? i.expectedOn ?? o.confirmedOn ?? o.expectedOn), closed: zero(x.closedQuantity) ? "" : `${this.text("pur.closedRest")}: ${this.sf.quantity(x.closedQuantity)}, ${x.closeReason}`
				};
			})
		}), "purchase_order");
		const load = this.reload;
		this.reload = async () => { await load(); if (this.json("d").getProperty("/state") === "ready") void (this.approval ??= new RecordExtras(this, "purchase_order", "page", () => this.reload())).load(this.key); };
	}
	private act(path: string, body?: object) { const o = this.doc<Order>(); return this.post(`purchase/orders/${o.id}/${path}`, body, o.version); }
	onNavBack() { this.router().navTo("purchaseOrders"); }
	onSupplier() { this.go("partner", this.doc<Order>().supplierId); }
	onEdit() { void this.after(this.supply.purchaseOrder(this.doc<Order>())); }
	onPdf() { this.open(`${R}/purchase/orders/${this.key}/pdf`); }
	onSubmit() { void this.change(() => this.act("submit")); }
	onApprove() {
		const own = this.doc<Order>().createdBy === this.session().displayName;
		void this.after(this.supply.reason(this.text("pur.po.approve"), (note) => this.act("approve", { note }), { required: false, label: "pur.approvalNote", warning: own ? this.text("pur.selfApproval") : undefined }));
	}
	onReject() { void this.after(this.supply.reason(this.text("pur.po.reject"), (reason) => this.act("reject", { reason }))); }
	async onPlace() { if (await this.confirm(this.text("pur.po.orderConfirm"), this.text("pur.po.order"))) await this.change(() => this.act("order")); }
	async onRevise() { if (await this.confirm(this.text("pur.po.reviseConfirm"), this.text("pur.po.revise"))) await this.change(() => this.act("revise")); }
	onCancel() { void this.after(this.supply.reason(this.text("pur.po.cancel"), (reason) => this.act("cancel", { reason }))); }
	onClose() { void this.after(this.supply.reason(this.text("pur.po.closeRest"), (reason) => this.act("close-items", { reason }), { hint: "pur.po.closeHint" })); }
	onCloseSelected() {
		const table = this.byId("items") as Table, itemIds = table.getSelectedItems().map((i) => this.row<PurchaseItem>(i)).filter((i) => !zero(i.open)).map((i) => i.id);
		if (!itemIds.length) { this.showError(new ApiError(422, "", this.text("pur.po.selectOpen"))); return; }
		void this.after(this.supply.reason(this.text("pur.po.closeSelected"), (reason) => this.act("close-items", { reason, itemIds }), { hint: "pur.po.closeHint" }).then((ok) => { if (ok) table.removeSelections(true); return ok; }));
	}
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
			{ name: "serials", label: "pur.serials", type: "area", required: true, wide: true, hint: "pur.serialsHint", maxLength: 20000, visible: "${r>tracking} === 'serial'" }, { name: "batchNumber", label: "pur.batch", required: true, visible: "${r>tracking} === 'batch'" }, { name: "reason", label: "pur.reason", required: true, wide: true }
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
