import type Table from "sap/m/Table";
import MessageToast from "sap/m/MessageToast";
import { request } from "../service/Api";
import { newId } from "../service/Timer";
import { R } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyList from "./SupplyList";

interface Suggestion { productId: string; name: string; unit: string; quantity: string }

/**
 * Bedarf: Vorschläge aus dem Mindestbestand und gemeldete Bedarfe, gebündelt zu Bestellentwürfen.
 * @namespace nexora.web.controller
 */
export default class PurchaseDemand extends SupplyList {
	onInit() {
		this.setJson("in", { suggestions: [], buyer: this.may("purchase.read"), selected: false, picked: false });
		this.start({
			list: "purchase-demand", route: "purchaseDemand",
			fields: [this.search, { key: "status", label: "status", kind: "multi", initial: "open", path: "Status", options: this.options("pur.request.", ["open", "ordered", "cancelled"]) }, { key: "source", label: "pur.sourceLabel", kind: "multi", path: "Source", options: this.options("pur.source.", ["manual", "minimum_stock", "sales_order", "service_order", "repair"]) }],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "NeededOn", label: "pur.neededOn" }, { key: "Name", label: "pur.product" }],
			groups: [{ key: "supplier", label: "pur.supplier", path: "SupplierName", text: (r) => (r.getProperty("SupplierName") as string | null) ?? "–" }]
		});
		this.onShown("purchaseDemand", () => this.reload());
	}
	lead(this: PurchaseDemand, days: number | null) { return days === null || days === undefined ? "" : this.text("pur.leadText", [String(days)]); }
	protected reload = async () => {
		if (this.may("purchase.read")) await this.run(async () => { this.patchModel("in", { suggestions: (await request<{ value: Suggestion[] }>("GET", `${R}/purchase/suggestions`)).value }); });
		this.list.refresh();
		this.list.table().removeSelections(true);
		(this.byId("suggestions") as Table).removeSelections(true);
		this.patchModel("in", { selected: false, picked: false });
	};
	onSelect() { this.patchModel("in", { selected: this.selected().length > 0 }); }
	onPick() { this.patchModel("in", { picked: (this.byId("suggestions") as Table).getSelectedItems().length > 0 }); }
	onCreate() { void this.after(this.supply.demand([])); }
	onTake() {
		const rows = (this.byId("suggestions") as Table).getSelectedItems().map((i) => this.row<Suggestion>(i, "in"));
		void this.after(this.supply.demand(rows.map((r) => ({ productId: r.productId, name: r.name, unit: r.unit, quantity: r.quantity, source: "minimum_stock" })), this.text("pur.request.take")));
	}
	private openRequests() {
		const rows = this.selected().filter((c) => c.getProperty("OrderNumber") === null && c.getProperty("Status") === "open");
		if (!rows.length) MessageToast.show(this.text("pur.request.noneOpen"));
		return rows.map((c) => ({ id: c.getProperty("ID") as string, supplier: c.getProperty("SupplierName") as string | null }));
	}
	async onCollect() {
		const rows = this.openRequests(), operationId = newId();
		let suppliers: Option[] = [], orders: { id: string; number: string }[] = [];
		if (!rows.length || !(await this.run(async () => { suppliers = await this.supply.suppliers(); }))) return;
		const missing = rows.some((r) => !r.supplier);
		const saved = await openRecord(this, {
			title: this.text("pur.request.collect"), saveText: this.text("pur.po.create"), data: { supplierId: missing ? suppliers[0]?.key ?? "" : "", hint: this.text(missing ? "pur.request.missingSupplier" : "pur.request.perSupplier", [String(rows.length)]) },
			fields: [{ name: "hint", label: "pur.note", type: "strip" }, { name: "supplierId", label: "pur.supplier", type: "select", required: missing, options: [{ key: "", text: this.text("pur.request.asPlanned") }, ...suppliers] }],
			save: async (v) => { orders = (await request<{ orders: { id: string; number: string }[] }>("POST", `${R}/purchase/requests/order`, { operationId, ids: rows.map((r) => r.id), supplierId: v.supplierId || null })).orders; }
		});
		if (!saved) return;
		MessageToast.show(this.text("pur.request.created", [orders.map((o) => o.number).join(", ")]));
		if (orders.length === 1) this.router().navTo("purchaseOrder", { id: orders[0].id });
		else await this.reload();
	}
	async onInquire() {
		const rows = this.openRequests();
		if (!rows.length) return;
		const id = await this.supply.inquiry(undefined, { requestIds: rows.map((r) => r.id) });
		if (id) this.router().navTo("supplierInquiry", { id });
	}
	async onDrop() {
		const rows = this.openRequests();
		if (rows.length && await this.confirm(this.text("pur.request.dropConfirm", [String(rows.length)]), this.text("pur.request.drop"))) await this.change(() => this.post("purchase/requests/cancel", { ids: rows.map((r) => r.id) }));
	}
}
