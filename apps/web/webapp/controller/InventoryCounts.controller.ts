import inventoryFormatter from "../model/inventoryFormatter";
import { startCount } from "../service/InventoryDialogs";
import SupplyList from "./SupplyList";

/**
 * Inventuren bei Kunden.
 * @namespace nexora.web.controller
 */
export default class InventoryCounts extends SupplyList {
	inv = inventoryFormatter;

	onInit() {
		this.start({
			list: "inventory-counts", route: "inventoryCounts",
			fields: [this.search, { key: "partner", label: "partner", kind: "partner", path: "PartnerID" }, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("inv.count.", ["open", "closed", "cancelled"]) }],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "PartnerName", label: "partner" }]
		}, "inventoryCount");
		this.onShown("inventoryCounts", () => { this.list.refresh(); return Promise.resolve(); });
	}
	onNavBack() { this.router().navTo("assets"); }
	async onCreate() { const id = await startCount(this); if (id) this.router().navTo("inventoryCount", { id }); }
}
