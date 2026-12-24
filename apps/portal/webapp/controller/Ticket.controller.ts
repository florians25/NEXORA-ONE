import CustomListItem from "sap/m/CustomListItem";
import type Dialog from "sap/m/Dialog";
import Text from "sap/m/Text";
import type TextArea from "sap/m/TextArea";
import VBox from "sap/m/VBox";
import type Context from "sap/ui/model/Context";
import TicketAttachments from "nexora/ui/controller/TicketAttachments";
import { request } from "nexora/ui/service/Api";
import { readDraft, writeDraft } from "nexora/ui/service/drafts";
import type Component from "../Component";
import PortalController, { O } from "./PortalController";

const FINAL = ["closed", "rejected", "cancelled"];
interface Message { CreatedAt: string; AuthorName: string; Body: string; FromCustomer: boolean }
interface TicketData { ID: string; Number: string; Title: string; Description: string; Status: string; WaitReason: string | null; Type: string; CreatedAt: string; CreatedByName: string; Messages: Message[]; Request: { Approval?: string } | null; "@odata.etag": string }
interface TimelineEvent { at: string; actor: string; status: { old: string; new: string } | null; waitReason: string | null }
interface Entry { at: string; actor: string; text: string; kind: "own" | "team" | "event" }
interface Rating { possible: boolean; rating: { score: number; comment: string } | null }
interface Extras { order: { approvalCustomer: boolean; answers: { label: string; display: string }[] } | null; articles: object[] }

/**
 * @namespace nexora.portal.controller
 */
export default class Ticket extends PortalController {
	files = new TicketAttachments(this);
	private shown = "";

	onInit() {
		this.setJson("reply", { Body: "" });
		this.setJson("reason", {});
		this.files.init();
		this.page("ticket", () => this.load(), (t) => `${t.Number}: ${t.Title}`);
	}
	private async load() {
		const { id } = this;
		if (id !== this.shown) this.json("reply").setData({ Body: readDraft(this.session().id, id)?.Body ?? "" });
		this.shown = id;
		const [ticket, transitions, timeline, devices, extras, rating, custom] = await Promise.all([
			request<TicketData>("GET", `${O}/Tickets(${id})?$expand=Site($select=Name),Messages,Request`),
			request<{ value: string[] }>("GET", `/api/v1/tickets/${id}/transitions`),
			request<{ value: TimelineEvent[] }>("GET", `/api/v1/tickets/${id}/timeline`),
			this.may("ci.read") ? request<{ value: object[] }>("GET", `${O}/Tickets(${id})/Items?$expand=Ci($select=ID,Name)`) : { value: [] },
			request<Extras>("GET", `/api/v1/tickets/${id}/catalog`),
			request<Rating>("GET", `/api/v1/portal/tickets/${id}/rating`),
			request<{ fields: { label: string; type: string; value: string }[] }>("GET", `/api/v1/custom-values/ticket/${id}`)
		]);
		const { Status: status } = ticket;
		const can = (to: string) => transitions.value.includes(to);
		const todo = status === "resolved" && can("closed") ? "confirm" : status === "approval" && can("in_progress") ? "approval" : status === "waiting" && ticket.WaitReason === "customer" && this.may("ticket.create") ? "answer" : "";
		const canReply = !FINAL.includes(status) && this.may("ticket.create");
		void this.files.load(id, { canUpload: canReply, canDelete: false, internal: false }).then(() => {
			const component = this.getOwnerComponent() as Component;
			const { handover } = component;
			if (handover?.ticketId !== id) return;
			component.handover = undefined;
			if (handover.files.length) this.files.addNow(handover.files);
		});
		return {
			...ticket, ...rating, score: rating.rating?.score ?? 0, comment: "", canReply, todo, canWithdraw: can("cancelled"), devices: devices.value, order: extras.order, answers: extras.order?.answers ?? [], custom: custom.fields.filter((f) => f.value).map((f) => ({ label: f.label, text: f.type === "boolean" ? this.text(f.value === "true" ? "wf.yes" : "wf.no") : f.type === "date" ? this.fmt.day(f.value) : f.type === "number" ? f.value.replace(".", ",") : f.value })), articles: extras.articles,
			todoTitle: todo ? this.text(`por.waiting.${todo}`) : "", todoText: todo ? this.text(`por.todo.${todo}`) : "",
			entries: this.entries(ticket, timeline.value), ...this.progress(status, timeline.value)
		};
	}
	/** Vier Stationen; die Genehmigung erscheint nur, wenn es eine gab. Abgelehnt und zurückgezogen haben keinen Fortschritt. */
	private progress(status: string, events: TimelineEvent[]) {
		if (status === "rejected" || status === "cancelled") return { steps: [], step: 0 };
		const approval = status === "approval" || events.some((e) => e.status?.new === "approval" || e.status?.old === "approval");
		const steps = ["new", ...(approval ? ["approval"] : []), "in_progress", "resolved", "closed"];
		return { steps: steps.map((s) => this.text(`por.step.${s}`)), step: status === "closed" ? steps.length : steps.indexOf(status === "waiting" ? "in_progress" : status) };
	}
	private entries(ticket: TicketData, events: TimelineEvent[]): Entry[] {
		const changes = events.filter((e) => e.status).map((e): Entry => ({ at: e.at, actor: e.actor, kind: "event", text: this.text("por.statusNow", [this.fmt.status.call(this, e.status!.new, e.waitReason)]) }));
		const messages = ticket.Messages.map((m): Entry => ({ at: m.CreatedAt, actor: m.AuthorName, text: m.Body, kind: m.FromCustomer ? "own" : "team" }));
		return [{ at: ticket.CreatedAt, actor: ticket.CreatedByName, text: ticket.Description, kind: "own" as const }, ...[...changes, ...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))];
	}
	/** setText statt Bindung: eingegebener Text darf nie als Bindungsausdruck gelesen werden. */
	entry(id: string, context: Context) {
		const e = context.getObject() as Entry;
		const text = (value: string, style: string, whitespace = false) => { const t = new Text({ renderWhitespace: whitespace }); t.setText(value); return t.addStyleClass(style); };
		const at = this.fmt.dateTime(e.at);
		const items = e.kind === "event" ? [text(`${e.text} (${at})`, "porMuted")] : [text(`${e.actor}, ${at}`, "porMuted"), text(e.text, "porBubbleText", true)];
		return new CustomListItem(id, { content: [new VBox({ renderType: "Bare", items }).addStyleClass(e.kind === "event" ? "porEvent" : e.kind === "own" ? "porBubble porOwn" : "porBubble")] });
	}

	// ── Antworten ──
	onDraft() { writeDraft(this.session().id, this.id, { Body: this.json("reply").getProperty("/Body") as string, Visibility: "public" }); }
	onFocusReply() { (this.byId("reply") as TextArea).focus(); }
	async onSend() {
		const { id } = this;
		const Body = this.json("reply").getProperty("/Body") as string;
		if (!Body.trim()) return;
		const sent = await this.run(async () => {
			const { ID } = await request<{ ID: string }>("POST", `${O}/Tickets(${id})/Messages`, { Body });
			if (id === this.id) this.files.sendPending(ID, "public");
		});
		if (!sent) return;
		writeDraft(this.session().id, id, { Body: "", Visibility: "public" });
		if (id !== this.id) return;
		this.json("reply").setProperty("/Body", "");
		this.announce(this.text("por.replySent"));
		await this.reload();
	}

	// ── Bewerten ──
	async onRate() {
		const { score, comment } = this.json("m").getData() as { score: number; comment: string };
		if (await this.run(() => request("POST", `/api/v1/portal/tickets/${this.id}/rating`, { score, comment }))) this.announce(this.text("por.rate.thanks"));
		await this.reload();
	}

	// ── Entscheiden ──
	private async change(status: string, message: string, note?: string, dialog?: Dialog): Promise<boolean> {
		const etag = this.json("m").getProperty("/@odata.etag") as string;
		const done = await this.run(() => request("POST", `/api/v1/tickets/${this.id}/status`, { status, ...(note ? { note } : {}) }, { "If-Match": etag }), dialog);
		if (done) this.announce(this.text(message));
		if (done) dialog?.close();
		// Auch nach einem Fehler neu laden: meist hat inzwischen jemand anderes den Stand geändert
		if (done || !dialog) await this.reload();
		return done;
	}
	onConfirm() { void this.change("closed", "por.done.confirm"); }
	onApprove() { void this.change("in_progress", "por.done.approve"); }
	private ask(action: string, status: string) {
		this.json("reason").setData({ title: this.text(`por.do.${action}`), label: this.text(`por.why.${action}`), note: "", status, message: `por.done.${action}` });
		void this.openDialog("TicketReason");
	}
	onReopen() { this.ask("reopen", "in_progress"); }
	onReject() { this.ask("reject", "rejected"); }
	onWithdraw() { this.ask("withdraw", "cancelled"); }
	async onSendReason() {
		const { status, note, message } = this.json("reason").getData() as Record<string, string>;
		await this.change(status!, message!, note!.trim(), this.byId("reasonDialog") as Dialog);
	}
}
