import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { leadActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import SalesList from "./SalesList";

/**
 * @namespace nexora.web.controller
 */
export default class Leads extends SalesList {
	onInit() {
		this.startList({
			list: "leads", route: "leads",
			fields: LISTS.leads.fields(this, {}), sorts: LISTS.leads.sorts(this),
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.sf.leadStatus.call(this, r.getProperty("Status") as string) }, { key: "source", label: "sal.leadSource", path: "Source", text: (r) => this.sf.source.call(this, r.getProperty("Source") as string) }]
		});
		leadActions(this, this.list);
	}
	leadName(company: string | null, first: string | null, last: string | null) { return company || [first, last].filter(Boolean).join(" "); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("lead", { id: this.rowId(event) }); }
	protected create() { void this.editLead().then((id) => { if (id) this.router().navTo("lead", { id }); }); }
}
