import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { Picker } from "../service/pick";
import { runBulk } from "../service/bulk";
import { customFields } from "../service/customFilter";
import { LISTS } from "../service/listFields";
import ListSupport from "../service/ListSupport";
import ProjectBase, { etag, NONE, O, R } from "./ProjectBase";
import { openRecord } from "./RecordDialog";

/**
 * @namespace nexora.web.controller
 */
export default class Projects extends ProjectBase {
	private list: ListSupport;
	private picker: Picker;

	onInit() {
		this.setJson("sum", { ready: false });
		this.list = new ListSupport(this, {
			list: "projects", route: "projects", bar: "bar", table: "table", toolbar: "toolbar",
			fields: LISTS.projects.fields(this, { custom: customFields(this, "project") }), sorts: LISTS.projects.sorts(this),
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.pf.status.call(this, r.getProperty("Status") as string) }, { key: "billing", label: "prj.billing", path: "BillingType", text: (r) => this.pf.billing.call(this, r.getProperty("BillingType") as string) }]
		});
		this.picker = new Picker(this, this.list, "toolbar", (count) => this.json("filter").setProperty("/selected", count));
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
	updateCount() { this.list.updateCount(); }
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
		const items = this.picker.rows().map((j) => ({ id: j.ID, label: `${j.Number as string} ${j.Title as string}`, etag: j["@odata.etag"] }));
		let people = [NONE], LeadID = "";
		if (!(await this.run(async () => { people = [NONE, ...await this.people()]; }))) return;
		if (!(await openRecord(this, { title: this.text("prj.assignLead"), data: { LeadID: this.session().id }, fields: [{ name: "LeadID", label: "prj.lead", type: "select", options: people }], save: async (v) => { LeadID = v.LeadID as string; } }))) return;
		await runBulk(this, this.text("prj.assignLead"), items, (i) => request("PATCH", `${O}/Projects(${i.id})`, { LeadID: LeadID || null }, etag(i.etag)));
		this.picker.clear();
		this.list.refresh();
	}
}
