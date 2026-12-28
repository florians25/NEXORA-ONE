import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { quoteActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import SalesList from "./SalesList";

/**
 * @namespace nexora.web.controller
 */
export default class Quotes extends SalesList {
	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.startList({
			list: "quotes", route: "quotes",
			fields: LISTS.quotes.fields(this, {}), sorts: LISTS.quotes.sorts(this),
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.sf.status.call(this, r.getProperty("Status") as string) }, { key: "partner", label: "customer", path: "Partner/Name", text: (r) => r.getProperty("Partner/Name") as string }]
		});
		quoteActions(this, this.list);
	}
	protected entered() {
		this.overview<{ quotes: Record<string, string | number | null> }>().then(({ quotes }) => {
			const tile = (key: string, view: string, value: string, state = "None") => ({ label: this.text(`sal.kpi.${key}`), value, hint: "", state: value !== "0" ? state : "None", view });
			this.json("kpi").setProperty("/tiles", [
				tile("drafts", "draft", String(quotes.drafts)), tile("waiting", "sent", String(quotes.waiting)), ...(quotes.value === null ? [] : [tile("waitingValue", "sent", this.sf.whole(quotes.value as string))]),
				tile("followUp", "due", String(quotes.followUp), "Warning"), tile("expiring", "expiring", String(quotes.expiring), "Warning")
			]);
		}, (e) => this.showError(e));
	}
	onKpi(event: Event) { this.list.set({ status: (event.getSource() as Control).getBindingContext("kpi")!.getProperty("view") as string }); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("quote", { id: this.rowId(event) }); }
	onCreateEstimate() { if (this.may("sales.write")) this.create({ Estimate: true }); }
	protected create(preset: { PartnerID?: string; Estimate?: boolean }) { void this.editDocument("quote", undefined, preset).then((id) => { if (id) this.router().navTo("quote", { id }); }); }
}
