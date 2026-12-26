import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { request } from "../service/Api";
import { editSpare, type Spare } from "../service/SparePartForm";
import { R } from "./OrderBase";
import SupplyList from "./SupplyList";

/**
 * Ersatzteilkatalog mit passenden Gerätemodellen und Alternativen.
 * @namespace nexora.web.controller
 */
export default class SpareParts extends SupplyList {
	onInit() {
		this.start({
			list: "spare-parts", route: "spareParts",
			fields: [this.search, { key: "state", label: "status", kind: "select", initial: "active", options: [{ key: "active", text: this.text("rep.activeParts") }, { key: "all", text: this.text("status.all") }], filter: ([v]) => (v === "active" ? new Filter("Active", FilterOperator.EQ, true) : undefined) },
				{ key: "empty", label: "rep.withoutStock", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Available", FilterOperator.LE, 0) : undefined) }],
			sorts: [{ key: "Name", label: "name" }, { key: "Category", label: "rep.category" }, { key: "Available", label: "rep.available" }], groups: [{ key: "category", label: "rep.category", path: "Category", text: (r) => (r.getProperty("Category") as string) || "–" }]
		});
		this.onShown("spareParts", () => { this.list.refresh(); return Promise.resolve(); });
	}
	onCreate() { void this.edit(); }
	onOpenPart(event: ListItemBase$PressEvent) {
		const id = event.getSource().getBindingContext()!.getProperty("ID") as string;
		void this.run(async () => {
			const spare = await request<Spare>("GET", `${R}/spare-parts/${id}`);
			if (this.may("product.write")) await this.edit(spare);
			else { this.setJson("s", spare); await this.openDialog("SparePart"); }
		});
	}
	private async edit(spare?: Spare) { if (await editSpare(this, spare)) { this.toast(); this.list.refresh(); } }
}
