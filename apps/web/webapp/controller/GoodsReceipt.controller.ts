import { printLabels } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import { newId } from "../service/Timer";

import SupplyBase from "./SupplyBase";

interface Receipt { id: string; orderId: string; deliveryId: string | null; reversesId: string | null; serialIds: string[]; items: { id: string; name: string; usedFor: string[]; serials: { id: string }[] }[] }

/**
 * Gebuchter Wareneingang oder Rücksendung an den Lieferanten.
 * @namespace nexora.web.controller
 */
export default class GoodsReceipt extends SupplyBase {
	onInit() { this.page("goodsReceipt", "purchase/receipts", (r: Receipt) => ({ serialIds: r.items.flatMap((i) => i.serials.map((s) => s.id)), partLabels: r.items.some((i) => i.usedFor.length) }), "goods_receipt"); }
	onNavBack() { this.router().navTo("receiving"); }
	onOrder() { this.go("purchase_order", this.doc<Receipt>().orderId); }
	onDelivery() { this.go("delivery", this.doc<Receipt>().deliveryId); }
	onReversed() { this.go("goods_receipt", this.doc<Receipt>().reversesId); }
	onLabels() { void printLabels(this, "serials", this.doc<Receipt>().serialIds); }
	/** Aufkleber mit Reparatur- und Ticketnummer für die eingetroffenen Teile */
	onPartLabels() { void printLabels(this, "receipts", [this.key]); }
	onInspect(event: Button$PressEvent) { void this.after(this.supply.inspect(this.row<{ id: string; name: string }>(event.getSource()), !!event.getSource().data("passed"))); }
	onReverse() {
		const operationId = newId();
		void this.after(this.supply.reason(this.text("pur.receipt.reverse"), (reason) => this.post(`purchase/receipts/${this.key}/reverse`, { operationId, reason }), { hint: "pur.reverseHint" }));
	}
}
