import MessageToast from "sap/m/MessageToast";
import type { Button$PressEvent } from "sap/m/Button";
import Column from "sap/m/Column";
import type ColumnListItem from "sap/m/ColumnListItem";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Dialog from "sap/m/Dialog";
import type HBox from "sap/m/HBox";
import ObjectStatus from "sap/m/ObjectStatus";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import CustomData from "sap/ui/core/CustomData";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { AggregationBindingInfo } from "sap/ui/base/ManagedObject";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type Context from "sap/ui/model/odata/v4/Context";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import itsmFormatter from "../model/itsmFormatter";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { Picker } from "../service/pick";
import ListSupport, { type State } from "../service/ListSupport";
import TicketActions, { type TicketRef } from "./TicketActions";
import TicketBoard from "./TicketBoard";
import { customFields } from "../service/customFilter";
import { LISTS, myQueues } from "../service/listFields";

type Named = { value: { ID: string; Name?: string; DisplayName?: string; Active: boolean }[] };

/**
 * @namespace nexora.web.controller
 */
export default class Tickets extends TicketActions {
	private internal: boolean;
	private list: ListSupport;
	private board: TicketBoard | undefined;
	private picker: Picker;
	private selectedId: string | undefined;
	private narrowed = false;
	/** Warteschlangen, in denen ich Mitglied bin; null, solange sie laden */
	private myQueues: string[] | null = null;
	private priorities: number[] = [];

	/** Übernimmt das dringendste freie Ticket und öffnet es */
	async onNextTicket() {
		let id: string | null = null;
		if (!(await this.run(async () => { ({ id } = await request<{ id: string | null }>("POST", "/api/v1/tickets/next")); }))) return;
		if (id) { MessageToast.show(this.text("tk.assignedMe")); this.openTicket(id); } else MessageToast.show(this.text("tt.nextNone"));
	}
	onDesk() { this.router().navTo("desk"); }
	onInit() {
		this.internal = this.may("ticket.internal");
		if (this.internal) this.addInternalColumns();
		// Vor der Liste anmelden: sie richtet sich nach dem gewählten Ticket
		for (const route of ["tickets", "ticketSplit"])
			this.router().getRoute(route)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
				const args = event.getParameter("arguments") as { id?: string; "?query"?: State };
				this.selectedId = args.id;
				this.markSelected();
				const { newFor, device } = args["?query"] ?? {};
				if (!newFor) return;
				// Parameter verbrauchen, damit Neuladen und Zurück den Dialog nicht erneut öffnen
				this.router().navTo("tickets", {}, true);
				void this.openTicketForm(newFor === "me" ? undefined : newFor, undefined, device ? { ciIds: [device] } : {});
			});
		this.getOwnerComponent()!.getEventBus().subscribe("ticket", "changed", () => { this.list.refresh(); this.board?.refresh(); });
		const rules = LISTS.tickets;
		this.list = new ListSupport(this, {
			list: "tickets", route: "tickets", detailRoute: "ticketSplit", bar: "bar", table: "table", toolbar: "toolbar",
			extra: { mode: "table" },
			fields: rules.fields(this, { custom: customFields(this, "ticket"), queues: () => this.inMyQueues() }), sorts: rules.sorts(this),
			groups: [
				{ key: "status", label: "status", path: "Status", text: (r) => this.formatter.ticketStatus.call(this, r.getProperty("Status") as string, null) },
				{ key: "prio", label: "priority", path: "Priority", text: (r) => this.formatter.priority.call(this, r.getProperty("Priority") as number) },
				{ key: "partner", label: "customer", path: "Partner/Name", text: (r: Context) => r.getProperty("Partner/Name") as string },
				...(this.internal ? [{ key: "assignee", label: "assignee", path: "Assignee/DisplayName", text: (r: Context) => (r.getProperty("Assignee/DisplayName") as string | null) ?? this.text("unassigned") }, { key: "queue", label: "itm.queue", path: "Queue/Name", text: (r: Context) => (r.getProperty("Queue/Name") as string | null) ?? this.text("tk.none") }] : [])
			],
			onState: (state) => this.showMode(state), tableActive: (state) => state.mode !== "board"
		});
		this.picker = new Picker(this, this.list, "toolbar", (count) => this.json("filter").setProperty("/selected", count));
	}

	// ── Filter ──
	private async loadQueues() {
		this.myQueues = await myQueues();
		if (this.list.state.view !== "myQueues") return;
		if (this.list.state.mode === "board") this.showMode(this.list.state);
		else this.list.load();
	}
	private inMyQueues() {
		if (!this.myQueues) void this.loadQueues().catch((e: unknown) => this.showError(e));
		return this.myQueues;
	}

	/** Frist, Zuständigkeit und Kategorie nur mit Recht binden; die Bindung allein würde sonst abgelehnte Anfragen auslösen. */
	private addInternalColumns() {
		const table = this.byId("table") as Table;
		// Frist und Zuständigkeit sind intern wichtiger; das Meldedatum bleibt über „Spalten“ wählbar
		table.getColumns().find((c) => c.data("key") === "created")!.setVisible(false);
		const item = (table.getBindingInfo("items") as AggregationBindingInfo).template as ColumnListItem;
		const raw = (path: string) => ({ path, targetType: "any" });
		const add = (key: string, label: string, width: string, cell: ObjectStatus | Text, visible = true) => {
			table.addColumn(new Column({ importance: "Medium", width, visible, header: new Text({ text: this.text(label) }), customData: [new CustomData({ key: "key", value: key })] }));
			item.addCell(cell);
		};
		// Intern steht der eigene Status, sofern gesetzt, statt des festen
		const at = table.getColumns().findIndex((c) => c.data("key") === "status");
		item.removeCell(at)?.destroy();
		item.insertCell(new ObjectStatus({
			text: { parts: [raw("Status"), raw("WaitReason"), raw("StateName"), raw("EscalatedAt")], formatter: (status: string, wait: string | null, own: string, at: string | null) => [this.formatter.ownStatus.call(this, status, wait, own), at && this.text("tf.escalated")].filter(Boolean).join(" · ") },
			state: { parts: [raw("Status"), raw("EscalatedAt")], formatter: (status: string, at: string | null) => (at ? "Error" : this.formatter.ticketStatusState(status)) }
		}), at);
		add("due", "dueAt", "8.5rem", new ObjectStatus({
			text: { parts: [raw("DueAt"), raw("Status")], formatter: this.formatter.due.bind(this) },
			state: { parts: [raw("DueAt")], formatter: this.formatter.dueState }
		}));
		add("assignee", "assignee", "8rem", new Text({ text: { path: "Assignee/DisplayName" } }));
		add("category", "category", "9rem", new Text({ text: { path: "Category/Name" } }), false);
		add("queue", "itm.queue", "8rem", new Text({ text: { path: "Queue/Name" } }), false);
		add("tags", "itm.tags", "9rem", new Text({ text: { path: "Tags", formatter: itsmFormatter.tags } }), false);
	}

	// ── Darstellung: Tabelle, Board, zwei Spalten ──
	onMode() {
		const mode = this.json("filter").getProperty("/mode") as string;
		if (mode !== "split" && this.selectedId) this.router().navTo("tickets", { "?query": this.list.query({ ...this.list.state, mode }) }, true);
		else this.list.set({ mode });
	}
	private showMode(state: State) {
		const table = this.byId("table") as Table;
		const split = state.mode === "split";
		if (!!this.selectedId !== this.narrowed) this.list.showBar(!this.selectedId);
		this.narrowed = !!this.selectedId;
		table.setMode(this.may("ticket.write") && !this.selectedId ? "MultiSelect" : "None");
		if (this.selectedId) table.getColumns().forEach((c) => c.setVisible(["title", "status"].includes(c.data("key") as string)));
		// Zwei Spalten passen auch in die schmale Liste; feste Breite verhindert das Umbrechen unter den Betreff
		table.setContextualWidth(this.selectedId ? "Desktop" : "Auto");
		this.picker.clear();
		if (state.mode === "board") {
			this.board ??= new TicketBoard(this, this.byId("board") as HBox, this.internal);
			this.board.load(this.list.filters(), this.list.order(), this.list.search());
		} else if (split) this.markSelected();
	}
	onUpdateFinished() { this.list.updateCount(); this.markSelected(); }
	private markSelected() {
		for (const item of (this.byId("table") as Table).getItems()) {
			const context = item.getBindingContext() as Context | undefined; // Gruppenköpfe haben keinen Eintrag
			item.setProperty("navigated", !!this.selectedId && context?.getProperty("ID") === this.selectedId);
		}
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) { this.showError(error); return; }
		this.list.updateCount();
		// Zwei-Spalten-Ansicht ohne Auswahl: am großen Bildschirm gleich den ersten Vorgang zeigen
		if (this.list.state.mode !== "split" || this.selectedId || this.deskIsNarrow()) return;
		const first = this.list.binding().getCurrentContexts()[0];
		if (first) this.openTicket(first.getProperty("ID") as string, true);
	}
	onOpen(event: ListItemBase$PressEvent) { this.openTicket((event.getSource().getBindingContext() as Context).getProperty("ID") as string); }
	openTicket(id: string, replace = false) {
		if (this.list.state.mode === "split") this.router().navTo("ticketSplit", { id, "?query": this.list.query() }, replace);
		else this.router().navTo("ticket", { id });
	}
	private deskIsNarrow() { return (this.getOwnerComponent()!.getModel("desk") as JSONModel).getProperty("/narrow") as boolean; }
	/** Das ausgeblendete Board aktualisiert sich weiter, zählt dann aber nicht mit. */
	setCount(count: number) { if (this.json("filter").getProperty("/mode") === "board") this.json("filter").setProperty("/count", count); }

	onCreate() { void this.openTicketForm(); }
	protected ticketSaved(id: string) { this.openTicket(id); }
	protected ticketAdded() { void this.ticketChanged(); }

	// ── Status am Board ──
	/** Fragt den Server nach erlaubten Wechseln: die Regeln stehen nur dort. */
	async transitions(id: string) { return (await request<{ value: string[] }>("GET", `/api/v1/tickets/${id}/transitions`)).value; }
	transitionLabel(from: string, to: string) { return this.actionLabel(from, to); }
	moveTicket(ticket: TicketRef, to: string) { this.startStatus(ticket, to); }
	protected ticketChanged() { this.board?.refresh(); this.list.refresh(); return Promise.resolve(); }

	// ── Mehrfachaktionen ──
	async onBulk(event: Button$PressEvent) {
		const kind = event.getSource().data("kind") as string;
		await this.run(async () => {
			const options = kind === "assign" ? await this.active("Agents?$select=ID,DisplayName,Active") : kind === "category" ? await this.active("TicketCategories?$select=ID,Name,Active") : kind === "queue" ? await this.active("TicketQueues?$select=ID,Name,Active") : kind === "tag" ? (await this.active("TicketTags?$select=ID,Name,Active")).slice(1) : [];
			if (kind === "priority") this.priorities = (await request<{ priorityMatrix: number[] }>("GET", "/api/v1/itsm/settings")).priorityMatrix;
			this.setJson("bulkForm", { kind, options, value: kind === "assign" ? this.session().id : kind === "tag" ? options[0]?.key ?? "" : "", remove: false, Impact: "3", Urgency: "3", title: this.text(kind === "assign" ? "tk.assign" : { category: "tk.setCategory", priority: "tk.setPriority", queue: "itm.setQueue", tag: "itm.setTag" }[kind]!), count: this.json("filter").getProperty("/selected") as number });
			await this.openDialog("TicketBulk");
		});
	}
	/** Vorschau; verbindlich rechnet der Server mit derselben, eingestellten Matrix */
	priorityFrom(impact: string, urgency: string) { return impact && urgency ? this.formatter.priority.call(this, this.priorities[(Number(impact) - 1) * 3 + Number(urgency) - 1] ?? null) : ""; }
	private async active(url: string) {
		const { value } = await request<Named>("GET", `/odata/v4/${url}`);
		return [{ key: "", text: "–" }, ...value.filter((x) => x.Active).map((x) => ({ key: x.ID, text: x.Name ?? x.DisplayName! }))];
	}
	async onRunBulk() {
		const f = this.json("bulkForm").getData() as Record<string, string> & { remove: boolean };
		if (f.kind === "tag" && !f.value) return;
		const body = f.kind === "assign" ? { AssigneeID: f.value || null } : f.kind === "category" ? { CategoryID: f.value || null } : f.kind === "queue" ? { QueueID: f.value || null } : { Impact: Number(f.Impact), Urgency: Number(f.Urgency) };
		const items = this.picker.rows().map((r) => ({ id: r.ID, label: `${r.Number as string} ${r.Title as string}`, etag: r["@odata.etag"] }));
		(this.byId("ticketBulk") as Dialog).close();
		await runBulk(this, f.title, items, (item) => (f.kind === "tag"
			? request("POST", `/api/v1/tickets/${item.id}/tags`, { [f.remove ? "remove" : "add"]: [f.value] })
			: request("PATCH", `/odata/v4/Tickets(${item.id})`, body, { "If-Match": item.etag })));
		this.picker.clear();
		this.list.refresh();
	}
}
