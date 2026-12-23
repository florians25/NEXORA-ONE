import Column from "sap/m/Column";
import type ColumnListItem from "sap/m/ColumnListItem";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import ObjectStatus from "sap/m/ObjectStatus";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { AggregationBindingInfo } from "sap/ui/base/ManagedObject";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import Sorter from "sap/ui/model/Sorter";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import TicketFormController from "./TicketFormController";

const FINAL = ["resolved", "closed", "rejected", "cancelled"];
const DEFAULTS: Record<string, string> = { q: "", view: "open", type: "all", sort: "CreatedAt" };

/**
 * @namespace nexora.web.controller
 */
export default class Tickets extends TicketFormController {
	private internal: boolean;

	onInit() {
		this.internal = this.may("ticket.internal");
		const options = (prefix: string, keys: string[]) => keys.map((key) => ({ key, text: this.text(prefix + key) }));
		this.setJson("filter", {
			...DEFAULTS, count: 0,
			views: options("ticketView.", ["open", ...(this.internal ? ["mine", "unassigned", "overdue", "unanswered"] : []), "waiting", "approval", "resolved", "all"]),
			sorts: options("sort.", ["CreatedAt", ...(this.internal ? ["DueAt"] : []), "Priority", "UpdatedAt"])
		});
		if (this.internal) this.addInternalColumns();
		this.router().getRoute("tickets")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.json("filter").setData(Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, query[k] ?? DEFAULTS[k]])), true);
			this.applyFilter();
			if (query.newFor) {
				// Parameter verbrauchen, damit Neuladen und Zurück den Dialog nicht erneut öffnen
				this.router().navTo("tickets", {}, true);
				void this.openTicketForm(query.newFor === "me" ? undefined : query.newFor);
			}
		});
	}

	/** Frist und Zuständigkeit nur mit Recht binden; die Bindung allein würde sonst abgelehnte Anfragen auslösen. */
	private addInternalColumns() {
		const table = this.byId("table") as Table;
		const item = (table.getBindingInfo("items") as AggregationBindingInfo).template as ColumnListItem;
		const raw = (path: string) => ({ path, targetType: "any" });
		const add = (key: string, width: string, cell: ObjectStatus | Text) => {
			table.addColumn(new Column({ importance: "Medium", width, header: new Text({ text: this.text(key) }) }));
			item.addCell(cell);
		};
		add("dueAt", "9rem", new ObjectStatus({
			text: { parts: [raw("DueAt"), raw("Status")], formatter: this.formatter.due.bind(this) },
			state: { parts: [raw("DueAt")], formatter: this.formatter.dueState }
		}));
		add("assignee", "9rem", new Text({ text: { path: "Assignee/DisplayName" } }));
	}

	onFilterChange() {
		const data = this.json("filter").getData() as Record<string, string>;
		this.router().navTo("tickets", { "?query": Object.fromEntries(Object.keys(DEFAULTS).filter((k) => data[k] !== DEFAULTS[k]).map((k) => [k, data[k]])) }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.json("filter").setProperty("/q", event.getParameter("query") ?? ""); this.onFilterChange(); }
	onResetFilter() { this.router().navTo("tickets", {}, true); }

	private applyFilter() {
		const { q, view, type, sort } = this.json("filter").getData() as Record<string, string>;
		const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);
		const open = FINAL.map((s) => new Filter("Status", FilterOperator.NE, s));
		const filters: Record<string, Filter[]> = {
			open, all: [], waiting: [eq("Status", "waiting")], approval: [eq("Status", "approval")], resolved: [eq("Status", "resolved")],
			...(this.internal ? {
				mine: [...open, eq("AssigneeID", this.session().id)], unassigned: [...open, eq("AssigneeID", null)], unanswered: [...open, eq("Unanswered", true)],
				overdue: [new Filter("DueAt", FilterOperator.LT, new Date().toISOString())]
			} : {})
		};
		const binding = this.listBinding();
		binding.changeParameters({ $search: q.trim() || undefined });
		binding.filter([...(filters[view] ?? open), ...(type === "all" ? [] : [eq("Type", type)])]);
		// Ohne laufende Frist ans Ende: absteigend sortiert der Server leere Werte nach hinten, aufsteigend nach vorn
		if (sort === "DueAt" && this.internal && view !== "overdue") binding.filter([...(filters[view] ?? open), ...(type === "all" ? [] : [eq("Type", type)]), new Filter("DueAt", FilterOperator.NE, null)]);
		binding.sort(new Sorter(sort === "DueAt" && !this.internal ? "CreatedAt" : sort, sort === "CreatedAt" || sort === "UpdatedAt"));
		if (binding.isSuspended()) binding.resume();
		else binding.refresh();
	}
	private listBinding() { return (this.byId("table") as Table).getBinding("items") as ODataListBinding; }
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.json("filter").setProperty("/count", this.listBinding().getCount() ?? 0); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onCreate() { void this.openTicketForm(); }
	protected ticketSaved(id: string) { this.router().navTo("ticket", { id }); }
}
