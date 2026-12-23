import { request } from "../service/Api";
import { R } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyList from "./SupplyList";

/**
 * Inventuren.
 * @namespace nexora.web.controller
 */
export default class StockCounts extends SupplyList {
	onInit() {
		this.start({
			list: "stock-counts", route: "stockCounts", fields: [this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("pur.count.", ["open", "posted", "cancelled"]) }],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "LocationCode", label: "pur.place" }]
		}, "stockCount");
		this.onShown("stockCounts", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onCreate() {
		let places: Option[] = [], id = "";
		if (!(await this.run(async () => { places = await this.supply.locations(); }))) return;
		const saved = await openRecord(this, {
			title: this.text("pur.count.create"), saveText: this.text("create"), data: { locationId: places[0]?.key ?? "", blind: true, note: "" },
			fields: [{ name: "locationId", label: "pur.place", type: "select", options: places, required: true }, { name: "blind", label: "pur.countKind", type: "check", hint: "pur.countBlind" }, { name: "note", label: "pur.note", type: "area" }],
			save: async (v) => { id = (await request<{ id: string }>("POST", `${R}/stock/counts`, { locationId: v.locationId, blind: v.blind, note: v.note })).id; }
		});
		if (saved) this.router().navTo("stockCount", { id });
	}
}
