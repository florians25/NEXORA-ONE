import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { request } from "../service/Api";
import ContractBase, { R, type List } from "./ContractBase";

const DEFAULTS: Record<string, string> = { q: "", open: "true", sort: "invoiceDate" };
interface Item { id: string; open: string; drafted: string; supplierName: string; invoiceDate: string }
const zero = (value: string) => Number(value) === 0;

/**
 * @namespace nexora.web.controller
 */
export default class CostAllocations extends ContractBase {
	onInit() {
		this.setJson("x", { ...DEFAULTS, value: [], openTotal: null, openCount: 0, drafts: "0" });
		this.json("x").setSizeLimit(300);
		this.router().getRoute("costAllocations")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			this.patchModel("x", Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, query[k] ?? DEFAULTS[k]])));
			void this.load();
		});
	}
	private async load() {
		const { q, open, sort } = this.json("x").getData() as Record<string, string>;
		this.json("x").setProperty("/busy", true);
		try {
			const [{ value }, pending] = await Promise.all([request<List<Item>>("GET", `${R}/cost-allocations/items?${new URLSearchParams({ ...(q ? { q } : {}), ...(open === "all" ? {} : { open }) }).toString()}`), request<List<Item>>("GET", `${R}/cost-allocations/items?open=true`)]);
			const by = (a: Item, b: Item) => (sort === "supplierName" ? a.supplierName.localeCompare(b.supplierName) : sort === "open" ? Number(b.open) - Number(a.open) : b.invoiceDate.localeCompare(a.invoiceDate));
			// Summe in Cent, damit keine Rundung entsteht
			const cents = pending.value.reduce((n, i) => n + BigInt(i.open.replace(".", "")), 0n), digits = String(cents < 0n ? -cents : cents).padStart(3, "0");
			this.patchModel("x", {
				value: value.sort(by).map((i) => ({ ...i, isOpen: !zero(i.open) })), openCount: pending.value.length, openTotal: `${cents < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`,
				drafts: String(pending.value.filter((i) => !zero(i.drafted)).length)
			});
		} catch (e) { this.showError(e); }
		this.json("x").setProperty("/busy", false);
	}
	onFilter() {
		const data = this.json("x").getData() as Record<string, string>;
		this.router().navTo("costAllocations", { "?query": Object.fromEntries(Object.keys(DEFAULTS).filter((k) => data[k] !== DEFAULTS[k]).map((k) => [k, data[k]])) }, true);
	}
	onReset() { this.router().navTo("costAllocations", {}, true); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("costAllocation", { id: event.getSource().getBindingContext("x")!.getProperty("id") as string }); }
}
