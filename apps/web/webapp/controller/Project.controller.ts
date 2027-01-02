import Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type HBox from "sap/m/HBox";
import Label from "sap/m/Label";
import type { Link$PressEvent } from "sap/m/Link";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import SignaturePad from "../control/SignaturePad";
import type { TimeEntry } from "../model/orderTypes";
import type { Acceptance, Overview, Plan, PlanItem, ProjectHead, ProjectLink, Rate, Report } from "../model/projectTypes";
import { ApiError, request } from "../service/Api";
import { InvoiceFrom } from "../service/invoiceFrom";
import { pathOf, WorkPage } from "../service/workPage";
import { RecordExtras } from "../service/recordExtras";
import { addDocumentSection, loadDocumentSection } from "../service/documents";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { etag, NONE, O, R, read, type List } from "./ProjectBase";
import ProjectBoard from "./ProjectBoard";
import ProjectControlling, { type Entry } from "./ProjectControlling";
import { openRecord } from "./RecordDialog";

const VIEWS = ["table", "board"], EMPTY = { members: [], risks: [], issues: [], changes: [], billings: [] };

/** Weg über die Zustände; Pausen gehören zum laufenden Schritt */
const PATH = ["draft", "active", "completed"];
/**
 * @namespace nexora.web.controller
 */
export default class Project extends ProjectControlling {
	private sections: Promise<void>;
	private work: WorkPage;
	private readonly invoice = new InvoiceFrom(this);
	private custom: RecordExtras | undefined;

	onInit() {
		this.setJson("p", { state: "loading" }); this.setJson("m", EMPTY); this.setJson("i", {}); this.setJson("ui", { item: "" }); this.setJson("g", { rows: [], lines: [], bars: [], total: {} });
		this.setJson("l", { rows: [], items: [], dependencies: [], gantt: [], view: "gantt", zoom: "week" }); this.setJson("times", { value: [], totals: {} });
		this.sections = this.addSections();
		if (this.may("time.track")) this.timer().onChange(() => { if (this.getView()!.getDomRef()) void this.load(); });
		this.router().getRoute("project")!.attachPatternMatched(async (event: Route$PatternMatchedEvent) => {
			const args = event.getParameter("arguments") as { id: string; "?query"?: Record<string, string> }, q = args["?query"] ?? {}, other = args.id !== this.projectId;
			await this.sections;
			this.json("l").setProperty("/view", VIEWS.includes(q.view) ? q.view : "gantt");
			this.json("ui").setProperty("/item", q.item ?? "");
			if (other) this.json("p").setData({ state: "loading" });
			this.projectId = args.id;
			await this.load();
			void loadDocumentSection(this, "project", args.id, () => (this.json("p").getProperty("/head/PartnerID") as string | undefined) ?? null);
			if (this.json("p").getProperty("/state") === "ready" && !this.json("p").getProperty("/template")) void (this.custom ??= new RecordExtras(this, "project", "extras", () => this.load())).load(args.id); else this.custom?.hide();
			if (q.item && this.here()) this.showItem(q.item);
		});
	}
	private async addSections() {
		this.work = new WorkPage(this, "project", ["frameCard", "figureCard", "teamCard"], [this.invoice.step()]);
		await this.work.fill([["", "ProjectPlan", "planHost"], ["", "ProjectMilestones", "milestoneHost"], ["project.internal", "ProjectBudget", "milestoneHost"], ["", "ProjectWork", "workHost"], ["", "ProjectControl", "controlHost"], ["", "ProjectReports", "controlHost"]]);
		await addDocumentSection(this);
		await addFlowSection(this);
		this.board = new ProjectBoard(this, this.byId("planBoard") as HBox, { open: (c) => this.showItem(c.id), changed: () => this.load(), showProject: false, timer: this.may("time.track") });
	}

	protected async load() {
		const id = this.projectId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("p").setData({ state: "missing" }); return; }
		try {
			const [head, o, plan, compared, billings] = await Promise.all([read<ProjectHead>(`${O}/Projects(${id})?$expand=Partner($select=Name),Lead($select=DisplayName)`), request<Overview>("GET", `${R}/projects/${id}/overview`), request<Plan>("GET", `${R}/projects/${id}/plan`), this.loadComparison(id), request<List<Rate>>("GET", `${R}/projects/${id}/billings`)]);
			if (id !== this.projectId) return;
			const open = o.status !== "completed" && o.status !== "cancelled", prefix = { ticket: "ticketStatus.", service_order: "order.status." } as Record<string, string>;
			this.patchModel("p", {
				...o, head, state: "ready", path: o.template || o.status === "cancelled" ? null : pathOf(PATH.map((s) => this.text(`prj.status.${s === "active" && o.status === "on_hold" ? "on_hold" : s}`)), PATH.indexOf(o.status === "on_hold" ? "active" : o.status), o.status === "completed" ? "done" : "current"), mayWrite: this.may("project.write") && open, sourceLabel: o.sourceKind ? this.text(`flow.${o.sourceKind}`) : "", timeHint: this.text(`prj.timeHint.${o.billingType === "time_material" && o.timeItemId ? "order" : o.billingType}`),
				delayText: open && !o.template && (o.delayDays ?? 0) > 0 ? this.text("prj.delay", [String(o.delayDays), this.pf.day(head.DueDate)]) : "", links: o.links.map((l) => ({ ...l, statusText: this.text(prefix[l.type] + l.status) })),
				acceptances: o.acceptances.map((a) => ({ ...a, detail: `${this.formatter.dateTime(a.createdAt)} · ${this.pf.channel.call(this, a.channel)}${a.channel === "portal" ? "" : ` · ${a.recordedBy}`}` })), reports: o.reports.map((r) => ({ ...r, name: `${head.Number}-S${r.number}`, detail: `${this.formatter.dateTime(r.createdAt)} · ${r.createdBy}` }))
			});
			this.showPlan(plan, o.status, compared);
			this.patchModel("m", { billings: billings.value.map((r) => this.billing(r)) });
			this.work.show(id);
			void this.invoice.load(id);
			await this.loadDetails(id, plan.today);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("p").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	private async loadDetails(id: string, today: string) {
		const list = (set: string, more = "") => read<List<Entry>>(`${O}/${set}?$filter=ProjectID eq ${id}&$top=200${more}`), internal = this.may("project.internal");
		const [members, risks, issues, changes, times] = await Promise.all([
			list("ProjectMembers", "&$expand=User($select=DisplayName)"), list("ProjectRisks", "&$expand=Owner($select=DisplayName)"), list("ProjectIssues", "&$expand=Owner($select=DisplayName)"), list("ProjectChanges"),
			this.may("time.track") || this.may("time.read") ? request<List>("GET", `${R}/time-entries?projectId=${id}`) : { value: [], totals: {} }, internal ? this.loadBudget() : undefined, loadDocumentFlow(this, "project", id)
		]);
		if (id !== this.projectId) return;
		const write = this.data().mayWrite;
		this.patchModel("m", {
			members: members.value, risks: risks.value, issues: issues.value.map((x) => ({ ...x, late: x.Status === "open" && !!x.DueOn && x.DueOn < today })),
			changes: changes.value.map((c) => ({
				...c, mayEdit: write && c.Status === "open", mayDecide: write && internal && c.Status === "open", decision: c.DecidedByName ? `${c.DecidedByName}, ${this.formatter.dateTime(c.DecidedAt)}${c.DecisionNote ? `: ${c.DecisionNote}` : ""}` : "",
				effect: [this.text("prj.change.days", [String(c.DaysEffect)]), ...(internal ? [`${this.text("prj.change.cost")}: ${this.pf.money(c.CostEffect)}`, `${this.text("prj.budget.revenue")}: ${this.pf.money(c.RevenueEffect)}`] : [])].join("\n")
			}))
		});
		this.json("times").setData(times);
	}
	private head() { return this.data().head; }
	private patchHead(body: object) { return request("PATCH", `${O}/Projects(${this.projectId})`, body, etag(this.data().etag)); }

	// ── Kopf und Status ──
	onNavBack() { this.router().navTo("projects"); }
	onOpenPartner() { this.router().navTo("partner", { id: this.data().partnerId! }); }
	onWorkload() { this.router().navTo("projectWorkload", { "?query": { project: this.projectId } }); }
	onTrackProject() { void this.track({ projectId: this.projectId }); }
	async onEdit() {
		const j = this.head(), partner = !!j.PartnerID, draft = j.Status === "draft", internal = this.may("project.internal");
		if (!this.data().mayWrite) return;
		let people = [NONE], centers = [NONE], items: { key: string; text: string }[] = [];
		if (!(await this.run(async () => {
			const [agents, cost, doc] = await Promise.all([this.people(), this.centers(), draft && this.data().sourceId && this.may("sales.read") ? request<{ items: { id: string; name: string; unitCode: string }[] }>("GET", `${R}/sales/documents/${this.data().sourceId}`) : { items: [] }]);
			people = [NONE, ...agents]; centers = [NONE, ...cost]; items = doc.items.filter((i) => i.unitCode === "HUR").map((i) => ({ key: i.id, text: i.name }));
		}))) return;
		await this.ask(this.text("prj.edit"), {
			Title: j.Title, Description: j.Description, InternalNote: j.InternalNote, LeadID: j.LeadID ?? "", StartDate: j.StartDate, DueDate: j.DueDate ?? "", BillingType: j.BillingType, CostCenterID: j.CostCenterID ?? "", AcceptanceRequired: j.AcceptanceRequired, WarnPercent: String(j.WarnPercent ?? 80), timeItemId: this.data().timeItemId ?? ""
		}, [
			{ name: "Title", label: "prj.title", required: true }, { name: "LeadID", label: "prj.lead", type: "select", options: people }, { name: "StartDate", label: "prj.start", type: "date", required: true }, { name: "DueDate", label: "prj.due", type: "date" },
			...(draft && (partner || j.Template) ? [{ name: "BillingType", label: "prj.billing", type: "select" as const, options: this.options("prj.billing.", ["fixed", "time_material", ...(j.Template ? ["internal"] : [])]) }] : []),
			...(items.length ? [{ name: "timeItemId", label: "prj.timeItem", type: "select" as const, options: items, visible: "${r>/BillingType} === 'time_material'" }] : []), ...(partner ? [{ name: "AcceptanceRequired", label: "prj.acceptance", type: "check" as const, hint: "prj.acceptanceRequired" }] : [{ name: "CostCenterID", label: "prj.costCenter", type: "select" as const, options: centers }]),
			...(internal ? [{ name: "WarnPercent", label: "prj.warnPercent", type: "number" as const }] : []), { name: "Description", label: "prj.description", type: "area", maxLength: 10000 }, { name: "InternalNote", label: "prj.internalNote", type: "area", maxLength: 5000 }
		], async (v) => {
			this.require(v, "Title", "StartDate");
			await this.patchHead({
				Title: v.Title, Description: v.Description, InternalNote: v.InternalNote, LeadID: v.LeadID || null, StartDate: v.StartDate, DueDate: v.DueDate || null, ...(draft ? { BillingType: v.BillingType } : {}), ...(partner ? { AcceptanceRequired: v.AcceptanceRequired } : this.may("order.internal") ? { CostCenterID: v.CostCenterID || null } : {}),
				...(internal ? { WarnPercent: this.number(v.WarnPercent) } : {})
			});
			if (!items.length || v.BillingType !== "time_material" || !v.timeItemId || v.timeItemId === this.data().timeItemId) return;
			const { etag: tag } = await request<Overview>("GET", `${R}/projects/${this.projectId}/overview`);
			await request("PUT", `${R}/projects/${this.projectId}/time-item`, { itemId: v.timeItemId }, etag(tag));
		});
	}
	onHealth() {
		const j = this.head();
		void this.ask(this.text("prj.do.health"), { Health: j.Health, HealthReason: j.HealthReason }, [{ name: "Health", label: "prj.health", type: "select", options: this.options("prj.health.", ["green", "yellow", "red"]) }, { name: "HealthReason", label: "prj.health.reason", type: "area", hint: "prj.health.reasonHint" }], (v) => this.patchHead({ Health: v.Health, HealthReason: v.HealthReason }));
	}
	onStart() { void this.setStatus("active"); }
	private async setStatus(status: string) {
		const from = this.data().status, reopen = status === "active" && from !== "draft" && from !== "on_hold", send = (note = "") => request("POST", `${R}/projects/${this.projectId}/status`, { status, ...(note ? { note } : {}) }, etag(this.data().etag));
		if (status === "completed" || (status === "active" && !reopen)) { if (await this.confirm(this.text(`prj.confirm.${status}`), this.text(`prj.do.${status}`))) await this.change(() => send()); return; }
		await this.ask(this.text(`prj.do.${reopen ? "reopen" : status}`), { note: "" }, [{ name: "note", label: "prj.statusNote", type: "area", required: true }], (v) => { this.require(v, "note"); return send(String(v.note)); }, `prj.do.${reopen ? "reopen" : status}`);
	}
	onMore(event: Button$PressEvent) {
		const p = this.data();
		this.openMenu(event.getSource(), [
			...p.transitions.filter((s) => !(p.status === "draft" && s === "active")).map((s) => [this.text(`prj.do.${s === "active" && p.status !== "on_hold" ? "reopen" : s}`), () => void this.setStatus(s)] as [string, () => void]),
			[this.text("prj.do.copy"), () => this.onCopy()], [this.text("prj.do.template"), () => void this.copy({ template: true })]
		]);
	}
	onCopy() { void this.copy({}); }
	private async copy(more: { template?: boolean }) {
		const j = this.head(), id = await this.createProject({ copyFrom: j.ID, title: j.Title, ...(j.PartnerID && !more.template ? { partnerId: j.PartnerID } : {}), ...more });
		if (id) this.router().navTo("project", { id });
	}

	// ── Team ──
	async onAddMember() {
		let people: { key: string; text: string }[] = [];
		const known = (this.json("m").getProperty("/members") as Entry[]).map((m) => m.UserID);
		if (!(await this.run(async () => { people = (await this.people()).filter((x) => !known.includes(x.key)); }))) return;
		await this.ask(this.text("prj.team.add"), { UserID: people[0]?.key ?? "", Role: "" }, [{ name: "UserID", label: "time.person", type: "select", required: true, options: people }, { name: "Role", label: "prj.team.role", maxLength: 100 }], (v) => { this.require(v, "UserID"); return request("POST", `${O}/ProjectMembers`, { ProjectID: this.projectId, UserID: v.UserID, Role: v.Role }); });
	}
	onRemoveMember(event: Button$PressEvent) { const m = this.buttonRow<Entry>(event, "m"); void this.change(() => request("DELETE", `${O}/ProjectMembers(${m.ID})`, undefined, etag(m["@odata.etag"]))); }

	// ── Abnahme und Bericht ──
	onAcceptProject() { void this.acceptance(); }
	protected async acceptance(item?: PlanItem) {
		const pad = new SignaturePad();
		pad.setProperty("label", this.text("prj.signature.pad"));
		await this.after(openRecord(this, {
			title: `${this.text("prj.acceptance.record")}: ${item?.name ?? this.head().Title}`, saveText: this.text("prj.acceptance.record"), data: { result: "accepted", name: "", channel: "onsite", note: "", hint: this.text("prj.acceptance.hint") },
			fields: [
				{ name: "hint", label: "prj.acceptance.meaning", type: "strip" }, { name: "result", label: "prj.acceptance.result", type: "select", options: this.options("prj.result.", ["accepted", "accepted_with_defects", "rejected"]) }, { name: "name", label: "prj.acceptance.name", required: true },
				{ name: "channel", label: "prj.acceptance.channel", type: "select", options: this.options("prj.channel.", ["onsite", "document"]) }, { name: "note", label: "prj.item.note", type: "area", hint: "prj.acceptance.noteHint", maxLength: 5000 }
			],
			extra: [new Label({ text: this.text("prj.signature") }), pad, new Button({ text: this.text("report.clear"), type: "Transparent", press: () => pad.clear() })],
			save: (v) => { this.require(v, "name", ...(v.result === "accepted" ? [] : ["note"])); const signature = pad.image(); return request("POST", `${R}/projects/${this.projectId}/acceptances`, { itemId: item?.id ?? null, result: v.result, name: v.name, channel: v.channel, note: v.note, ...(signature ? { signature } : {}) }, etag(this.data().etag)); }
		}).then((ok) => this.done(ok)));
	}
	onSignature(event: Link$PressEvent) { this.open(`${R}/project-acceptances/${(event.getSource().getBindingContext("p")!.getObject() as Acceptance).id}/signature`); }
	onAddReport() {
		const partner = !!this.data().partnerId;
		void this.ask(this.text("prj.report.create"), { summary: "", portalVisible: false }, [{ name: "summary", label: "prj.report.summary", type: "area", required: true, maxLength: 5000 }, ...(partner ? [{ name: "portalVisible", label: "prj.portal", type: "check" as const, hint: "prj.report.portalHint" }] : [])], (v) => {
			this.require(v, "summary"); return request("POST", `${R}/projects/${this.projectId}/reports`, { summary: v.summary, portalVisible: v.portalVisible }, etag(this.data().etag));
		}, "prj.report.create");
	}
	onOpenReport(event: Button$PressEvent) { this.open(`${R}/project-reports/${this.buttonRow<Report>(event, "p").id}/pdf`); }
	onPortal() {
		const j = this.head();
		void this.ask(this.text("prj.portal.edit"), { PortalVisible: j.PortalVisible, PortalNote: j.PortalNote }, [{ name: "PortalVisible", label: "prj.portal", type: "check", hint: "prj.portal.hint" }, { name: "PortalNote", label: "prj.portal.note", type: "area", maxLength: 5000 }], (v) => this.patchHead({ PortalVisible: v.PortalVisible, PortalNote: v.PortalNote }));
	}

	// ── Vorgänge und Zeiten ──
	onOpenLink(event: ListItemBase$PressEvent) { const l = event.getSource().getBindingContext("p")!.getObject() as ProjectLink; this.router().navTo(l.type === "ticket" ? "ticket" : "order", { id: l.targetId }); }
	async onRemoveLink(event: Button$PressEvent) { const l = this.buttonRow<ProjectLink>(event, "p"); if (await this.confirm(this.text("prj.links.removeText", [l.number]), this.text("prj.links.remove"))) await this.change(() => request("DELETE", `${R}/project-links/${l.id}`, undefined, etag(l.etag))); }
	onAddTime() { void this.after(this.addProjectTime({ id: this.projectId, number: this.head().Number, customer: !!this.data().partnerId })); }
	onOpenTime(event: ListItemBase$PressEvent) { const e = event.getSource().getBindingContext("times")!.getObject() as TimeEntry; this.router().navTo("times", { "?query": { from: e.day, ...(e.userId === this.session().id ? {} : { user: e.userId }) } }); }
}
