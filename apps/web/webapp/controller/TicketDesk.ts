import Button from "sap/m/Button";
import HBox from "sap/m/HBox";
import Label from "sap/m/Label";
import List from "sap/m/List";
import MultiComboBox from "sap/m/MultiComboBox";
import StandardListItem from "sap/m/StandardListItem";
import Title from "sap/m/Title";
import ToggleButton from "sap/m/ToggleButton";
import VBox from "sap/m/VBox";
import Item from "sap/ui/core/Item";
import formatter from "../model/formatter";
import { request } from "../service/Api";
import FollowUps, { type FollowUp } from "../service/followUps";
import type BaseController from "./BaseController";
import { openRecord } from "./RecordDialog";

interface Call { direction: string; outcome: string; callerName: string; callerNumber: string; note: string; startedAt: string; userName: string }
interface Data { calls: Call[]; followUps: FollowUp[]; watchers: { id: string; name: string; me: boolean }[] }
type Agent = { ID: string; DisplayName: string };

/** Anrufe, Rückrufe und Beobachter auf der Ticketseite; nur für das Team. */
export default class TicketDesk {
	private readonly view: BaseController;
	private readonly followUps: FollowUps;
	private readonly box = new VBox({ renderType: "Bare", visible: false }).addStyleClass("nxCard nxStack");
	private readonly watch: ToggleButton;
	private readonly watching: MultiComboBox;
	private readonly planned: List;
	private readonly calls: List;
	private ticket = { id: "", partnerId: "", phone: "", person: "", contactId: null as string | null };
	private agents: Promise<Agent[]> | undefined;
	private current: string[] = [];

	constructor(view: BaseController, host: VBox) {
		this.view = view;
		this.followUps = new FollowUps(view);
		const text = (key: string) => view.text(key), write = view.session().permissions.includes("ticket.write"), create = view.session().permissions.includes("ticket.create");
		this.planned = new List({ showSeparators: "Inner", noDataText: text("dsk.noFollowUps") });
		this.calls = new List({ showSeparators: "Inner", noDataText: text("dsk.noCalls"), headerText: text("dsk.tabCalls"), headerLevel: "H3" });
		this.watch = new ToggleButton({ text: text("dsk.watch"), icon: "sap-icon://show", press: () => void this.watchers(this.watch.getPressed() ? [this.me()] : [], this.watch.getPressed() ? [] : [this.me()]) });
		this.watching = new MultiComboBox(view.createId("watchers"), { width: "100%", visible: write, selectionFinish: () => {
			const chosen = this.watching.getSelectedKeys();
			void this.watchers(chosen.filter((x) => !this.current.includes(x)), this.current.filter((x) => !chosen.includes(x)));
		} });
		this.box.addItem(new HBox({ renderType: "Bare", justifyContent: "SpaceBetween", alignItems: "Center", items: [
			new Title({ text: text("dsk.tabFollowUps"), level: "H2" }), new Button(view.createId("addTicketFollowUp"), { icon: "sap-icon://add", type: "Transparent", tooltip: text("dsk.addFollowUp"), visible: create, press: () => void this.edit() })
		] }));
		for (const x of [this.planned, this.calls, new HBox({ renderType: "Bare", justifyContent: "SpaceBetween", alignItems: "Center", items: [new Title({ text: text("dsk.watchers"), level: "H2" }), this.watch] }),
			new Label({ text: text("dsk.watchersLabel"), labelFor: this.watching, visible: write }), this.watching]) this.box.addItem(x);
		host.addItem(this.box);
	}
	private me() { return this.view.session().id; }

	async load(ticket: { id: string; partnerId: string; phone: string; person: string; contactId: string | null }) {
		this.ticket = ticket;
		try {
			const [data, agents] = await Promise.all([request<Data>("GET", `/api/v1/tickets/${ticket.id}/desk`), this.agents ??= request<{ value: Agent[] }>("GET", "/odata/v4/Agents?$select=ID,DisplayName&$filter=Active eq true&$orderby=DisplayName").then((r) => r.value)]);
			if (ticket.id !== this.ticket.id) return;
			const text = (key: string) => this.view.text(key), row = (title: string, description: string) => new StandardListItem({ wrapping: true }).setTitle(title).setDescription(description);
			this.planned.destroyItems();
			for (const f of data.followUps) {
				const item = row(f.subject, [text(`dsk.kind.${f.kind}`), formatter.dateTime(f.dueAt), f.assigneeName ?? text("dsk.anyone")].join(" · ")).setInfo(f.status === "open" ? (f.overdue ? text("dsk.overdue") : "") : text(`dsk.status.${f.status}`)).setInfoState(f.overdue ? "Error" : "None");
				if (f.status === "open") item.setType("Active").attachPress(() => void this.act(f));
				this.planned.addItem(item);
			}
			this.calls.destroyItems();
			this.calls.setVisible(data.calls.length > 0);
			for (const c of data.calls) this.calls.addItem(row(c.note || c.callerName || c.callerNumber || "–", [text(`dsk.direction.${c.direction}`), c.callerName || c.callerNumber, formatter.dateTime(c.startedAt), c.userName].filter(Boolean).join(" · ")).setInfo(text(`dsk.outcome.${c.outcome}`)));
			this.current = data.watchers.map((w) => w.id);
			this.watch.setPressed(data.watchers.some((w) => w.me));
			this.watching.destroyItems();
			for (const a of agents) { const item = new Item({ key: a.ID }); item.setText(a.DisplayName); this.watching.addItem(item); }
			this.watching.setSelectedKeys(this.current);
			this.box.setVisible(true);
		} catch (e) { this.view.showError(e); }
	}
	private async watchers(add: string[], remove: string[]) {
		if (!add.length && !remove.length) return;
		await this.view.run(() => request("PUT", `/api/v1/tickets/${this.ticket.id}/watchers`, { add, remove }));
		await this.load(this.ticket);
	}
	async edit() { const { id, partnerId, phone, person, contactId } = this.ticket; if (await this.followUps.edit(undefined, { kind: phone ? "callback" : "reminder", taskId: id, partnerId, phone, person, contactId })) await this.load(this.ticket); }
	private async act(f: FollowUp) {
		// Erledigen ist der häufigste Schritt; alles Weitere steht in der Liste der Rückrufe
		if (await this.followUps.close(f, "done")) await this.load(this.ticket);
	}
	/** Ähnliches Anliegen: Kunde, Einstufung, Geräte und Checkliste übernehmen */
	async copy(title: string, related = false): Promise<string | undefined> {
		let id: string | undefined;
		await openRecord(this.view, {
			title: this.view.text("dsk.copyTicket"), saveText: this.view.text("dsk.copy"), fields: [{ name: "title", label: "ticketTitle", required: true, maxLength: 200 }, ...(this.view.session().permissions.includes("ticket.write") ? [{ name: "related", label: "dsk.link", type: "check" as const, hint: "dsk.linkHint" }] : [])],
			data: { title, related }, save: async (v) => { id = (await request<{ id: string }>("POST", `/api/v1/tickets/${this.ticket.id}/copy`, { title: v.title, ...(v.related ? { related: true } : {}) })).id; }
		});
		return id;
	}
}
