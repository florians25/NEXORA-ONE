import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type PlanningCalendar from "sap/m/PlanningCalendar";
import type { PlanningCalendar$AppointmentSelectEvent } from "sap/m/PlanningCalendar";
import type VBox from "sap/m/VBox";
import { request } from "../service/Api";
import { addDays, berlinDay } from "../service/dates";
import { enumOptions, orNull } from "../service/itsmTools";
import { SetupTable } from "../service/setupTable";
import ItsmBase from "./ItsmBase";

interface Planned { id: string; number: string; title: string; type: string; status: string; risk: number; startsAt: string; endsAt: string; assigneeName: string | null; items: string | null; conflict?: boolean }
interface Window { id: string; kind: "window" | "freeze"; name: string; partnerName: string | null; startsAt: string; endsAt: string }
const DAYS = [1, 2, 3, 4, 5, 6, 7];
const COLOR: Record<string, string> = { standard: "Type08", normal: "Type06", emergency: "Type02", window: "Type10", freeze: "Type09" };
/** Geladene Spanne je Ansicht in Tagen; die Navigation lädt nach */
const SPAN: Record<string, number> = { day: 2, week: 8, days: 29 };

/**
 * Change-Kalender mit Wartungsfenstern, Sperrzeiten und Vorlagen.
 * @namespace nexora.web.controller
 */
export default class ItsmPlanning extends ItsmBase {
	private tables: SetupTable[];

	onInit() {
		const today = berlinDay(), monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
		this.setJson("c", { start: new Date(`${monday}T00:00:00`), view: "week", rows: [], changes: [], busy: false });
		const windows = new SetupTable(this, {
			id: "windows", set: "MaintenanceWindows", query: "$expand=Partner($select=Name)&$orderby=Kind desc,Name", title: "itm.windows", add: "itm.window.add", write: this.may("change.write"), remove: true, saved: () => void this.load(),
			columns: [
				{ label: "name", text: (r) => r.Name as string }, { label: "itm.window.kind", width: "9rem", text: (r) => this.text(`itm.windowKind.${r.Kind as string}`) }, { label: "customer", text: (r) => (r.Partner as { Name: string } | null)?.Name ?? this.text("itm.allCustomers") },
				{ label: "itm.window.when", text: (r) => (r.Kind === "window" ? `${this.text(`itm.day.${r.Weekday as number}`)}, ${r.StartsTime as string} – ${r.EndsTime as string}` : `${this.formatter.day(r.StartsOn as string)} – ${this.formatter.day(r.EndsOn as string)}`) }
			],
			empty: { Kind: "window", Name: "", PartnerID: "", Weekday: "3", StartsTime: "20:00", EndsTime: "23:00", StartsOn: "", EndsOn: "" },
			fields: async (row) => {
				const weekly = "${r>/Kind} === 'window'", freeze = "${r>/Kind} === 'freeze'";
				return [
					...(row.ID ? [] : [{ name: "Kind", label: "itm.window.kind", type: "select" as const, options: enumOptions(this, "itm.windowKind.", ["window", "freeze"]) }]), { name: "Name", label: "name", required: true, maxLength: 100 },
					{ name: "PartnerID", label: "customer", type: "select", options: [{ key: "", text: this.text("itm.allCustomers") }, ...await this.partnerChoices([row.PartnerID as string])] },
					{ name: "Weekday", label: "itm.window.weekday", type: "select", options: enumOptions(this, "itm.day.", DAYS), visible: weekly }, { name: "StartsTime", label: "itm.window.from", maxLength: 5, required: true, visible: weekly }, { name: "EndsTime", label: "itm.window.to", maxLength: 5, required: true, visible: weekly },
					{ name: "StartsOn", label: "itm.window.first", type: "date", required: true, visible: freeze }, { name: "EndsOn", label: "itm.window.last", type: "date", required: true, visible: freeze }
				];
			},
			body: (d, isNew) => ({ ...(isNew ? { Kind: d.Kind } : {}), Name: d.Name, PartnerID: orNull(d.PartnerID), ...(d.Kind === "window" ? { Weekday: Number(d.Weekday), StartsTime: d.StartsTime, EndsTime: d.EndsTime } : { StartsOn: orNull(d.StartsOn), EndsOn: orNull(d.EndsOn) }) })
		});
		const templates = new SetupTable(this, {
			id: "templates", set: "ChangeTemplates", title: "itm.changeTemplates", add: "itm.changeTemplate.add", write: this.may("change.approve"),
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Description as string }, { label: "itm.plannedMinutes", width: "9rem", text: (r) => this.formatter.duration(r.PlannedMinutes as number) }, { label: "itm.approvedBy", width: "11rem", text: (r) => r.ApprovedByName as string }],
			empty: { Name: "", Description: "", PlannedMinutes: "60", ImplementPlan: "", TestPlan: "", BackoutPlan: "" },
			fields: () => [
				{ name: "Name", label: "name", required: true }, { name: "Description", label: "itm.change.reason", type: "area", maxLength: 10_000 }, { name: "PlannedMinutes", label: "itm.plannedMinutes", type: "number", required: true },
				{ name: "ImplementPlan", label: "itm.implementPlan", type: "area", required: true, maxLength: 20_000 }, { name: "TestPlan", label: "itm.testPlan", type: "area", required: true, maxLength: 20_000 }, { name: "BackoutPlan", label: "itm.backoutPlan", type: "area", required: true, maxLength: 20_000 }
			],
			body: (d) => ({ Name: d.Name, Description: d.Description, PlannedMinutes: Number(d.PlannedMinutes), ImplementPlan: d.ImplementPlan, TestPlan: d.TestPlan, BackoutPlan: d.BackoutPlan })
		});
		(this.byId("windowsBox") as VBox).addItem(windows.table);
		(this.byId("templatesBox") as VBox).addItem(templates.table);
		this.tables = [windows, templates];
		this.router().getRoute("changePlanning")!.attachPatternMatched(() => { void this.load(); void this.run(() => Promise.all(this.tables.map((t) => t.load()))); });
	}

	private async load() {
		const model = this.json("c"), start = model.getProperty("/start") as Date;
		const from = new Date(start); from.setHours(0, 0, 0, 0);
		const to = new Date(from); to.setDate(to.getDate() + SPAN[model.getProperty("/view") as string]);
		model.setProperty("/busy", true);
		try {
			const { changes, windows } = await request<{ changes: Planned[]; windows: Window[] }>("GET", `/api/v1/itsm/calendar?${new URLSearchParams({ from: from.toISOString(), to: to.toISOString() }).toString()}`);
			const change = (q: Planned) => ({
				id: q.id, start: new Date(q.startsAt), end: new Date(q.endsAt), title: `${q.number} ${q.title}`, text: q.items ?? "", color: COLOR[q.type], tentative: ["draft", "approval"].includes(q.status), icon: q.conflict ? "sap-icon://alert" : "",
				tip: [`${q.number} ${q.title}`, this.text(`itm.state.${q.status}`), q.assigneeName, q.items, q.conflict && this.text("itm.checkConflicts")].filter(Boolean).join("\n")
			});
			const window = (w: Window) => ({ id: "", start: new Date(w.startsAt), end: new Date(w.endsAt), title: w.name, text: w.partnerName ?? "", color: COLOR[w.kind], tentative: false, icon: "", tip: [w.name, w.partnerName ?? this.text("itm.allCustomers")].join("\n") });
			this.patch(model, {
				changes, rows: [
					...["emergency", "normal", "standard"].map((type) => ({ title: this.text(`itm.type.${type}`), items: changes.filter((q) => q.type === type).map(change) })),
					...(["window", "freeze"] as const).map((kind) => ({ title: this.text(`itm.windowKinds.${kind}`), items: windows.filter((w) => w.kind === kind).map(window) }))
				]
			});
		} catch (e) { this.showError(e); }
		model.setProperty("/busy", false);
	}
	onStartDate() { this.json("c").setProperty("/start", (this.byId("calendar") as PlanningCalendar).getStartDate()); void this.load(); }
	onViewChange() { this.json("c").setProperty("/view", (this.byId("calendar") as PlanningCalendar).getViewKey()); void this.load(); }
	onSelect(event: PlanningCalendar$AppointmentSelectEvent) {
		const id = event.getParameter("appointment")?.getBindingContext("c")?.getProperty("id") as string | undefined;
		if (id) this.router().navTo("change", { id });
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("change", { id: event.getSource().getBindingContext("c")!.getProperty("id") as string }); }
	onCreate() { void this.createChange(); }
	onNavBack() { this.router().navTo("changes", {}); }
}
