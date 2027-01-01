import type Dialog from "sap/m/Dialog";
import type SearchField from "sap/m/SearchField";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import Fragment from "sap/ui/core/Fragment";
import JSONModel from "sap/ui/model/json/JSONModel";
import orderFormatter from "../model/orderFormatter";
import { showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import type { Article } from "../service/articles";
import type OrderBase from "./OrderBase";
import { O } from "./OrderBase";
import { groupOptions, loadGroups, type ProductGroup } from "../service/productGroups";

interface Hit extends Article { Manufacturer: string; ManufacturerNumber: string; Unit: string; SalesPrice: string; Stocked: boolean; details: string; price: string; stock: string }
const LIMIT = 100, SELECT = "ID,Number,Name,Kind,Manufacturer,ManufacturerNumber,Unit,SalesPrice,Stocked";

/** Artikelsuche als Fenster: suchen, eingrenzen, einen antippen oder mehrere ankreuzen. */
export default class ArticleSearch {
	private readonly host: OrderBase;
	private readonly filter: string;
	private readonly model = new JSONModel({ term: "", group: "", groups: [], hits: [], more: "", chosen: 0, busy: false, stock: false });
	private dialog: Dialog | undefined;
	private timer: ReturnType<typeof setTimeout>;
	private turn = 0;
	private done: ((articles: Article[]) => void) | undefined;

	constructor(host: OrderBase, filter: string) { this.host = host; this.filter = filter; }

	private get base() { return this.host.getView()!.createId("article"); }
	/** Liefert die gewählten Artikel; leer nach Abbruch */
	async open(term: string, multiple: boolean): Promise<Article[]> {
		if (!this.dialog) {
			this.dialog = (await Fragment.load({ id: this.base, name: "nexora.web.fragment.ArticleSearch", controller: this as never })) as Dialog;
			this.dialog.setModel(this.model, "a");
			this.host.getView()!.addDependent(this.dialog);
			void this.loadGroups();
		}
		this.model.setData({ ...(this.model.getData() as object), term, group: "", hits: [], more: "", chosen: 0, multiple, stock: this.host.session().permissions.includes("stock.read") });
		(Fragment.byId(this.base, "hits") as Table).removeSelections(true);
		this.dialog.open();
		void this.search();
		return new Promise((resolve) => { this.done = resolve; });
	}
	private tree: ProductGroup[] = [];
	private async loadGroups() {
		this.model.setProperty("/groups", [{ key: "", text: this.host.text("art.allGroups") }]);
		try {
			this.tree = await loadGroups();
			this.model.setProperty("/groups", [{ key: "", text: this.host.text("art.allGroups") }, ...groupOptions(this.tree)]);
		} catch (e) { this.host.showError(e); }
	}
	private async search() {
		const turn = ++this.turn, { term, group } = this.model.getData() as { term: string; group: string };
		this.model.setProperty("/busy", true);
		try {
			const query = new URLSearchParams({ $select: SELECT, $top: String(LIMIT), $count: "true", $orderby: "Name", $filter: `${this.filter}${group ? ` and GroupID in (${[group, ...this.tree.filter((g) => g.ParentID === group).map((g) => g.ID)].join(",")})` : ""}`, ...(term.trim() ? { $search: term.trim() } : {}) });
			const { value, "@odata.count": count } = await request<{ value: Hit[]; "@odata.count": number }>("GET", `${O}/Products?${query.toString()}`);
			const goods = value.filter((x) => x.Stocked).map((x) => x.ID), stock = new Map<string, string>();
			if (goods.length && this.model.getProperty("/stock")) {
				const rows = await request<{ value: { ID: string; Available: string }[] }>("GET", `${O}/StockProducts?${new URLSearchParams({ $select: "ID,Available", $top: String(LIMIT), $filter: `ID in (${goods.join(",")})` }).toString()}`);
				for (const x of rows.value) stock.set(x.ID, String(x.Available));
			}
			if (turn !== this.turn) return;
			(Fragment.byId(this.base, "hits") as Table).removeSelections(true);
			this.model.setProperty("/chosen", 0);
			this.model.setProperty("/hits", value.map((x) => ({
				...x, details: [x.Manufacturer, x.ManufacturerNumber].filter(Boolean).join(" · "), price: orderFormatter.money(String(x.SalesPrice)), stock: stock.has(x.ID) ? `${showDecimal(stock.get(x.ID)!)} ${x.Unit}` : ""
			})));
			this.model.setProperty("/more", Number(count) > value.length ? this.host.text("art.more", [String(value.length), String(count)]) : "");
		} catch (e) { if (turn === this.turn) this.host.showError(e); } finally { if (turn === this.turn) this.model.setProperty("/busy", false); }
	}
	private table() { return Fragment.byId(this.base, "hits") as Table; }
	private finish(articles: Article[]) {
		const { done } = this;
		this.done = undefined;
		this.dialog!.close();
		done?.(articles);
	}
	onLive = (event: SearchField$LiveChangeEvent) => {
		const field: SearchField = event.getSource();
		clearTimeout(this.timer);
		this.timer = setTimeout(() => { this.model.setProperty("/term", field.getValue()); void this.search(); }, 250);
	};
	/** Eingabetaste im Suchfeld: Bleibt genau ein Treffer, ist er gemeint. */
	onSearch = async () => {
		clearTimeout(this.timer);
		await this.search();
		const hits = this.model.getProperty("/hits") as Hit[];
		if (hits.length === 1 && this.model.getProperty("/term")) this.finish(hits);
	};
	onGroup = () => { void this.search(); };
	onSelection = () => { this.model.setProperty("/chosen", this.table().getSelectedItems().length); };
	onPick = (event: ListItemBase$PressEvent) => { this.finish([(event.getSource() as Control).getBindingContext("a")!.getObject() as Hit]); };
	onTake = () => { this.finish(this.table().getSelectedItems().map((i) => i.getBindingContext("a")!.getObject() as Hit)); };
	onCancel = () => { this.finish([]); };
	onClosed = () => { this.turn++; clearTimeout(this.timer); this.done?.([]); this.done = undefined; };
}
