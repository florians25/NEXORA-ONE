import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type ListBinding from "sap/ui/model/ListBinding";
import { editPrice } from "./ProductForm";
import type { Option } from "./RecordDialog";
import type { Row } from "./SalesBase";
import { editPriceList } from "./SalesSettingsForms";
import SalesObject from "./SalesObject";

/**
 * @namespace nexora.web.controller
 */
export default class PriceList extends SalesObject {
	onInit() { this.start(["priceList"], [["audit.read", "OrderHistory"]]); }
	protected async fetch(id: string) {
		const [list, prices, history] = await Promise.all([
			this.read(`PriceLists(${id})?$expand=Customers($expand=Partner($select=ID,Name,Number))`), this.rows(`ProductPrices?$filter=PriceListID eq ${id}&$expand=Product($select=ID,Number,Name,Unit,SalesPrice)&$top=1000`), this.history(id)
		]);
		const name = (p: Row) => (p.Product as Row).Name as string;
		return { ...list, prices: prices.map((p): Row => ({ ...p, name: name(p), number: (p.Product as Row).Number })).sort((a, b) => name(a).localeCompare(name(b))), history, editable: this.may("sales.write") };
	}
	onNavBack() { this.router().navTo("salesSettings", { tab: "prices" }); }
	onEdit() { if (this.json("o").getProperty("/editable")) void editPriceList(this, this.data()).then((change) => { if (change === "removed") this.onNavBack(); else if (change) void this.load(); }); }
	async onAddPrice() {
		let products: Option[] = [];
		if (await this.run(async () => { products = (await this.rows("Products?$select=ID,Number,Name&$filter=Active eq true&$top=1000")).map((p) => ({ key: p.ID, text: `${p.Name as string} (${p.Number as string})` })); })) await this.after(editPrice(this, { PriceListID: this.id }, { products }));
	}
	onEditPrice(event: Button$PressEvent) { void this.after(editPrice(this, { PriceListID: this.id }, {}, this.rowOf<Row>(event))); }
	onSearch(event: SearchField$LiveChangeEvent) {
		const q = event.getParameter("newValue") ?? "";
		((this.byId("entries") as Table).getBinding("items") as ListBinding).filter(q ? [new Filter({ and: false, filters: ["name", "number"].map((path) => new Filter(path, FilterOperator.Contains, q)) })] : []);
	}
	onOpenProduct(event: ListItemBase$PressEvent) { this.router().navTo("product", { id: this.rowOf<Row>(event).ProductID as string }); }
	onOpenCustomer(event: ListItemBase$PressEvent) { this.router().navTo("partner", { id: this.rowOf<Row>(event).PartnerID as string }); }
}
