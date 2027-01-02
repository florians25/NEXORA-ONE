import { printLabels, printPrices } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { StockProduct as Product } from "../model/supplyTypes";
import { request } from "../service/Api";
import ProductSupply from "../service/ProductSupply";
import { etag, NONE } from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import { O, R, type List } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Movement { ID: string; ProductName: string; Quantity: number }

/**
 * Bestandsseite eines Artikels.
 * @namespace nexora.web.controller
 */
export default class StockProduct extends SupplyBase {
	goods = new ProductSupply(this, () => this.reload());
	onInit() {
		this.goods.prepare();
		this.workPage("stockProduct", ["productCard", "levelCard", "planCard"], [{ id: "request", text: this.text("pur.request.create"), model: "session", path: "/can/stock_write", press: () => this.onRequest() }]);
		const section = this.work!.place("ProductSupply", "goodsHost");
		this.page("stockProduct", "stock/products", async (p: Product & { reservations: { salesDocumentId: string | null; serviceOrderId: string | null }[] }) => {
			await section;
			const [movements] = await Promise.all([request<List>("GET", `${O}/StockMovements?$filter=ProductID eq ${p.id}&$top=50`), this.goods.show(p)]);
			return { noStock: toInput(p.available) === "0", movements: movements.value, reservations: p.reservations.map((r) => ({ ...r, refId: r.salesDocumentId ?? r.serviceOrderId })), placeName: p.locationId ? (await this.supply.locations()).find((l) => l.key === p.locationId)?.text : "" };
		}, "product");
	}
	onProduct() { if (this.may("product.read")) this.router().navTo("product", { id: this.key }); }
	onPriceLabels() { void printPrices(this, [this.key]); }
	onLabel() { void printLabels(this, "products", [this.key]); }
	onNavBack() { this.router().navTo("stock"); }
	onPost() { void this.after(this.supply.posting(this.doc<Product>())); }
	onRequest() { const p = this.doc<Product>(); void this.after(this.supply.demand([{ productId: p.id, name: p.name, unit: p.unit, quantity: "1" }])); }
	async onPlanning() {
		const p = this.doc<Product>();
		let places: Option[] = [];
		if (!(await this.run(async () => { places = await this.supply.locations("Active eq true and Kind ne 'quarantine' and Kind ne 'transit'"); }))) return;
		await this.after(openRecord(this, {
			title: this.text("pur.planning.edit"), data: { minimumStock: toInput(p.minimumStock), targetStock: toInput(p.targetStock), locationId: p.locationId ?? "" },
			fields: [{ name: "minimumStock", label: "pur.minimumStock", type: "number", required: true, hint: "pur.minimumHint" }, { name: "targetStock", label: "pur.targetStock", type: "number", required: true }, { name: "locationId", label: "pur.putAway", type: "select", options: [NONE, ...places] }],
			save: (v) => request("PUT", `${R}/stock/products/${p.id}/planning`, { minimumStock: toDecimal(v.minimumStock) || "0", targetStock: toDecimal(v.targetStock) || "0", locationId: v.locationId || null }, etag(p.planningVersion))
		}));
	}
	onReverse(event: Button$PressEvent) {
		const m = this.row<Movement>(event.getSource()), operationId = newId();
		void this.after(this.supply.reason(this.text("pur.reverse"), (reason) => this.post(`stock/movements/${m.ID}/reverse`, { operationId, reason }), { hint: "pur.reverseHint" }));
	}
	onAllMovements() { this.router().navTo("stockMovements", { "?query": { q: this.json("d").getProperty("/number") as string } }); }
}
