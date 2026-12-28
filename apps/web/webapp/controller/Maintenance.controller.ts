import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageToast from "sap/m/MessageToast";
import type { SegmentedButton$SelectionChangeEvent } from "sap/m/SegmentedButton";
import type { SinglePlanningCalendar$AppointmentSelectEvent, SinglePlanningCalendar$StartDateChangeEvent } from "sap/m/SinglePlanningCalendar";
import type SinglePlanningCalendar from "sap/m/SinglePlanningCalendar";
import SinglePlanningCalendarMonthView from "sap/m/SinglePlanningCalendarMonthView";
import type Context from "sap/ui/model/odata/v4/Context";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { CalendarDayType } from "sap/ui/unified/library";
import repairFormatter from "../model/repairFormatter";
import type { MaintenanceRow } from "../model/repairTypes";
import { request } from "../service/Api";
import { addDays, berlinDay } from "../service/dates";
import MaintenanceDialogs, { type Plan } from "../service/MaintenanceDialogs";
import { O, R, type List } from "./OrderBase";
import SupplyList from "./SupplyList";

interface Entry { kind: string; id: string; planId: string; title: string; partnerName: string; ciName: string | null; day: string; status: string; overdue: boolean; hasProtocol: boolean }
interface PlanEvent { kind: string; dueOn: string; newDueOn: string | null; meterValue: string | null; reason: string; createdBy: string; createdAt: string; orderId: string | null; orderNumber: string | null }

/**
 * Wartung: Kalender, fällige Aufträge und Pläne.
 * @namespace nexora.web.controller
 */
export default class Maintenance extends SupplyList {
	rf = repairFormatter;
	private readonly forms = new MaintenanceDialogs(this);

	onInit() {
		this.setJson("c", { month: berlinDay().slice(0, 7), entries: [], items: [], start: new Date(), loading: false });
		this.setJson("p", { plans: [], selected: null, downtime: [], downtimeTotal: 0, months: "12" });
		const calendar = this.byId("calendar") as SinglePlanningCalendar;
		calendar.addView(new SinglePlanningCalendarMonthView({ key: "month", title: this.text("rep.month"), firstDayOfWeek: 1 }));
		this.start({
			list: "maintenance", route: "maintenance", extra: { mode: "calendar" }, tableActive: (s) => s.mode === "orders",
			onState: (s) => { if (s.mode === "calendar") void this.loadCalendar(); else if (s.mode === "plans") void this.loadPlans(); else if (s.mode === "downtime") void this.loadDowntime(); },
			fields: [this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("order.status.", ["new", "scheduled", "in_progress", "on_hold", "completed", "closed", "cancelled"]) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				{ key: "overdue", label: "rep.overdue", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Overdue", FilterOperator.EQ, true) : undefined) }],
			sorts: [{ key: "DueOn", label: "order.dueOn" }, { key: "PartnerName", label: "customer" }, { key: "Priority", label: "priority" }], groups: [{ key: "status", label: "status", path: "Status", text: (r: Context) => this.text(`order.status.${r.getProperty("Status") as string}`) }]
		}, "order");
		this.onShown("maintenance", () => { if (this.list.state.mode === "orders") this.list.refresh(); return Promise.resolve(); });
	}
	private async show() { const { mode } = this.list.state; if (mode === "calendar") await this.loadCalendar(); else if (mode === "plans") await this.loadPlans(); else this.list.refresh(); }
	private async done(saved: Promise<boolean>) { if (await saved) { this.toast(); await this.show(); } }
	onMode(event: SegmentedButton$SelectionChangeEvent) { this.list.set({ mode: event.getParameter("item")!.getKey() }); }
	onRun() {
		void this.run(async () => {
			const { created } = await request<{ created: string[] }>("POST", `${R}/maintenance-plans/run`);
			MessageToast.show(this.text("rep.created", [String(created.length)]));
			await this.show();
		});
	}

	// ── Kalender ──
	private async loadCalendar() {
		const model = this.json("c"), month = model.getProperty("/month") as string, first = `${month}-01`, [year, m] = month.split("-").map(Number);
		const last = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
		model.setProperty("/loading", true);
		try {
			const { value } = await request<{ value: Entry[] }>("GET", `${R}/maintenance/calendar?from=${addDays(first, -7)}&to=${addDays(last, 14)}`);
			if (month !== model.getProperty("/month")) return;
			model.setProperty("/start", new Date(year, m - 1, 1));
			model.setProperty("/items", value.map((x) => {
				const [y, mo, d] = x.day.split("-").map(Number);
				return { ...x, from: new Date(y, mo - 1, d, 8), to: new Date(y, mo - 1, d, 9), type: x.overdue ? CalendarDayType.Type03 : x.kind === "planned" ? CalendarDayType.Type09 : ["completed", "closed"].includes(x.status) ? CalendarDayType.Type08 : CalendarDayType.Type06 };
			}));
			model.setProperty("/entries", value.filter((x) => x.day.startsWith(month)));
		} catch (e) { this.showError(e); } finally { model.setProperty("/loading", false); }
	}
	onMonth(event: SinglePlanningCalendar$StartDateChangeEvent) {
		const d = event.getParameter("date") as Date;
		this.json("c").setProperty("/month", `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
		void this.loadCalendar();
	}
	private openEntry(x: Entry) { if (x.kind === "order") this.router().navTo("order", { id: x.id }); else this.list.set({ mode: "plans" }); }
	onEntry(event: ListItemBase$PressEvent) { this.openEntry(this.row<Entry>(event.getSource(), "c")); }
	onAppointment(event: SinglePlanningCalendar$AppointmentSelectEvent) { const a = event.getParameter("appointment"); if (a) this.openEntry(this.row<Entry>(a as never, "c")); }
	entryStatus(kind: string | null, status: string | null) { return kind === "planned" ? this.text("rep.planned") : status ? this.text(`order.status.${status}`) : ""; }

	// ── Aufträge ──
	private order(event: Button$PressEvent) { return event.getSource().getBindingContext()!.getObject() as MaintenanceRow; }
	onPostponeOrder(event: Button$PressEvent) { const x = this.order(event); void this.done(this.forms.postpone(`maintenance-orders/${x.ID}`, x.Title, x.DueOn, x.Version)); }
	onSkipOrder(event: Button$PressEvent) { const x = this.order(event); void this.done(this.forms.skip(`maintenance-orders/${x.ID}`, x.Title, x.Version)); }
	async onProtocol(event: Button$PressEvent) {
		const { saved, repairId } = await this.forms.protocol(this.order(event).ID);
		if (repairId) this.router().navTo("repair", { id: repairId });
		else if (saved) { this.toast(); await this.show(); }
	}

	// ── Pläne ──
	needs(names: string | null) { return names ? this.text("rep.planNeeds", [names]) : ""; }
	private async loadPlans() {
		try { this.json("p").setProperty("/plans", (await request<List<Plan>>("GET", `${O}/MaintenancePlans?$expand=Partner($select=Name),Device($select=Name)&$orderby=NextDue`)).value); } catch (e) { this.showError(e); }
	}
	// ── Ausfallzeiten aus den Protokollen ──
	private async loadDowntime() {
		const model = this.json("p"), months = model.getProperty("/months") as string, to = berlinDay(), [y, m, d] = to.split("-").map(Number);
		const from = new Date(Date.UTC(y, m - 1 - Number(months), d)).toISOString().slice(0, 10);
		try {
			const r = await request<{ minutes: number; value: object[] }>("GET", `${R}/maintenance/downtime?from=${from}&to=${to}`);
			if (months === model.getProperty("/months")) { model.setProperty("/downtime", r.value); model.setProperty("/downtimeTotal", r.minutes); }
		} catch (e) { this.showError(e); }
	}
	onDowntime() { void this.loadDowntime(); }
	recorded(recorded: number | null, protocols: number | null) { return protocols === null ? "" : this.text("rep.downtimeOf", [String(recorded), String(protocols)]); }

	private plan(event: Button$PressEvent) { return this.row<Plan>(event.getSource(), "p"); }
	/** Stand aus dem ETag des Datendienstes */
	private stand(plan: Plan) { return Number(/\d+/.exec(plan["@odata.etag"])![0]); }
	onCreatePlan() { void this.done(this.forms.plan()); }
	onEditPlan(event: Button$PressEvent) { void this.done(this.forms.plan(this.plan(event))); }
	onPostponePlan(event: Button$PressEvent) { const x = this.plan(event); void this.done(this.forms.postpone(`maintenance-plans/${x.ID}`, x.Title, x.NextDue, this.stand(x))); }
	onSkipPlan(event: Button$PressEvent) { const x = this.plan(event); void this.done(this.forms.skip(`maintenance-plans/${x.ID}`, x.Title, this.stand(x))); }
	onPlanHistory(event: Button$PressEvent) {
		const x = this.plan(event);
		void this.run(async () => {
			const { events } = await request<{ events: PlanEvent[] }>("GET", `${R}/maintenance-plans/${x.ID}/details`);
			this.setJson("h", { title: x.Title, events });
			await this.openDialog("MaintenanceHistory");
		});
	}
	onHistoryOrder(event: { getSource(): { data(key: string): unknown } }) { this.router().navTo("order", { id: event.getSource().data("id") as string }); }
}
