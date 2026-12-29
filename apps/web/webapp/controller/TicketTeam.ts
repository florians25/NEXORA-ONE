import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import HBox from "sap/m/HBox";
import List from "sap/m/List";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import formatter from "../model/formatter";
import { request } from "../service/Api";
import { foldCard } from "../service/foldCard";
import type BaseController from "./BaseController";
import { openRecord } from "./RecordDialog";

interface Approval { id: string; version: number; question: string; status: "open" | "approved" | "declined" | "withdrawn"; note: string; contactName: string | null; askedByName: string; askedAt: string; decidedByName: string; decidedAt: string | null; channel: string | null }
interface External { id: string; name: string; email: string; askedAt: string; answeredAt: string | null }
interface Other { id: string; name: string; writing: boolean }
interface Loaded { id: string; partnerId: string; number: string; title: string; open: boolean }

/** Der Server lässt einen Eintrag nach 45 Sekunden verfallen */
const EVERY = 20_000;
const STATE = { open: "Warning", approved: "Success", declined: "Error", withdrawn: "None" } as const;
const say = (text: string, css = "") => { const x = new Text({ wrapping: true, renderWhitespace: true }); x.setText(text); return css ? x.addStyleClass(css) : x; };

/** Zusammenarbeit am Ticket: wer es gerade offen hat, Freigaben des Kunden und Rückfragen an Dritte; nur für das Team. */
export default class TicketTeam {
	private readonly view: BaseController;
	private readonly changed: () => Promise<void>;
	private readonly strip: MessageStrip;
	private readonly card: VBox;
	private readonly approvals: List;
	private readonly externals: List;
	private readonly externalTitle: Title;
	private readonly approvalTitle: Title;
	private ticket: Loaded = { id: "", partnerId: "", number: "", title: "", open: false };
	private timer: ReturnType<typeof setTimeout> | undefined;
	private writing = false;

	constructor(view: BaseController, changed: () => Promise<void>) {
		this.view = view;
		this.changed = changed;
		this.strip = new MessageStrip(view.createId("presence"), { type: "Information", showIcon: true, visible: false });
		(view.byId("main") as VBox).insertItem(this.strip, 0);
		this.approvalTitle = new Title(view.createId("approvalTitle"), { text: view.text("tt.approvals"), level: "H2" });
		this.approvals = new List(view.createId("approvals"), { showSeparators: "Inner", ariaLabelledBy: [this.approvalTitle] });
		this.externalTitle = new Title(view.createId("externalTitle"), { text: view.text("tt.externals"), level: "H3" });
		this.externals = new List(view.createId("externals"), { showSeparators: "Inner", ariaLabelledBy: [this.externalTitle] });
		this.card = new VBox({ renderType: "Bare", visible: false, items: [this.approvalTitle, this.approvals, this.externalTitle, this.externals] }).addStyleClass("nxCard");
		const side = view.byId("side") as VBox;
		side.insertItem(this.card, 0);
		foldCard(view, "teamCard", this.card, true);
		document.addEventListener("visibilitychange", () => { if (!document.hidden && this.ticket.id) void this.beat(); });
		window.addEventListener("pagehide", () => this.leave());
	}

	async load(ticket: Loaded) {
		if (ticket.id !== this.ticket.id) { this.leave(); this.strip.setVisible(false); this.writing = false; }
		this.ticket = ticket;
		void this.beat();
		try {
			const [approvals, externals] = await Promise.all([request<{ value: Approval[] }>("GET", `/api/v1/tickets/${ticket.id}/approvals`), request<{ value: External[] }>("GET", `/api/v1/tickets/${ticket.id}/external`)]);
			if (ticket.id !== this.ticket.id) return;
			const write = ticket.open && this.view.session().permissions.includes("ticket.write"), a = approvals.value, e = externals.value;
			this.approvals.destroyItems();
			this.externals.destroyItems();
			for (const x of a) this.approvals.addItem(this.approval(x, write));
			for (const x of e) this.externals.addItem(this.external(x));
			this.approvals.setVisible(a.length > 0);
			this.externalTitle.setVisible(e.length > 0);
			this.externals.setVisible(e.length > 0);
			this.card.setVisible(a.length + e.length > 0);
		} catch (e) { this.view.showError(e); }
	}
	private approval(x: Approval, write: boolean) {
		const { view } = this, text = (key: string, args: string[] = []) => view.text(key, args);
		const who = x.status === "open" ? text("tt.askedOn", [formatter.dateTime(x.askedAt), x.contactName ?? text("tt.anyApprover")])
			: [x.decidedByName, formatter.dateTime(x.decidedAt!), x.channel ? text(`tt.channel.${x.channel}`) : ""].filter(Boolean).join(" · ");
		return new CustomListItem({ content: [new VBox({ renderType: "Bare", items: [
			new ObjectStatus({ text: text(`tt.status.${x.status}`), state: STATE[x.status] }), say(x.question), ...(x.note ? [say(x.note, "nxMuted")] : []), say(who, "nxMuted"),
			...(write && x.status === "open" ? [new Button({ text: text("tt.record"), tooltip: `${text("tt.record")}: ${x.question}`, type: "Transparent", icon: "sap-icon://edit", press: () => void this.record(x) })] : [])
		] }).addStyleClass("sapUiTinyMarginTopBottom")] });
	}
	private external(x: External) {
		const { view } = this;
		return new CustomListItem({ content: [new HBox({ renderType: "Bare", justifyContent: "SpaceBetween", alignItems: "Center", items: [
			new VBox({ renderType: "Bare", items: [say(x.name), say(x.email, "nxMuted"), say(formatter.dateTime(x.answeredAt ?? x.askedAt), "nxMuted")] }).addStyleClass("nxGrow"),
			new ObjectStatus({ text: view.text(x.answeredAt ? "tt.answered" : "tt.waitingFor"), state: x.answeredAt ? "Success" : "Warning" })
		] })] });
	}

	// ── Aktionen ──
	private async contacts() {
		const { value } = await request<{ value: { ID: string; FirstName: string; LastName: string; Email: string }[] }>("GET", `/odata/v4/BusinessPartners(${this.ticket.partnerId})/Contacts?$select=ID,FirstName,LastName,Email&$orderby=LastName`);
		return value.filter((k) => k.Email).map((k) => ({ key: k.ID, text: [k.FirstName, k.LastName].filter(Boolean).join(" ") }));
	}
	async ask() {
		const { id } = this.ticket, { view } = this;
		let people: { key: string; text: string }[] = [];
		if (!(await view.run(async () => { people = await this.contacts(); }))) return;
		if (await openRecord(view, {
			title: view.text("tt.ask"), saveText: view.text("tt.askSend"), data: { question: "", contactId: "" },
			fields: [
				{ name: "question", label: "tt.question", type: "area", required: true, maxLength: 2000, hint: "tt.questionHint" },
				{ name: "contactId", label: "tt.decider", type: "select", options: [{ key: "", text: view.text("tt.anyApprover") }, ...people] }
			],
			save: (v) => request("POST", `/api/v1/tickets/${id}/approvals`, { question: v.question, contactId: (v.contactId as string) || null })
		})) { MessageToast.show(view.text("tt.asked")); await this.changed(); }
	}
	private async record(x: Approval) {
		const { view } = this, decided = { visible: "${r>/decision} !== 'withdrawn'" };
		if (await openRecord(view, {
			title: view.text("tt.record"), data: { decision: "approved", name: x.contactName ?? "", channel: "phone", note: "" },
			fields: [
				{ name: "decision", label: "tt.decision", type: "select", options: ["approved", "declined", "withdrawn"].map((key) => ({ key, text: view.text(`tt.status.${key}`) })) },
				{ name: "name", label: "tt.decidedBy", required: true, maxLength: 200, ...decided },
				{ name: "channel", label: "tt.channel", type: "select", options: ["phone", "mail"].map((key) => ({ key, text: view.text(`tt.channel.${key}`) })), ...decided },
				{ name: "note", label: "dsk.note", type: "area" }
			],
			save: (v) => request("POST", `/api/v1/ticket-approvals/${x.id}/record`, { decision: v.decision, note: v.note, ...(v.decision === "withdrawn" ? {} : { name: v.name, channel: v.channel }) }, { "If-Match": `W/"${x.version}"` })
		})) { MessageToast.show(view.text("saved")); await this.changed(); }
	}
	async askExternal() {
		const { id, title } = this.ticket, { view } = this;
		if (await openRecord(view, {
			title: view.text("tt.external"), saveText: view.text("send"), data: { hint: view.text("tt.externalHint"), name: "", email: "", subject: title, body: "", wait: true },
			fields: [
				{ name: "hint", label: "tt.external", type: "strip", hint: "info" },
				{ name: "name", label: "tt.externalName", required: true, maxLength: 200 }, { name: "email", label: "email", required: true, maxLength: 254 },
				{ name: "subject", label: "ticketTitle", required: true, maxLength: 200 }, { name: "body", label: "message", type: "area", required: true, maxLength: 10_000 },
				{ name: "wait", label: "status", type: "check", hint: "tt.externalWait" }
			],
			save: ({ hint: _hint, ...v }) => request("POST", `/api/v1/tickets/${id}/external`, v)
		})) { MessageToast.show(view.text("tt.externalSent")); await this.changed(); }
	}

	// ── Mitlesen ──
	/** Tippt jemand, erfahren es die anderen sofort und nicht erst mit dem nächsten Takt */
	typing(writing: boolean) {
		if (writing === this.writing) return;
		this.writing = writing;
		void this.beat();
	}
	private shown() { return !!this.view.byId("main")?.getDomRef()?.getClientRects().length; }
	private async beat() {
		clearTimeout(this.timer);
		const { id } = this.ticket;
		if (!id || document.hidden) return;
		try {
			const { value } = await request<{ value: Other[] }>("POST", `/api/v1/tickets/${id}/presence`, { writing: this.writing });
			if (id !== this.ticket.id) return;
			const names = (writing: boolean) => value.filter((x) => x.writing === writing).map((x) => x.name).join(", "), writes = names(true), reads = names(false);
			this.strip.setText([writes && this.view.text("tt.writes", [writes]), reads && this.view.text("tt.reads", [reads])].filter(Boolean).join(" "));
			this.strip.setType(writes ? "Warning" : "Information");
			this.strip.setVisible(value.length > 0);
		} catch { this.strip.setVisible(false); /* nur ein Hinweis: der nächste Takt versucht es wieder */ }
		clearTimeout(this.timer);
		this.timer = setTimeout(() => { if (this.shown()) void this.beat(); else if (!document.hidden) this.leave(); }, EVERY);
	}
	private leave() {
		clearTimeout(this.timer);
		const { id } = this.ticket;
		if (!id) return;
		this.ticket = { ...this.ticket, id: "" };
		void request("POST", `/api/v1/tickets/${id}/presence`, { leaving: true }).catch(() => undefined);
	}
}
