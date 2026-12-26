import type { Inbound } from "../model/supplyTypes";
import SupplyBase from "./SupplyBase";

/**
 * Anlieferung: vom Lieferanten angekündigte Ware zu einer Bestellung. Bestand entsteht erst mit dem Wareneingang.
 * @namespace nexora.web.controller
 */
export default class InboundDelivery extends SupplyBase {
	onInit() { this.page("inboundDelivery", "purchase/inbound", (d: Inbound) => ({ mayChange: this.may("stock.write") && d.status === "announced" }), "inbound_delivery"); }
	onNavBack() { this.router().navTo("receiving"); }
	onOrder() { this.go("purchase_order", this.doc<Inbound>().orderId); }
	onOrigin() { this.go("inbound_delivery", this.doc<Inbound>().splitFromId); }
	onReceipt() { this.go("goods_receipt", this.doc<Inbound>().receiptId); }
	async onReceive() { const id = await this.supply.receipt(this.doc<Inbound>().orderId, this.key); if (id) this.router().navTo("goodsReceipt", { id }); }
	async onSplit() { const id = await this.supply.splitInbound(this.doc<Inbound>()); if (id) this.router().navTo("inboundDelivery", { id }); }
	async onEdit() { const d = this.doc<Inbound>(); if (await this.supply.inbound(d.orderId, d)) await this.reload(); }
	async onCancel() {
		const d = this.doc<Inbound>();
		if (await this.confirm(this.text("pur.inbound.cancelConfirm"), this.text("pur.inbound.cancel"))) await this.change(() => this.post(`purchase/inbound/${d.id}/cancel`, undefined, d.version));
	}
}
