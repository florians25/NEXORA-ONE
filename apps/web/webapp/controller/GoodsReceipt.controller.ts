import { printLabels } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import type Control from "sap/ui/core/Control";
import { createClaim } from "../service/claims";
import { newId } from "../service/Timer";

import SupplyBase from "./SupplyBase";

interface Receipt { id: string; kind: string; reversed: boolean; supplierId: string; orderId: string; deliveryId: string | null; reversesId: string | null; serialIds: string[]; items: { id: string; name: string; usedFor: string[]; serials: { id: string }[] }[] }

/**
 * Gebuchter Wareneingang oder Rücksendung an den Lieferanten.
 * @namespace nexora.web.controller
 */
export default class GoodsReceipt extends SupplyBase {
	onInit() {
		this.workPage("goodsReceipt", ["supplierCard", "infoCard"], [{ id: "invoice", text: this.text("pur.invoice.create"), model: "d", path: "/mayInvoice", press: () => void this.onInvoice() },
			{ id: "claim", text: this.text("clm.create"), model: "d", path: "/mayClaim", press: () => void this.onClaim() }]);
		this.page("goodsReceipt", "purchase/receipts", (r: Receipt) => ({ mayClaim: this.may("purchase.write") && r.kind === "receipt" && !r.reversed, mayInvoice: this.may("purchase.write") && r.kind === "receipt" && !r.reversed, serialIds: r.items.flatMap((i) => i.serials.map((s) => s.id)), partLabels: r.items.some((i) => i.usedFor.length) }), "goods_receipt");
	}
	/** Erfasst die Rechnung des Lieferanten; seine noch nicht berechneten Positionen stehen zur Auswahl */
	private async onInvoice() { const id = await this.supply.invoice(undefined, { supplierId: this.doc<Receipt>().supplierId }); if (id) this.router().navTo("supplierInvoice", { id }); }
	/** Mangelhafte Ware dieses Eingangs beim Lieferanten reklamieren */
	private async onClaim() { this.go("claim", await createClaim(this, "supplier", { receiptId: this.key })); }
	onSupplier() { this.go("partner", this.doc<Receipt>().supplierId); }
	onProduct(event: { getSource(): Control }) { this.go("product", this.row<{ productId: string | null }>(event.getSource()).productId); }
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
