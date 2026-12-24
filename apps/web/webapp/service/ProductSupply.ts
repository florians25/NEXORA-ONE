import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type BaseController from "../controller/BaseController";
import { openRecord, type Option } from "../controller/RecordDialog";
import orderFormatter from "../model/orderFormatter";
import supplyFormatter, { toDecimal, toInput } from "../model/supplyFormatter";
import type { StockProduct } from "../model/supplyTypes";
import { request } from "./Api";
import SupplyDialogs from "./SupplyDialogs";

interface Offer { ID: string; "@odata.etag": string; SupplierID: string; SupplierNumber: string; Price: number; MinimumQuantity: number; PackSize: number; LeadDays: number; Preferred: boolean }
const URL_ = "/odata/v4/ProductSuppliers";

/**
 * Bestand und Lieferanten eines Artikels für jede Artikelseite.
 * Einbau: `goods = new ProductSupply(this, () => this.load())`, Fragment "ProductSupply" laden, dann `goods.show(id)`.
 */
export default class ProductSupply {
	sf = supplyFormatter;
	of = orderFormatter;
	private readonly owner: BaseController;
	private readonly changed: () => Promise<unknown>;
	private product: StockProduct;
	constructor(owner: BaseController, changed: () => Promise<unknown>) { this.owner = owner; this.changed = changed; }

	/** Muss vor dem Laden des Fragments aufgerufen werden, damit die Bindungen ein Modell finden. */
	prepare() { this.owner.setJson("goods", { balances: [], suppliers: [] }); }
	async show(product: string | StockProduct) {
		const p = typeof product === "string" ? await request<StockProduct>("GET", `/api/v1/stock/products/${product}`) : product;
		const suppliers = this.owner.session().permissions.includes("purchase.read") ? (await request<{ value: Offer[] }>("GET", `${URL_}?$filter=ProductID eq ${p.id}&$expand=Supplier($select=Name)&$orderby=Preferred desc,Price`)).value : [];
		this.product = p;
		this.owner.json("goods").setData({ ...p, suppliers });
	}
	onTransfer = (event: Button$PressEvent) => {
		const b = event.getSource().getBindingContext("goods")!.getObject() as StockProduct["balances"][number];
		void new SupplyDialogs(this.owner).posting(this.product, { kind: "transfer", fromLocationId: b.locationId, fromState: b.state }).then((ok) => { if (ok) return this.changed(); });
	};
	onAddSupplier = () => { void this.edit(); };
	onSupplier = (event: ListItemBase$PressEvent) => { if (this.owner.session().permissions.includes("purchase.write")) void this.edit(event.getSource().getBindingContext("goods")!.getObject() as Offer); };
	private async edit(o?: Offer) {
		let suppliers: Option[] = [];
		if (!(await this.owner.run(async () => { suppliers = await new SupplyDialogs(this.owner).suppliers(); }))) return;
		const match = o && { "If-Match": o["@odata.etag"] };
		const ok = await openRecord(this.owner, {
			title: this.owner.text(o ? "pur.supplier.edit" : "pur.supplier.add"),
			data: { SupplierID: o?.SupplierID ?? "", SupplierNumber: o?.SupplierNumber ?? "", Price: toInput(o?.Price ?? "", 2), MinimumQuantity: toInput(o?.MinimumQuantity ?? "1"), PackSize: toInput(o?.PackSize ?? "1"), LeadDays: String(o?.LeadDays ?? 0), Preferred: o?.Preferred ?? false, isNew: !o },
			fields: [
				{ name: "SupplierID", label: "pur.supplier", type: "select", options: suppliers, required: true, visible: "!!${r>/isNew}" }, { name: "SupplierNumber", label: "pur.supplierNumber", maxLength: 100 }, { name: "Price", label: "pur.unitPrice", type: "number", required: true }, { name: "MinimumQuantity", label: "pur.minimumQuantity", type: "number", required: true },
				{ name: "PackSize", label: "pur.packSize", type: "number", required: true }, { name: "LeadDays", label: "pur.leadDays", type: "number" }, { name: "Preferred", label: "pur.preferred", type: "check", hint: "pur.preferredHint" }
			],
			save: (v) => {
				const body = { SupplierNumber: v.SupplierNumber, Price: toDecimal(v.Price) || "0", MinimumQuantity: toDecimal(v.MinimumQuantity), PackSize: toDecimal(v.PackSize), LeadDays: Number.parseInt(v.LeadDays as string, 10) || 0, Preferred: v.Preferred };
				return o ? request("PATCH", `${URL_}(${o.ID})`, body, match) : request("POST", URL_, { ...body, ProductID: this.product.id, SupplierID: v.SupplierID || null });
			},
			...(o ? { remove: { text: this.owner.text("delete"), action: () => request("DELETE", `${URL_}(${o.ID})`, undefined, match) } } : {})
		});
		if (ok) await this.changed();
	}
}
