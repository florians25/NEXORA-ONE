import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { TimeEntry } from "../model/orderTypes";
import { request } from "../service/Api";
import { openCalendarFeed } from "../service/CalendarFeed";
import OrderBase, { R } from "./OrderBase";
import { toLocal } from "./RecordDialog";

interface Visit { id: string; orderId: string; startsAt: string; endsAt: string; status: string; orderStatus: string }

/**
 * @namespace nexora.web.controller
 */
export default class MyDay extends OrderBase {
	onInit() {
		this.setJson("d", { day: "", today: true, appointments: [], upcoming: [], open: [], sum: {}, entries: [], loading: true });
		if (this.may("time.track")) this.timer().onChange(() => { if (this.getView()!.getDomRef()) void this.load(); });
		this.router().getRoute("myday")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			this.json("d").setProperty("/day", /^\d{4}-\d\d-\d\d$/.test(query.day ?? "") ? query.day : toLocal(new Date()).slice(0, 10));
			void this.load();
		});
	}
	private day() { return this.json("d").getProperty("/day") as string; }
	private async load() {
		const day = this.day();
		await this.run(async () => {
			const [plan, sums, entries] = await Promise.all([
				request<{ appointments: Visit[] }>("GET", `${R}/my-day?day=${day}`), request<{ value: object[] }>("GET", `${R}/time/days?from=${day}&days=1`),
				request<{ value: TimeEntry[] }>("GET", `${R}/time-entries?from=${day}&to=${day}&userId=${this.session().id}`)
			]);
			if (day !== this.day()) return;
			const now = Date.now();
			const track = this.may("time.track");
			const visits = plan.appointments.map((a) => ({
				...a, now: new Date(a.startsAt).getTime() <= now && now < new Date(a.endsAt).getTime(),
				mayTrack: track && !["completed", "closed", "cancelled"].includes(a.orderStatus)
			}));
			this.patchModel("d", { ...plan, appointments: visits, sum: sums.value[0], entries: entries.value, today: day === toLocal(new Date()).slice(0, 10) });
		});
		this.json("d").setProperty("/loading", false);
	}
	private go(day: string) { this.router().navTo("myday", day === toLocal(new Date()).slice(0, 10) ? {} : { "?query": { day } }, true); }
	onShift(event: Button$PressEvent) {
		const day = new Date(`${this.day()}T00:00:00Z`);
		day.setUTCDate(day.getUTCDate() + Number(event.getSource().data("by")));
		this.go(day.toISOString().slice(0, 10));
	}
	onToday() { this.go(toLocal(new Date()).slice(0, 10)); }
	private orderOf(event: { getSource(): unknown }) {
		const row = (event as Button$PressEvent).getSource().getBindingContext("d")!.getObject() as { orderId?: string; id: string };
		return row.orderId ?? row.id;
	}
	onOpen(event: ListItemBase$PressEvent | Button$PressEvent) { this.router().navTo("order", { id: this.orderOf(event) }); }
	onStart(event: Button$PressEvent) { void this.track({ orderId: this.orderOf(event), kind: event.getSource().data("kind") as "work" | "travel" }); }
	onCalendar() { void openCalendarFeed(this); }
	onAddTime() { void this.addTime({ label: this.text("time.internal") }).then((saved) => { if (saved) void this.load(); }); }
	onTimes() { this.router().navTo("times", { "?query": { from: this.day() } }); }
}
