import type { Button$PressEvent } from "sap/m/Button";
import type { Input$SuggestEvent } from "sap/m/Input";
import type ObjectPageSection from "sap/uxap/ObjectPageSection";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { R } from "./OrderBase";
import ProductSupply from "../service/ProductSupply";
import { editSpare, type Spare } from "../service/SparePartForm";
import { editPrice, editProduct, editProductDetails, typeOf } from "./ProductForm";
import { openRecord, type Option } from "./RecordDialog";
import type { Row } from "./SalesBase";
import SalesObject from "./SalesObject";
import { addToFiles } from "../service/documents";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { RecordExtras } from "../service/recordExtras";
import { addRelated } from "../service/related";
import SupplyDialogs from "../service/SupplyDialogs";
import { WorkPage } from "../service/workPage";

/**
 * @namespace nexora.web.controller
 */
export default class Product extends SalesObject {
	private custom: RecordExtras | undefined;
	private work: WorkPage;
	private parts: Promise<unknown>;
	private readonly supply = new SupplyDialogs(this);
	goods = new ProductSupply(this, () => this.load());
	onInit() {
		this.goods.prepare();
		this.setJson("calc", { partner: "", partnerName: "", quantity: "1", day: "", result: null });
		this.work = new WorkPage(this, "product", ["dataCard", "makerCard"]);
		addRelated(this, 0, [
			{ id: "request", text: this.text("pur.request.create"), model: "o", path: "/mayRequest", press: () => this.onRequest() },
			{ id: "toStock", text: this.text("mb.product.stock"), model: "o", path: "/mayStock", press: () => this.router().navTo("stockProduct", { id: this.id }) }
		]);
		this.start(["product"], []);
		this.parts = this.place();
	}
	/** Bereiche mit geschützten Bindungen erst laden, wenn das Recht besteht. */
	private async place() {
		await addFlowSection(this);
		for (const [allowed, fragment, host] of [[this.may("sales.internal"), "ProductPrices", "pricesHost"], [this.may("repair.read"), "ProductSpare", "spareHost"], [this.may("stock.read") || this.may("purchase.read"), "ProductSupply", "goodsHost"], [this.may("sales.read"), "ProductUsage", "usageHost"]] as const)
			if (allowed) await this.work.place(fragment, host);
		if (this.may("audit.read")) addToFiles(this, await this.loadFragment({ name: "nexora.web.fragment.OrderHistory", addToDependents: false }) as ObjectPageSection);
	}
	protected async fetch(id: string) {
		await this.parts;
		const internal = this.may("sales.internal");
		const [product, prices, usage, history, spare, figures] = await Promise.all([
			this.read(`Products(${id})?$expand=Group($select=Name),Successor($select=ID,Name,Number),Components($expand=Product($select=ID,Number,Name,Unit,SalesPrice,Stocked)),Bundles($expand=Bundle($select=ID,Number,Name))`),
			internal ? this.rows(`ProductPrices?$filter=ProductID eq ${id}&$expand=PriceList($select=ID,Name),Partner($select=ID,Name)`) : [],
			this.may("sales.read") ? this.rows(`SalesItems?$filter=ProductID eq ${id}&$expand=Document($expand=Partner($select=Name))&$orderby=CreatedAt desc&$top=50`) : [], this.history(id), this.may("repair.read") ? this.spareOf(id) : null, this.read(`ProductList(${id})`)
		]);
		return { ...product, type: typeOf(product), spare, margin: figures.MarginPercent ?? null, hourly: figures.HourlyPrice, prices, usage, history, bundle: product.Kind === "bundle", goods: product.Kind === "goods", editable: this.may("product.write"), internal, maySales: this.may("sales.read"), mayRepair: this.may("repair.read"), mayStock: !!product.Stocked && this.may("stock.read"), mayRequest: product.Kind === "goods" && this.may("stock.write"), costs: "PurchasePrice" in product };
	}
	protected shown() { void (this.custom ??= new RecordExtras(this, "item", "side")).load(this.id); this.patchModel("calc", { result: null, day: berlinDay() }); if (this.may("sales.internal")) void this.onCalculate(); void this.showStock().then(() => this.settle()); void this.run(() => loadDocumentFlow(this, "product", this.id)); }
	/** Lagerware beginnt mit dem Bestand, Leistungen mit dem Preis, Sets mit der Stückliste */
	private settle() { const p = this.data(); this.work.settle(p.ID, p.Kind === "bundle" ? "components" : p.Stocked ? "goods" : this.may("sales.internal") ? "prices" : "usage"); }
	private onRequest() { const p = this.data(); void this.after(this.supply.demand([{ productId: p.ID, name: p.Name as string, unit: p.Unit as string, quantity: "1" }])); }
	private async showStock() {
		const p = this.data();
		if (p.Kind !== "bundle" && (this.may("purchase.read") || (p.Stocked && this.may("stock.read")))) await this.run(() => this.goods.show({ id: p.ID, name: p.Name as string, unit: p.Unit as string, stocked: !!p.Stocked })); else this.goods.prepare();
	}
	private async spareOf(id: string): Promise<Spare | null> {
		const [row] = await this.rows(`SpareParts?$select=ID&$filter=ProductID eq ${id}`);
		return row ? request<Spare>("GET", `${R}/spare-parts/${row.ID}`) : null;
	}

	onNavBack() { this.router().navTo("products"); }
	onEdit() { if (this.json("o").getProperty("/editable")) void this.after(editProduct(this, this.data())); }

	onMoreData() { void this.after(editProductDetails(this, this.data())); }
	onSpare() { const p = this.data<Row & { spare: Spare | null }>(); void this.after(editSpare(this, p.spare ?? undefined, { id: p.ID, name: p.Name as string })); }
	onSuccessor() { this.router().navTo("product", { id: this.data().SuccessorID as string }); }
	async onCopy() {
		let id = "";
		const name = this.data().Name as string;
		if (await openRecord(this, {
			title: this.text("sal.product.copy"), saveText: this.text("sal.product.copy"), data: { name: this.text("sal.product.copyName", [name]) }, fields: [{ name: "name", label: "sal.product", required: true, maxLength: 200, hint: "sal.product.copyHint" }],
			save: async (v) => { this.needed(v, "name"); ({ id } = await request<{ id: string }>("POST", `${R}/products/${this.id}/copy`, { name: v.name })); }
		})) this.router().navTo("product", { id });
	}

	// ── Stückliste ──
	async onAddComponent() {
		let options: Option[] = [];
		const used = new Set([this.id, ...(this.data().Components as Row[]).map((c) => c.ProductID as string)]);
		if (!(await this.run(async () => { options = (await this.rows("Products?$select=ID,Number,Name&$filter=Active eq true and Kind ne 'bundle'&$top=1000")).filter((p) => !used.has(p.ID)).map((p) => ({ key: p.ID, text: `${p.Name as string} (${p.Number as string})` })); }))) return;
		await this.after(openRecord(this, {
			title: this.text("sal.addComponent"), data: { ProductID: "", Quantity: "1" },
			fields: [{ name: "ProductID", label: "sal.product", type: "select", required: true, options }, { name: "Quantity", label: "sal.quantity", type: "number", required: true }],
			save: async (v) => { this.needed(v, "ProductID", "Quantity"); await this.write("ProductComponents", { BundleID: this.id, ProductID: v.ProductID, Quantity: this.decimals(v, ["Quantity"]).Quantity }); }
		}));
	}
	onEditComponent(event: Button$PressEvent) {
		const row = this.rowOf<Row>(event);
		void this.after(openRecord(this, {
			title: (row.Product as Row).Name as string, data: { Quantity: showDecimal(row.Quantity as string) }, fields: [{ name: "Quantity", label: "sal.quantity", type: "number", required: true }],
			save: async (v) => { this.needed(v, "Quantity"); await this.write("ProductComponents", { Quantity: this.decimals(v, ["Quantity"]).Quantity }, row); },
			remove: { text: this.text("sal.removeComponent"), action: () => this.remove("ProductComponents", row) }
		}));
	}
	onOpenComponent(event: ListItemBase$PressEvent) { this.router().navTo("product", { id: this.rowOf<Row>(event).ProductID as string }); }
	onOpenBundle(event: ListItemBase$PressEvent) { this.router().navTo("product", { id: this.rowOf<Row>(event).BundleID as string }); }

	// ── Preise ──
	async onAddPrice() {
		let lists: Option[] = [];
		if (await this.run(async () => { lists = await this.pickList("PriceLists"); })) await this.after(editPrice(this, { ProductID: this.id }, { lists }));
	}
	onEditPrice(event: Button$PressEvent) { const row = this.rowOf<Row>(event); void this.after(editPrice(this, { ProductID: this.id, PriceListID: (row.PriceListID as string | null) ?? undefined, PartnerID: (row.PartnerID as string | null) ?? undefined }, {}, row)); }
	onOpenPriceOwner(event: ListItemBase$PressEvent) {
		const row = this.rowOf<Row>(event);
		if (row.PriceListID) this.router().navTo("priceList", { id: row.PriceListID as string }); else this.router().navTo("partner", { id: row.PartnerID as string });
	}
	private suggestTimer: ReturnType<typeof setTimeout>;
	onSuggestPartner(event: Input$SuggestEvent) {
		const term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.suggestTimer);
		this.suggestTimer = setTimeout(() => void this.run(async () => this.json("calc").setProperty("/partners", await this.rows(`BusinessPartners?${new URLSearchParams({ $select: "ID,Name,Number", $top: "20", ...(term ? { $search: term } : {}) }).toString()}`))), 250);
	}
	priceText(r: { unitPrice: string; discountPercent: string; net: string; source: string; label: string; customerDiscount: boolean } | null) {
		if (!r) return "";
		return [this.sf.price(r.unitPrice), !this.sf.zero(r.discountPercent) && `− ${this.sf.percent(r.discountPercent)}`, `${this.text("sal.net")} ${this.sf.money(r.net)}`, this.sf.priceKind.call(this, r.source), r.label, r.customerDiscount && this.text("sal.customerDiscount")].filter(Boolean).join(" · ");
	}
	async onCalculate() {
		const calc = this.json("calc").getData() as { partner: string; partnerName: string; quantity: string; day: string };
		await this.run(async () => {
			const { quantity } = this.decimals(calc as never, ["quantity"]);
			const query = new URLSearchParams({ productId: this.id, quantity: quantity ?? "1", ...(calc.day ? { day: calc.day } : {}), ...(calc.partner && calc.partnerName ? { partnerId: calc.partner } : {}) });
			this.json("calc").setProperty("/result", await request("GET", `${R}/sales/price?${query.toString()}`));
		});
	}
	onOpenUsage(event: ListItemBase$PressEvent) { const d = this.rowOf<Row>(event).Document as Row; this.router().navTo(d.Kind === "order" ? "salesOrder" : "quote", { id: d.ID }); }
}
