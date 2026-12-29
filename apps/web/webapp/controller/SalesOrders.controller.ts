import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import { salesOrderActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import SalesList from "./SalesList";

interface Stage { stage: string; expectedOn: string | null }

/**
 * @namespace nexora.web.controller
 */
export default class SalesOrders extends SalesList {
	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.setJson("stage", {});
		this.startList({
			list: "sales-orders", route: "salesOrders",
			fields: LISTS["sales-orders"].fields(this, {}), sorts: LISTS["sales-orders"].sorts(this),
			groups: [{ key: "partner", label: "customer", path: "Partner/Name", text: (r) => r.getProperty("Partner/Name") as string }]
		});
		salesOrderActions(this, this.list);
	}
	protected entered() {
		this.overview<{ orders: { open: number; value: string | null; overdue: number } }>().then(({ orders }) => this.json("kpi").setProperty("/tiles", [
			{ label: this.text("sal.kpi.openOrders"), value: String(orders.open), state: "None", view: "open" }, ...(orders.value === null ? [] : [{ label: this.text("sal.kpi.orderValue"), value: this.sf.whole(orders.value), state: "None", view: "open" }]),
			{ label: this.text("sal.kpi.overdueOrders"), value: String(orders.overdue), state: orders.overdue ? "Error" : "None", view: "overdue" }
		]), (e) => this.showError(e));
	}
	/** Der Stand kommt nach den Zeilen, damit die Liste nicht darauf wartet */
	onUpdated() {
		this.updateCount();
		if (!this.may("stock.read")) return;
		const known = this.json("stage"), ids = (this.byId("table") as Table).getItems().map((i) => i.getBindingContext()?.getProperty("ID") as string | undefined).filter((id): id is string => !!id);
		for (let i = 0; i < ids.length; i += 100)
			request<{ value: ({ id: string } & Stage)[] }>("GET", `/api/v1/parts-flow/orders?ids=${ids.slice(i, i + 100).join(",")}`).then(({ value }) => known.setData({ ...known.getData() as object, ...Object.fromEntries(value.map((x) => [x.id, x])) }), (e) => this.showError(e));
	}
	stageText(id: string, all: Record<string, Stage>) { const x = all?.[id]; return x ? this.text(x.stage === "ordered" && x.expectedOn ? "ord.stage.expected" : `ord.stage.${x.stage}`, [x.expectedOn ? this.of.day(x.expectedOn) : ""]) : ""; }
	stageState(id: string, all: Record<string, Stage>) { return ({ missing: "Error", requested: "Warning", draft: "Warning", ready: "Success", planned: "Success", unbilled: "Warning", invoiceDraft: "Warning", ordered: "Information", owed: "Information", paid: "Success" } as Record<string, string>)[all?.[id]?.stage ?? ""] ?? "None"; }
	onKpi(event: Event) { this.list.set({ status: (event.getSource() as Control).getBindingContext("kpi")!.getProperty("view") as string }); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("salesOrder", { id: this.rowId(event) }); }
	protected create(preset: { PartnerID?: string }) { void this.editDocument("order", undefined, preset).then((id) => { if (id) this.router().navTo("salesOrder", { id }); }); }
}
