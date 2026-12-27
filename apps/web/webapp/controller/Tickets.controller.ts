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
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type Context from "sap/ui/model/odata/v4/Context";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import itsmFormatter from "../model/itsmFormatter";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { berlinDay, berlinStart } from "../service/dates";
import ListSupport, { type State } from "../service/ListSupport";
import TicketActions, { type TicketRef } from "./TicketActions";
import TicketBoard from "./TicketBoard";
import { customFilter, customOptions } from "../service/customFilter";

const FINAL = ["resolved", "closed", "rejected", "cancelled"];
const STATUSES = ["new", "approval", "in_progress", "waiting", ...FINAL];
type Named = { value: { ID: string; Name?: string; DisplayName?: string; Active: boolean }[] };
const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);

/**
 * @namespace nexora.web.controller
 */
export default class Tickets extends TicketActions {
	private internal: boolean;
	private list: ListSupport;
	private board: TicketBoard | undefined;
	private selectedId: string | undefined;
	private narrowed = false;
	/** Warteschlangen, in denen ich Mitglied bin; null, solange sie laden */
	private myQueues: string[] | null = null;
	private priorities: number[] = [];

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
				const newFor = args["?query"]?.newFor;
				if (!newFor) return;
				// Parameter verbrauchen, damit Neuladen und Zurück den Dialog nicht erneut öffnen
				this.router().navTo("tickets", {}, true);
				void this.openTicketForm(newFor === "me" ? undefined : newFor);
			});
		this.getOwnerComponent()!.getEventBus().subscribe("ticket", "changed", () => { this.list.refresh(); this.board?.refresh(); });
		this.list = new ListSupport(this, {
			list: "tickets", route: "tickets", detailRoute: "ticketSplit", bar: "bar", table: "table", toolbar: "toolbar",
			extra: { mode: "table" },
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{ key: "view", label: "tk.scope", kind: "select", initial: "open", options: this.options("ticketView.", ["open", ...(this.internal ? ["mine", "myQueues", "unassigned", "overdue", "dueToday", "unanswered"] : []), "waiting", "approval", "resolved", "all"]), filter: ([v]) => this.scope(v) },
				{ key: "status", label: "status", kind: "multi", path: "Status", options: this.options("ticketStatus.", STATUSES) },
				{ key: "prio", label: "priority", kind: "multi", path: "Priority", numeric: true, options: this.options("priority.", ["1", "2", "3", "4"]) },
				...(this.internal ? [
					{ key: "partner", label: "customer", kind: "partner" as const, path: "PartnerID" },
					{ key: "category", label: "category", kind: "multi" as const, options: () => this.names("TicketCategories?$select=ID,Name,Active"), filter: (ids: string[]) => this.anyOf("CategoryID", ids) },
					{ key: "assignee", label: "assignee", kind: "multi" as const, options: () => this.names("Agents?$select=ID,DisplayName,Active"), filter: (ids: string[]) => this.anyOf("AssigneeID", ids) },
					{ key: "own", label: "tk.ownState", kind: "multi" as const, options: () => this.names("TicketStates?$select=ID,Name,Active"), filter: (ids: string[]) => this.anyOf("StateID", ids) },
					{ key: "queue", label: "itm.queue", kind: "multi" as const, options: () => this.names("TicketQueues?$select=ID,Name,Active"), filter: (ids: string[]) => this.anyOf("QueueID", ids) },
					{ key: "tag", label: "itm.tag", kind: "multi" as const, options: async () => (await this.names("TicketTags?$select=ID,Name,Active")).slice(1).map((o) => ({ key: o.text, text: o.text })), filter: (names: string[]) => (names.length ? new Filter({ and: false, filters: names.map((n) => new Filter("Tags", FilterOperator.Contains, `|${n}|`)) }) : undefined) },
					{ key: "quality", label: "itm.quality", kind: "select" as const, initial: "all", options: [{ key: "all", text: this.text("view.all") }, ...this.options("itm.qf.", ["unique", "responseMissed", "resolutionMissed", "firstTime", "reopened"])], filter: ([v]: string[]) => this.quality(v) },
					{ key: "custom", label: "wf.customFields", kind: "multi" as const, options: () => customOptions(this), filter: customFilter },
					{ key: "customText", label: "wf.customText", kind: "search" as const, filter: ([v]: string[]) => (v.trim() ? new Filter("CustomValues", FilterOperator.Contains, v.trim()) : undefined) },
					{ key: "resolved", label: "itm.resolvedPeriod", kind: "period" as const, path: "ResolvedAt" }
				] : []),
				{ key: "type", label: "ticketType", kind: "select", initial: "all", path: "Type", options: [{ key: "all", text: this.text("view.all") }, ...this.options("ticketType.", ["incident", "request"])] },
				{ key: "period", label: "tk.period", kind: "period", path: "CreatedAt" }
			],
			sorts: [
				{ key: "CreatedAt", label: "sort.CreatedAt", desc: true },
				...(this.internal ? [{ key: "DueAt", label: "sort.DueAt", filter: new Filter("DueAt", FilterOperator.NE, null) }] : []),
				{ key: "Priority", label: "sort.Priority" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }, { key: "Partner", label: "customer", path: "Partner/Name" }
			],
			groups: [
				{ key: "status", label: "status", path: "Status", text: (r) => this.formatter.ticketStatus.call(this, r.getProperty("Status") as string, null) },
				{ key: "prio", label: "priority", path: "Priority", text: (r) => this.formatter.priority.call(this, r.getProperty("Priority") as number) },
				{ key: "partner", label: "customer", path: "Partner/Name", text: (r: Context) => r.getProperty("Partner/Name") as string },
				...(this.internal ? [{ key: "assignee", label: "assignee", path: "Assignee/DisplayName", text: (r: Context) => (r.getProperty("Assignee/DisplayName") as string | null) ?? this.text("unassigned") }, { key: "queue", label: "itm.queue", path: "Queue/Name", text: (r: Context) => (r.getProperty("Queue/Name") as string | null) ?? this.text("tk.none") }] : [])
			],
			onState: (state) => this.showMode(state), tableActive: (state) => state.mode !== "board"
		});
	}

	// ── Filter ──
	private options(prefix: string, keys: string[]) { return keys.map((key) => ({ key, text: this.text(prefix + key) })); }
	/** Auswahlliste mit „–“ für „nicht gesetzt“; Ausgeschiedene bleiben filterbar, stehen aber hinten. */
	private async names(url: string) {
		const { value } = await request<Named>("GET", `/odata/v4/${url}`);
		return [{ key: "none", text: this.text("tk.none") }, ...value.sort((a, b) => Number(b.Active) - Number(a.Active)).map((x) => ({ key: x.ID, text: x.Name ?? x.DisplayName! }))];
	}
	private anyOf(path: string, ids: string[]) {
		return ids.length ? new Filter({ and: false, filters: ids.map((id) => eq(path, id === "none" ? null : id)) }) : undefined;
	}
	/** Dieselben Bedingungen wie im Qualitätsbericht; Duplikate zählen dort nicht */
	private quality(value: string): Filter[] {
		if (value === "all") return [];
		const zero = [eq("ReopenCount", 0), eq("HandoffCount", 0)];
		return [eq("DuplicateOfID", null), ...({ responseMissed: [eq("ResponseMet", false)], resolutionMissed: [eq("ResolutionMet", false)], firstTime: zero, reopened: [new Filter("ReopenCount", FilterOperator.GT, 0)] }[value] ?? [])];
	}
	private async loadQueues() {
		this.myQueues = (await request<{ value: { id: string; mine: boolean }[] }>("GET", "/api/v1/itsm/queues")).value.filter((q) => q.mine).map((q) => q.id);
		if (this.list.state.view !== "myQueues") return;
		if (this.list.state.mode === "board") this.showMode(this.list.state);
		else this.list.load();
	}
	private inMyQueues() {
		if (!this.myQueues) void this.loadQueues().catch((e: unknown) => this.showError(e));
		// Ohne Mitgliedschaft bleibt die Liste leer
		return this.anyOf("QueueID", this.myQueues?.length ? this.myQueues : ["00000000-0000-0000-0000-000000000000"])!;
	}
	private scope(view: string): Filter[] {
		// Am Board bestimmen die Spalten den Status; „Gelöst“ soll dort nicht leer bleiben
		const open = this.list.state.mode === "board" ? [] : FINAL.map((s) => new Filter("Status", FilterOperator.NE, s));
		// Ein ausdrücklich gewählter Status hat Vorrang vor der Voreinstellung „Offen“
		if (view === "open") return this.list.state.status ? [] : open;
		return ({
			all: [], waiting: [eq("Status", "waiting")], approval: [eq("Status", "approval")], resolved: [eq("Status", "resolved")],
			...(this.internal ? {
				mine: [...open, eq("AssigneeID", this.session().id)], ...(view === "myQueues" ? { myQueues: [...open, this.inMyQueues()] } : {}), unassigned: [...open, eq("AssigneeID", null)], unanswered: [...open, eq("Unanswered", true)],
				overdue: [new Filter("DueAt", FilterOperator.LT, new Date().toISOString())],
				dueToday: [new Filter("DueAt", FilterOperator.GE, new Date().toISOString()), new Filter("DueAt", FilterOperator.LT, berlinStart(berlinDay(1)))]
			} : {})
		} as Record<string, Filter[]>)[view] ?? open;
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
			text: { parts: ["Status", "WaitReason", "StateName"], formatter: this.formatter.ownStatus.bind(this) }, state: { path: "Status", formatter: this.formatter.ticketStatusState }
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
		this.json("filter").setProperty("/selected", 0);
		table.removeSelections(true);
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

	// ── Status am Board ──
	/** Fragt den Server nach erlaubten Wechseln: die Regeln stehen nur dort. */
	async transitions(id: string) { return (await request<{ value: string[] }>("GET", `/api/v1/tickets/${id}/transitions`)).value; }
	transitionLabel(from: string, to: string) { return this.actionLabel(from, to); }
	moveTicket(ticket: TicketRef, to: string) { this.startStatus(ticket, to); }
	protected ticketChanged() { this.board?.refresh(); this.list.refresh(); return Promise.resolve(); }

	// ── Mehrfachaktionen ──
	onSelection() { this.json("filter").setProperty("/selected", (this.byId("table") as Table).getSelectedContexts().length); }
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
		const table = this.byId("table") as Table;
		const items = (table.getSelectedContexts() as Context[]).map((c) => ({ id: c.getProperty("ID") as string, label: `${c.getProperty("Number") as string} ${c.getProperty("Title") as string}`, etag: c.getProperty("@odata.etag") as string }));
		(this.byId("ticketBulk") as Dialog).close();
		await runBulk(this, f.title, items, (item) => (f.kind === "tag"
			? request("POST", `/api/v1/tickets/${item.id}/tags`, { [f.remove ? "remove" : "add"]: [f.value] })
			: request("PATCH", `/odata/v4/Tickets(${item.id})`, body, { "If-Match": item.etag })));
		table.removeSelections(true);
		this.onSelection();
		this.list.refresh();
	}
}
