import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import HBox from "sap/m/HBox";
import Link from "sap/m/Link";
import List from "sap/m/List";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import formatter from "../model/formatter";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { etag } from "../service/itsmTools";
import type BaseController from "./BaseController";
import { openRecord, toInstant, toLocal } from "./RecordDialog";

interface Planned { id: string; version: number; body: string; sendAt: string; status: "planned" | "held"; holdReason: string | null; authorName: string }
interface Pin { messageId: string; body: string; authorName: string; at: string; visibility: string }
interface Escalation { id: string; version: number; reason: string; fromCustomer: boolean; raisedByName: string; at: string; endedAt: string | null; endedByName: string; endNote: string }
interface Macro { id: string; name: string; body: string; visibility: string; nextStatus: string | null; waitReason: string | null; outcome: string | null; assignMe: boolean; assignee: string | null; queue: string | null; priority: number | null; tag: string | null; steps: string | null }
interface Loaded { id: string; etag: string; open: boolean }
interface Host { changed: () => Promise<void>; pinned: (ids: string[]) => void; reply: (text: string) => void }

const say = (text: string, css = "") => { const x = new Text({ wrapping: true, renderWhitespace: true }); x.setText(text); return css ? x.addStyleClass(css) : x; };

/** Makros, geplantes Senden, Eskalation, angeheftete Nachrichten und Ticketbericht; nur für das Team. */
export default class TicketFunctions {
	private readonly view: BaseController;
	private readonly host: Host;
	private readonly strip: MessageStrip;
	private readonly pins: List;
	private readonly pinCard: VBox;
	private readonly planned: List;
	private readonly plannedCard: VBox;
	private ticket: Loaded = { id: "", etag: "", open: false };
	private escalation: Escalation | undefined;

	constructor(view: BaseController, host: Host) {
		this.view = view;
		this.host = host;
		this.strip = new MessageStrip(view.createId("escalated"), { type: "Error", showIcon: true, visible: false });
		(view.byId("main") as VBox).insertItem(this.strip, 0);
		const card = (id: string, title: string) => {
			const head = new Title(view.createId(`${id}Title`), { text: view.text(title), level: "H2" }), list = new List(view.createId(id), { showSeparators: "Inner", ariaLabelledBy: [head] });
			return { list, box: new VBox({ renderType: "Bare", visible: false, items: [head, list] }).addStyleClass("nxStack nxTight") };
		};
		const pins = card("pins", "tf.pinned"), planned = card("planned", "tf.planned");
		[this.pins, this.pinCard, this.planned, this.plannedCard] = [pins.list, pins.box, planned.list, planned.box];
		const reported = view.byId("reported") as VBox, data = reported.getParent() as VBox, talk = view.byId("talk") as VBox;
		data.insertItem(this.pinCard, data.indexOfItem(reported));
		talk.insertItem(this.plannedCard, talk.indexOfItem(view.byId("composer") as Control) + 1);
	}

	async load(ticket: Loaded) {
		if (ticket.id !== this.ticket.id) for (const x of [this.strip, this.pinCard, this.plannedCard]) x.setVisible(false);
		this.ticket = ticket;
		try {
			const d = await request<{ planned: Planned[]; pins: Pin[]; escalations: Escalation[] }>("GET", `/api/v1/tickets/${ticket.id}/extras`);
			if (ticket.id !== this.ticket.id) return;
			this.showEscalation(d.escalations);
			this.pins.destroyItems();
			for (const x of d.pins) this.pins.addItem(this.pin(x));
			this.pinCard.setVisible(d.pins.length > 0);
			this.planned.destroyItems();
			for (const x of d.planned) this.planned.addItem(this.plan(x));
			this.plannedCard.setVisible(d.planned.length > 0);
			this.host.pinned(d.pins.map((x) => x.messageId));
		} catch (e) { this.view.showError(e); }
	}
	private get write() { return this.ticket.open && this.view.session().permissions.includes("ticket.write"); }

	// ── Eskalation ──
	private showEscalation(all: Escalation[]) {
		const { view } = this, e = this.escalation = all.find((x) => !x.endedAt);
		this.strip.setVisible(!!e);
		this.strip.destroyLink();
		if (!e) return;
		this.strip.setText(view.text(e.fromCustomer ? "tf.escalatedByCustomer" : "tf.escalatedBy", [e.raisedByName, formatter.dateTime(e.at), e.reason]));
		if (this.write) this.strip.setLink(new Link({ text: view.text("tf.endEscalation"), press: () => void this.endEscalation(e) }));
	}
	async escalate() {
		const { view } = this, { id } = this.ticket;
		if (this.escalation) { await this.endEscalation(this.escalation); return; }
		if (await openRecord(view, {
			title: view.text("tf.escalate"), saveText: view.text("tf.escalate"), data: { reason: "" },
			fields: [{ name: "reason", label: "tf.reason", type: "area", required: true, maxLength: 2000, hint: "tf.reasonHint" }],
			save: (v) => request("POST", `/api/v1/tickets/${id}/escalation`, { reason: v.reason })
		})) { MessageToast.show(view.text("tf.escalatedNow")); await this.host.changed(); }
	}
	private async endEscalation(e: Escalation) {
		const { view } = this;
		if (await openRecord(view, {
			title: view.text("tf.endEscalation"), saveText: view.text("tf.end"), data: { note: "" }, fields: [{ name: "note", label: "dsk.note", type: "area", maxLength: 2000 }],
			save: (v) => request("POST", `/api/v1/ticket-escalations/${e.id}/end`, { note: v.note }, etag(e.version))
		})) { MessageToast.show(view.text("saved")); await this.host.changed(); }
	}

	// ── Makros ──
	/** Was das Makro tut, in ganzen Angaben: Vor dem Ausführen ist jede Wirkung zu lesen */
	private effects(m: Macro) {
		const { view } = this, status = m.nextStatus && (m.nextStatus === "waiting" ? formatter.ticketStatus.call(view, "waiting", m.waitReason) : view.text(`ticketStatus.${m.nextStatus}`));
		return ([["status", status], ["tf.outcome", m.outcome && view.text(`tf.outcome.${m.outcome}`)], ["assignee", m.assignMe ? view.session().displayName : m.assignee], ["itm.queue", m.queue], ["priority", m.priority && view.text(`priority.${m.priority}`)], ["itm.tag", m.tag], ["itm.steps", m.steps]] as [string, string | null | 0][])
			.flatMap(([label, value]) => (value ? [`${view.text(label)}: ${value}`] : []));
	}
	async macros(source: Control) {
		const { view } = this;
		await view.run(async () => {
			const { value } = await request<{ value: Macro[] }>("GET", `/api/v1/tickets/${this.ticket.id}/macros`);
			if (value.length) this.menu(source, value.map((m) => ({ text: m.name, press: () => void this.runMacro(m) })));
			else MessageToast.show(view.text("tf.noMacros"));
		});
	}
	private async runMacro(m: Macro) {
		const { view } = this, { id, etag: stand } = this.ticket, effects = this.effects(m), text = m.body.trim() !== "";
		if (await openRecord(view, {
			title: m.name, saveText: view.text("tf.run"), page: false, data: { effects: effects.join("\n"), body: m.body },
			fields: [
				...(effects.length ? [{ name: "effects", label: "tf.effects", type: "strip" as const, hint: "info" }] : []),
				...(text ? [{ name: "body", label: m.visibility === "internal" ? "replyInternal" : "replyPublic", type: "area" as const, required: true, maxLength: 10_000 }] : [])
			],
			save: (v) => request("POST", `/api/v1/tickets/${id}/macros/${m.id}`, text ? { body: v.body } : {}, { "If-Match": stand })
		})) { MessageToast.show(view.text("tf.ran", [m.name])); await this.host.changed(); }
	}

	// ── Geplant senden ──
	/** Fragt den Termin ab und plant; der Text bleibt bis dahin änderbar. */
	async schedule(body: string, old?: Planned): Promise<boolean> {
		const { view } = this, { id } = this.ticket;
		const done = await openRecord(view, {
			title: view.text("tf.sendAt"), saveText: view.text("tf.plan"), data: { hint: view.text("tf.planHint"), body, sendAt: old?.status === "planned" ? toLocal(old.sendAt) : `${berlinDay(1)}T08:00` },
			fields: [
				{ name: "hint", label: "tf.sendAt", type: "strip", hint: "info" }, { name: "sendAt", label: "tf.when", type: "datetime", required: true },
				...(old ? [{ name: "body", label: "message", type: "area" as const, required: true, maxLength: 10_000 }] : [])
			],
			save: (v) => {
				const sendAt = toInstant(v.sendAt) ?? "";
				if (new Date(sendAt) <= new Date()) throw new ApiError(422, "VALIDATION", view.text("tt.past"));
				return old ? request("PATCH", `/api/v1/ticket-outbox/${old.id}`, { body: v.body, sendAt }, etag(old.version)) : request("POST", `/api/v1/tickets/${id}/outbox`, { body, sendAt });
			}
		});
		if (done) { MessageToast.show(view.text("tf.plannedNow")); await this.load(this.ticket); }
		return done;
	}
	private plan(x: Planned) {
		const { view } = this, held = x.status === "held";
		const act = (icon: string, text: string, press: () => void) => new Button({ text: view.text(text), icon: `sap-icon://${icon}`, type: "Transparent", press });
		return new CustomListItem({ content: [new VBox({ renderType: "Bare", items: [
			new ObjectStatus({ text: held ? view.text(`tf.held.${x.holdReason}`) : view.text("tf.goesOut", [formatter.dateTime(x.sendAt), x.authorName]), state: held ? "Error" : "Information", icon: held ? "sap-icon://alert" : "sap-icon://date-time" }), say(x.body),
			...(this.write ? [new HBox({ renderType: "Bare", wrap: "Wrap", items: [
				act("edit", held ? "tf.replan" : "edit", () => void this.schedule(x.body, x)),
				...(held ? [act("response", "tf.toReply", () => void this.discard(x, true))] : []),
				act("decline", "tf.discard", () => void this.discard(x))
			] }).addStyleClass("nxRow")] : [])
		] }).addStyleClass("nxTight sapUiTinyMarginTopBottom")] });
	}
	private async discard(x: Planned, take = false) {
		if (!(await this.view.run(() => request("DELETE", `/api/v1/ticket-outbox/${x.id}`, undefined, etag(x.version))))) { await this.load(this.ticket); return; }
		if (take) this.host.reply(x.body);
		await this.load(this.ticket);
	}

	// ── Anheften und Zitieren ──
	private pin(x: Pin) {
		const { view } = this;
		return new CustomListItem({ content: [new HBox({ renderType: "Bare", justifyContent: "SpaceBetween", items: [
			new VBox({ renderType: "Bare", items: [say(x.body), say([x.authorName, formatter.dateTime(x.at), ...(x.visibility === "internal" ? [view.text("replyInternal")] : [])].join(" · "), "nxMuted")] }).addStyleClass("nxGrow sapUiTinyMarginTopBottom"),
			...(this.write ? [new Button({ icon: "sap-icon://unpin", type: "Transparent", tooltip: view.text("tf.unpin"), press: () => void this.setPin(x.messageId, false) })] : [])
		] })] });
	}
	private async setPin(messageId: string, on: boolean) {
		if (await this.view.run(() => request(on ? "PUT" : "DELETE", `/api/v1/tickets/${this.ticket.id}/pins/${messageId}`))) MessageToast.show(this.view.text(on ? "tf.pinDone" : "tf.unpinDone"));
		await this.load(this.ticket);
	}
	/** Menü an einer Nachricht im Verlauf */
	messageMenu(source: Control, m: { id: string; text: string; actor: string; at: string; pinned: boolean; note: boolean }, split?: () => void) {
		const { view } = this;
		this.menu(source, [
			// Interne Notizen gehören nicht in eine Antwort an den Kunden
			...(m.note ? [] : [{ text: view.text("tf.quote"), icon: "response", press: () => { this.host.reply(`${view.text("tf.quoted", [m.actor, formatter.dateTime(m.at)])}\n${m.text.split("\n").map((x) => `> ${x}`).join("\n")}\n`); } }]),
			{ text: view.text(m.pinned ? "tf.unpin" : "tf.pin"), icon: m.pinned ? "unpin" : "pushpin-off", press: () => void this.setPin(m.id, !m.pinned) },
			...(split ? [{ text: view.text("tk.split"), icon: "split", press: split }] : [])
		]);
	}

	async report() {
		const { view } = this, { id } = this.ticket;
		await openRecord(view, {
			title: view.text("tf.report"), saveText: view.text("tf.reportOpen"), data: { internal: false }, fields: [{ name: "internal", label: "tf.reportNotes", type: "check", hint: "tf.reportInternal" }],
			save: (v) => { window.open(`/api/v1/tickets/${id}/report.pdf${v.internal ? "?internal=true" : ""}`, "_blank", "noopener"); return Promise.resolve(); }
		});
	}
	private menu(source: Control, entries: { text: string; icon?: string; press: () => void }[]) {
		const menu = new Menu({ items: entries.map((e) => { const item = new MenuItem({ press: e.press, ...(e.icon ? { icon: `sap-icon://${e.icon}` } : {}) }); item.setText(e.text); return item; }), closed: () => setTimeout(() => menu.destroy()) });
		this.view.getView()!.addDependent(menu);
		menu.openBy(source);
	}
}
