import Button from "sap/m/Button";
import type CheckBox from "sap/m/CheckBox";
import type HBox from "sap/m/HBox";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type IconTabFilter from "sap/m/IconTabFilter";
import type MultiComboBox from "sap/m/MultiComboBox";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import Fragment from "sap/ui/core/Fragment";
import JSONModel from "sap/ui/model/json/JSONModel";
import formatter from "../model/formatter";
import itm from "../model/itsmFormatter";
import { ApiError, request } from "../service/Api";
import { choices, etag, hours, minutesOf, orNull, pick, searchProcesses, searchTickets, type TicketRow } from "../service/itsmTools";
import { foldCard } from "../service/foldCard";
import type BaseController from "./BaseController";
import { openRecord, toLocal, toInstant, type Option } from "./RecordDialog";

const I = "/api/v1/itsm", O = "/odata/v4";
interface Ref { id: string; number: string; title: string; status: string }
interface Step { id: string; version: number; title: string; assigneeId: string | null; assigneeName: string | null; dueOn: string | null; doneAt: string | null; doneByName: string; overdue: boolean }
interface Known extends Ref { workaround: string; solution: string }
interface Data {
	estimatedMinutes: number | null; bookedMinutes: number; waitingSince: string | null; nudgedAt: string | null; schedule: string | null;
	version: number; title: string; status: string; partnerId: string; queueId: string | null; tagIds: string[]; reopenCount: number; handoffCount: number; parent: TicketRow | null; duplicateOf: TicketRow | null;
	steps: Step[]; children: TicketRow[]; duplicates: TicketRow[]; related: TicketRow[]; problems: Ref[]; changes: Ref[]; major: Ref | null; alerts: { title: string; status: string; occurrences: number; lastAt: string; source: string }[];
	ratings: { score: number }[]; rules: { name: string; createdAt: string; queue: string | null; assignee: string | null; priority: number | null; tags: string | null }[]; suggestions: Known[];
	ola: { queue: string; takeover: OlaStep | null; completion: OlaStep | null } | null;
}
interface OlaStep { state: string; dueAt: string; doneAt: string | null }
interface LinkRow { relation: string; route: string; id: string; number: string; title: string; statusText: string; state: string; removable?: "related" | "parent" | "child" | "problem" | "change" | "major" }
const FINAL = ["closed", "rejected", "cancelled"];

/**
 * ITSM-Teil der Ticketseite: Warteschlange, Tags, Checkliste, Verknüpfungen, Vorlagen und Bewertung.
 * Hängt sich mit eigenen Fragmenten ein; die Ticketseite ruft nur `load` auf.
 */
export default class TicketItsm {
	formatter = formatter;
	itm = itm;
	private readonly view: BaseController;
	private readonly reloadTicket: () => Promise<unknown>;
	private readonly model = new JSONModel({});
	private content: Promise<void> | undefined;
	private lists: Promise<{ queues: Option[]; tagOptions: Option[]; stepTemplates: Option[] }> | undefined;
	private ticketId = "";

	constructor(view: BaseController, reloadTicket: () => Promise<unknown>) {
		this.view = view;
		this.reloadTicket = reloadTicket;
	}
	getOwnerComponent() { return this.view.getOwnerComponent(); }
	private can(permission: string) { return this.view.session().permissions.includes(permission); }
	private text(key: string, args?: string[]) { return this.view.text(key, args); }
	private data() { return this.model.getData() as Data & { queueSaved: string; tagsSaved: string[] }; }

	async load(ticketId: string) {
		const changed = ticketId !== this.ticketId;
		this.ticketId = ticketId;
		if (!this.can("ticket.internal")) return;
		if (changed) this.model.setData({});
		try {
			await this.loadTeam(ticketId);
			await (this.content ??= this.create());
		} catch (e) { if (!(e instanceof ApiError && e.status === 404)) this.view.showError(e); }
	}
	private async loadTeam(ticketId: string) {
		this.lists ??= Promise.all([choices("TicketQueues"), choices("TicketTags", false), choices("StepTemplates", false)]).then(([queues, tagOptions, stepTemplates]) => ({ queues, tagOptions, stepTemplates }));
		this.lists.catch(() => { this.lists = undefined; });
		const [data, lists] = await Promise.all([request<Data & { queueName: string | null; tags: string[] }>("GET", `${I}/tickets/${ticketId}`), this.lists]);
		if (ticketId !== this.ticketId) return;
		const t = (key: string) => this.text(key), write = this.can("ticket.write"), open = !FINAL.includes(data.status);
		// Stillgelegte Warteschlangen und Tags bleiben sichtbar, solange sie gesetzt sind
		const queues = data.queueId && !lists.queues.some((q) => q.key === data.queueId) ? [...lists.queues, { key: data.queueId, text: data.queueName! }] : lists.queues;
		const known = new Set(lists.tagOptions.map((x) => x.key)), gone = data.tagIds.filter((x) => !known.has(x));
		const names = data.tags.filter((n) => !lists.tagOptions.some((x) => x.text === n));
		const ticket = (relation: string, r: TicketRow, removable?: LinkRow["removable"]): LinkRow => ({ relation: t(relation), route: "ticket", id: r.id, number: r.number, title: r.title, statusText: t(`ticketStatus.${r.status}`), state: formatter.ticketStatusState(r.status), ...(removable ? { removable } : {}) });
		const process = (relation: string, route: "problem" | "change" | "major", r: Ref): LinkRow => ({ relation: t(relation), route, id: r.id, number: r.number, title: r.title, statusText: t(`itm.state.${r.status}`), state: itm.state(r.status), ...(this.can(route === "major" ? "ticket.write" : `${route}.write`) && !["closed", "cancelled"].includes(r.status) ? { removable: route } : {}) });
		const actions = (r: Data["rules"][number]) => [r.queue && `${t("itm.queue")}: ${r.queue}`, r.assignee && `${t("assignee")}: ${r.assignee}`, r.priority && `${t("priority")}: ${t(`priority.${r.priority}`)}`, r.tags && `${t("itm.tag")}: ${r.tags}`].filter(Boolean).join(", ");
		// Interne Fristen des Teams, in Worten; steht das Ticket woanders, nennt die Zeile das Team
		const olaRows = (["takeover", "completion"] as const).flatMap((key) => {
			const s = data.ola?.[key];
			return s ? [{ text: this.text(`itm.ola.${key}.${s.state}`, [formatter.dateTime(s.doneAt && s.state === "missed" ? s.doneAt : s.dueAt)]) + (data.ola!.queue === data.queueName ? "" : ` (${data.ola!.queue})`), state: itm.olaState(s.state) }] : [];
		});
		this.model.setData({
			...data, olaRows, queues, tagOptions: [...lists.tagOptions, ...gone.map((key, i) => ({ key, text: names[i] ?? key }))], stepTemplates: lists.stepTemplates, queueId: data.queueId ?? "", queueSaved: data.queueId ?? "", tagsSaved: [...data.tagIds], open,
			may: { write: write && open, problem: this.can("problem.write") && open },
			steps: data.steps.map((s) => ({ ...s, info: s.doneAt ? `${s.doneByName}, ${formatter.dateTime(s.doneAt)}` : [s.assigneeName, s.dueOn && this.text("itm.due", [formatter.day(s.dueOn)])].filter(Boolean).join(" · ") })), stepsDone: data.steps.filter((s) => s.doneAt).length,
			counters: [data.reopenCount && this.text("itm.reopenedTimes", [String(data.reopenCount)]), data.handoffCount && this.text("itm.handedOver", [String(data.handoffCount)])].filter(Boolean).join(" · "),
			effort: this.text("itm.effort.booked", [data.estimatedMinutes ? this.text("itm.effort.planned", [formatter.duration(data.estimatedMinutes)]) : this.text("itm.effort.none"), data.bookedMinutes ? formatter.duration(data.bookedMinutes) : "0 min"]),
			effortOver: !!data.estimatedMinutes && data.bookedMinutes > data.estimatedMinutes,
			waiting: data.waitingSince ? [this.text("itm.waitingSince", [formatter.dateTime(data.waitingSince)]), data.nudgedAt && this.text("itm.nudged", [formatter.dateTime(data.nudgedAt)])].filter(Boolean).join(", ") : "",
			links: [
				...(data.parent ? [ticket("itm.rel.parent", data.parent, "parent")] : []), ...data.children.map((r) => ticket("itm.rel.child", r, "child")), ...(data.duplicateOf ? [ticket("itm.rel.duplicateOf", data.duplicateOf)] : []), ...data.duplicates.map((r) => ticket("itm.rel.duplicate", r)), ...data.related.map((r) => ticket("itm.rel.related", r, "related")),
				...(data.major ? [process("itm.major", "major", data.major)] : []), ...data.problems.map((r) => process("itm.problem", "problem", r)), ...data.changes.map((r) => process("itm.change", "change", r))
			],
			automation: [
				...(data.schedule ? [{ head: t("itm.recurring"), text: data.schedule }] : []),
				...data.rules.map((r) => ({ head: `${this.text("itm.rule")}: ${r.name}`, text: actions(r) || "–" })),
				...data.alerts.map((a) => ({ head: `${a.source}: ${t(`itm.alertState.${a.status}`)}`, text: `${a.title} (${this.text("itm.alert.times", [String(a.occurrences)])}, ${formatter.dateTime(a.lastAt)})` }))
			],
			ratings: data.ratings.map((r) => ({ ...r, scoreText: this.text("itm.ratingOf", [String(r.score)]) }))
		});
		this.view.json("t").setProperty("/stepCount", data.steps.length ? `${data.steps.filter((x) => x.doneAt).length}/${data.steps.length}` : "");
	}
	/** Eigene Karten vor den Nachbarn einfügen, ohne deren Reihenfolge zu kennen */
	private async create() {
		const view = this.view.getView()!, talk = this.view.byId("talk") as VBox, side = this.view.byId("side") as VBox;
		const fragment = async (name: string) => {
			const content = await Fragment.load({ id: view.getId(), name: `nexora.web.fragment.${name}`, controller: this }) as Control;
			content.setModel(this.model, "i");
			return content;
		};
		const hints = await fragment("TicketItsmMain") as VBox, steps = hints.removeItem(hints.getItems().length - 1)!;
		talk.insertItem(hints, talk.indexOfItem(this.view.byId("composer") as Control) + 1);
		steps.setModel(this.model, "i");
		(this.view.byId("steps") as VBox).addItem(steps);
		(this.view.byId("stepsTab") as IconTabFilter).setVisible(true);
		const groups = await fragment("TicketItsmSide") as VBox;
		const cards = groups.getItems() as VBox[], rail = this.view.byId("rail") as VBox;
		cards.forEach((card, i) => {
			foldCard(this.view, `itm${i}`, card, true);
			card.setModel(this.model, "i");
			if (i) rail.insertItem(card, rail.indexOfItem(this.view.byId("otherCard") as Control)); else side.insertItem(card, side.indexOfItem(this.view.byId("datesCard") as Control));
		});
		view.addDependent(groups);
		if (this.can("ticket.write")) (this.view.byId("send")!.getParent()!.getParent() as HBox).insertItem(new Button(view.createId("itmReply"), { text: this.text("itm.replyTemplates"), icon: "sap-icon://text-align-justified", type: "Transparent", ariaHasPopup: "Menu", press: (event) => void this.onReplyTemplates(event.getSource()) }), 1);
	}

	/** Führt aus, meldet und lädt neu; `whole` lädt auch die Ticketseite, wenn sich dort etwas ändert. */
	private async act(action: () => Promise<unknown>, whole = false) {
		const done = await this.view.run(async () => {
			try { await action(); }
			catch (e) { await this.load(this.ticketId); throw e; }
		});
		if (!done) return false;
		MessageToast.show(this.text("saved"));
		await (whole ? this.reloadTicket() : this.load(this.ticketId));
		return true;
	}
	private row<T>(event: Event) { return (event.getSource() as unknown as Control).getBindingContext("i")!.getObject() as T; }

	// ── Einordnung ──
	onQueue() {
		const { queueId, queueSaved, version } = this.data();
		if (queueId !== queueSaved) void this.act(() => request("PATCH", `${O}/Tickets(${this.ticketId})`, { QueueID: orNull(queueId) }, etag(version)), true);
	}
	onTags(event: Event) {
		const now = (event.getSource() as unknown as MultiComboBox).getSelectedKeys(), before = this.data().tagsSaved;
		const add = now.filter((x) => !before.includes(x)), remove = before.filter((x) => !now.includes(x));
		if (add.length || remove.length) void this.act(() => request("POST", `/api/v1/tickets/${this.ticketId}/tags`, { add, remove }), true);
	}

	async onEffort() {
		const { estimatedMinutes, version } = this.data(), id = this.ticketId;
		if (await openRecord(this.view, {
			title: this.text("itm.effort"), data: { hours: hours(estimatedMinutes) }, fields: [{ name: "hours", label: "itm.effort.hours", type: "number", hint: "itm.effort.hint" }],
			save: (d) => request("PATCH", `${O}/Tickets(${id})`, { EstimatedMinutes: minutesOf(d.hours, "hours", this.text("itm.effort.invalid"), 60_000) }, etag(version))
		})) await this.reloadTicket();
	}
	/** Aus einer Nachricht ein eigenes Ticket machen */
	async split(messageId: string, body: string) {
		let made: { id: string; number: string } | undefined;
		const id = this.ticketId;
		if (await openRecord(this.view, {
			title: this.text("tk.split"), saveText: this.text("create"), data: { title: body.split("\n").find((x) => x.trim())?.trim().slice(0, 200) ?? "", hint: this.text("tk.splitHint") },
			fields: [{ name: "hint", label: "rep.note", type: "strip", hint: "info" }, { name: "title", label: "ticketTitle", required: true, maxLength: 200 }],
			save: async (d) => { made = await request("POST", `/api/v1/tickets/${id}/split`, { messageId, title: (d.title as string).trim() }); }
		})) { MessageToast.show(this.text("tk.splitDone", [made!.number])); this.go("ticket", made!.id); }
	}

	// ── Checkliste ──
	async onToggleStep(event: Event) {
		const box = event.getSource() as unknown as CheckBox, step = this.row<Step>(event);
		await this.act(() => request("PATCH", `${O}/TicketSteps(${step.id})`, { DoneAt: box.getSelected() ? new Date().toISOString() : null }, etag(step.version)));
	}
	onAddStep() { void this.editStep(); }
	onEditStep(event: Event) { void this.editStep(this.row<Step>(event)); }
	private async editStep(step?: Step) {
		let agents: Option[] = [];
		if (!(await this.view.run(async () => { agents = await choices("Agents", true, step?.assigneeId); }))) return;
		const id = this.ticketId;
		if (await openRecord(this.view, {
			title: this.text(step ? "itm.editStep" : "itm.addStep"), fields: [{ name: "Title", label: "itm.step", required: true, maxLength: 300 }, { name: "AssigneeID", label: "assignee", type: "select", options: agents }, { name: "DueOn", label: "dueAt", type: "date" }],
			data: { Title: step?.title ?? "", AssigneeID: step?.assigneeId ?? "", DueOn: step?.dueOn ?? "" },
			save: (d) => {
				const body = { Title: d.Title, AssigneeID: orNull(d.AssigneeID), DueOn: orNull(d.DueOn) };
				return step ? request("PATCH", `${O}/TicketSteps(${step.id})`, body, etag(step.version)) : request("POST", `${O}/TicketSteps`, { TicketID: id, ...body });
			}
		})) await this.load(this.ticketId);
	}
	onRemoveStep(event: Event) { const s = this.row<Step>(event); void this.act(() => request("DELETE", `${O}/TicketSteps(${s.id})`, undefined, etag(s.version))); }
	onStepTemplate(event: Event) {
		this.menu(event, (this.model.getProperty("/stepTemplates") as Option[]).map((o) => ({ text: o.text, press: () => void this.act(() => request("POST", `/api/v1/tickets/${this.ticketId}/steps/from-template`, { templateId: o.key })) })));
	}
	private menu(event: Event | Control, entries: { text: string; press: () => void; starts?: boolean }[]) {
		const source = "getSource" in event ? event.getSource() as unknown as Control : event;
		const menu = new Menu({ items: entries.map((e) => { const item = new MenuItem({ press: e.press, startsSection: e.starts ?? false }); item.setText(e.text); return item; }), closed: () => setTimeout(() => menu.destroy()) });
		source.addDependent(menu);
		menu.openBy(source);
	}

	// ── Antwortvorlagen und bekannte Fehler ──
	/** Hängt Text an die Antwort an und löst dieselbe Entwurfssicherung aus wie eine Eingabe. */
	private insertReply(text: string) {
		const reply = this.view.json("reply"), body = (reply.getProperty("/Body") as string).trimEnd();
		reply.setProperty("/Body", body ? `${body}\n\n${text}` : text);
		(this.view as BaseController & { onDraft?: () => void; onFocusReply?: () => void }).onDraft?.();
		(this.view as BaseController & { onFocusReply?: () => void }).onFocusReply?.();
	}
	private async onReplyTemplates(source: Control) {
		await this.view.run(async () => {
			const { value } = await request<{ value: { id: string; name: string; body: string; nextStatus: string | null }[] }>("GET", `/api/v1/tickets/${this.ticketId}/reply-templates`);
			if (value.length) this.menu(source, value.map((x) => ({ text: x.name, press: () => {
				this.insertReply(x.body);
				// Die Vorlage schlägt die Folge vor; sie steht auf dem Knopf zum Senden
				if (x.nextStatus && this.view.json("t").getProperty("/canFollow") && this.view.json("reply").getProperty("/Visibility") !== "internal") this.view.json("spent").setProperty("/next", x.nextStatus);
			} })));
			else MessageToast.show(this.text("itm.noTemplates"));
		});
	}
	onInsertWorkaround(event: Event) { this.insertReply(this.row<Known>(event).workaround); }
	onLinkSuggestion(event: Event) { const { id } = this.row<Known>(event); void this.act(() => request("POST", `${I}/problems/${id}/links`, { ticketIds: [this.ticketId] })); }
	onOpenProblem(event: Event) { this.go("problem", this.row<Known>(event).id); }
	async onSearchKnown() {
		const [id] = await pick(this.view, { title: this.text("itm.searchKnown"), search: async (q) => (await request<{ value: Known[] }>("GET", `${I}/known-errors?q=${encodeURIComponent(q || this.data().title)}`)).value.map((k) => ({ id: k.id, title: k.title, description: [k.number, k.workaround].filter(Boolean).join(" · "), info: this.text(`itm.state.${k.status}`) })) });
		if (!id) return;
		if (this.can("problem.write")) await this.act(() => request("POST", `${I}/problems/${id}/links`, { ticketIds: [this.ticketId] }));
		else this.go("problem", id);
	}

	// ── Verknüpfungen ──
	private go(route: string, id: string) { this.view.router().navTo(route, { id }); }
	onOpenLink(event: Event) { const r = this.row<LinkRow>(event); this.go(r.route, r.id); }
	onOpenLeading() { this.go("ticket", this.data().duplicateOf!.id); }
	onOpenMajor() { this.go("major", this.data().major!.id); }
	onUnlink(event: Event) {
		const { id, removable, title } = this.row<LinkRow>(event), T = this.ticketId, version = etag(this.data().version);
		void this.act(async () => {
			if (removable === "related") await request("DELETE", `/api/v1/tickets/${T}/related/${id}`);
			else if (removable === "parent") await request("POST", `/api/v1/tickets/${T}/parent`, { parentId: null }, version);
			else if (removable === "child") await request("POST", `/api/v1/tickets/${id}/parent`, { parentId: null }, { "If-Match": (await request<{ "@odata.etag": string }>("GET", `${O}/Tickets(${id})?$select=ID`))["@odata.etag"] });
			else if (removable) await request("DELETE", `${I}/${removable}s/${id}/links/${T}`);
			else throw new Error(title);
		}, removable === "parent");
	}
	onLinkMenu(event: Event) {
		const d = this.data(), T = this.ticketId, same = { partnerId: d.partnerId, exclude: T };
		const choose = async (title: string, search: Parameters<typeof pick>[1]["search"], go: (id: string) => Promise<unknown>, whole = false) => { const [id] = await pick(this.view, { title: this.text(title), search }); if (id) await this.act(() => go(id), whole); };
		const own = this.can("ticket.write"), problem = this.can("problem.write"), change = this.can("change.write");
		this.menu(event, [
			{ text: this.text("itm.newChild"), press: () => void this.createChild() },
			{ text: this.text("itm.setParent"), press: () => void choose("itm.setParent", searchTickets(this.view, { ...same, open: true }), (parentId) => request("POST", `/api/v1/tickets/${T}/parent`, { parentId }, etag(d.version)), true) },
			{ text: this.text("itm.relate"), press: () => void choose("itm.relate", searchTickets(this.view, { exclude: T }), (id) => request("PUT", `/api/v1/tickets/${T}/related/${id}`)) },
			{ text: this.text("itm.merge"), press: () => void this.merge() },
			...(problem ? [
				{ text: this.text("itm.problemFromTicket"), starts: true, press: () => void this.view.run(async () => { const { id } = await request<{ id: string }>("POST", `${I}/problems/from-ticket/${T}`); MessageToast.show(this.text("saved")); this.go("problem", id); }) },
				{ text: this.text("itm.linkProblem"), press: () => void choose("itm.linkProblem", searchProcesses(this.view, "Problems"), (id) => request("POST", `${I}/problems/${id}/links`, { ticketIds: [T] })) }
			] : []),
			...(change ? [{ text: this.text("itm.linkChange"), press: () => void choose("itm.linkChange", searchProcesses(this.view, "Changes"), (id) => request("POST", `${I}/changes/${id}/links`, { ticketIds: [T] })) }] : []),
			...(own && !d.major ? [
				{ text: this.text("itm.declareFromTicket"), starts: true, press: () => void this.declareMajor() },
				{ text: this.text("itm.linkMajor"), press: () => void choose("itm.linkMajor", searchProcesses(this.view, "MajorIncidents"), (id) => request("POST", `${I}/majors/${id}/links`, { ticketIds: [T] })) }
			] : [])
		]);
	}
	private async createChild() {
		const d = this.data(), T = this.ticketId;
		let id = "";
		if (await openRecord(this.view, {
			title: this.text("itm.newChild"), saveText: this.text("itm.create"), fields: [{ name: "Title", label: "ticketTitle", required: true }, { name: "Description", label: "description", type: "area", required: true, maxLength: 10_000 }],
			data: { Title: "", Description: "" },
			save: async (v) => {
				// Nach einem Fehler beim Zuordnen nicht ein zweites Ticket anlegen
				if (!id) id = (await request<{ ID: string }>("POST", `${O}/Tickets`, { PartnerID: d.partnerId, Type: "request", Title: v.Title, Description: v.Description })).ID;
				const { "@odata.etag": tag } = await request<{ "@odata.etag": string }>("GET", `${O}/Tickets(${id})?$select=ID`);
				await request("POST", `/api/v1/tickets/${id}/parent`, { parentId: T }, { "If-Match": tag });
			}
		})) { MessageToast.show(this.text("saved")); await this.load(T); }
	}
	private async merge() {
		const d = this.data(), T = this.ticketId, search = searchTickets(this.view, { partnerId: d.partnerId, exclude: T, open: true });
		let names: Record<string, string> = {};
		const [targetId] = await pick(this.view, { title: this.text("itm.mergeInto"), search: async (q) => { const found = await search(q); names = { ...names, ...Object.fromEntries(found.map((c) => [c.id, `${c.description.split(" ")[0]} ${c.title}`])) }; return found; } });
		if (!targetId) return;
		const go = this.text("itm.merge");
		MessageBox.confirm(this.text("itm.mergeConfirm", [names[targetId]]), {
			title: go, actions: [go, MessageBox.Action.CANCEL], emphasizedAction: go,
			onClose: (action: string | null) => { if (action === go) void this.act(() => request("POST", `/api/v1/tickets/${T}/merge`, { targetId }, etag(d.version)), true).then((ok) => { if (ok) this.go("ticket", targetId); }); }
		});
	}
	private async declareMajor() {
		let agents: Option[] = [], id = "";
		if (!(await this.view.run(async () => { agents = await choices("Agents", false); }))) return;
		if (await openRecord(this.view, {
			title: this.text("itm.major.create"), saveText: this.text("itm.major.create"),
			fields: [{ name: "title", label: "ticketTitle", required: true }, { name: "description", label: "itm.major.what", type: "area", maxLength: 10_000 }, { name: "managerId", label: "itm.major.manager", type: "select", options: agents }, { name: "startedAt", label: "itm.startedAt", type: "datetime" }],
			data: { title: this.data().title, description: "", managerId: this.view.session().id, startedAt: toLocal(Date.now()) },
			save: async (v) => { ({ id } = await request<{ id: string }>("POST", `${I}/majors`, { title: v.title, description: v.description, managerId: v.managerId, startedAt: toInstant(v.startedAt), ticketIds: [this.ticketId] })); }
		})) this.go("major", id);
	}
}

