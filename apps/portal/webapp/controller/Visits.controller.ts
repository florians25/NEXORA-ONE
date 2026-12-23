import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

interface Appointment { StartsAt: string; EndsAt: string; Status: string; CustomerState: string }
interface Order { ID: string; Status: string; CreatedAt: string; Appointments: Appointment[]; Reports: { CreatedAt: string; Confirmation: object | null }[] }

/**
 * @namespace nexora.portal.controller
 */
export default class Visits extends PortalController {
	onInit() {
		this.page("visits", async () => {
			const { value } = await request<{ value: Order[] }>("GET", `${O}/ServiceOrders?$expand=Appointments,Reports($expand=Confirmation),Site($select=Name)&$orderby=CreatedAt desc&$top=200`);
			const rows = value.map((o) => {
				const planned = o.Appointments.filter((a) => a.Status === "planned").sort((a, b) => Date.parse(a.StartsAt) - Date.parse(b.StartsAt));
				const next = planned.find((a) => Date.parse(a.EndsAt) > Date.now());
				const shown = next ?? planned.at(-1);
				const finished = ["completed", "closed", "cancelled"].includes(o.Status);
				return {
					...o, finished, at: next ? Date.parse(next.StartsAt) : Infinity, when: shown ? this.fmt.span(shown.StartsAt, shown.EndsAt) : "",
					stateText: next ? this.fmt.appointment.call(this, next.Status, next.CustomerState, next.EndsAt) : this.fmt.visitStatus.call(this, o.Status),
					state: next ? this.fmt.appointmentState(next.Status, next.CustomerState) : "None"
				};
			});
			return { open: rows.filter((r) => !r.finished).sort((a, b) => (a.at === b.at ? 0 : a.at - b.at)), done: rows.filter((r) => r.finished) };
		});
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("visit", { id: event.getSource().getBindingContext("m")!.getProperty("ID") as string }); }
}
