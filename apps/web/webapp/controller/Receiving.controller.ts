import type { Button$PressEvent } from "sap/m/Button";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { request } from "../service/Api";
import { R } from "./OrderBase";
import SupplyList from "./SupplyList";

/**
 * Arbeitsplatz Wareneingang: erwartete Bestellungen, offene Prüfungen, gebuchte Eingänge. Ohne Preise.
 * @namespace nexora.web.controller
 */
export default class Receiving extends SupplyList {
	private readonly load = async () => {
		const [expected, inspections] = await Promise.all([request<{ value: object[] }>("GET", `${R}/purchase/receivable`), request<{ value: object[] }>("GET", `${R}/purchase/inspections`)]);
		this.json("in").setData({ expected: expected.value, inspections: inspections.value });
	};
	protected reload = async () => { await this.run(this.load); this.list.refresh(); };
	onInit() {
		this.setJson("in", { expected: [], inspections: [] });
		this.start({
			list: "receiving", route: "receiving",
			fields: [this.search, { key: "kind", label: "pur.kindLabel", kind: "select", initial: "all", path: "Kind", options: this.choice("pur.receiptKind.", ["receipt", "return", "reversal"]) }, { key: "pending", label: "pur.onlyPending", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Pending", FilterOperator.GT, 0) : undefined) }],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "DeliveredOn", label: "pur.deliveredOn", desc: true }, { key: "SupplierName", label: "pur.supplier" }],
			groups: [{ key: "supplier", label: "pur.supplier", path: "SupplierName", text: (r) => r.getProperty("SupplierName") as string }]
		}, "goodsReceipt");
		this.onShown("receiving", async () => { this.list.refresh(); await this.load(); });
	}
	async onReceive(event: Button$PressEvent) {
		const id = await this.supply.receipt(this.row<{ id: string }>(event.getSource(), "in").id);
		if (id) this.router().navTo("goodsReceipt", { id });
	}
	onInspect(event: Button$PressEvent) { void this.after(this.supply.inspect(this.row<{ id: string; name: string }>(event.getSource(), "in"), !!event.getSource().data("passed"))); }
}
