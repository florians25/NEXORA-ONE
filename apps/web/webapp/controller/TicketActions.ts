import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type UIComponent from "sap/ui/core/UIComponent";
import { ApiError, request } from "../service/Api";
import { stopWork } from "../service/stopWork";
import Timer from "../service/Timer";
import TicketFormController from "./TicketFormController";

/** Diese Wechsel brauchen keine weiteren Angaben. */
const DIRECT = ["in_progress", "approval", "closed"];
export interface TicketRef { ID: string; Type: string; Status: string; "@odata.etag"?: string }

/**
 * Statuswechsel mit Pflichtangaben und Versionsprüfung, gemeinsam für Board und Ticketseite.
 * @namespace nexora.web.controller
 */
export default abstract class TicketActions extends TicketFormController {
	/** Arbeitszeit direkt am Ticket; läuft woanders etwas, wird gewechselt */
	onTrack() { void this.run(async () => { await Timer.of(this.getOwnerComponent() as UIComponent).start({ taskId: this.json("t").getProperty("/ID") as string, kind: "work" }); MessageToast.show(this.text("timer.started")); }); }
	onStopWork() { void stopWork(this); }

	private changing: TicketRef;
	/** Nach einem Wechsel oder wenn der angezeigte Stand veraltet ist */
	protected abstract ticketChanged(id: string): Promise<void>;

	protected actionLabel(from: string, to: string) {
		if (to === "in_progress") return this.text(from === "approval" ? "do.approve" : from === "resolved" ? "do.reopen" : from === "waiting" ? "do.continue" : "do.start");
		return this.text(`do.${to}`);
	}

	/** Bei veraltetem Stand neu laden, statt etwas zu überschreiben, das niemand gesehen hat. */
	protected async act(id: string, action: () => Promise<unknown>, dialog?: Dialog): Promise<boolean> {
		return this.run(async () => {
			try { await action(); }
			catch (e) {
				if (e instanceof ApiError && (e.status === 412 || e.code === "TRANSITION_INVALID" || e.code === "TICKET_CLOSED")) await this.ticketChanged(id);
				throw e;
			}
		}, dialog);
	}

	/** Offene Reparaturen und Serviceaufträge des Tickets als Satz, sonst leer */
	protected async openWork(id: string): Promise<string> {
		const { openWork } = await request<{ openWork: { kind: string; number: string; name: string }[] }>("GET", `/api/v1/tickets/${id}/transitions`);
		return openWork.length ? this.text("wl.open", [openWork.map((w) => `${this.text(`wl.${w.kind}`)} ${w.number} (${w.name})`).join(", ")]) : "";
	}
	/** Wechselt den Status und fragt vorher ab, was dafür nötig ist. */
	protected startStatus(ticket: TicketRef, to: string, resolution = "") {
		this.changing = ticket;
		const from = ticket.Status;
		const title = this.actionLabel(from, to);
		if (DIRECT.includes(to) && !(from === "resolved" && to === "in_progress")) {
			const go = () => void this.sendStatus({ status: to });
			if (to === "closed") MessageBox.confirm(this.text("closeConfirm"), { actions: [title, MessageBox.Action.CANCEL], emphasizedAction: title, onClose: (a: string | null) => { if (a === title) go(); } });
			else go();
			return;
		}
		this.setJson("change", { status: to, title, waitReason: "customer", note: "", resolution, cause: "", outcome: "", internal: this.may("ticket.internal"), incident: ticket.Type === "incident" && this.may("ticket.internal"), noteRequired: to !== "waiting" });
		if (to !== "resolved") { void this.openDialog("TicketStatus"); return; }
		void this.run(async () => { this.json("change").setProperty("/openWork", await this.openWork(ticket.ID)); await this.openDialog("TicketStatus"); });
	}
	async onSaveStatus() {
		const { status, waitReason, note, resolution, cause, outcome, incident } = this.json("change").getData() as Record<string, string>;
		const dialog = this.byId("ticketStatus") as Dialog;
		const body = {
			status, ...(status === "waiting" ? { waitReason } : {}),
			...(status === "resolved" ? { resolution, ...(outcome ? { outcome } : {}), ...(incident && cause.trim() ? { cause } : {}) } : note.trim() ? { note } : {})
		};
		if (await this.sendStatus(body, dialog)) dialog.close();
	}
	private async sendStatus(body: object, dialog?: Dialog) {
		const { ID, "@odata.etag": etag } = this.changing;
		const done = await this.act(ID, () => request("POST", `/api/v1/tickets/${ID}/status`, body, { "If-Match": etag! }), dialog);
		if (done) { MessageToast.show(this.text("saved")); await this.ticketChanged(ID); }
		return done;
	}
}
