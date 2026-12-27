import type { IconTabBar$SelectEvent } from "sap/m/IconTabBar";
import type Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type SearchField from "sap/m/SearchField";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { request } from "../service/Api";
import FollowUps, { localIn, type FollowUp } from "../service/followUps";
import BaseController from "./BaseController";
import { toInstant, type Option } from "./RecordDialog";

const D = "/api/v1/desk", O = "/odata/v4";
interface Person { id: string; name: string; phone: string; mobile: string; email: string; jobTitle: string }
interface Hit { partnerId: string; number: string; name: string; phone: string; walkIn: boolean; contact: Person | null; by: string }
interface Ref { id: string; number: string; title: string; status: string; waitReason: string | null; partnerName: string }
interface Device { id: string; number: string; name: string; serial: string; managed: boolean; contactId: string | null }
interface Context {
	partner: { id: string; number: string; name: string; phone: string; internalNote?: string; walkIn: boolean }; contacts: Person[]; sites: { id: string; name: string }[]; sla: { name: string; response: number[]; resolution: number[] } | null;
	contracts: { id: string; number: string; title: string }[] | null; open: Ref[]; recent: (Ref & { resolution: string })[]; devices: Device[] | null; repairs: { id: string; number: string; deviceName: string; status: string }[] | null;
	followUps: FollowUp[]; calls: object[]; disruptions: { kind: string; id: string; title: string }[];
}
interface Template { ID: string; Name: string; Type: string; Title: string; Questions: string; Solution: string; Impact: number; Urgency: number; CategoryID: string | null; QueueID: string | null }
interface Call {
	id: string; started: number | null; clock: string; direction: string; number: string; name: string; searched: boolean; hits: Hit[]; ctx: Context | null; isNew: boolean;
	customer: { kind: string; name: string; firstName: string; lastName: string; email: string }; contactId: string; contacts: Option[]; contact: { firstName: string; lastName: string; email: string }; saveNumber: boolean; canSaveNumber: boolean;
	action: "ticket" | "existing" | "none"; taskId: string; tasks: Option[]; resume: boolean; templateId: string; ticket: { type: string; title: string; impact: string; urgency: string; categoryId: string; queueId: string; siteId: string }; mine: boolean;
	questions: { text: string; answer: string }[]; devices: Option[]; ciIds: string[]; sites: Option[]; note: string; solved: boolean; resolution: string; suggestion: string; back: boolean; followUp: { subject: string; dueAt: string }; time: boolean; activityId: string;
	similar: { own: Ref[]; others: Ref[]; majors: Ref[]; knownErrors: { id: string; number: string; title: string; workaround: string }[] }; closing: FollowUp | null;
}
const NEW = "new", NOTHING = { own: [], others: [], majors: [], knownErrors: [] };
const isNumber = (q: string) => /^[+\d][\d\s/().-]{4,}$/.test(q);
const digits = (n: string) => n.replace(/\D/g, "").replace(/^(0049|49|0)/, "");

/**
 * Telefonannahme: wer anruft, worum es geht, was dabei herauskommt, in einem Vorgang.
 * @namespace nexora.web.controller
 */
export default class Desk extends BaseController {
	private readonly followUps = new FollowUps(this);
	private ticker: ReturnType<typeof setInterval> | undefined;
	private similarTimer: ReturnType<typeof setTimeout>;
	private templates: Template[] = [];

	may(permission: string) { return this.session().permissions.includes(permission); }

	onInit() {
		this.setJson("c", this.fresh());
		this.setJson("s", { calls: 0, solved: 0, averageSeconds: 0, openFollowUps: 0, overdueFollowUps: 0, tab: "call", mine: true, status: "open", q: "", followUps: [], history: [], done: null, templates: [], categories: [], queues: [], activities: [], addsContact: this.may("partner.walkin") || this.may("partner.write"), write: this.may("ticket.write"), track: this.may("time.track") });
		void this.run(async () => this.loadLists());
		this.router().getRoute("desk")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as { "?query"?: { tab?: string; number?: string; partner?: string } })["?query"] ?? {};
			void this.enter(query);
		});
		this.getView()!.addEventDelegate({ onAfterShow: () => this.focusSearch() }, this);
	}
	onExit() { clearInterval(this.ticker); clearTimeout(this.similarTimer); }

	/** #/desk?number=… öffnet eine Telefonanlage oder ein Softphone beim Klingeln; der Anrufer erscheint sofort. */
	private async enter(query: { tab?: string; number?: string; partner?: string }) {
		this.json("s").setProperty("/tab", ["followUps", "history"].includes(query.tab ?? "") ? query.tab : "call");
		await this.refresh();
		const number = query.number?.trim();
		if (!number && !query.partner) return;
		// Parameter verbrauchen: Neuladen und Zurück beginnen keinen zweiten Anruf
		this.router().navTo("desk", {}, true);
		if (!(await this.discard())) return;
		if (number === "?") this.begin(); // Unterdrückte Rufnummer: nur die Uhr läuft
		else if (number) await this.find(number);
		else { this.begin(); await this.choose(query.partner!); }
	}
	private fresh(): Call {
		return {
			id: crypto.randomUUID(), started: null, clock: "00:00", direction: "in", number: "", name: "", searched: false, hits: [], ctx: null, isNew: false, customer: { kind: "company", name: "", firstName: "", lastName: "", email: "" },
			contactId: "", contacts: [], contact: { firstName: "", lastName: "", email: "" }, saveNumber: true, canSaveNumber: false, action: "ticket", taskId: "", tasks: [], resume: false, templateId: "",
			ticket: { type: "incident", title: "", impact: "3", urgency: "3", categoryId: "", queueId: "", siteId: "" }, mine: false, questions: [], devices: [], ciIds: [], sites: [], note: "", solved: false, resolution: "", suggestion: "",
			back: false, followUp: { subject: "", dueAt: localIn(120) }, time: false, activityId: "", similar: NOTHING, closing: null
		};
	}
	private call() { return this.json("c").getData() as Call; }
	private set(path: string, value: unknown) { this.json("c").setProperty(path, value); }
	private focusSearch() { if (this.json("s").getProperty("/tab") === "call" && !this.call().started) (this.byId("search") as SearchField).focus(); }

	private async loadLists() {
		const list = (path: string) => request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/${path}`), options = (rows: { ID: string; Name: string }[]) => [{ key: "", text: "–" }, ...rows.map((x) => ({ key: x.ID, text: x.Name }))];
		const active = "$filter=Active eq true&$orderby=Name";
		const [templates, categories, queues, activities] = await Promise.all([list(`TicketTemplates?${active}`), list(`TicketCategories?${active}`), list(`TicketQueues?${active}`), this.may("time.track") ? list(`ActivityTypes?${active}`) : { value: [] }]);
		this.templates = templates.value as unknown as Template[];
		this.patch(this.json("s"), { templates: this.templates, categories: options(categories.value), queues: options(queues.value), activities: activities.value.map((x) => ({ key: x.ID, text: x.Name })) });
	}
	private async refresh() {
		const s = this.json("s"), tab = s.getProperty("/tab") as string;
		await this.run(async () => {
			const [summary, rows] = await Promise.all([
				request<object>("GET", `${D}/summary`),
				tab === "followUps" ? request<{ value: object[] }>("GET", `${D}/follow-ups?status=${s.getProperty("/status")}&mine=${s.getProperty("/mine")}`) : tab === "history" ? request<{ value: object[] }>("GET", `${D}/calls?q=${encodeURIComponent(s.getProperty("/q") as string)}`) : null
			]);
			this.patch(s, { ...summary, ...(tab === "followUps" ? { followUps: rows!.value } : tab === "history" ? { history: rows!.value } : {}) });
		});
	}
	onTab(event: IconTabBar$SelectEvent) { this.router().navTo("desk", event.getParameter("key") === "call" ? {} : { "?query": { tab: event.getParameter("key") } }, true); }
	onFilter() { void this.refresh(); }
	onKpi() { this.router().navTo("desk", { "?query": { tab: "followUps" } }); }

	// ── Uhr ──
	onBegin() { this.begin(); }
	private begin() {
		if (this.call().started) return;
		this.set("/started", Date.now());
		const show = () => { const s = Math.floor((Date.now() - (this.call().started ?? Date.now())) / 1000); this.set("/clock", `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`); };
		clearInterval(this.ticker);
		this.ticker = setInterval(show, 1000);
	}
	/** true, wenn der Weg für ein neues Gespräch frei ist */
	private discard(): Promise<boolean> {
		if (!this.call().started) return Promise.resolve(true);
		return new Promise((resolve) => {
			MessageBox.confirm(this.text("dsk.confirmDiscard"), {
				actions: [this.text("dsk.discardCall"), MessageBox.Action.CANCEL], emphasizedAction: null as never,
				onClose: (action: string | null) => { const free = action === this.text("dsk.discardCall"); if (free) this.reset(); resolve(free); }
			});
		});
	}
	private reset() { clearInterval(this.ticker); this.json("c").setData(this.fresh()); }
	async onDiscard() { if (await this.discard()) this.focusSearch(); }

	// ── Wer ruft an ──
	onSearch(event: SearchField$SearchEvent) { const q = (event.getParameter("query") ?? "").trim(); if (q) void this.find(q); }
	private async find(q: string) {
		this.begin();
		if (isNumber(q)) this.set("/number", q);
		let hits: Hit[] = [];
		if (!(await this.run(async () => { hits = (await request<{ value: Hit[] }>("GET", `${D}/callers?q=${encodeURIComponent(q)}`)).value; }))) return;
		// Eine Rufnummer, ein Kunde: ohne Rückfrage übernehmen
		const first = hits[0];
		if (first?.by === "phone" && hits.every((h) => h.partnerId === first.partnerId)) { await this.choose(first.partnerId, hits.find((h) => h.contact)?.contact ?? undefined); return; }
		this.patch(this.json("c"), { hits, searched: true, isNew: false });
		if (!hits.length && !isNumber(q)) { const parts = q.split(/\s+/); if (parts.length > 1) this.patch(this.json("c"), { customer: { ...this.call().customer, lastName: parts.pop()!, firstName: parts.join(" ") } }); }
	}
	onHit(event: { getSource(): Control }) { const hit = event.getSource().getBindingContext("c")!.getObject() as Hit; void this.choose(hit.partnerId, hit.contact ?? undefined); }
	private async choose(partnerId: string, contact?: Person) {
		await this.run(async () => {
			const ctx = await request<Context>("GET", `${D}/partners/${partnerId}`), c = this.call();
			const number = c.number || contact?.phone || contact?.mobile || ctx.partner.phone;
			this.patch(this.json("c"), {
				ctx, isNew: false, hits: [], searched: false, number, taskId: "", ciIds: [], contactId: contact?.id ?? "", name: contact?.name ?? c.name,
				contacts: [{ key: "", text: "–" }, ...ctx.contacts.map((k) => ({ key: k.id, text: [k.name, k.jobTitle].filter(Boolean).join(", ") })), ...(this.json("s").getProperty("/addsContact") ? [{ key: NEW, text: this.text("dsk.newContact") }] : [])],
				tasks: ctx.open.map((t) => ({ key: t.id, text: `${t.number} · ${t.title}` })), sites: [{ key: "", text: "–" }, ...ctx.sites.map((s) => ({ key: s.id, text: s.name }))]
			});
			this.contactChanged();
			this.lookSimilar();
		});
		if (this.byId("callTitle")?.getDomRef()) (this.byId("callTitle") as Control).focus();
	}
	onContact() { this.contactChanged(); }
	private contactChanged() {
		const c = this.call(), k = c.ctx?.contacts.find((x) => x.id === c.contactId);
		if (k) this.set("/name", k.name);
		this.set("/canSaveNumber", !!k && digits(c.number) !== digits(c.ctx!.partner.phone) && isNumber(c.number) && this.json("s").getProperty("/addsContact") === true && !(k.phone && k.mobile) && ![k.phone, k.mobile].some((n) => digits(n) === digits(c.number)));
		// Geräte der Person zuerst
		this.set("/devices", [...(c.ctx?.devices ?? [])].sort((a, b) => Number(b.contactId === c.contactId) - Number(a.contactId === c.contactId)).map((d) => ({ key: d.id, text: [d.name, d.number, d.serial].filter(Boolean).join(" · ") })));
	}
	onOtherCustomer() { this.patch(this.json("c"), { ctx: null, isNew: false, contactId: "", taskId: "", tasks: [], devices: [], ciIds: [], similar: NOTHING, action: this.call().action === "existing" ? "ticket" : this.call().action }); this.focusSearch(); }
	onNewCustomer() { this.begin(); this.patch(this.json("c"), { ctx: null, isNew: true, hits: [], searched: false, action: "ticket" }); }

	// ── Worum geht es ──
	onTemplate(event: { getSource(): Control }) {
		const t = event.getSource().getBindingContext("s")!.getObject() as Template;
		this.begin();
		if (this.call().templateId === t.ID) { this.patch(this.json("c"), { templateId: "", questions: [], suggestion: "" }); return; }
		this.patch(this.json("c"), {
			action: "ticket", templateId: t.ID, suggestion: t.Solution, questions: t.Questions.split("\n").map((x) => x.trim()).filter(Boolean).map((text) => ({ text, answer: "" })),
			ticket: { ...this.call().ticket, type: t.Type, title: t.Title, impact: String(t.Impact), urgency: String(t.Urgency), categoryId: t.CategoryID ?? "", queueId: t.QueueID ?? "" }
		});
		this.lookSimilar();
	}
	onTitle() { this.begin(); this.lookSimilar(); }
	private lookSimilar() {
		clearTimeout(this.similarTimer);
		this.similarTimer = setTimeout(async () => {
			const c = this.call(), title = c.ticket.title.trim();
			if (title.length < 4 || c.action !== "ticket") { this.set("/similar", NOTHING); return; }
			try {
				const found = await request<Call["similar"]>("GET", `${D}/similar?${new URLSearchParams({ title: title.slice(0, 200), ...(c.ctx ? { partnerId: c.ctx.partner.id } : {}), ...(c.ticket.categoryId ? { categoryId: c.ticket.categoryId } : {}) }).toString()}`);
				if (this.call().id === c.id && this.call().ticket.title.trim() === title) this.set("/similar", found);
			} catch (e) { this.showError(e); }
		}, 400);
	}
	/** Offenes Ticket aus der Kundenlage oder aus den Vorschlägen: Anruf dort festhalten */
	onUseTicket(event: { getSource(): Control }) {
		const t = event.getSource().getBindingContext("c")!.getObject() as Ref;
		this.begin();
		this.patch(this.json("c"), { action: "existing", taskId: t.id, resume: t.status === "waiting" });
	}
	onExisting() { const t = this.call().ctx?.open.find((x) => x.id === this.call().taskId); this.set("/resume", t?.status === "waiting"); }
	onKnownError(event: { getSource(): Control }) { const k = event.getSource().getBindingContext("c")!.getObject() as { workaround: string }; this.patch(this.json("c"), { solved: true, resolution: k.workaround }); }
	onSolved() { if (this.call().solved && !this.call().resolution) this.set("/resolution", this.call().suggestion); }
	onBack() { if (this.call().back && !this.call().followUp.subject) this.set("/followUp/subject", this.call().ticket.title); }

	// ── Abschluss ──
	async onSave() {
		if (this.json("s").getProperty("/tab") !== "call") return;
		(document.activeElement as HTMLElement | null)?.blur();
		this.begin();
		const c = this.call(), orNull = (v: string) => v || null, activity = c.activityId || (this.json("s").getProperty("/activities/0/key") as string | undefined), isTicket = c.action === "ticket", solved = c.solved && c.action !== "none";
		const answers = c.questions.filter((q) => q.answer.trim()).map((q) => `${q.text}\n${q.answer.trim()}`);
		const { kind, name, ...person } = c.customer;
		const body = {
			id: c.id, direction: c.direction, startedAt: new Date(c.started!).toISOString(), endedAt: new Date().toISOString(), callerNumber: c.number, note: c.note,
			callerName: c.isNew ? [person.firstName, person.lastName].filter(Boolean).join(" ") : c.contactId === NEW ? [c.contact.firstName, c.contact.lastName].filter(Boolean).join(" ") : c.name,
			...(c.ctx ? { partnerId: c.ctx.partner.id } : c.isNew ? { customer: { kind, ...(kind === "company" ? { name } : {}), ...person, phone: c.number } } : {}),
			...(c.ctx && c.contactId === NEW ? { contact: c.contact } : c.ctx && c.contactId ? { contactId: c.contactId, ...(c.canSaveNumber && c.saveNumber ? { saveNumber: true } : {}) } : {}),
			...(isTicket ? { ticket: {
				type: c.ticket.type, title: c.ticket.title, description: [...answers, c.note.trim()].filter(Boolean).join("\n\n"), impact: Number(c.ticket.impact), urgency: Number(c.ticket.urgency),
				categoryId: orNull(c.ticket.categoryId), queueId: orNull(c.ticket.queueId), siteId: orNull(c.ticket.siteId), templateId: orNull(c.templateId), assigneeId: c.mine ? this.session().id : null, ciIds: c.ciIds
			} } : c.action === "existing" ? { taskId: c.taskId, resume: c.resume } : {}),
			...(solved ? { resolution: c.resolution } : {}), ...(c.back ? { followUp: { subject: c.followUp.subject, dueAt: toInstant(c.followUp.dueAt), assigneeId: null } } : {}),
			...(c.closing ? { closeFollowUpId: c.closing.id } : {}), ...(c.time && c.action !== "none" && activity ? { time: { activityTypeId: activity } } : {})
		};
		if (isTicket && !c.ctx && !c.isNew) { MessageBox.information(this.text("dsk.needCustomer")); return; }
		if (isTicket && !c.ticket.title.trim()) { MessageBox.information(this.text("dsk.needTitle")); return; }
		if (c.action === "existing" && !c.taskId) { MessageBox.information(this.text("dsk.needTicket")); return; }
		if (solved && !c.resolution.trim()) { MessageBox.information(this.text("dsk.needResolution")); return; }
		let result: { outcome: string; taskId: string | null; taskNumber: string | null } | undefined;
		// Dieselbe Kennung bis zum Erfolg: ein zweiter Klick nach einem Abbruch legt nichts doppelt an
		if (!(await this.run(async () => { result = await request("POST", `${D}/calls`, body); }, this.byId("callForm") as unknown as Dialog))) return;
		const done = { text: this.text(`dsk.done.${result!.outcome}`, [result!.taskNumber ?? ""]), taskId: result!.taskId };
		this.reset();
		this.json("s").setProperty("/done", done);
		MessageToast.show(done.text);
		await this.refresh();
		this.focusSearch();
	}
	onCloseDone() { this.json("s").setProperty("/done", null); }
	onOpenDone() { this.router().navTo("ticket", { id: this.json("s").getProperty("/done/taskId") as string }); }

	// ── Rückrufe ──
	private row<T>(event: { getSource(): Control }, model: string) { return event.getSource().getBindingContext(model)!.getObject() as T; }
	private async after(done: Promise<boolean>) { if (await done) await this.refresh(); }
	onAddFollowUp() { void this.after(this.followUps.edit(undefined, { kind: "callback" })); }
	onEditFollowUp(event: { getSource(): Control }) { void this.after(this.followUps.edit(this.row(event, "s"))); }
	onMissed(event: { getSource(): Control }) { void this.after(this.followUps.missed(this.row(event, "s"))); }
	onFinish(event: { getSource(): Control }) { void this.after(this.followUps.close(this.row(event, "s"), "done")); }
	onCancelFollowUp(event: { getSource(): Control }) { void this.after(this.followUps.close(this.row(event, "s"), "cancelled")); }
	/** Rückruf führen: Gespräch beginnt mit allem, was schon bekannt ist */
	onCallBack(event: { getSource(): Control }) { void this.callBack(this.row<FollowUp>(event, event.getSource().getBindingContext("s") ? "s" : "c")); }
	private async callBack(f: FollowUp) {
		if (!(await this.discard())) return;
		this.router().navTo("desk", {}, true);
		this.begin();
		this.patch(this.json("c"), { direction: "out", number: f.phone, name: f.person, closing: f });
		if (f.partnerId) {
			await this.choose(f.partnerId);
			if (f.contactId) { this.set("/contactId", f.contactId); this.contactChanged(); }
		}
		const known = f.taskId && this.call().ctx?.open.some((t) => t.id === f.taskId);
		this.patch(this.json("c"), known ? { action: "existing", taskId: f.taskId } : { action: "none" });
	}

	// ── Anzeige ──
	onOpenTask(event: { getSource(): Control }) { this.router().navTo("ticket", { id: event.getSource().data("id") as string }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.call().ctx!.partner.id }); }
	onOpenRepair(event: { getSource(): Control }) { this.router().navTo("repair", { id: this.row<{ id: string }>(event, "c").id }); }
	onOpenDevice(event: { getSource(): Control }) { this.router().navTo("asset", { id: this.row<{ id: string }>(event, "c").id }); }
	onOpenCall(event: { getSource(): Control }) {
		const x = this.row<{ taskId: string | null; partnerId: string | null }>(event, "s");
		if (x.taskId) this.router().navTo("ticket", { id: x.taskId }); else if (x.partnerId) this.router().navTo("partner", { id: x.partnerId });
	}
	tel(phone: string | null) { return phone ? `tel:${phone.replace(/[^\d+]/g, "")}` : ""; }
	duration(seconds: number | null) { const s = seconds ?? 0; return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} min`; }
	outcome(key: string | null) { return key ? this.text(`dsk.outcome.${key}`) : ""; }
	slaText(sla: Context["sla"]) { return sla ? this.text("dsk.slaText", [sla.name, this.hours(sla.response[1]), this.hours(sla.resolution[1])]) : ""; }
	private hours(minutes: number) { return minutes < 120 ? `${minutes} min` : `${new Intl.NumberFormat(document.documentElement.lang || "de", { maximumFractionDigits: 1 }).format(minutes / 60)} h`; }
	hitText(this: Desk, number: string, contact: Person | null, by: string, walkIn: boolean) { return [contact?.name, number, walkIn ? this.text("fd.walkIn") : "", by === "phone" ? this.text("dsk.byPhone") : ""].filter(Boolean).join(" · "); }
	callText(this: Desk, direction: string, startedAt: string, outcome: string) { return [this.text(`dsk.direction.${direction}`), this.formatter.dateTime(startedAt), this.outcome(outcome)].join(" · "); }
}
