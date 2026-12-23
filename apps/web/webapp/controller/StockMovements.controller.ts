import type { Link$PressEvent } from "sap/m/Link";
import SupplyList from "./SupplyList";

const KINDS = ["receipt", "opening", "delivery", "delivery_return", "issue_service", "issue_warranty", "issue_consumable", "issue_return", "transfer", "state_change", "reserve", "release", "supplier_return", "loss", "scrap", "inventory_gain", "inventory_loss", "custody_in", "custody_out", "reversal"];

/**
 * Bestandsjournal über alle Artikel.
 * @namespace nexora.web.controller
 */
export default class StockMovements extends SupplyList {
	onInit() {
		this.start({
			list: "stock-movements", route: "stockMovements",
			fields: [this.search, { key: "kind", label: "pur.movement", kind: "multi", path: "Kind", options: this.options("pur.kind.", KINDS) }, { key: "partner", label: "partner", kind: "partner", path: "PartnerID" }, { key: "period", label: "pur.period", kind: "period", path: "CreatedAt" }],
			sorts: [{ key: "Seq", label: "pur.newestFirst", desc: true }, { key: "ProductName", label: "pur.product" }],
			groups: [{ key: "product", label: "pur.product", path: "ProductName", text: (r) => r.getProperty("ProductName") as string }]
		});
	}
	onSerial(event: Link$PressEvent) { this.go("serial", event.getSource().getBindingContext()!.getProperty("SerialID") as string); }
	async onDocument(event: Link$PressEvent) {
		// Belegart und Kennung stehen nicht in den Spalten und werden erst beim Folgen gelesen
		const context = event.getSource().getBindingContext()! as unknown as { requestProperty(paths: string[]): Promise<string[]> };
		await this.run(async () => {
			const [type, id] = await context.requestProperty(["DocumentType", "DocumentID"]);
			if (type === "stock_document") this.router().navTo("stockProduct", { id: (await context.requestProperty(["ProductID"]))[0] });
			else this.go(type, id);
		});
	}
}
