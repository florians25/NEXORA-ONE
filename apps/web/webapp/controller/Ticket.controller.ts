import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type UIComponent from "sap/ui/core/UIComponent";
import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import type { Ticket as TicketData } from "../model/types";
import { ApiError, request } from "../service/Api";
import TicketFormController from "./TicketFormController";
import TicketWork from "./TicketWork.controller";

const FINAL = ["closed", "rejected", "cancelled"];
/** Diese Wechsel brauchen keine weiteren Angaben. */
const DIRECT = ["in_progress", "approval", "closed"];

/**
 * @namespace nexora.web.controller
 */
export default class Ticket extends TicketFormController {
	private ticketId = "";
	private work: Promise<(ticketId: string) => void>;

	onInit() {
		this.setJson("t", { state: "loading" });
		this.setJson("reply", { Body: "", Visibility: "public" });
		this.setJson("change", {});
		this.work = TicketWork.addTo(this.getOwnerComponent() as UIComponent, this.byId("page") as ObjectPageLayout, this.session().permissions, (key) => this.text(key));
		this.router().getRoute("ticket")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.ticketId) {
				this.json("t").setData({ state: "loading" });
				this.json("reply").setData({ Body: "", Visibility: "public" });
			}
			this.ticketId = id;
			void this.load();
		});
	}

	/** Lädt über JSON statt Bindung: welche Verknüpfungen erlaubt sind, hängt von den Rechten ab. */
	private async load() {
		const id = this.ticketId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("t").setData({ state: "missing" }); return; }
		const internal = this.may("ticket.internal");
		const expand = ["Partner($select=Name)", "Site($select=Name)", "Messages", "Request",
			...(internal ? ["Assignee($select=DisplayName)", "Category($select=Name)", "Contact($select=FirstName,LastName,Phone)", "SlaClocks", "Incident"] : [])].join(",");
		try {
			const [ticket, transitions] = await Promise.all([
				request<TicketData>("GET", `/odata/v4/Tickets(${id})?$expand=${expand}`),
				request<{ etag: string; value: string[] }>("GET", `/api/v1/tickets/${id}/transitions`)
			]);
			if (id !== this.ticketId) return;
			void this.work.then((load) => load(id));
			const final = FINAL.includes(ticket.Status);
			this.json("t").setData({
				...ticket, state: "ready", internal, canReply: !final && this.may("ticket.create"), editable: !final && this.may("ticket.write"),
				can: Object.fromEntries(transitions.value.map((s) => [s, true])),
				labels: Object.fromEntries(transitions.value.map((s) => [s, this.actionLabel(ticket.Status, s)]))
			});
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("t").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	private ticket() { return this.json("t").getData() as TicketData & { editable?: boolean }; }
	private actionLabel(from: string, to: string) {
		if (to === "in_progress") return this.text(from === "approval" ? "do.approve" : from === "resolved" ? "do.reopen" : from === "waiting" ? "do.continue" : "do.start");
		if (this.session().external && (to === "closed" || to === "cancelled")) return this.text(to === "closed" ? "do.confirm" : "do.withdraw");
		return this.text(`do.${to}`);
	}

	onNavBack() { this.router().navTo("tickets"); }
	onOpenPartner() { this.router().navTo("partner", { id: this.ticket().PartnerID }); }
	onEdit() { if (this.ticket().editable) void this.openTicketForm(undefined, this.ticket()); }
	protected ticketSaved() { void this.load(); }

	/** Bei veraltetem Stand neu laden, statt etwas zu überschreiben, das niemand gesehen hat. */
	private async act(action: () => Promise<unknown>, dialog?: Dialog): Promise<boolean> {
		return this.run(async () => {
			try { await action(); }
			catch (e) {
				if (e instanceof ApiError && (e.status === 412 || e.code === "TRANSITION_INVALID" || e.code === "TICKET_CLOSED")) await this.load();
				throw e;
			}
		}, dialog);
	}

	onStatus(event: Button$PressEvent) {
		const to = event.getSource().data("to") as string;
		const from = this.ticket().Status;
		const title = this.actionLabel(from, to);
		if (DIRECT.includes(to) && !(from === "resolved" && to === "in_progress")) {
			const go = () => void this.change({ status: to });
			if (to === "closed") MessageBox.confirm(this.text("closeConfirm"), { actions: [title, MessageBox.Action.CANCEL], emphasizedAction: title, onClose: (a: string | null) => { if (a === title) go(); } });
			else go();
			return;
		}
		this.json("change").setData({ status: to, title, waitReason: "customer", note: "", resolution: "", cause: "", incident: this.ticket().Type === "incident", noteRequired: to !== "waiting" });
		void this.openDialog("TicketStatus");
	}
	async onSaveStatus() {
		const { status, waitReason, note, resolution, cause, incident } = this.json("change").getData() as Record<string, string>;
		const dialog = this.byId("ticketStatus") as Dialog;
		const body = {
			status, ...(status === "waiting" ? { waitReason } : {}),
			...(status === "resolved" ? { resolution, ...(incident && cause.trim() ? { cause } : {}) } : note.trim() ? { note } : {})
		};
		if (await this.change(body, dialog)) dialog.close();
	}
	private async change(body: object, dialog?: Dialog) {
		const done = await this.act(() => request("POST", `/api/v1/tickets/${this.ticketId}/status`, body, { "If-Match": this.ticket()["@odata.etag"]! }), dialog);
		if (done) { MessageToast.show(this.text("saved")); await this.load(); }
		return done;
	}

	async onSend() {
		const reply = this.json("reply").getData() as { Body: string; Visibility: string };
		if (!reply.Body.trim()) return;
		if (await this.act(() => request("POST", `/odata/v4/Tickets(${this.ticketId})/Messages`, reply))) {
			this.json("reply").setProperty("/Body", "");
			await this.load();
		}
	}
}
