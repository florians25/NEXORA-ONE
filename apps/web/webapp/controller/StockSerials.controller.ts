import SupplyList from "./SupplyList";
import { R } from "./OrderBase";

/**
 * Seriennummern im Bestand und beim Kunden.
 * @namespace nexora.web.controller
 */
export default class StockSerials extends SupplyList {
	onInit() {
		this.setJson("ui", { selected: false });
		this.start({
			list: "stock-serials", route: "stockSerials",
			fields: [
				this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("pur.serial.", ["in_stock", "delivered", "installed", "consumed", "returned_supplier", "lost", "scrapped", "voided"]) },
				{ key: "place", label: "pur.place", kind: "select", initial: "all", path: "LocationID", options: async () => [{ key: "all", text: this.text("status.all") }, ...await this.supply.locations()] }, { key: "partner", label: "partner", kind: "partner", path: "PartnerID" }
			],
			sorts: [{ key: "Number", label: "sort.Number" }, { key: "ProductName", label: "pur.product" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }],
			groups: [{ key: "product", label: "pur.product", path: "ProductName", text: (r) => r.getProperty("ProductName") as string }, { key: "status", label: "status", path: "Status", text: (r) => this.sf.serialStatus.call(this, r.getProperty("Status") as string) }]
		}, "stockSerial");
	}
	onSelect() { this.json("ui").setProperty("/selected", this.selected().length > 0); }
	onLabels() { this.open(`${R}/stock/labels?ids=${this.selected().slice(0, 100).map((c) => c.getProperty("ID") as string).join(",")}`); }
}
