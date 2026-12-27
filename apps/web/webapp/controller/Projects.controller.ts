import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { berlinDay } from "../service/dates";
import { customFields } from "../service/customFilter";
import ListSupport from "../service/ListSupport";
import ProjectBase, { etag, NONE, O, R } from "./ProjectBase";
import { openRecord } from "./RecordDialog";

const OPEN = ["draft", "active", "on_hold"], CLOSED = ["completed", "cancelled"];
const either = (path: string, values: string[]) => new Filter({ filters: values.map((v) => new Filter(path, FilterOperator.EQ, v)), and: false });

/**
 * @namespace nexora.web.controller
 */
export default class Projects extends ProjectBase {
	private list: ListSupport;

	onInit() {
		this.setJson("sum", { ready: false });
		const all = { key: "all", text: this.text("view.all") }, plain = new Filter("Template", FilterOperator.EQ, false);
		this.list = new ListSupport(this, {
			list: "projects", route: "projects", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{
					key: "status", label: "status", kind: "select", initial: "open", options: [...this.options("prj.view.", ["open"]), ...this.options("prj.status.", [...OPEN, ...CLOSED]), ...this.options("prj.view.", ["templates"]), all],
					filter: ([v]) => (v === "templates" ? new Filter("Template", FilterOperator.EQ, true) : v === "all" ? plain : v === "open" ? [plain, either("Status", OPEN)] : [plain, new Filter("Status", FilterOperator.EQ, v)])
				},
				{ key: "health", label: "prj.health", kind: "multi", path: "Health", options: this.options("prj.health.", ["green", "yellow", "red"]) }, { key: "billing", label: "prj.billing", kind: "multi", path: "BillingType", options: this.options("prj.billing.", ["fixed", "time_material", "internal"]) },
				{ key: "partner", label: "customer", kind: "partner", path: "PartnerID" }, { key: "lead", label: "prj.lead", kind: "select", initial: "all", path: "LeadID", options: async () => [all, ...await this.people()], filter: ([v]) => (v === "all" ? undefined : new Filter("LeadID", FilterOperator.EQ, v)) },
				{ key: "due", label: "prj.overdue", kind: "check", filter: ([v]) => (v ? [new Filter("DueDate", FilterOperator.LT, berlinDay()), either("Status", OPEN)] : undefined) },
				...customFields(this, "project")
			],
			sorts: [{ key: "Number", label: "sort.Number", desc: true }, { key: "Title", label: "prj.title" }, { key: "PlannedEnd", label: "prj.plannedEnd", filter: new Filter("PlannedEnd", FilterOperator.NE, null) }, { key: "Progress", label: "prj.progress", desc: true }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.pf.status.call(this, r.getProperty("Status") as string) }, { key: "billing", label: "prj.billing", path: "BillingType", text: (r) => this.pf.billing.call(this, r.getProperty("BillingType") as string) }]
		});
		(this.byId("table") as Table).setMode(this.may("project.write") ? "MultiSelect" : "None");
		this.router().getRoute("projects")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			request<object>("GET", `${R}/projects/figures`).then((s) => this.json("sum").setData({ ...s, ready: true }), (e) => this.showError(e));
			if (!query.newFor) return;
			this.router().navTo("projects", {}, true); // Parameter verbrauchen, damit Neuladen den Dialog nicht erneut öffnet
			// "doc:<id>" kommt vom Angebot oder Kundenauftrag, sonst ist es ein Kunde
			void this.create(query.newFor.startsWith("doc:") ? { documentId: query.newFor.slice(4) } : { partnerId: query.newFor });
		});
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); this.onSelection(); }
	onSelection() { this.json("filter").setProperty("/selected", (this.byId("table") as Table).getSelectedItems().length); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("project", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	private async create(preset: Parameters<ProjectBase["createProject"]>[0] = {}) {
		const id = await this.createProject(preset);
		if (id) this.router().navTo("project", { id });
	}
	onCreate() { if (this.may("project.write")) void this.create(); }
	onCreateTemplate() { void this.create({ template: true }); }
	onTasks() { this.router().navTo("projectTasks"); }
	onWorkload() { this.router().navTo("projectWorkload"); }
	onSettings() { this.router().navTo("projectSettings"); }
	onShowActive() { this.router().navTo("projects", { "?query": { status: "active" } }); }
	onShowRed() { this.router().navTo("projects", { "?query": { health: "red,yellow" } }); }
	onShowLate() { this.router().navTo("projects", { "?query": { sort: "PlannedEnd", status: "active" } }); }

	/** Leitung für mehrere Projekte setzen; jedes behält seine eigene Versionsprüfung */
	async onAssign() {
		const table = this.byId("table") as Table;
		const items = table.getSelectedItems().map((i) => i.getBindingContext()!.getObject() as Record<string, string>).map((j) => ({ id: j.ID, label: `${j.Number} ${j.Title}`, etag: j["@odata.etag"] }));
		let people = [NONE], LeadID = "";
		if (!(await this.run(async () => { people = [NONE, ...await this.people()]; }))) return;
		if (!(await openRecord(this, { title: this.text("prj.assignLead"), data: { LeadID: this.session().id }, fields: [{ name: "LeadID", label: "prj.lead", type: "select", options: people }], save: async (v) => { LeadID = v.LeadID as string; } }))) return;
		await runBulk(this, this.text("prj.assignLead"), items, (i) => request("PATCH", `${O}/Projects(${i.id})`, { LeadID: LeadID || null }, etag(i.etag)));
		table.removeSelections(true);
		this.list.refresh();
	}
}
