import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type SignaturePad from "nexora/ui/control/SignaturePad";
import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

const R = "/api/v1";
interface Appointment { ID: string; StartsAt: string; EndsAt: string; Status: string; Technicians: { Name: string }[]; "@odata.etag": string }
interface Report { ID: string; Number: string; ReportVersion: number; Sha256: string; Confirmation: { Name: string; CreatedAt: string } | null }

/**
 * @namespace nexora.portal.controller
 */
export default class Visit extends PortalController {
	private appointment: Appointment;

	onInit() {
		this.setJson("proposal", {});
		this.setJson("sign", {});
		this.page("visit", async () => {
			const order = await request<{ Status: string; Appointments: Appointment[]; Reports: Report[] }>("GET",
				`${O}/ServiceOrders(${this.id})?$expand=Appointments($expand=Technicians($select=Name)),Reports($expand=Confirmation),Site($select=Name),Ticket($select=Number)`);
			const confirm = this.may("order.confirm");
			const active = !["completed", "closed", "cancelled"].includes(order.Status);
			const latest = Math.max(0, ...order.Reports.map((r) => r.ReportVersion));
			return {
				...order,
				Appointments: order.Appointments.sort((a, b) => Date.parse(a.StartsAt) - Date.parse(b.StartsAt))
					.map((a) => ({ ...a, who: a.Technicians.map((t) => t.Name).join(", "), answerable: confirm && active && a.Status === "planned" && Date.parse(a.EndsAt) > Date.now() })),
				Reports: order.Reports.sort((a, b) => b.ReportVersion - a.ReportVersion).map((r) => {
					const open = !r.Confirmation && r.ReportVersion === latest;
					return {
						...r, confirmable: confirm && open, state: r.Confirmation ? "Success" : open ? "Warning" : "None",
						stateText: r.Confirmation ? this.text("por.report.confirmed", [r.Confirmation.Name, this.fmt.dateTime(r.Confirmation.CreatedAt)]) : this.text(open ? "por.report.open" : "por.report.replaced")
					};
				})
			};
		}, (o) => `${o.Number}: ${o.Title}`);
	}
	private row<T>(event: Button$PressEvent) { return event.getSource().getBindingContext("m")!.getObject() as T; }
	private open(url: string) { window.open(url, "_blank", "noopener"); }

	// ── Termin ──
	private answer(appointment: Appointment, body: object, dialog?: Dialog) {
		return this.run(() => request("POST", `${R}/appointments/${appointment.ID}/response`, body, { "If-Match": appointment["@odata.etag"] }), dialog);
	}
	async onConfirm(event: Button$PressEvent) {
		if (await this.answer(this.row<Appointment>(event), { answer: "confirm" })) this.announce(this.text("por.done.visit"));
		await this.reload();
	}
	onPropose(event: Button$PressEvent) {
		this.appointment = this.row<Appointment>(event);
		this.json("proposal").setData({ start: "", note: "" });
		void this.openDialog("VisitProposal");
	}
	async onSendProposal() {
		const { start, note } = this.json("proposal").getData() as { start: string; note: string };
		const dialog = this.byId("proposalDialog") as Dialog;
		if (!start) { this.markMissing(dialog, ["startsAt"]); return; }
		// Gleiche Dauer wie geplant: der Kunde kennt nur den Beginn, nicht den Aufwand
		const from = new Date(start), length = Date.parse(this.appointment.EndsAt) - Date.parse(this.appointment.StartsAt);
		if (!(await this.answer(this.appointment, { answer: "propose", startsAt: from.toISOString(), endsAt: new Date(from.getTime() + length).toISOString(), note }, dialog))) return;
		dialog.close();
		this.announce(this.text("por.done.propose"));
		await this.reload();
	}
	onCalendar(event: Button$PressEvent) { window.location.assign(`${R}/appointments/${this.row<Appointment>(event).ID}/calendar`); }

	// ── Leistungsnachweis ──
	onReport(event: Button$PressEvent) { this.open(`${R}/service-reports/${this.row<Report>(event).ID}/pdf`); }
	onConfirmReport(event: Button$PressEvent) {
		const { ID, Number, Sha256 } = this.row<Report>(event);
		this.json("sign").setData({ ID, Number, Sha256, name: this.session().displayName, note: "" });
		void this.openDialog("ReportConfirm").then(() => this.onClearSignature());
	}
	onClearSignature() { (this.byId("pad") as SignaturePad).clear(); }
	async onSendConfirmation() {
		const { ID, Sha256, name, note } = this.json("sign").getData() as Record<string, string>;
		const signature = (this.byId("pad") as SignaturePad).image();
		const dialog = this.byId("reportDialog") as Dialog;
		if (!(await this.run(() => request("POST", `${R}/service-reports/${ID}/confirmation`, { name, note, sha256: Sha256, ...(signature ? { signature } : {}) }), dialog))) return;
		dialog.close();
		this.announce(this.text("por.done.report"));
		await this.reload();
	}
}
