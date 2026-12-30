import type { Button$PressEvent } from "sap/m/Button";
import type Popover from "sap/m/Popover";
import type Table from "sap/m/Table";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { PlanningCalendar$AppointmentSelectEvent } from "sap/m/PlanningCalendar";
import type PlanningCalendar from "sap/m/PlanningCalendar";
import type { PlanningCalendarRow$AppointmentDropEvent, PlanningCalendarRow$AppointmentResizeEvent } from "sap/m/PlanningCalendarRow";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type { DragInfo$DragStartEvent } from "sap/ui/core/dnd/DragInfo";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { CalendarDayType } from "sap/ui/unified/library";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import OrderBase, { R, type PlanInput } from "./OrderBase";
import { toLocal } from "./RecordDialog";

interface Technician { id: string; name: string; hours: Record<string, [string, string][]>; absences: { from: string; to: string; part: string; fromTime: string | null; toTime: string | null }[]; qualifications: string[]; capacityMinutes: number; plannedMinutes: number }
interface Visit {
	id: string; version: number; orderId: string; startsAt: string; endsAt: string; status: string; customerState: string; overrideReason: string; number: string; title: string; partner: string; city: string | null; technicianIds: string[]; type: string; priority: number; note: string; street: string | null; postalCode: string | null; contact: string | null; phone: string | null;
}
interface Waiting { id: string; title: string; type: string; plannedMinutes: number; leadId: string | null; city: string | null; postalCode: string | null; qualifications: string[] }
interface Board { technicians: Technician[]; appointments: Visit[]; unscheduled: Waiting[]; plansDue: number; holidays: string[] }

const DEFAULTS: Record<string, string> = { q: "", type: "all", view: "day", date: "" };
const localDate = (d: Date) => toLocal(d).slice(0, 10);
/** Farbe je Auftragsart; die Art steht immer auch als Text dabei */
const TYPE_STATE: Record<string, string> = { onsite: "Indication05", remote: "Indication06", installation: "Indication08", maintenance: "Indication04", project: "Indication07" };
const DAYS: Record<string, number> = { day: 1, week: 7, weeks: 14 };
const weekday = (d: Date) => String(d.getDay() || 7);

/**
 * @namespace nexora.web.controller
 */
export default class Dispatch extends OrderBase {
	private dragged: Waiting | undefined;
	private board: Board;

	onInit() {
		this.setJson("p", {
			...DEFAULTS, rows: [], unscheduled: [], plansDue: 0, holidays: "", start: new Date(), write: this.may("schedule.write"), types: [{ key: "all", text: this.text("view.all") }, ...this.options("order.type.", ["onsite", "remote", "installation", "maintenance", "project"])]
		});
		const calendar = this.byId("calendar") as PlanningCalendar;
		// Das Ablegen aus der Liste kennt PlanningCalendar nicht; seine Zeitspalten dienen als Ziele
		calendar.addEventDelegate({
			onAfterRendering: () => {
				const dom = calendar.getDomRef() as HTMLElement;
				dom.ondragover = (e) => { const target = this.dropTarget(e); this.markTarget(target?.cell); if (target) e.preventDefault(); };
				dom.ondragleave = () => this.markTarget();
				dom.ondrop = (e) => { const target = this.dropTarget(e); this.markTarget(); if (!target) return; e.preventDefault(); void this.dropWaiting(target.technicianId, target.start); };
			}
		});
		this.router().getRoute("dispatch")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			const chosen = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, query[k] ?? DEFAULTS[k]]));
			const view = chosen.view in DAYS ? chosen.view : "day";
			const date = /^\d{4}-\d\d-\d\d$/.test(chosen.date) && !Number.isNaN(Date.parse(chosen.date)) ? new Date(`${chosen.date}T00:00`) : new Date();
			if (view !== "day") date.setDate(date.getDate() - (date.getDay() + 6) % 7);
			date.setHours(view === "day" ? 7 : 0, 0, 0, 0);
			this.patchModel("p", { ...chosen, view, start: date });
			void this.load();
		});
	}
	private start() { return this.json("p").getProperty("/start") as Date; }
	private async load() {
		const { q, type, view } = this.json("p").getData() as Record<string, string>;
		const start = this.start();
		await this.run(async () => {
			const query = new URLSearchParams({ from: localDate(start), days: String(DAYS[view]), q, ...(type === "all" ? {} : { type }) });
			this.board = await request<Board>("GET", `${R}/dispatch?${query.toString()}`);
			const day = weekday(start);
			this.patchModel("p", {
				unscheduled: this.board.unscheduled.map((o) => ({ ...o, ...this.kind(o.type), place: [o.postalCode, o.city].filter(Boolean).join(" ") || "–", skills: o.qualifications.join(", ") || "–" })), plansDue: this.board.plansDue, holidays: this.board.holidays.map((d) => this.of.day(d)).join(", "),
				rows: this.board.technicians.map((t, i) => ({
					...t, initials: t.name.split(/\s+/).map((x) => x[0]).filter((_, n, all) => n === 0 || n === all.length - 1).join("").toUpperCase(), accent: `Accent${i % 10 + 1}`, load: this.of.percent(t.plannedMinutes, t.capacityMinutes), over: t.plannedMinutes > t.capacityMinutes, skills: t.qualifications.join(", "),
					freeDays: [1, 2, 3, 4, 5, 6, 7].filter((d) => !t.hours[String(d)]?.length).map((d) => d % 7),
					freeHours: view !== "day" ? [] : Array.from({ length: 24 }, (_, h) => h).filter((h) => !(t.hours[day] ?? []).some(([a, b]) => Number(a.slice(0, 2)) <= h && h < Number(b.slice(0, 2)) + (b.endsWith("00") ? 0 : 1))),
					away: t.absences.map((a) => ({ start: new Date(`${a.from}T${a.fromTime ?? (a.part === "pm" ? "12:00" : "00:00")}`), end: new Date(`${a.to}T${a.toTime ?? (a.part === "am" ? "12:00" : "23:59")}`) })),
					appointments: this.board.appointments.filter((a) => a.technicianIds.includes(t.id)).map((a) => ({
						...a, start: new Date(a.startsAt), end: new Date(a.endsAt), tentative: a.customerState !== "confirmed", info: `${a.number} ${a.title}`,
						color: a.status === "done" ? CalendarDayType.Type08 : a.customerState === "proposed" ? CalendarDayType.Type01 : a.overrideReason ? CalendarDayType.Type03 : CalendarDayType.Type06,
						tip: `${this.of.timeSpan(a.startsAt, a.endsAt)} ${a.number} ${a.title}, ${a.partner}${a.city ? `, ${a.city}` : ""}. ${this.text(`appt.customer.${a.customerState}`)}`
					}))
				}))
			});
		});
	}
	onFilterChange() {
		const data = this.json("p").getData() as Record<string, string>;
		const date = localDate(this.start());
		const values: Record<string, string> = { ...data, date: date === localDate(new Date()) ? "" : date };
		this.router().navTo("dispatch", { "?query": Object.fromEntries(Object.keys(DEFAULTS).filter((k) => values[k] !== DEFAULTS[k]).map((k) => [k, values[k]])) }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.json("p").setProperty("/q", event.getParameter("query") ?? ""); this.onFilterChange(); }
	onStartDate() { this.json("p").setProperty("/start", (this.byId("calendar") as PlanningCalendar).getStartDate()); this.onFilterChange(); }
	onViewChange() { this.json("p").setProperty("/view", (this.byId("calendar") as PlanningCalendar).getViewKey()); this.onFilterChange(); }

	// ── Planen ──
	/** Ohne Konflikt sofort speichern, sonst mit Hinweisen im Dialog entscheiden lassen. */
	private async place(p: PlanInput) {
		let conflicts: string[] = [];
		if (!(await this.run(async () => { conflicts = await this.conflicts(p); }))) { await this.load(); return; }
		if (conflicts.length) await this.planDialog(p);
		else if (await this.run(() => this.writePlan(p))) this.toast();
		await this.load();
	}
	private waitingPlan(o: Waiting, technicianIds: string[], start: Date): PlanInput {
		return { orderId: o.id, orderTitle: o.title, startsAt: start, endsAt: new Date(start.getTime() + o.plannedMinutes * 60_000), technicianIds };
	}
	private visitPlan(a: Visit, change: Partial<PlanInput> = {}): PlanInput {
		return { orderId: a.orderId, orderTitle: a.title, appointmentId: a.id, etag: `W/"${a.version}"`, startsAt: new Date(a.startsAt), endsAt: new Date(a.endsAt), technicianIds: a.technicianIds, overrideReason: a.overrideReason, ...change };
	}
	/** Arbeitsbeginn der Person an diesem Tag */
	private beginOf(technicianId: string | null, day: Date) {
		const [h, m] = (this.board.technicians.find((t) => t.id === technicianId)?.hours[weekday(day)]?.[0]?.[0] ?? "08:00").split(":").map(Number);
		const start = new Date(day);
		start.setHours(h, m, 0, 0);
		return start;
	}
	onDragWaiting(event: DragInfo$DragStartEvent) { this.dragged = event.getParameter("target")!.getBindingContext("p")!.getObject() as Waiting; }
	private markTarget(cell?: Element) {
		for (const el of (this.byId("calendar") as PlanningCalendar).getDomRef()!.querySelectorAll(".nxDropTarget")) if (el !== cell) el.classList.remove("nxDropTarget");
		cell?.classList.add("nxDropTarget");
	}
	private dropTarget(e: DragEvent) {
		if (!this.dragged || !this.json("p").getProperty("/write")) return undefined;
		// Einträge liegen über den Zeitspalten: alles unter dem Zeiger prüfen
		const cell = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.classList.contains("sapUiCalendarRowAppsInt"));
		const row = cell && (this.byId("calendar") as PlanningCalendar).getRows().find((r) => cell.closest(`[id="${r.getId()}-CalRow"]`));
		const technician = row?.getBindingContext("p")?.getObject() as Technician | undefined;
		if (!cell || !technician) return undefined;
		const index = [...cell.parentElement!.querySelectorAll(":scope > .sapUiCalendarRowAppsInt")].indexOf(cell);
		const start = new Date(this.start());
		if (this.json("p").getProperty("/view") !== "day") { start.setDate(start.getDate() + index); return { cell, technicianId: technician.id, start: this.beginOf(technician.id, start) }; }
		start.setHours(start.getHours() + index);
		const box = cell.getBoundingClientRect();
		if (e.clientX - box.left > box.width / 2) start.setMinutes(30);
		return { cell, technicianId: technician.id, start };
	}
	private async dropWaiting(technicianId: string, start: Date) {
		const order = this.dragged!;
		this.dragged = undefined;
		await this.place(this.waitingPlan(order, [technicianId], start));
	}
	onPlanWaiting(event: Button$PressEvent) {
		const order = event.getSource().getBindingContext("p")!.getObject() as Waiting;
		const day = new Date(Math.max(this.start().getTime(), new Date().setHours(0, 0, 0, 0)));
		let start = this.beginOf(order.leadId, day);
		if (start < new Date()) { start = new Date(Math.ceil(Date.now() / 1_800_000) * 1_800_000); }
		void this.planDialog(this.waitingPlan(order, order.leadId ? [order.leadId] : [], start)).then((saved) => { if (saved) void this.load(); });
	}
	/** Erst mit diesem Ereignis erlaubt PlanningCalendar das Ziehen zu anderen Personen. */
	onDragBetween() { /* jede Zeile ist erlaubt; der Server prüft */ }
	onMoveVisit(event: PlanningCalendarRow$AppointmentDropEvent) {
		const p = event.getParameters();
		const visit = p.appointment!.getBindingContext("p")!.getObject() as Visit;
		const from = (p.appointment!.getParent()!.getBindingContext("p")!.getObject() as Technician).id;
		const to = (p.calendarRow!.getBindingContext("p")!.getObject() as Technician).id;
		void this.place(this.visitPlan(visit, { startsAt: p.startDate as Date, endsAt: p.endDate as Date, technicianIds: [...new Set(visit.technicianIds.map((id) => (id === from ? to : id)))] }));
	}
	onResizeVisit(event: PlanningCalendarRow$AppointmentResizeEvent) {
		const p = event.getParameters();
		void this.place(this.visitPlan(p.appointment!.getBindingContext("p")!.getObject() as Visit, { startsAt: p.startDate as Date, endsAt: p.endDate as Date }));
	}
	onSelectVisit(event: PlanningCalendar$AppointmentSelectEvent) {
		const selected = event.getParameter("appointment");
		if (!selected) return;
		const visit = selected.getBindingContext("p")!.getObject() as Visit;
		void this.showVisit(visit, selected as unknown as Control);
	}
	// ── Einzelheiten eines Termins ──
	private kind(type: string) { return { typeText: this.text(`order.type.${type}`), typeState: TYPE_STATE[type] ?? "None" }; }
	private visitPopover: Promise<Popover> | undefined;
	private async showVisit(a: Visit, at: Control) {
		this.setJson("v", {
			...a, ...this.kind(a.type), when: `${this.of.shortDay(toLocal(a.startsAt).slice(0, 10))} ${this.of.timeSpan(a.startsAt, a.endsAt)}`, address: [a.street, [a.postalCode, a.city].filter(Boolean).join(" ")].filter(Boolean).join("\n"),
			people: this.board.technicians.filter((t) => a.technicianIds.includes(t.id)).map((t) => t.name).join(", ") || "–", tel: a.phone ? `tel:${a.phone.replace(/[^\d+]/g, "")}` : "",
			statusText: this.text(a.status === "done" ? "dispatch.done" : `appt.customer.${a.customerState}`), statusState: a.status === "done" || a.customerState === "confirmed" ? "Success" : a.customerState === "proposed" ? "Warning" : "Information",
			movable: a.status === "planned" && !!this.json("p").getProperty("/write")
		});
		(await (this.visitPopover ??= this.loadFragment({ name: "nexora.web.fragment.DispatchVisit" }) as Promise<Popover>)).openBy(at);
	}
	private visit() { return this.json("v").getData() as Visit; }
	onVisitOrder() { this.router().navTo("order", { id: this.visit().orderId }); }
	async onVisitMove() { (await this.visitPopover!).close(); if (await this.planDialog(this.visitPlan(this.visit()))) await this.load(); }
	onOpenOrder(event: ListItemBase$PressEvent) { const o = event.getSource().getBindingContext("p")!.getObject() as { id: string; orderId?: string }; this.router().navTo("order", { id: o.orderId ?? o.id }); }

	async onRunPlans() {
		await this.run(async () => {
			await request("POST", `${R}/maintenance-plans/run`);
			this.toast();
		});
		await this.load();
		(this.byId("waiting") as Table).focus();
	}
	onSettings() { this.router().navTo("fieldservice"); }
}
