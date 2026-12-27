import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SupplyList from "./SupplyList";

/**
 * Kundenaufträge aus Sicht des Lagers: was ist lieferbar, was fehlt.
 * @namespace nexora.web.controller
 */
export default class Fulfilments extends SupplyList {
	onInit() {
		const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);
		const states: Record<string, () => Filter[]> = {
			open: () => [eq("Status", "open"), new Filter("OpenItems", FilterOperator.GT, 0)], ready: () => [eq("Status", "open"), eq("Ready", true)], uncovered: () => [eq("Status", "open"), eq("Uncovered", true)], done: () => [eq("OpenItems", 0)]
		};
		this.start({
			list: "fulfilments", route: "fulfilments",
			fields: [this.search, { key: "state", label: "status", kind: "select", initial: "open", options: this.choice("pur.ff.state.", Object.keys(states)), filter: ([v]) => states[v]?.() }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }],
			sorts: [{ key: "DeliveryDate", label: "pur.wishedOn" }, { key: "Number", label: "sort.Number", desc: true }, { key: "PartnerName", label: "customer" }],
			groups: [{ key: "partner", label: "customer", path: "PartnerName", text: (r) => r.getProperty("PartnerName") as string }]
		}, "fulfilment");
		this.onShown("fulfilments", () => { this.list.refresh(); return Promise.resolve(); });
	}
	async onDirect() { const id = await this.supply.direct(); if (id) this.router().navTo("delivery", { id }); }
}
