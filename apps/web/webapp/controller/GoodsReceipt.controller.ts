import { printLabels } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import type Control from "sap/ui/core/Control";
import { createClaim } from "../service/claims";
import { newId } from "../service/Timer";

import { path } from "../service/docPage";
import SupplyBase from "./SupplyBase";

interface Receipt { id: string; kind: string; reversed: boolean; supplierId: string; orderId: string; deliveryId: string | null; reversesId: string | null; inboundId: string | null; billed: boolean | null; serialIds: string[]; items: { id: string; name: string; supplierNumber: string; manufacturerNumber: string; batch: string | null; reason: string; inspection: string; usedFor: string[]; serials: { id: string }[] }[] }

/**
 * Gebuchter Wareneingang oder Rücksendung an den Lieferanten.
 * @namespace nexora.web.controller
 */
export default class GoodsReceipt extends SupplyBase {
	onInit() {
		this.workPage("goodsReceipt", ["supplierCard", "orderCard", "infoCard"], [{ id: "invoice", text: this.text("pur.invoice.create"), model: "d", path: "/mayInvoice", press: () => void this.onInvoice() },
			{ id: "claim", text: this.text("clm.create"), model: "d", path: "/mayClaim", press: () => void this.onClaim() }]);
		this.page("goodsReceipt", "purchase/receipts", (r: Receipt) => ({
			steps: r.kind === "receipt" && !r.reversed ? this.steps(r) : null, inspected: r.items.some((i) => i.inspection !== "none"),
			items: r.items.map((i) => ({ ...i, info: [i.supplierNumber, i.manufacturerNumber && this.text("pur.mpn", [i.manufacturerNumber]), i.batch && `${this.text("pur.batch")} ${i.batch}`, i.reason].filter(Boolean).join(" · ") })),
			mayClaim: this.may("purchase.write") && r.kind === "receipt" && !r.reversed, mayInvoice: this.may("purchase.write") && r.kind === "receipt" && !r.reversed, serialIds: r.items.flatMap((i) => i.serials.map((s) => s.id)), partLabels: r.items.some((i) => i.usedFor.length) }), "goods_receipt");
	}
	private steps(r: Receipt) {
		const names = ["order", "announce", "receive", "inspect", ...(r.billed === null ? [] : ["bill"])].map((x) => this.text(`mb.in.step.${x}`)), checked = r.items.some((i) => i.inspection !== "none"), waiting = r.items.some((i) => i.inspection === "pending");
		return path(names, waiting ? 3 : r.billed ? 5 : 4, [...(r.inboundId ? [] : [1]), ...(checked ? [] : [3])]);
	}
	/** Erfasst die Rechnung des Lieferanten; seine noch nicht berechneten Positionen stehen zur Auswahl */
	private async onInvoice() { const id = await this.supply.invoice(undefined, { supplierId: this.doc<Receipt>().supplierId }); if (id) this.router().navTo("supplierInvoice", { id }); }
	/** Mangelhafte Ware dieses Eingangs beim Lieferanten reklamieren */
	private async onClaim() { this.go("claim", await createClaim(this, "supplier", { receiptId: this.key })); }
	onSupplier() { this.go("partner", this.doc<Receipt>().supplierId); }
	onProduct(event: { getSource(): Control }) { this.go("product", this.row<{ productId: string | null }>(event.getSource()).productId); }
	onNavBack() { this.router().navTo("receiving"); }
	onInbound() { this.go("inbound_delivery", this.doc<Receipt>().inboundId); }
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
