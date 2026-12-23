import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Table from "sap/m/Table";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type Context from "sap/ui/model/odata/v4/Context";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { berlinDay, berlinStart } from "../service/dates";
import { O } from "./OrderBase";
import { ACTIVITIES, type Row } from "./SalesBase";
import SalesList from "./SalesList";

const open = () => new Filter("DoneAt", FilterOperator.EQ, null), due = () => new Filter("DueAt", FilterOperator.NE, null);

/**
 * Wiedervorlagen und Aktivitäten über alle Kunden, Leads und Chancen.
 * @namespace nexora.web.controller
 */
export default class SalesActivities extends SalesList {
	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.setJson("ui", { selected: 0 });
		this.startList({
			list: "sales-activities", route: "salesActivities",
			fields: [
				{ key: "q", label: "search", kind: "search" }, { key: "state", label: "sal.state", kind: "select", initial: "open", options: this.codes("sal.view.", ["open", "overdue", "today", "week"]).concat({ key: "done", text: this.text("sal.done") }, { key: "all", text: this.text("status.all") }), filter: ([v]) => this.byState(v) },
				{ key: "kind", label: "sal.activityKind", kind: "multi", path: "Kind", options: this.codes("sal.activity.", ACTIVITIES) }, this.ownerField(), { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }
			],
			sorts: [{ key: "DueAt", label: "sal.dueAt" }, { key: "CreatedAt", label: "sort.CreatedAt", desc: true }],
			groups: [{ key: "owner", label: "sal.owner", path: "Owner/DisplayName", text: (r) => (r.getProperty("Owner/DisplayName") as string | null) ?? "–" }, { key: "kind", label: "sal.activityKind", path: "Kind", text: (r) => this.sf.activity.call(this, r.getProperty("Kind") as string) }]
		});
	}
	private byState(value: string): Filter[] | undefined {
		const before = (days: number) => new Filter("DueAt", FilterOperator.LT, berlinStart(berlinDay(days)));
		switch (value) {
			case "all": return undefined;
			case "done": return [new Filter("DoneAt", FilterOperator.NE, null)];
			case "overdue": return [open(), due(), new Filter("DueAt", FilterOperator.LT, berlinStart(berlinDay()))];
			case "today": return [open(), new Filter("DueAt", FilterOperator.GE, berlinStart(berlinDay())), before(1)];
			case "week": return [open(), due(), before(8)];
			default: return [open(), due()];
		}
	}
	protected entered() {
		(this.byId("table") as Table).removeSelections(true);
		this.json("ui").setProperty("/selected", 0);
		this.overview<{ activities: { overdue: number; today: number; mine: number } }>().then(({ activities: a }) => this.json("kpi").setProperty("/tiles", [
			{ label: this.text("sal.kpi.activityOverdue"), value: String(a.overdue), state: a.overdue ? "Error" : "None", change: { state: "overdue", owner: "" } }, { label: this.text("sal.kpi.activityToday"), value: String(a.today), state: a.today ? "Warning" : "None", change: { state: "today", owner: "" } },
			{ label: this.text("sal.kpi.activityMine"), hint: this.text("sal.kpi.activityMineHint"), value: String(a.mine), state: "None", change: { state: "week", owner: this.session().id } }
		]), (e) => this.showError(e));
	}
	onKpi(event: Event) { this.list.set((event.getSource() as Control).getBindingContext("kpi")!.getProperty("change") as Record<string, string>); }
	subject(partner: string | null, company: string | null, first: string | null, last: string | null) { return partner ?? (company || [first, last].filter(Boolean).join(" ")); }
	/** Öffnet den Bezug: Beleg, Chance, Lead oder Kunde. */
	async onOpen(event: ListItemBase$PressEvent) {
		const a = event.getSource().getBindingContext()!.getObject() as unknown as Row;
		if (a.DocumentID) await this.run(async () => { const d = await this.read(`SalesDocuments(${a.DocumentID as string})?$select=ID,Kind`); this.router().navTo(d.Kind === "order" ? "salesOrder" : "quote", { id: d.ID }); });
		else if (a.OpportunityID) this.router().navTo("opportunity", { id: a.OpportunityID as string });
		else if (a.PartnerID) this.router().navTo("partner", { id: a.PartnerID as string });
		else this.router().navTo("lead", { id: a.LeadID as string });
	}
	private changed(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) { this.list.refresh(); this.entered(); } }); }
	private full(event: Button$PressEvent) { return this.read(`Activities(${event.getSource().getBindingContext()!.getProperty("ID") as string})`); }
	onComplete(event: Button$PressEvent) { void this.run(async () => { const row = await this.full(event); this.changed(this.completeActivity(row)); }); }
	onEdit(event: Button$PressEvent) { void this.run(async () => { const row = await this.full(event); this.changed(this.editActivity({}, row)); }); }
	onSelection() { this.json("ui").setProperty("/selected", (this.byId("table") as Table).getSelectedItems().length); }
	async onBulkComplete() {
		const rows = (this.byId("table") as Table).getSelectedItems().map((i) => i.getBindingContext() as Context).filter((c) => !c.getProperty("DoneAt"));
		if (!rows.length || !(await this.confirm(this.text("sal.completeConfirm", [String(rows.length)]), this.text("sal.complete")))) return;
		await runBulk(this, this.text("sal.completeSelected"), rows.map((c) => ({ id: c.getProperty("ID") as string, label: c.getProperty("Subject") as string, etag: c.getProperty("@odata.etag") as string })),
			(x) => request("PATCH", `${O}/Activities(${x.id})`, { DoneAt: new Date().toISOString() }, { "If-Match": x.etag }));
		this.list.refresh();
		this.entered();
	}
	protected create(preset: { PartnerID?: string }) { this.changed(this.editActivity({ Kind: "task", ...preset })); }
}
