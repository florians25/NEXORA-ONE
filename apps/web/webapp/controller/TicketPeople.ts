import Button from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import CustomListItem from "sap/m/CustomListItem";
import HBox from "sap/m/HBox";
import Link from "sap/m/Link";
import List from "sap/m/List";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Panel from "sap/m/Panel";
import formatter from "../model/formatter";
import { request } from "../service/Api";
import { foldCard } from "../service/foldCard";
import type BaseController from "./BaseController";
import { openRecord } from "./RecordDialog";

interface Person { id: string; name: string; jobTitle: string; phone: string; mobile: string; email: string; inCopy: boolean }
interface Past { id: string; number: string; title: string; status: string; partnerName?: string; resolution: string; resolvedAt: string | null; createdAt: string; own: boolean; match?: number }
interface Loaded { id: string; partnerId: string; contactId: string | null; open: boolean }

const say = (text: string, css = "", lines = 0) => { const x = new Text({ wrapping: true, renderWhitespace: true, ...(lines ? { maxLines: lines } : {}) }); x.setText(text); return css ? x.addStyleClass(css) : x; };

/** Personen am Ticket und was beim selben Thema schon geholfen hat; nur für das Team. */
export default class TicketPeople {
	private readonly view: BaseController;
	private readonly insert: (text: string) => void;
	private readonly people: List;
	private readonly solved: List;
	private readonly past: List;
	private readonly add: Button;
	private readonly solvedCard: VBox;
	private readonly solvedFold: Panel;
	private readonly pastTitle: Title;
	private ticket: Loaded = { id: "", partnerId: "", contactId: null, open: false };
	private current: Person[] = [];

	constructor(view_: BaseController, host: VBox, hints: VBox, insert: (text: string) => void) {
		this.view = view_;
		this.insert = insert;
		const { view } = this, text = (key: string) => view.text(key);
		const heading = new Title(view.createId("peopleTitle"), { text: text("tw.people"), level: "H2" });
		this.add = new Button(view.createId("addPerson"), { icon: "sap-icon://add", type: "Transparent", tooltip: text("tw.addPerson"), press: () => void this.edit() });
		this.people = new List(view.createId("people"), { showSeparators: "Inner", noDataText: text("tw.noPeople"), ariaLabelledBy: [heading] });
		const card = new VBox({ renderType: "Bare", items: [new HBox({ renderType: "Bare", items: [heading, this.add] }), this.people] }).addStyleClass("nxCard");
		const solvedTitle = new Title(view.createId("solvedTitle"), { text: text("tw.solved"), level: "H2" });
		this.solved = new List(view.createId("solved"), { showSeparators: "Inner", ariaLabelledBy: [solvedTitle] });
		this.pastTitle = new Title({ text: text("tw.past"), level: "H3" });
		this.past = new List(view.createId("past"), { showSeparators: "Inner", ariaLabelledBy: [this.pastTitle] });
		this.solvedCard = new VBox({ renderType: "Bare", visible: false, items: [solvedTitle, this.solved, this.pastTitle, this.past] }).addStyleClass("nxCard");
		host.addItem(card);
		hints.insertItem(this.solvedCard, 0);
		this.solvedFold = foldCard(view, "solvedCard", this.solvedCard, true);
		foldCard(view, "peopleCard", card, true);
	}
	private may(permission: string) { return this.view.session().permissions.includes(permission); }

	async load(ticket: Loaded) {
		this.ticket = ticket;
		try {
			const [people, history] = await Promise.all([request<{ value: Person[] }>("GET", `/api/v1/tickets/${ticket.id}/people`), request<{ solved: Past[]; person: Past[] }>("GET", `/api/v1/tickets/${ticket.id}/solutions`)]);
			if (ticket.id !== this.ticket.id) return;
			this.current = people.value;
			const write = ticket.open && this.may("ticket.write");
			this.add.setVisible(write);
			this.people.destroyItems();
			for (const x of people.value) this.people.addItem(this.person(x, write));
			this.solved.destroyItems();
			this.past.destroyItems();
			for (const x of history.solved) this.solved.addItem(this.solution(x, write));
			for (const x of history.person) this.past.addItem(this.earlier(x));
			this.solved.setVisible(history.solved.length > 0);
			this.pastTitle.setVisible(history.person.length > 0);
			this.past.setVisible(history.person.length > 0);
			this.solvedCard.setVisible(history.solved.length + history.person.length > 0);
			(this.view.byId("solvedTitle") as Title).setText(history.solved.length ? `${this.view.text("tw.solved")} (${history.solved.length})` : this.view.text("tw.solved"));
			this.solvedFold.invalidate();
			this.view.json("t").setProperty("/hintSolved", history.solved.length);
		} catch (e) { this.view.showError(e); }
	}
	private person(x: Person, write: boolean) {
		const phone = x.phone || x.mobile;
		return new CustomListItem({ content: [new HBox({ renderType: "Bare", justifyContent: "SpaceBetween", alignItems: "Center", items: [
			new VBox({ renderType: "Bare", items: [
				say(x.name), ...(x.jobTitle ? [say(x.jobTitle, "nxMuted")] : []),
				...(phone ? [new Link({ href: `tel:${phone.replace(/[^\d+]/g, "")}` }).setText(phone)] : []),
				new CheckBox({ text: this.view.text("tw.inCopy"), selected: x.inCopy, enabled: write && (!!x.email || x.inCopy), tooltip: x.email ? this.view.text("tw.inCopyHint") : this.view.text("tw.noEmail"), select: (event) => void this.save({ contactId: x.id, inCopy: !!event.getParameter("selected") }) })
			] }).addStyleClass("nxGrow"),
			new Button({ icon: "sap-icon://decline", type: "Transparent", tooltip: `${this.view.text("tw.removePerson")}: ${x.name}`, visible: write, press: () => void this.change(() => request("DELETE", `/api/v1/tickets/${this.ticket.id}/people/${x.id}`)) })
		] })] });
	}
	private solution(x: Past, write: boolean) {
		return new CustomListItem({ content: [new VBox({ renderType: "Bare", items: [
			new Link({ wrapping: true, press: () => this.open(x.id) }).setText(x.title),
			say(x.resolution, "", 4),
			...(x.match === undefined ? [] : [new ObjectStatus({ text: this.view.text("tw.match", [String(x.match)]), state: x.match >= 67 ? "Success" : x.match >= 34 ? "Warning" : "None", inverted: true })]),
			say([x.own ? "" : this.view.text("tw.otherCustomer"), x.number, x.resolvedAt ? formatter.dateTime(x.resolvedAt) : ""].filter(Boolean).join(" · "), "nxMuted"),
			new Button({ text: this.view.text("tw.useSolution"), tooltip: `${this.view.text("tw.useSolution")}: ${x.title}`, type: "Transparent", icon: "sap-icon://paste", visible: write, press: () => this.insert(x.resolution) })
		] }).addStyleClass("sapUiTinyMarginTopBottom")] });
	}
	private earlier(x: Past) {
		return new CustomListItem({ content: [new VBox({ renderType: "Bare", items: [
			new Link({ wrapping: true, press: () => this.open(x.id) }).setText(x.title), say([x.number, formatter.dateTime(x.createdAt), this.view.text(`ticketStatus.${x.status}`)].join(" · "), "nxMuted")
		] })] });
	}
	private open(id: string) { this.view.router().navTo("ticket", { id }); }
	private async change(action: () => Promise<unknown>) {
		if (await this.view.run(action)) MessageToast.show(this.view.text("saved"));
		await this.load(this.ticket);
	}
	private save(body: object) { return this.change(() => request("POST", `/api/v1/tickets/${this.ticket.id}/people`, body)); }
	private async edit() {
		const { partnerId, contactId, id } = this.ticket, taken = new Set([contactId, ...this.current.map((x) => x.id)]);
		let options: { key: string; text: string }[] = [];
		if (!(await this.view.run(async () => {
			const { value } = await request<{ value: { ID: string; FirstName: string; LastName: string; JobTitle: string }[] }>("GET", `/odata/v4/BusinessPartners(${partnerId})/Contacts?$select=ID,FirstName,LastName,JobTitle&$orderby=LastName`);
			options = value.filter((k) => !taken.has(k.ID)).map((k) => ({ key: k.ID, text: [[k.FirstName, k.LastName].filter(Boolean).join(" "), k.JobTitle].filter(Boolean).join(", ") }));
		}))) return;
		const create = this.may("partner.write");
		if (!create && !options.length) { MessageToast.show(this.view.text("tw.noMore")); return; }
		const fresh = { visible: "${r>/contactId} === ''" };
		if (await openRecord(this.view, {
			title: this.view.text("tw.addPerson"), data: { contactId: options[0]?.key ?? "", firstName: "", lastName: "", email: "", phone: "", inCopy: false },
			fields: [
				{ name: "contactId", label: "contact", type: "select", options: [...options, ...(create ? [{ key: "", text: this.view.text("tw.newPerson") }] : [])] },
				...(create ? [{ name: "firstName", label: "firstName", maxLength: 100, ...fresh }, { name: "lastName", label: "lastName", required: true, maxLength: 100, ...fresh }, { name: "email", label: "email", maxLength: 254, ...fresh }, { name: "phone", label: "phone", maxLength: 50, ...fresh }] : []),
				{ name: "inCopy", label: "tw.inCopy", type: "check", hint: "tw.inCopyHint" }
			],
			save: (v) => request("POST", `/api/v1/tickets/${id}/people`, { inCopy: v.inCopy, ...(v.contactId ? { contactId: v.contactId } : { contact: { firstName: v.firstName, lastName: v.lastName, email: v.email, phone: v.phone } }) })
		})) await this.load(this.ticket);
	}
}
