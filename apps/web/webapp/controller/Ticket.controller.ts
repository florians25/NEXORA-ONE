import Avatar from "sap/m/Avatar";
import ExpandableText from "sap/m/ExpandableText";
import type IconTabFilter from "sap/m/IconTabFilter";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { createClaim } from "../service/claims";
import { addRelated } from "../service/related";
import { foldByContent, foldCard } from "../service/foldCard";
import { startTab } from "../service/shownTab";
import { calmActions } from "../service/tidyPages";
import Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import HBox from "sap/m/HBox";
import type { ListBase$DeleteEvent } from "sap/m/ListBase";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Link from "sap/m/Link";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Panel from "sap/m/Panel";
import type Popover from "sap/m/Popover";
import type SelectDialog from "sap/m/SelectDialog";
import type { SelectDialog$ConfirmEvent, SelectDialog$SearchEvent } from "sap/m/SelectDialog";
import Text from "sap/m/Text";
import type TextArea from "sap/m/TextArea";
import Icon from "sap/ui/core/Icon";
import type UIComponent from "sap/ui/core/UIComponent";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type Context from "sap/ui/model/Context";
import type JSONModel from "sap/ui/model/json/JSONModel";
import VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import type Control from "sap/ui/core/Control";
import type { Ticket as TicketData } from "../model/types";
import { ApiError, request } from "../service/Api";
import { historyRow, type HistoryEntry, type HistoryRow } from "../service/deviceHistory";
import { type Draft, readDraft, writeDraft } from "../service/drafts";
import TicketDesk from "./TicketDesk";
import { openRecord, toInstant } from "./RecordDialog";
import TicketActions from "./TicketActions";
import TicketAttachments, { type Attachment } from "./TicketAttachments";
import CoverageCard from "./CoverageCard";
import TicketMaterials from "../service/TicketMaterials";
import PartsFlow from "./PartsFlow";
import TicketPeople from "./TicketPeople";
import TicketFunctions from "./TicketFunctions";
import TicketTeam from "./TicketTeam";
import { berlinDay } from "../service/dates";
import TicketExtras from "./TicketExtras";
import TicketItsm from "./TicketItsm";
import TicketWork from "./TicketWork.controller";
import { RecordExtras, TicketAssistant } from "../service/recordExtras";

const O = "/odata/v4";
const FINAL = ["closed", "rejected", "cancelled"];
const ACTIVITY = "nexora.ticketActivity";
const EMPTY = (): Draft => ({ Body: "", Visibility: "public" });

interface Change<T> { old: T; new: T }
interface OwnState { ID: string; Name: string; Status: string; WaitReason: string | null }
interface TimelineEvent { ownState?: string; at: string; actor: string; status: Change<string> | null; waitReason: string | null; priority: Change<number> | null; assignee?: { new: string | null } }
interface Message { ID: string; CreatedAt: string; AuthorName: string; Body: string; Visibility: string; FromCustomer: boolean }
interface Entry { customer?: boolean; at: string; actor: string; text: string; kind: "message" | "note" | "event" | "files" | "day"; info: string; icon: string; split?: string; id?: string; pinned?: boolean; files?: Attachment[] }
type Loaded = TicketData & { Outcome?: string | null; EscalatedAt?: string | null; pins?: string[]; find?: string; StateID?: string | null; ownStates: OwnState[] | null; state: string; events: Entry[]; all: Entry[]; show: string; editable?: boolean; assignable?: boolean; CreatedAt: string; CreatedByName: string; Messages: Message[]; Source?: string; ResolvedAt: string | null; ClosedAt: string | null; UpdatedAt?: string; WaitingSince?: string | null; SlaClocks?: { Target: string; DueAt: string; StoppedAt: string | null }[] };

/**
 * @namespace nexora.web.controller
 */
export default class Ticket extends TicketActions {
	files = new TicketAttachments(this);
	private ticketId = "";
	private work: Promise<(ticketId: string) => void>;
	private coverage = new CoverageCard(this, "coverageHost");
	private parts: PartsFlow | undefined;
	private materials: TicketMaterials | undefined;
	private extras = new TicketExtras(this, () => this.ticketChanged());
	private itsm = new TicketItsm(this, () => this.ticketChanged());
	private custom: RecordExtras;
	private assistant: TicketAssistant;
	private help: Promise<Popover> | undefined;
	private picker: Promise<SelectDialog> | undefined;

	onInit() {
		this.setJson("t", { state: "loading" });
		this.setJson("reply", EMPTY());
		this.setJson("change", {});
		this.setJson("picker", { value: [] });
		this.files.init();
		// Dateien kommen getrennt vom Verlauf und stehen dann unter ihrer Nachricht
		this.json("files").bindList("/value").attachChange(() => { if (this.json("t").getProperty("/state") === "ready") this.onShow(); });
		this.custom = new RecordExtras(this, "ticket", "side", () => this.load());
		this.assistant = new TicketAssistant(this, "hints", {
			draft: (text, visibility) => { const old = (this.json("reply").getData() as Draft).Body.trim(); this.setReply({ Body: old ? `${old}\n\n${text}` : text, Visibility: visibility }); this.onDraft(); this.onFocusReply(); },
			patch: async (body) => { await request("PATCH", `${O}/Tickets(${this.ticketId})`, body, { "If-Match": this.ticket()["@odata.etag"]! }); await this.ticketChanged(); }
		});
		this.work = TicketWork.addTo(this.getOwnerComponent() as UIComponent, this.byId("workHost") as VBox, this.session().permissions);
		(this.byId("workTab") as IconTabFilter).setVisible(["order.read", "order.internal"].some((x) => this.may(x)));
		this.setJson("flow", { rows: [], related: [], nodes: [], edges: [], empty: true });
		if (this.may("ticket.internal")) { void addFlowSection(this).catch((e: unknown) => this.showError(e)); (this.byId("flowTab") as IconTabFilter).setVisible(true); }
		if (this.may("ticket.internal")) addRelated(this, 0, [
			{ id: "toQuote", text: this.text("rel.quote"), model: "t", path: "/toQuote", press: () => void this.onQuote() },
			{ id: "toSale", text: this.text("rel.sale"), model: "t", path: "/toQuote", press: () => void this.onQuote(true) },
			{ id: "toRepair", text: this.text("rel.repair"), model: "t", path: "/toRepair", press: () => this.router().navTo("repairs", { "?query": { newForTicket: this.ticketId } }) },
			{ id: "toOrder", text: this.text("rel.order"), model: "t", path: "/toOrder", press: () => this.router().navTo("orders", { "?query": { newForTicket: this.ticketId } }) },
			{ id: "toClaim", text: this.text("clm.create"), model: "t", path: "/toClaim", press: () => void createClaim(this, "customer", { ticketId: this.ticketId }, undefined, () => void this.claimWork()).then((id) => { if (id) this.router().navTo("claim", { id }); }) }
		]);
		for (const [id, open] of [["reported", true], ["detailCard", true], ["datesCard", true], ["customerCard", true], ["deviceCard", false], ["otherCard", true]] as const) { const panel = foldCard(this, id, this.byId(id) as VBox, open); if (id === "deviceCard") this.deviceFold = panel; }
		if (this.may("ticket.internal")) this.people = new TicketPeople(this, this.byId("rail") as VBox, this.byId("hints") as VBox, (text) => {
			const old = (this.json("reply").getData() as Draft).Body.trim();
			this.setReply({ Body: old ? `${old}\n\n${text}` : text, Visibility: "public" }); this.onDraft(); this.onFocusReply();
		});
		if (this.may("ticket.internal")) this.team = new TicketTeam(this, () => this.ticketChanged());
		if (this.may("ticket.internal")) this.functions = new TicketFunctions(this, {
			changed: () => this.ticketChanged(), pinned: (ids) => { this.json("t").setProperty("/pins", ids); this.onShow(); },
			reply: (text) => { const old = (this.json("reply").getData() as Draft).Body.trim(); this.setReply({ Body: old ? `${old}\n\n${text}` : text, Visibility: "public" }); this.onDraft(); this.onFocusReply(); }
		});
		if (this.may("ticket.internal") && this.may("stock.read")) {
			this.parts = new PartsFlow(this, this.byId("partsHost") as VBox, () => this.ticketChanged());
			(this.byId("partsTab") as IconTabFilter).setVisible(true);
		}
		void this.loadActivities();
		for (const route of ["ticket", "ticketSplit"])
			this.router().getRoute(route)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
				const { id } = event.getParameter("arguments") as { id: string };
				if (id !== this.ticketId) {
					this.json("t").setData({ state: "loading", tab: startTab(this), panel: this.json("t").getProperty("/panel") as string | undefined });
					const draft = readDraft(this.session().id, id) ?? EMPTY();
					this.setReply(draft.Visibility === "internal" && !this.may("ticket.internal") ? EMPTY() : draft);
				}
				this.ticketId = id;
				void this.load();
			});
	}

	private desk: TicketDesk | undefined;
	private people: TicketPeople | undefined;
	private team: TicketTeam | undefined;
	private functions: TicketFunctions | undefined;
	private deviceFold: Panel;

	/** Lädt über JSON statt Bindung: welche Verknüpfungen erlaubt sind, hängt von den Rechten ab. */
	private async load() {
		const id = this.ticketId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("t").setData({ state: "missing" }); return; }
		const internal = this.may("ticket.internal");
		const expand = ["Partner($select=Name,Number,Phone,Email)", "Site($select=Name,Street,PostalCode,City,Country)", "Messages", "Request",
			...(internal ? ["Assignee($select=DisplayName)", "Category($select=Name)", "Contact($select=FirstName,LastName,JobTitle,Phone,Mobile,Email)", "SlaClocks", "Incident"] : [])].join(",");
		try {
			const [ticket, transitions, timeline, devices, states] = await Promise.all([
				request<Loaded>("GET", `${O}/Tickets(${id})?$expand=${expand}`),
				request<{ value: string[] }>("GET", `/api/v1/tickets/${id}/transitions`),
				request<{ value: TimelineEvent[] }>("GET", `/api/v1/tickets/${id}/timeline`),
				this.may("ci.read") ? request<{ value: object[] }>("GET", `${O}/Tickets(${id})/Items?$expand=Ci($select=ID,Name,Number,Type)`) : { value: [] },
				internal ? request<{ value: OwnState[] }>("GET", `${O}/TicketStates?$filter=Active eq true&$orderby=Position,Name`) : { value: [] }
			]);
			const others = await request<{ value: object[] }>("GET", `${O}/Tickets?${new URLSearchParams({
				$select: "ID,Number,Title,Status,WaitReason", $top: "6", $orderby: "CreatedAt desc",
				$filter: `PartnerID eq ${ticket.PartnerID} and ID ne ${id} and ${["resolved", ...FINAL].map((s) => `Status ne '${s}'`).join(" and ")}`
			}).toString()}`);
			if (id !== this.ticketId) return;
			const final = FINAL.includes(ticket.Status);
			const editable = !final && this.may("ticket.write");
			const all = this.entries(ticket, timeline.value);
			const same = this.json("t").getProperty("/ID") === id;
			const show = (this.json("t").getProperty("/show") as string | undefined) ?? "all";
			this.json("t").setData({
				...ticket, path: this.path(ticket), dates: this.dates(ticket), person: this.person(ticket), channel: this.text(`tk.channel.${ticket.Source ?? "staff"}`), panel: this.json("t").getProperty("/panel") as string | undefined ?? "context", outcomeText: ticket.Outcome ? this.text(`tf.outcome.${ticket.Outcome}`) : "", pins: same ? this.json("t").getProperty("/pins") as string[] | undefined ?? [] : [], find: same ? this.json("t").getProperty("/find") as string | undefined ?? "" : "", messageCount: String(all.filter((e) => e.kind !== "event").length), tab: (this.json("t").getProperty("/tab") as string | undefined) ?? startTab(this), stepCount: this.json("t").getProperty("/stepCount") as string | undefined, ownStates: editable && ["new", "in_progress", "waiting"].includes(ticket.Status) && states.value.length ? states.value : null, state: "ready", internal, canReply: !final && this.may("ticket.create"), editable, assignable: editable && internal && ticket.AssigneeID !== this.session().id,
				can: Object.fromEntries(transitions.value.map((s) => [s, true])),
				labels: Object.fromEntries(transitions.value.map((s) => [s, this.actionLabel(ticket.Status, s)])),
				toQuote: editable && this.may("sales.write"), canFollow: editable && ["new", "in_progress", "waiting"].includes(ticket.Status), toClaim: this.may("stock.write"), toRepair: this.may("repair.write"), toOrder: editable && this.may("order.write"), devices: devices.value.map((x) => ({ ...x, text: (x as { Ci: { Number: string } }).Ci.Number })), others: others.value, all, events: [], show
			});
			foldByContent(this.deviceFold, "deviceCard", devices.value.length > 0);
			this.onShow();
			calmActions((this.byId("page") as DynamicPage).getTitle().getActions() as Control[]);
			void this.extras.load(id);
			if (internal) void loadDocumentFlow(this, "ticket", id).catch((e: unknown) => this.showError(e));
			if (internal) void this.loadDevices(id);
			if (internal) {
				const k = (ticket as { Contact?: { FirstName: string; LastName: string; Phone: string; Mobile: string } | null }).Contact;
				void (this.desk ??= new TicketDesk(this, this.byId("rail") as VBox)).load({ id, partnerId: ticket.PartnerID, phone: k?.Phone || k?.Mobile || "", person: k ? [k.FirstName, k.LastName].filter(Boolean).join(" ") : "", contactId: ticket.ContactID ?? null });
			}
			void this.people?.load({ id, partnerId: ticket.PartnerID, contactId: ticket.ContactID ?? null, open: editable });
			void this.parts?.load({ kind: "ticket", id, editable });
			if (internal) void (this.materials ??= new TicketMaterials(this, this.byId("materialCard") as VBox, () => this.ticketChanged())).load({ id, partnerId: ticket.PartnerID, type: ticket.Type, editable });
			void this.functions?.load({ id, etag: ticket["@odata.etag"]!, open: editable });
			void this.team?.load({ id, partnerId: ticket.PartnerID, number: ticket.Number, title: ticket.Title, open: editable });
			if (internal) void this.loadMailProblems(id, (ticket as { Contact?: { Email: string } | null }).Contact?.Email);
			void this.coverage.load("ticketId", id);
			void this.itsm.load(id);
			void this.custom.load(id);
			void this.assistant.load(id, editable);
			void this.work.then((load) => load(id));
			void this.files.load(id, { canUpload: !final && this.may("ticket.create"), canDelete: this.may("ticket.write"), internal });
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("t").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	/** Vorgeschichte der Geräte und Reparaturen zum Ticket */
	private async loadDevices(id: string) {
		interface DeviceInfo { id: string; managed: boolean; previous: number; last: HistoryEntry | null }
		interface RepairInfo { id: string; number: string; status: string; deviceName: string; promisedOn: string | null }
		try {
			const d = await request<{ devices: DeviceInfo[]; repairs: RepairInfo[]; resolvable: boolean; suggestion: string }>("GET", `/api/v1/tickets/${id}/devices`);
			if (id !== this.ticketId) return;
			const t = this.json("t"), info = new Map(d.devices.map((x) => [x.id, x]));
			t.setProperty("/devices", (t.getProperty("/devices") as { CiID: string; Ci: { Number: string } }[]).map((x) => {
				const i = info.get(x.CiID);
				return { ...x, text: [x.Ci.Number, i?.managed === false ? this.text("fd.foreign") : "", i ? this.text(i.previous ? "fd.previous" : "fd.first", [String(i.previous)]) : ""].filter(Boolean).join(" · ") };
			}));
			t.setProperty("/earlier", d.devices.flatMap((x) => (x.last ? [historyRow(this, x.last)] : [])).map((x) => ({ ...x, text: [x.what, x.number, this.formatter.dateTime(x.at)].join(" · ") })));
			t.setProperty("/repairs", d.repairs.map((r) => { const row = historyRow(this, { ...r, kind: "repair", title: r.deviceName, note: "", at: "", endedAt: null }); return { ...row, text: [r.number, r.promisedOn ? this.text("fd.promised", [this.formatter.day(r.promisedOn)]) : ""].filter(Boolean).join(" · ") }; }));
			t.setProperty("/resolvable", d.resolvable && !!(t.getProperty("/can/resolved") as boolean | undefined));
			t.setProperty("/suggestion", d.suggestion);
		} catch (e) { this.showError(e); }
	}
	onResolveAfterRepair() { this.startStatus(this.ticket(), "resolved", this.json("t").getProperty("/suggestion") as string); }
	onOpenEntry(event: ListItemBase$PressEvent) { const e = event.getSource().getBindingContext("t")!.getObject() as HistoryRow; if (e.route) this.router().navTo(e.route, { id: e.id }); }
	/** Rückläufer zu diesem Ticket und Beteiligte, die per E-Mail nicht mehr erreichbar sind */
	private async loadMailProblems(id: string, contact: string | undefined) {
		try {
			const { bounces, undeliverable } = await request<{ bounces: { recipient: string; kind: string; code: string; at: string }[]; undeliverable: string[] }>("GET", `/api/v1/tickets/${id}/mail-problems`);
			if (id !== this.ticketId) return;
			const gone = undeliverable.map((address) => this.text("mbx.ticketAddress", [address]));
			const single = bounces.filter((b) => !undeliverable.includes(b.recipient.toLowerCase())).slice(0, 3)
				.map((b) => this.text("mbx.ticketBounce", [b.recipient, this.formatter.dateTime(b.at), this.text(`mbx.bounce.${b.kind}`), b.code || "–"]));
			this.json("t").setProperty("/mailProblem", [...gone, ...single].join("\n"));
			this.json("t").setProperty("/contactUndeliverable", !!contact && undeliverable.includes(contact.toLowerCase()));
		} catch (e) { this.showError(e); }
	}
	/** Fristen und Zeitpunkte; was noch aussteht, zeigt einen Strich */
	private dates(ticket: Loaded): { label: string; text: string }[] {
		const at = (value: string | null | undefined) => (value ? this.formatter.dateTime(value) : "–"), clock = (target: string) => ticket.SlaClocks?.find((c) => c.Target === target);
		const [response, resolution] = [clock("response"), clock("resolution")];
		return [
			["tk.date.response", response?.DueAt], ["tk.date.responded", response?.StoppedAt], ["tk.date.resolution", resolution?.DueAt], ["tk.date.resolved", ticket.ResolvedAt],
			["reportedAt", ticket.CreatedAt], ["tk.date.waiting", ticket.WaitingSince], ["tk.date.closed", ticket.ClosedAt], ["tk.date.changed", ticket.UpdatedAt]
		].filter(([key], i) => this.may("ticket.internal") || i > 2 && key !== "tk.date.waiting").map(([key, value]) => ({ label: this.text(key!), text: at(value) }));
	}
	/** Erreichbarkeit: Angaben des Ansprechpartners, sonst die des Kunden */
	private person(ticket: Loaded) {
		const { Contact: k, Partner: p, Site: s } = ticket as unknown as { Contact?: Record<"FirstName" | "LastName" | "JobTitle" | "Phone" | "Mobile" | "Email", string> | null; Partner: { Phone?: string; Email?: string }; Site?: Record<"Name" | "Street" | "PostalCode" | "City" | "Country", string> | null };
		return {
			name: k ? [[k.FirstName, k.LastName].filter(Boolean).join(" "), k.JobTitle].filter(Boolean).join(", ") : this.text("tk.noContact"),
			phone: k?.Phone || (k?.Mobile ? "" : p.Phone ?? ""), mobile: k?.Mobile ?? "", email: k?.Email || p.Email || "",
			address: s ? [s.Name, this.siteAddress(s.Street, s.PostalCode, s.City, s.Country)].filter(Boolean).join("\n") : "–"
		};
	}
	/** Weg des Tickets für die Leiste im Kopf; Warten und Freigabe stehen nur darin, solange sie gelten */
	private path(ticket: Loaded): { text: string; state: string }[] {
		const { Status } = ticket, ended = ["cancelled", "rejected"].includes(Status);
		const steps = ended ? ["new", Status] : ["new", ...(Status === "approval" ? ["approval"] : []), "in_progress", ...(Status === "waiting" ? ["waiting"] : []), "resolved", "closed"];
		const now = steps.indexOf(Status);
		return steps.map((x, i) => ({ text: this.text(`ticketStatus.${x}`), state: i < now ? "done" : i > now ? "open" : ended ? "ended" : "current" }));
	}
	private ticket() { return this.json("t").getData() as Loaded; }

	// ── Verlauf ──
	private entries(ticket: Loaded, events: TimelineEvent[]): Entry[] {
		const label = (prefix: string, value: string | number) => this.text(`${prefix}.${value}`);
		const changes = events.map((e): Entry => ({
			at: e.at, actor: e.actor, kind: "event", info: "", icon: e.status || e.ownState ? "sap-icon://process" : e.priority ? "sap-icon://flag" : "sap-icon://employee",
			text: [
				e.status && this.text("tk.evStatus", [label("ticketStatus", e.status.old), e.status.new === "waiting" && e.waitReason ? label("waiting", e.waitReason) : label("ticketStatus", e.status.new)]),
				e.ownState && this.text("tk.evOwnState", [e.ownState]),
				e.priority && this.text("tk.evPriority", [label("priority", e.priority.old), label("priority", e.priority.new)]),
				e.assignee && this.text("tk.evAssignee", [e.assignee.new ?? this.text("unassigned")])
			].filter(Boolean).join(" · ")
		}));
		const canSplit = this.may("ticket.internal") && this.may("ticket.write");
		const messages = ticket.Messages.map((m): Entry => ({
			...(canSplit && m.Visibility !== "internal" ? { split: m.ID } : {}), id: m.ID, customer: m.FromCustomer, at: m.CreatedAt, actor: m.AuthorName, text: m.Body, kind: m.Visibility === "internal" ? "note" : "message", icon: "", info: this.formatter.messageKind.call(this, m.Visibility, m.FromCustomer)
		}));
		return [...changes, ...messages].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
			.concat({ customer: true, at: ticket.CreatedAt, actor: ticket.CreatedByName, text: ticket.Description, kind: "message", icon: "", info: this.text("originalReport") });
	}
	onShow() {
		const { show, all, pins, find } = this.ticket(), words = (find ?? "").toLowerCase().split(/\s+/).filter(Boolean);
		this.json("t").setProperty("/events", all.filter((e) => show === "all" || (show === "notes" ? e.kind === "note" : e.kind !== "event")).filter((e) => words.every((w) => `${e.text} ${e.actor}`.toLowerCase().includes(w))).flatMap((e, i, shown) => {
			const day = this.formatter.day(berlinDay(0, e.at)), entry = { ...e, pinned: !!e.id && !!pins?.includes(e.id), files: e.id ? this.files.of(e.id) : [] };
			return i && day === this.formatter.day(berlinDay(0, shown[i - 1].at)) ? [entry] : [{ kind: "day", at: e.at, text: day } as Entry, entry];
		}));
	}
	onFind() { this.onShow(); }
	timelineItem(id: string, context: Context) {
		const entry = context.getObject() as Entry;
		const at = this.formatter.dateTime(entry.at);
		// Text statt Bindung: Eingaben von Kunden dürfen nie als Bindungsausdruck gelesen werden
		if (entry.kind === "day") { const text = new Text(); text.setText(entry.text); return new CustomListItem(id, { content: [text] }).addStyleClass("tkDay"); }
		if (entry.kind === "event") {
			const text = new Text();
			text.setText(`${entry.text} (${[entry.actor, at].filter(Boolean).join(", ")})`);
			return new CustomListItem(id, { content: [new HBox({ renderType: "Bare", alignItems: "Center", items: [new Icon({ src: entry.icon, decorative: true }), text] }).addStyleClass("nxEvent")] });
		}
		const say = (value: string, css = "") => { const x = new Text({ wrapping: true, renderWhitespace: true }); x.setText(value); return css ? x.addStyleClass(css) : x; };
		const kind = entry.kind === "note" ? "nxSayNote" : entry.customer ? "nxSayCustomer" : "nxSayTeam";
		const files = (entry.files ?? []).map((f) => (this.files.formatter.downloadable(f.scanStatus) ? new Link({ wrapping: true, press: () => this.files.open(f) }).setText(f.fileName) : say(f.fileName)));
		const long = entry.text.length > 4000 ? new ExpandableText({ maxCharacters: 4000, renderWhitespace: true }) : undefined;
		long?.setText(entry.text);
		const initials = entry.actor.split(/\s+/).filter(Boolean).map((x) => x[0]).filter((_, i, all) => i === 0 || i === all.length - 1).join("").toUpperCase();
		const avatar = new Avatar({ displaySize: "XS", decorative: true, ...(/^\p{L}{1,2}$/u.test(initials) ? { initials } : { src: "sap-icon://person-placeholder" }), backgroundColor: entry.customer ? "Accent6" : entry.kind === "note" ? "Accent9" : "Accent5" });
		return new CustomListItem(id, { content: [new HBox({ renderType: "Bare", items: [avatar, new VBox({ renderType: "Bare", items: [
			new HBox({ renderType: "Bare", wrap: "Wrap", alignItems: "Baseline", items: [say(entry.actor, "nxSayName"), say(entry.info, "nxSayKind"), say(at, "nxSayAt"),
				...(entry.pinned ? [new Icon({ src: "sap-icon://pushpin-on", alt: this.text("tf.pinned") })] : []),
				...(entry.id && this.ticket().editable && this.functions ? [new Button({ icon: "sap-icon://overflow", type: "Transparent", tooltip: this.text("tf.messageActions"), ariaHasPopup: "Menu", press: (event: Button$PressEvent) => this.functions!.messageMenu(event.getSource(), { id: entry.id!, text: entry.text, actor: entry.actor, at: entry.at, pinned: !!entry.pinned, note: entry.kind === "note" }, entry.split ? () => void this.itsm.split(entry.split!, entry.text) : undefined) }).addStyleClass("nxSaySplit")] : [])] }).addStyleClass("nxSayHead"),
			long ?? say(entry.text),
			...(files.length ? [new HBox({ renderType: "Bare", wrap: "Wrap", alignItems: "Center", items: [new Icon({ src: "sap-icon://attachment", alt: this.text("comm.files") }), ...files] }).addStyleClass("nxSayFiles")] : [])
		] }).addStyleClass("nxBubble")] }).addStyleClass("nxSay")] }).addStyleClass(kind);
	}

	// ── Anzeige ──
	clockLabel(target: string | null, minutes: number | null) { return target ? `${this.formatter.slaTarget.call(this, target)} (${this.formatter.duration(minutes)})` : ""; }
	siteAddress(street: string, postalCode: string, city: string, country: string) { return this.formatter.address(street ?? "", postalCode ?? "", city ?? "", country ?? "DE"); }
	tel(phone: string | null) { return phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : ""; }
	mail(address: string | null, number: string, title: string) { return address ? `mailto:${encodeURIComponent(address).replace("%40", "@")}?subject=${encodeURIComponent(`${number} ${title}`)}` : ""; }

	// ── Navigation ──
	private listQuery() { return (this.getOwnerComponent()!.getModel("desk") as JSONModel).getProperty("/query") as Record<string, string>; }
	onNavBack() { this.router().navTo("tickets", { "?query": this.listQuery() }); }
	onFull() { this.router().navTo("ticket", { id: this.ticketId }); }
	onCloseSplit() { const { mode: _split, ...query } = this.listQuery(); this.router().navTo("tickets", { "?query": query }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.ticket().PartnerID }); }
	onOpenOther(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().getBindingContext("t")!.getProperty("ID") as string }); }
	onOpenDevice(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().getBindingContext("t")!.getProperty("Ci/ID") as string }); }
	async onShortcuts(event: Button$PressEvent) {
		const source = event.getSource() as Button;
		(await (this.help ??= this.loadFragment({ name: "nexora.web.fragment.TicketShortcuts" }) as Promise<Popover>)).openBy(source);
	}

	// ── Bearbeiten und Status ──
	/** Ohne gelieferte Ware geht es um die Leistung: eigenes Ticket, mit diesem verknüpft */
	private async claimWork() {
		MessageToast.show(this.text("clm.workTicket"), { duration: 6000 });
		const id = await this.desk?.copy(`${this.text("clm.workTitle")}: ${this.ticket().Title}`.slice(0, 200), true);
		if (id) this.router().navTo("ticket", { id });
	}
	async onCopy() { const id = await this.desk?.copy(this.ticket().Title); if (id) this.router().navTo("ticket", { id }); }
	onEdit() { if (this.ticket().editable) void this.openTicketForm(undefined, this.ticket()); }
	protected ticketSaved() { void this.ticketChanged(); }
	protected async ticketChanged() {
		this.getOwnerComponent()!.getEventBus().publish("ticket", "changed");
		await this.load();
	}
	onStatus(event: Button$PressEvent) { this.startStatus(this.ticket(), event.getSource().data("to") as string); }
	async onOwnState() {
		const { ID, StateID, ownStates, "@odata.etag": etag } = this.ticket();
		if (!ownStates) return;
		const options = [{ key: "", text: this.text("tk.ownState.none") }, ...ownStates.map((s) => ({ key: s.ID, text: s.Name === this.formatter.ticketStatus.call(this, s.Status, s.WaitReason) ? s.Name : `${s.Name} (${this.formatter.ticketStatus.call(this, s.Status, s.WaitReason)})` }))];
		const saved = await openRecord(this, {
			title: this.text("tk.ownState"), data: { stateId: StateID ?? "" }, fields: [{ name: "stateId", label: "tk.ownState", type: "select", options }],
			save: (d) => request("POST", `/api/v1/tickets/${ID}/state`, { stateId: (d.stateId as string) || null }, { "If-Match": etag! })
		});
		if (saved) { MessageToast.show(this.text("saved")); await this.ticketChanged(); }
	}
	async onAssignMe() {
		const { ID, assignable, "@odata.etag": etag } = this.ticket();
		if (!assignable) return;
		if (await this.act(ID, () => request("PATCH", `${O}/Tickets(${ID})`, { AssigneeID: this.session().id }, { "If-Match": etag! }))) {
			MessageToast.show(this.text("tk.assignedMe"));
			await this.ticketChanged();
		}
	}

	// ── Antwort und Entwurf ──
	private setReply(draft: Draft) {
		this.json("reply").setData({ ...draft });
		(this.byId("composer") as VBox).toggleStyleClass("nxNote", draft.Visibility === "internal");
	}
	onFocusReply() { this.json("t").setProperty("/tab", "data"); this.focusReply(); }
	/** Steht der Verlauf erst nach dem Reiterwechsel auf der Seite, folgt der Fokus dem Aufbau. */
	private focusReply() {
		const reply = this.byId("reply") as TextArea;
		if (reply.getDomRef()) { reply.focus(); return; }
		const once = { onAfterRendering: () => { reply.removeEventDelegate(once); reply.focus(); } };
		reply.addEventDelegate(once);
	}
	onDraft() {
		const draft = this.json("reply").getData() as Draft;
		(this.byId("composer") as VBox).toggleStyleClass("nxNote", draft.Visibility === "internal");
		if (draft.Visibility === "internal" || !draft.Body.trim()) this.json("spent").setProperty("/next", "");
		if (draft.Visibility !== "internal") this.json("spent").setProperty("/inform", []);
		this.team?.typing(!!draft.Body.trim());
		writeDraft(this.session().id, this.ticketId, draft);
	}
	onDiscardDraft() { this.setReply({ Body: "", Visibility: (this.json("reply").getData() as Draft).Visibility }); this.onDraft(); this.onFocusReply(); }
	/** Tätigkeiten für die Zeit an der Antwort; die zuletzt gewählte bleibt auf diesem Gerät */
	private async loadActivities() {
		this.setJson("spent", { minutes: "", activityId: "", activities: [], next: "", inform: [], agents: [] });
		if (this.may("ticket.internal") && this.may("ticket.write")) try {
			const { value } = await request<{ value: { ID: string; DisplayName: string }[] }>("GET", `${O}/Agents?$select=ID,DisplayName&$filter=Active eq true&$orderby=DisplayName`);
			this.json("spent").setProperty("/agents", value.filter((a) => a.ID !== this.session().id));
		} catch (e) { this.showError(e); }
		if (!this.may("time.track") || !this.may("ticket.write")) return;
		try {
			const { value } = await request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/ActivityTypes?$select=ID,Name&$filter=Active eq true&$orderby=Name`);
			let last = "";
			try { last = localStorage.getItem(ACTIVITY) ?? ""; } catch { /* gesperrter Speicher */ }
			this.json("spent").setProperty("/activityId", value.some((x) => x.ID === last) ? last : value[0]?.ID ?? "");
			this.json("spent").setProperty("/activities", value);
		} catch (e) { this.showError(e); }
	}
	private resetReply(id: string) {
		writeDraft(this.session().id, id, EMPTY());
		if (id !== this.ticketId) return;
		this.json("reply").setProperty("/Body", "");
		for (const [name, value] of Object.entries({ minutes: "", next: "", inform: [] })) this.json("spent").setProperty(`/${name}`, value);
		this.team?.typing(false);
	}
	onSendWait() { void this.sendWith("waiting"); }
	onSendResolve() {
		const id = this.ticketId, go = this.text("wl.resolveAnyway");
		void this.run(async () => {
			const open = await this.openWork(id);
			if (id !== this.ticketId) return;
			if (!open) void this.sendWith("resolved");
			else MessageBox.warning(open, { actions: [go, MessageBox.Action.CANCEL], emphasizedAction: go, onClose: (a: string | null) => { if (a === go && id === this.ticketId) void this.sendWith("resolved"); } });
		});
	}
	/** Bis zum gewählten Zeitpunkt wartet das Ticket, danach läuft es von selbst weiter */
	async onSendLater() {
		let until = "";
		if (await openRecord(this, {
			title: this.text("tt.later"), saveText: this.text("tt.laterDo"), data: { until: `${berlinDay(1)}T09:00` }, fields: [{ name: "until", label: "tt.until", type: "datetime", required: true }],
			save: (v) => { until = toInstant(v.until) ?? ""; if (new Date(until) <= new Date()) throw new ApiError(422, "VALIDATION", this.text("tt.past")); return Promise.resolve(); }
		})) await this.sendWith("waiting", until);
	}
	onMacros(event: Button$PressEvent) { void this.functions?.macros(event.getSource()); }
	onEscalate() { void this.functions?.escalate(); }
	onReport() { void this.functions?.report(); }
	/** Dateien sind an die Nachricht gebunden, die es erst beim Senden gibt */
	async onSchedule() {
		const id = this.ticketId, { Body } = this.json("reply").getData() as Draft;
		if (this.files.hasPending()) { MessageToast.show(this.text("tf.noFiles")); return; }
		if (await this.functions?.schedule(Body.trim())) this.resetReply(id);
	}
	onFollowUp() { void this.desk?.edit(); }
	/** Rechte Spalte: Zusammenhang oder Empfehlungen */
	onPanel(event: { getSource(): Control }) { this.json("t").setProperty("/panel", event.getSource().getId().endsWith("--panelHints") ? "hints" : "context"); this.json("t").refresh(true); }
	onAskApproval() { void this.team?.ask(); }
	onAskExternal() { void this.team?.askExternal(); }
	/** Antwort, Status und Zeit in einem Schritt; ändert sich das Ticket inzwischen, bleibt der Entwurf stehen */
	private async sendWith(status?: string, until?: string) {
		const id = this.ticketId, { "@odata.etag": etag } = this.ticket(), reply = { ...(this.json("reply").getData() as Draft) };
		const { minutes, activityId, inform } = this.json("spent").getData() as { minutes: string; activityId: string; inform: string[] }, spent = Number(minutes || 0);
		if (!Number.isInteger(spent) || spent < 0 || spent > 720) { MessageToast.show(this.text("tw.minutesInvalid")); return; }
		const visibility = status === "resolved" ? "public" : reply.Visibility;
		if (!(await this.act(id, async () => {
			const { messageId } = await request<{ messageId: string | null }>("POST", `/api/v1/tickets/${id}/reply`, {
				body: reply.Body, visibility, ...(status ? { status } : {}), ...(until ? { until } : {}), ...(visibility === "internal" && inform.length ? { informUserIds: inform } : {}), ...(spent ? { minutes: spent, activityTypeId: activityId } : {})
			}, { "If-Match": etag! });
			if (id === this.ticketId) this.files.sendPending(messageId ?? "", visibility);
		}))) return;
		if (spent) try { localStorage.setItem(ACTIVITY, activityId); } catch { /* gesperrter Speicher */ }
		this.resetReply(id);
		MessageToast.show(until ? this.text("tt.laterDone", [this.formatter.dateTime(until)]) : this.text(status === "resolved" ? "tw.sentResolved" : status === "waiting" ? "tw.sentWaiting" : "saved"));
		await this.ticketChanged();
	}
	async onSend() {
		const id = this.ticketId;
		const reply = { ...(this.json("reply").getData() as Draft) };
		if (!reply.Body.trim() || !this.json("t").getProperty("/canReply")) return;
		const { minutes, next, inform } = this.json("spent").getData() as { minutes: string; next: string; inform: string[] };
		if (Number(minutes || 0) || next || inform.length) { await this.sendWith(next || undefined); return; }
		if (!(await this.act(id, async () => {
			const { ID } = await request<{ ID: string }>("POST", `${O}/Tickets(${id})/Messages`, reply);
			if (id === this.ticketId) this.files.sendPending(ID, reply.Visibility);
		}))) return;
		this.resetReply(id);
		await this.ticketChanged();
	}
	async onQuote(order = false) {
		let made = "";
		if (await this.run(async () => { made = (await request<{ id: string }>("POST", `/api/v1/tickets/${this.ticketId}/quote`, { order })).id; })) this.router().navTo(order ? "salesOrder" : "quote", { id: made });
	}

	// ── Geräte ──
	async onAddDevice() {
		await this.findDevices("");
		(await (this.picker ??= this.loadFragment({ name: "nexora.web.fragment.TicketDevices" }) as Promise<SelectDialog>)).open("");
	}
	onSearchDevice(event: SelectDialog$SearchEvent) { void this.findDevices((event.getParameter("value") ?? "").trim()); }
	private deviceSearch = 0;
	private async findDevices(term: string) {
		const turn = ++this.deviceSearch;
		const { PartnerID } = this.ticket();
		const linked = new Set((this.json("t").getProperty("/devices") as { CiID: string }[]).map((d) => d.CiID));
		try {
			const query = new URLSearchParams({ $select: "ID,Name,Number,Type", $filter: `PartnerID eq ${PartnerID}`, $top: "50", ...(term ? { $search: term } : {}) }).toString();
			const { value } = await request<{ value: { ID: string }[] }>("GET", `${O}/ConfigurationItems?${query}`);
			if (turn === this.deviceSearch) this.json("picker").setProperty("/value", value.filter((d) => !linked.has(d.ID)));
		} catch (e) { this.showError(e); }
	}
	async onDevicesChosen(event: SelectDialog$ConfirmEvent) {
		const ids = (event.getParameter("selectedContexts") as Context[]).map((c) => c.getProperty("ID") as string);
		if (!ids.length) return;
		await this.run(async () => { for (const CiID of ids) await request("POST", `${O}/Tickets(${this.ticketId})/Items`, { CiID }); });
		await this.load();
	}
	async onRemoveDevice(event: ListBase$DeleteEvent) {
		const link = event.getParameter("listItem")!.getBindingContext("t")!.getObject() as { ID: string; "@odata.etag": string };
		if (await this.run(() => request("DELETE", `${O}/TicketItems(${link.ID})`, undefined, { "If-Match": link["@odata.etag"] }))) MessageToast.show(this.text("tk.deviceRemoved"));
		await this.load();
	}
}
