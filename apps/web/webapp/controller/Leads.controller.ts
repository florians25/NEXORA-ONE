import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import SalesList from "./SalesList";
import { SOURCES } from "./SalesBase";

const STATUSES = ["new", "contacted", "qualified", "converted", "lost"];

/**
 * @namespace nexora.web.controller
 */
export default class Leads extends SalesList {
	onInit() {
		this.startList({
			list: "leads", route: "leads",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{ key: "status", label: "status", kind: "select", initial: "open", options: [{ key: "open", text: this.text("sal.view.openLeads") }, ...this.codes("sal.leadStatus.", STATUSES), { key: "all", text: this.text("status.all") }], filter: ([v]) => (v === "all" ? undefined : v === "open"
					? new Filter({ and: false, filters: STATUSES.slice(0, 3).map((s) => new Filter("Status", FilterOperator.EQ, s)) }) : new Filter("Status", FilterOperator.EQ, v)) },
				{ key: "source", label: "sal.leadSource", kind: "multi", path: "Source", options: this.codes("sal.source.", SOURCES) }, this.ownerField()
			],
			sorts: [{ key: "CreatedAt", label: "sort.CreatedAt", desc: true }, { key: "Company", label: "sal.company" }, { key: "Number", label: "sort.Number" }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.sf.leadStatus.call(this, r.getProperty("Status") as string) }, { key: "source", label: "sal.leadSource", path: "Source", text: (r) => this.sf.source.call(this, r.getProperty("Source") as string) }]
		});
	}
	leadName(company: string | null, first: string | null, last: string | null) { return company || [first, last].filter(Boolean).join(" "); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("lead", { id: this.rowId(event) }); }
	protected create() { void this.editLead().then((id) => { if (id) this.router().navTo("lead", { id }); }); }
}
