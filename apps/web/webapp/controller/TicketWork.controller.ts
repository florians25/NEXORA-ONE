import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type UIComponent from "sap/ui/core/UIComponent";
import XMLView from "sap/ui/core/mvc/XMLView";
import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import ObjectPageSection from "sap/uxap/ObjectPageSection";
import ObjectPageSubSection from "sap/uxap/ObjectPageSubSection";
import type { TimeEntry } from "../model/orderTypes";
import { request } from "../service/Api";
import OrderBase, { O, R, type List } from "./OrderBase";

/**
 * Abschnitte "Aufträge" und "Zeiten" der Ticketseite als eigene Ansichten. Die Ticketseite ruft nur addTo() und load() auf.
 * @namespace nexora.web.controller
 */
export default class TicketWork extends OrderBase {
	private ticketId = "";

	/** Fügt die erlaubten Abschnitte an und liefert die Funktion zum Laden eines Tickets. */
	static async addTo(component: UIComponent, page: ObjectPageLayout, permissions: string[], text: (key: string) => string): Promise<(ticketId: string) => void> {
		const parts: TicketWork[] = [];
		for (const [permission, name, title] of [["order.read", "TicketOrders", "orders"], ["order.internal", "TicketTimes", "order.times"]]) {
			if (!permissions.includes(permission)) continue;
			const view = await component.runAsOwner(() => XMLView.create({ viewName: `nexora.web.view.${name}` }));
			parts.push(view.getController() as TicketWork);
			page.addSection(new ObjectPageSection({ title: text(title), titleUppercase: false, subSections: [new ObjectPageSubSection({ blocks: [view] })] }));
		}
		return (ticketId) => parts.forEach((p) => void p.load(ticketId));
	}

	onInit() {
		this.setJson("work", { orders: [], mayCreate: this.may("order.write"), mayTrack: this.may("time.track") });
		this.setJson("times", { value: [], totals: {} });
		if (this.showsTimes() && this.may("time.track")) this.timer().onChange(() => { if (this.getView()!.getDomRef() && this.ticketId) void this.load(this.ticketId); });
	}
	private showsTimes() { return this.getView()!.getViewName().endsWith("TicketTimes"); }
	private async load(ticketId: string) {
		if (ticketId !== this.ticketId) { this.json("work").setProperty("/orders", []); this.json("times").setData({ value: [], totals: {} }); }
		this.ticketId = ticketId;
		try {
			if (this.showsTimes()) {
				const times = await request<object>("GET", `${R}/time-entries?ticketId=${ticketId}`);
				if (ticketId === this.ticketId) this.json("times").setData(times);
			} else {
				const { value } = await request<List>("GET", `${O}/Tickets(${ticketId})/ServiceOrders?$orderby=CreatedAt desc`);
				if (ticketId === this.ticketId) this.json("work").setProperty("/orders", value);
			}
		} catch (e) { this.showError(e); }
	}
	onAddOrder() { this.router().navTo("orders", { "?query": { newForTicket: this.ticketId } }); }
	onOpenOrder(event: ListItemBase$PressEvent) { this.router().navTo("order", { id: event.getSource().getBindingContext("work")!.getProperty("ID") as string }); }
	onTrackTicket() { void this.track({ taskId: this.ticketId, kind: "work" }); }
	onAddTicketTime() { void this.addTime({ taskId: this.ticketId, label: this.text("ticket.work") }).then((saved) => { if (saved) void this.load(this.ticketId); }); }
	onOpenTime(event: ListItemBase$PressEvent) {
		const e = event.getSource().getBindingContext("times")!.getObject() as TimeEntry;
		this.router().navTo("times", { "?query": { from: e.day, ...(e.userId === this.session().id ? {} : { user: e.userId }) } });
	}
}
