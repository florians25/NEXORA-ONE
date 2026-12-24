import type { Button$PressEvent } from "sap/m/Button";
import { newId } from "../service/Timer";
import { R } from "./OrderBase";
import SupplyBase from "./SupplyBase";

interface Receipt { id: string; orderId: string; deliveryId: string | null; reversesId: string | null; serialIds: string[]; items: { id: string; name: string; serials: { id: string }[] }[] }

/**
 * Gebuchter Wareneingang oder Rücksendung an den Lieferanten.
 * @namespace nexora.web.controller
 */
export default class GoodsReceipt extends SupplyBase {
	onInit() { this.page("goodsReceipt", "purchase/receipts", (r: Receipt) => ({ serialIds: r.items.flatMap((i) => i.serials.map((s) => s.id)) }), "goods_receipt"); }
	onNavBack() { this.router().navTo("receiving"); }
	onOrder() { this.go("purchase_order", this.doc<Receipt>().orderId); }
	onDelivery() { this.go("delivery", this.doc<Receipt>().deliveryId); }
	onReversed() { this.go("goods_receipt", this.doc<Receipt>().reversesId); }
	onLabels() { this.open(`${R}/stock/labels?ids=${this.doc<Receipt>().serialIds.slice(0, 100).join(",")}`); }
	onInspect(event: Button$PressEvent) { void this.after(this.supply.inspect(this.row<{ id: string; name: string }>(event.getSource()), !!event.getSource().data("passed"))); }
	onReverse() {
		const operationId = newId();
		void this.after(this.supply.reason(this.text("pur.receipt.reverse"), (reason) => this.post(`purchase/receipts/${this.key}/reverse`, { operationId, reason }), { hint: "pur.reverseHint" }));
	}
}
