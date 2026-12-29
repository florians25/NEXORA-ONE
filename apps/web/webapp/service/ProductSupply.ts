import Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import FlexBox from "sap/m/FlexBox";
import Input from "sap/m/Input";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import CustomData from "sap/ui/core/CustomData";
import InvisibleText from "sap/ui/core/InvisibleText";
import type Context from "sap/ui/model/Context";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Option } from "../controller/RecordDialog";
import orderFormatter from "../model/orderFormatter";
import supplyFormatter, { toDecimal, toInput } from "../model/supplyFormatter";
import type { StockProduct } from "../model/supplyTypes";
import { request } from "./Api";
import { block } from "./formBlocks";
import SupplyDialogs, { etag } from "./SupplyDialogs";

interface Tier { minQuantity: string; price: string }
interface Offer {
	id: string; version: number; supplierId: string; supplier: string; supplierNumber: string; supplierName: string; price: string; minimumQuantity: string; packSize: string; leadDays: number; validTo: string | null; expired: boolean; website: string; note: string; preferred: boolean; blocked: boolean;
	tiers: Tier[]; lastOrderId: string | null; lastNumber: string | null; lastOn: string | null; lastPrice: string | null;
}
interface Product { id: string; name: string; unit: string; stocked: boolean }

/** Staffelpreise im Lieferantendialog: ab Menge, Einzelpreis */
function tierTable(owner: BaseController): Control {
	const text = (key: string) => owner.text(key), title = new Title({ text: text("pur.tiers"), level: "H3", titleStyle: "H5" }), from = new InvisibleText({ text: text("pur.tierFrom") }), price = new InvisibleText({ text: text("pur.tierPrice") });
	const list = (event: { getSource(): Control }) => { const model = event.getSource().getModel("r") as JSONModel; return { model, tiers: model.getProperty("/tiers") as Tier[] }; };
	const table = new Table({
		ariaLabelledBy: [title], noDataText: text("pur.noTiers"),
		columns: [new Column({ header: new Text({ text: text("pur.tierFrom") }) }), new Column({ header: new Text({ text: text("pur.tierPrice") }) }), new Column({ width: "3.5rem", header: new InvisibleText({ text: text("action") }) })],
		items: { path: "r>/tiers", templateShareable: false, factory: (_id: string, context: Context) => {
			const index = Number(context.getPath().split("/").pop()), field = (name: string, label: InvisibleText) => new Input({ value: `{r>${name}}`, textAlign: "End", ariaLabelledBy: [label], customData: [new CustomData({ key: "field", value: `tiers/${index}/${name}` })] });
			return new ColumnListItem({ vAlign: "Middle", cells: [field("minQuantity", from), field("price", price), new Button({ icon: "sap-icon://delete", type: "Transparent", tooltip: text("pur.tierRemove"), press: (event) => { const { model, tiers } = list(event); model.setProperty("/tiers", tiers.filter((_t, i) => i !== index)); } })] });
		} }
	});
	table.addStyleClass("salLines nxForm");
	const bar = new FlexBox({ renderType: "Bare", items: [title, new Button({ text: text("pur.tierAdd"), type: "Transparent", press: (event) => { const { model, tiers } = list(event); model.setProperty("/tiers", [...tiers, { minQuantity: "", price: "" }]); } }).addStyleClass("salEnd")] });
	bar.addStyleClass("salEditBar");
	const box = new VBox({ renderType: "Bare", items: [from, price, bar, table] });
	box.addStyleClass("nxStack sapUiSmallMarginBeginEnd purEditor");
	return box;
}

/**
 * Bestand und Lieferanten eines Artikels für jede Artikelseite; ohne Lagerführung nur die Lieferanten.
 * Einbau: `goods = new ProductSupply(this, () => this.load())`, Fragment "ProductSupply" laden, dann `goods.show(…)`.
 */
export default class ProductSupply {
	sf = supplyFormatter;
	of = orderFormatter;
	private readonly owner: BaseController;
	private readonly changed: () => Promise<unknown>;
	private product: Product;
	private stock: StockProduct | undefined;
	constructor(owner: BaseController, changed: () => Promise<unknown>) { this.owner = owner; this.changed = changed; }
	private may(permission: string) { return this.owner.session().permissions.includes(permission); }

	/** Muss vor dem Laden des Fragments aufgerufen werden, damit die Bindungen ein Modell finden. */
	prepare() { this.owner.setJson("goods", { balances: [], suppliers: [] }); }
	async show(product: Product | StockProduct) {
		const known = "balances" in product ? product : undefined, stocked = !!known || (product as Product).stocked;
		this.stock = known ?? (stocked && this.may("stock.read") ? await request<StockProduct>("GET", `/api/v1/stock/products/${product.id}`) : undefined);
		this.product = { id: product.id, name: product.name, unit: product.unit, stocked };
		const suppliers = this.may("purchase.read") ? (await request<{ value: Offer[] }>("GET", `/api/v1/products/${product.id}/suppliers`)).value : [];
		this.owner.json("goods").setData({
			balances: [], ...this.stock, ...this.product, title: this.owner.text(this.stock ? "pur.stockSuppliers" : "pur.inq.suppliers"), hasStock: !!this.stock,
			suppliers: suppliers.map((s) => ({
				...s, tierText: s.tiers.map((t) => this.owner.text("pur.tierText", [this.sf.quantity(t.minQuantity), this.sf.price(t.price)])).join(" · "),
				status: this.owner.text(s.blocked ? "pur.supplier.blocked" : s.expired ? "pur.supplier.expired" : s.preferred ? "pur.supplier.main" : "pur.supplier.usable"), statusState: s.blocked ? "Error" : s.expired ? "Warning" : s.preferred ? "Success" : "None"
			}))
		});
	}
	onTransfer = (event: Button$PressEvent) => {
		const b = event.getSource().getBindingContext("goods")!.getObject() as StockProduct["balances"][number];
		void new SupplyDialogs(this.owner).posting(this.stock!, { kind: "transfer", fromLocationId: b.locationId, fromState: b.state }).then((ok) => { if (ok) return this.changed(); });
	};
	onAddSupplier = () => { void this.edit(); };
	onSupplier = (event: ListItemBase$PressEvent) => { if (this.may("purchase.write")) void this.edit(event.getSource().getBindingContext("goods")!.getObject() as Offer); };
	onLastOrder = (event: { getSource(): Control }) => { this.owner.router().navTo("purchaseOrder", { id: (event.getSource().getBindingContext("goods")!.getObject() as Offer).lastOrderId! }); };
	private async edit(o?: Offer) {
		const text = (key: string) => this.owner.text(key), all = (this.owner.json("goods").getProperty("/suppliers") as Offer[]).map((s) => s.supplierId), { id } = this.product;
		let suppliers: Option[] = [];
		if (!o && !(await this.owner.run(async () => { suppliers = (await new SupplyDialogs(this.owner).suppliers()).filter((s) => !all.includes(s.key)); }))) return;
		const ok = await openRecord(this.owner, {
			title: o ? o.supplier : text("pur.supplier.add"), wide: true,
			data: {
				supplierId: "", supplierNumber: o?.supplierNumber ?? "", supplierName: o?.supplierName ?? "", price: toInput(o?.price ?? "", 2), minimumQuantity: toInput(o?.minimumQuantity ?? "1"), packSize: toInput(o?.packSize ?? "1"), leadDays: String(o?.leadDays ?? 0), validTo: o?.validTo ?? "", website: o?.website ?? "",
				note: o?.note ?? "", standing: o?.blocked ? "blocked" : (o ? o.preferred : !all.length) ? "main" : "usable", takePrice: false, tiers: (o?.tiers ?? []).map((t) => ({ minQuantity: toInput(t.minQuantity), price: toInput(t.price, 2) }))
			},
			fields: [
				...block("pur.supplier", [...(o ? [] : [{ name: "supplierId", label: "pur.supplier", type: "select" as const, options: suppliers, required: true }]), { name: "standing", label: "pur.supplier.standing", type: "select", options: ["main", "usable", "blocked"].map((key) => ({ key, text: text(`pur.supplier.${key}`) })) },
				{ name: "supplierNumber", label: "pur.supplierNumber", maxLength: 100 }, { name: "supplierName", label: "pur.supplierName", maxLength: 200 }, { name: "website", label: "pur.supplierWebsite", maxLength: 500 }]),
				...block("mb.terms", [{ name: "price", label: "pur.unitPrice", type: "number", required: true, hint: "pur.basePriceHint" }, { name: "validTo", label: "pur.priceValidTo", type: "date" },
				{ name: "minimumQuantity", label: "pur.minimumQuantity", type: "number", required: true }, { name: "packSize", label: "pur.packSize", type: "number", required: true, hint: "pur.packHint" }, { name: "leadDays", label: "pur.leadDays", type: "number" }]), ...block("mb.notes", [{ name: "note", label: "pur.internalNote", type: "area" },
				...(this.may("product.write") ? [{ name: "takePrice", label: "pur.takePrice", type: "check" as const, hint: "pur.takePriceHint" }] : [])])
			],
			extra: [tierTable(this.owner)],
			save: (v) => {
				const supplierId = o?.supplierId ?? (v.supplierId as string);
				if (!supplierId) throw new SupplyDialogs(this.owner).invalid("supplierId");
				return request("PUT", `/api/v1/products/${id}/suppliers/${supplierId}`, {
					supplierNumber: v.supplierNumber, supplierName: v.supplierName, price: toDecimal(v.price) || "0", minimumQuantity: toDecimal(v.minimumQuantity), packSize: toDecimal(v.packSize), leadDays: Number.parseInt(v.leadDays as string, 10) || 0, validTo: v.validTo || null, website: v.website, note: v.note,
					preferred: v.standing === "main", blocked: v.standing === "blocked", takePrice: v.takePrice, tiers: (v.tiers as Tier[]).filter((t) => t.minQuantity.trim() || t.price.trim()).map((t) => ({ minQuantity: toDecimal(t.minQuantity), price: toDecimal(t.price) }))
				}, etag(o?.version ?? 0));
			},
			...(o ? { remove: { text: text("pur.supplier.remove"), action: () => request("DELETE", `/odata/v4/ProductSuppliers(${o.id})`, undefined, etag(o.version)) } } : {})
		});
		if (ok) await this.changed();
	}
}
