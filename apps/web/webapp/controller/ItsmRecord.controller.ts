import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import FeedListItem from "sap/m/FeedListItem";
import type FlexBox from "sap/m/FlexBox";
import HBox from "sap/m/HBox";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import Icon from "sap/ui/core/Icon";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type Context from "sap/ui/model/Context";
import type DynamicPageTitle from "sap/f/DynamicPageTitle";
import type VBox from "sap/m/VBox";
import RiskMatrix from "../control/RiskMatrix";
import { ApiError, request } from "../service/Api";
import { type Choice, enumOptions, etag, pick, plain, searchItems, searchProcesses, searchTickets } from "../service/itsmTools";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { foldCard } from "../service/foldCard";
import { addRelated } from "../service/related";
import { pathSteps, shownTab } from "../service/shownTab";
import { calmActions } from "../service/tidyPages";
import ItsmBase, { type Kind, SETS } from "./ItsmBase";
import { type Field, openRecord, toInstant, toLocal, type Values } from "./RecordDialog";

const I = "/api/v1/itsm";
const EXPAND: Record<Kind, string> = { problem: "Category($select=Name),Assignee($select=DisplayName)", change: "Assignee($select=DisplayName),Template($select=Name)", major: "Manager($select=DisplayName)" };
/** Üblicher Weg je Art; Abbruch und Ablehnung enden vorzeitig */
const WAY: Record<Kind, string[]> = { problem: ["new", "analysis", "known_error", "resolved", "closed"], change: ["draft", "approval", "approved", "implementing", "review", "closed"], major: ["investigating", "identified", "monitoring", "resolved", "closed"] };
const FINAL = ["closed", "cancelled"];
interface Journal { kind: "note" | "customer" | "status" | "decision"; state: string; body: string; tickets: number; author: string; at: string }
interface Detail { version: number; status: string; transitions: string[]; canDecide?: boolean; partners?: { id: string }[]; tickets?: object[]; items?: object[]; problems?: object[]; changes?: object[]; majors?: object[]; assessment?: { impact: number; likelihood: number } }
type RecordRow = Values & { ID: string; Number: string; Title: string; Status: string; Type?: string; Approval?: string; ApprovalByName?: string; ApprovalAt?: string; StartedAt?: string; ResolvedAt?: string | null; PlannedStart?: string; PlannedEnd?: string; Cause?: string; Workaround?: string; Solution?: string; Summary?: string; Resolution?: string };

/**
 * Objektseite für Problem, Change und Major Incident.
 * @namespace nexora.web.controller
 */
export default class ItsmRecord extends ItsmBase {
	private kind: Kind;
	private recordId = "";

	onInit() {
		this.setJson("p", { state: "loading" });
		this.setJson("note", { kind: "note", body: "" });
		const section = addFlowSection(this);
		addRelated(this, 0, [{ id: "newChange", text: this.text("itm.change.create"), model: "p", path: "/may/newChange", press: () => this.onChangeFromProblem() }]);
		for (const id of ["detailCard", "statusCard"]) foldCard(this, `itsm-${id}`, this.byId(id) as VBox, true);
		for (const kind of Object.keys(SETS) as Kind[])
			this.router().getRoute(kind)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
				const { id } = event.getParameter("arguments") as { id: string };
				if (id !== this.recordId) { this.json("p").setData({ state: "loading" }); this.json("note").setData({ kind: "note", body: "" }); }
				this.kind = kind;
				this.recordId = id;
				void section.then(() => this.load());
			});
	}
	private api() { return `${I}/${SETS[this.kind].api}/${this.recordId}`; }
	private record() { return this.json("p").getProperty("/record") as RecordRow; }

	private async load() {
		const { kind, recordId: id } = this;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("p").setData({ state: "missing" }); return; }
		try {
			const [record, detail] = await Promise.all([request<RecordRow>("GET", `/odata/v4/${SETS[kind].set}(${id})?$expand=${EXPAND[kind]}`), request<Detail>("GET", this.api())]);
			if (id !== this.recordId) return;
			const write = this.may({ problem: "problem.write", change: "change.write", major: "ticket.write" }[kind]);
			const open = !FINAL.includes(detail.status);
			const end = record.ResolvedAt ? Date.parse(record.ResolvedAt) : Date.now();
			this.json("p").setData({
				affected: [], conflicts: [], partners: [], statusEvents: [], problems: [], changes: [], majors: [], ...detail, kind, record, state: "ready", tab: shownTab(this, "p", id, "overview"), steps: this.steps(detail.status),
				linkCount: [detail.tickets, detail.items, detail.problems, detail.changes, detail.majors].reduce((n, l) => n + (l?.length ?? 0), 0), listTitle: this.text(`itm.${SETS[kind].list}`),
				approvalText: record.Approval && [this.text(`itm.approval.${record.Approval}`), record.ApprovalByName, record.ApprovalAt && this.formatter.dateTime(record.ApprovalAt)].filter(Boolean).join(", "),
				duration: record.StartedAt ? this.formatter.duration(Math.max(1, Math.round((end - Date.parse(record.StartedAt)) / 60_000))) : "",
				may: {
					write: write && open, link: write && open, linkItems: write && open && (kind !== "change" || detail.status === "draft"), inform: kind === "major" && write && open,
					resolveTickets: kind === "major" && write && detail.status === "resolved", statusEvent: this.may("ticket.write") && open, newChange: kind === "problem" && this.may("change.write")
				}
			});
			if (detail.assessment) {
				const box = this.byId("riskMatrix") as FlexBox;
				box.destroyItems();
				box.addItem(new RiskMatrix({ impact: detail.assessment.impact, likelihood: detail.assessment.likelihood } as object));
			}
			this.showActions(detail, write && open);
			void this.run(() => loadDocumentFlow(this, kind, id));
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("p").setData({ state: "missing" });
			else this.showError(e);
		}
	}

	private steps(status: string) {
		const way = WAY[this.kind], at = way.indexOf(status);
		return at >= 0 ? pathSteps(this, "itm.state.", way, at, [], status === "closed" ? "done" : "current") : pathSteps(this, "itm.state.", [way[0], status], 1, [], "ended");
	}
	/** Die Schritte nennt der Server; der erste ist der übliche. */
	private showActions(detail: Detail, editable: boolean) {
		const title = this.byId("pageTitle") as DynamicPageTitle;
		title.destroyActions();
		const add = (id: string, text: string, press: () => void, type = "Default") => title.addAction(new Button(this.createId(id), { text: this.text(text), type: type as never, press }));
		if (detail.canDecide) {
			add("approve", "itm.do.approve", () => this.decide(true), "Accept");
			add("reject", "itm.do.reject", () => this.decide(false), "Reject");
		}
		detail.transitions.forEach((to, i) => {
			const back = to === "cancelled" || (to === "draft" || to === "analysis" || to === "investigating") && i > 0;
			add(`do-${to}`, this.actionKey(to), () => void this.step(to), to === "cancelled" ? "Transparent" : i === 0 && !detail.canDecide && !back ? "Emphasized" : "Default");
		});
		if (editable) add("edit", "edit", () => void this.onEdit());
		calmActions(title.getActions() as Control[]);
	}
	private actionKey(to: string) {
		const again = (to === "analysis" && this.record().Status !== "new") || (to === "investigating" && this.record().Status === "resolved");
		return again ? "itm.do.reopen" : `itm.do.${to}`;
	}

	/** Bei veraltetem Stand neu laden, statt etwas zu überschreiben, das niemand gesehen hat. */
	private async guarded(action: () => Promise<unknown>) {
		try { await action(); }
		catch (e) {
			if (e instanceof ApiError && (e.status === 412 || e.code === "TRANSITION_INVALID")) await this.load();
			throw e;
		}
	}
	private async done(ok: boolean) { if (ok) this.toast(); await this.load(); }

	private async step(to: string) {
		const { kind } = this, r = this.record(), title = this.text(this.actionKey(to));
		const area = (name: string, label: string, required = true): Field => ({ name, label, type: "area", required, maxLength: 10_000 });
		const fields: Field[] = [];
		const data: Values = {};
		const ask = (field: Field, value: unknown = "") => { fields.push(field); data[field.name] = value; };
		if (to === "cancelled" || title === this.text("itm.do.reopen") || (kind === "change" && to === "draft" && r.Status === "approved")) ask(area("note", "itm.reason"));
		else if (kind === "problem" && ["known_error", "resolved"].includes(to)) { ask(area("cause", "itm.rootCause"), r.Cause); ask(to === "resolved" ? area("solution", "itm.solution") : area("workaround", "itm.workaround"), to === "resolved" ? r.Solution : r.Workaround); }
		else if (kind === "change" && to === "review") {
			ask({ name: "outcome", label: "itm.outcome", type: "select", required: true, options: enumOptions(this, "itm.outcome.", ["success", "partial", "failed", "backed_out"]) }, "success");
			ask({ name: "actualStart", label: "itm.actualStart", type: "datetime" }, toLocal(r.ActualStart as string)); ask({ name: "actualEnd", label: "itm.actualEnd", type: "datetime" }, toLocal(Date.now())); ask(area("note", "itm.note", false));
		} else if (kind === "change" && to === "closed") ask({ ...area("reviewNote", "itm.reviewNote"), hint: "itm.reviewHint" }, r.ReviewNote);
		else if (kind === "major" && to === "resolved") { ask(area("resolution", "resolution")); ask({ name: "resolveTickets", label: "tickets", type: "check", hint: "itm.major.alsoTickets" }, true); }
		else if (kind === "major" && to === "closed") ask({ ...area("summary", "itm.major.summary"), hint: "itm.major.summaryHint" }, r.Summary);
		else if (kind === "major") ask(area("note", "itm.note", false));

		let result: { resolved?: number; skipped?: { number: string }[] } | undefined;
		const send = (d: Values) => this.guarded(async () => {
			const { actualStart, actualEnd, ...rest } = d;
			const times = { ...(toInstant(actualStart) ? { actualStart: toInstant(actualStart) } : {}), ...(toInstant(actualEnd) ? { actualEnd: toInstant(actualEnd) } : {}) };
			const body = Object.fromEntries(Object.entries(rest).filter(([k, v]) => k !== "options" && k !== "partners" && (typeof v !== "string" || v.trim())));
			result = await request("POST", `${this.api()}/status`, { status: to, ...body, ...times }, etag(this.json("p").getProperty("/version") as number));
		});
		const ok = fields.length ? await openRecord(this, { title, saveText: title, fields, data, save: send }) : await this.run(() => send({}));
		if (ok) await this.done(true);
		if (ok && result) this.showResolved(result);
	}
	private showResolved({ resolved = 0, skipped = [] }: { resolved?: number; skipped?: { number: string }[] }) {
		if (skipped.length) MessageBox.warning(this.text("itm.major.skipped", [String(resolved), skipped.map((s) => s.number).join(", ")]));
		else if (resolved) MessageToast.show(this.text("itm.major.resolvedCount", [String(resolved)]));
	}
	private decide(approve: boolean) {
		const title = this.text(approve ? "itm.do.approve" : "itm.do.reject");
		void openRecord(this, {
			title, saveText: title, fields: [{ name: "note", label: approve ? "itm.note" : "itm.reason", type: "area", required: !approve, maxLength: 5000 }], data: { note: "" },
			save: (d) => this.guarded(() => request("POST", `${this.api()}/decision`, { approve, ...((d.note as string).trim() ? { note: d.note } : {}) }, etag(this.json("p").getProperty("/version") as number)))
		}).then((ok) => { if (ok) void this.done(true); });
	}

	async onEdit() {
		if (this.json("p").getProperty("/may/write") !== true) return;
		const row = this.record();
		if (await (this.kind === "problem" ? this.editProblem(row) : this.kind === "change" ? this.editChange(row) : this.editMajor(row))) await this.done(true);
	}
	onNavBack() { this.router().navTo(SETS[this.kind].list, {}); }

	// ── Verknüpfungen ──
	private async link(title: string, key: "ticketIds" | "itemIds" | "problemIds", search: (q: string) => Promise<Choice[]>) {
		const ids = await pick(this, { title: this.text(title), multi: true, search });
		if (ids.length) await this.done(await this.run(() => request("POST", `${this.api()}/links`, { [key]: ids })));
	}
	onAddTickets() { void this.link("itm.addTickets", "ticketIds", searchTickets(this, { open: this.kind === "major" })); }
	onAddItems() { void this.link("itm.addItems", "itemIds", searchItems(this)); }
	onAddProblems() { void this.link("itm.addProblem", "problemIds", searchProcesses(this, "Problems")); }
	private row(event: Event) { return (event.getSource() as unknown as Control).getBindingContext("p")!.getObject() as { id: string; number?: string }; }
	async onUnlink(event: Event) { const { id } = this.row(event); await this.done(await this.run(() => request("DELETE", `${this.api()}/links/${id}`))); }
	private open(route: string, event: Event) { this.router().navTo(route, { id: this.row(event).id }); }
	onOpenTicket(event: ListItemBase$PressEvent) { this.open("ticket", event); }
	onOpenItem(event: ListItemBase$PressEvent) { this.open("asset", event); }
	onOpenProblem(event: ListItemBase$PressEvent) { this.open("problem", event); }
	onOpenChange(event: ListItemBase$PressEvent) { this.open("change", event); }
	onOpenMajor(event: ListItemBase$PressEvent) { this.open("major", event); }
	onOpenPartner(event: ListItemBase$PressEvent) { this.open("partner", event); }
	onOpenConflict(event: ListItemBase$PressEvent) { if (this.row(event).number) this.open("change", event); }
	onChangeFromProblem() {
		const r = this.record(), data = this.json("p").getData() as { items: { id: string }[]; tickets: { id: string }[] };
		void this.createChange({ problemIds: [r.ID], itemIds: data.items.map((i) => i.id), ticketIds: data.tickets.map((t) => t.id) }, { Title: r.Title, Description: [r.Cause, r.Solution].filter(Boolean).join("\n\n") });
	}

	// ── Statusseite ──
	onOpenStatusPage() { this.router().navTo("status", {}); }
	async onStatusEvent() {
		const r = this.record(), partnerIds = ((this.json("p").getProperty("/partners") as { id: string }[] | undefined) ?? []).map((p) => p.id);
		const ok = await this.createStatusEvent(this.kind === "major"
			? { kind: "incident", title: r.Title, majorId: r.ID, startsAt: r.StartedAt!, partnerIds }
			: { kind: "maintenance", title: r.Title, changeId: r.ID, ...(r.PlannedStart ? { startsAt: r.PlannedStart } : {}), ...(r.PlannedEnd ? { endsAt: r.PlannedEnd } : {}) });
		if (ok) await this.done(true);
	}

	// ── Verlauf ──
	async onSendNote() {
		const { kind, body } = this.json("note").getData() as { kind: string; body: string };
		let sent: { tickets: number } | undefined;
		if (!(await this.run(async () => { sent = await request("POST", `${this.api()}/${kind === "customer" ? "updates" : "notes"}`, { body }); }))) return;
		this.json("note").setData({ kind: "note", body: "" });
		MessageToast.show(sent ? this.text("itm.informed", [String(sent.tickets)]) : this.text("saved"));
		await this.load();
	}
	async onResolveTickets() {
		let result: { resolved: number; skipped: { number: string }[] } | undefined;
		if (await this.run(async () => { result = await request("POST", `${this.api()}/resolve-tickets`); })) { await this.load(); this.showResolved(result!); }
	}
	/** Statuswechsel als Zeile, Notizen und Kundenupdates als Beitrag */
	journalItem(id: string, context: Context) {
		const e = context.getObject() as Journal, at = this.formatter.dateTime(e.at);
		if (e.kind === "status" || e.kind === "decision") {
			const line = `${e.kind === "status" ? this.text(`itm.state.${e.state}`) : this.text(`itm.decision.${e.state}`)}${e.body ? `: ${e.body}` : ""} (${[e.author, at].filter(Boolean).join(", ")})`;
			return new CustomListItem(id, { content: [new HBox({ renderType: "Bare", alignItems: "Center", items: [new Icon({ src: e.kind === "status" ? "sap-icon://process" : "sap-icon://accept", decorative: true }), plain(line)] }).addStyleClass("nxEvent")] });
		}
		const item = new FeedListItem(id, { senderActive: false, showIcon: false, convertLinksToAnchorTags: "None", maxCharacters: 4000 });
		item.setSender(e.author).setText(e.body).setTimestamp(at).setInfo(e.kind === "customer" ? this.text("itm.sentTo", [String(e.tickets)]) : this.text("itm.note"));
		return item.addStyleClass(e.kind === "note" ? "nxFeed nxFeedNote" : "nxFeed");
	}
}
