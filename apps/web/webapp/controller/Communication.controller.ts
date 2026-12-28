import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { IconTabBar$SelectEvent } from "sap/m/IconTabBar";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type TextArea from "sap/m/TextArea";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import HashChanger from "sap/ui/core/routing/HashChanger";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type ListBinding from "sap/ui/model/ListBinding";
import comm from "../model/communicationFormatter";
import { ApiError, request } from "../service/Api";
import { checkMailbox, setupMailbox } from "../service/MailboxSetup";
import BaseController from "./BaseController";

const API = "/api/v1/communication";
const TABS = ["outgoing", "incoming", "account", "review", "notices", "templates", "escalation", "jobs"];
/** Tabelle je Reiter und die Spalten, in denen die Suche sucht */
const TABLES: Record<string, [table: string, fields: string[]]> = {
	outgoing: ["outbound", ["recipient", "subject", "ticketNumber"]], incoming: ["inbound", ["subject", "from", "fromName", "partnerName", "ticketNumber"]],
	review: ["review", ["subject", "from", "fromName", "partnerName"]], jobs: ["jobs", ["label", "ticketNumber", "lastError"]]
};
const PORTS: Record<string, Record<string, number>> = { smtp: { tls: 465, starttls: 587, none: 25 }, imap: { tls: 993, starttls: 143, none: 143 } };
const READ_ONLY = ["version", "smtpPasswordSet", "imapPasswordSet", "suspended", "fetch", "domains", "smtpClear", "imapClear", "allowedDomains", "smtpPassword", "imapPassword"];

interface Settings { [key: string]: unknown; version: number; allowedDomains: string[]; domains: string; smtpPassword: string; imapPassword: string; smtpClear: boolean; imapClear: boolean }
interface Account { provider: string; directory: string; clientId: string; clientSecret: string; account: string; version: number; redirectUri: string; status: string; dirty?: boolean }
/** Rückmeldungen nach der Rückkehr vom Mailanbieter; alles andere in der Adresse wird übergangen */
const RETURNED = ["ok", "expired", "denied", "secret", "refused", "unreachable", "scope", "offline"];
interface Inbound { id: string; version: number; status: string; ticketId: string | null; einvoiceId: string | null; partnerId: string | null; suggestedTicketId: string | null; suggestedPartnerId: string | null; documentKind: string | null; documentId: string | null }
interface Template { key: string; language: string; subject: string; body: string; version: number; custom: boolean; placeholders: string[] }
interface Step { id?: string; version?: number; target: string; offsetMinutes: number; recipients: string[]; active: boolean }
interface Notices { version: number; events: { key: string; active: boolean }[]; settleMinutes: number; reminderHours: number; replaceDays: number; leaseDays: number; warrantyDays: number }
interface Job { id: string; kind: string; status: string; runAt: string; finishedAt: string | null }
type List<T> = { value: T[]; counts?: Record<string, number> };
const etag = (o: { version?: number }) => ({ "If-Match": `W/"${o.version}"` });

/**
 * @namespace nexora.web.controller
 */
export default class Communication extends BaseController {
	comm = comm;
	private saved = "";
	private savedNotices = "";
	private savedAccount = "";
	private templates: Template[] = [];
	private previewTimer: ReturnType<typeof setTimeout>;

	onInit() {
		const admin = this.may("tenant.write");
		this.setJson("c", { tab: "", admin, status: "", q: "", outbound: [], inbound: [], review: [], steps: [], jobs: [], jobCounts: {}, jobFilter: [], reviewCount: 0, dirty: false, noticesDirty: false });
		this.setJson("s", {}).attachPropertyChange(() => { this.json("c").setProperty("/dirty", JSON.stringify(this.json("s").getData()) !== this.saved); });
		this.setJson("ntf", {}).attachPropertyChange(() => { this.set("noticesDirty", JSON.stringify(this.json("ntf").getData()) !== this.savedNotices); });
		this.setJson("oa", {}).attachPropertyChange(() => { this.json("oa").setProperty("/dirty", this.accountFields() !== this.savedAccount); });
		this.setJson("tpl", { language: this.session().language, key: "customer_created", keys: [], placeholders: [], preview: {} });
		for (const name of ["mail", "in", "step"]) this.setJson(name, {});
		this.router().getRoute("communication")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { tab, "?query": query } = event.getParameter("arguments") as { tab?: string; "?query"?: Record<string, string> };
			const allowed = admin ? TABS : ["review"];
			if (!tab || !allowed.includes(tab)) { this.router().navTo("communication", { tab: allowed[0] }, true); return; }
			if (query?.oauth) { this.router().navTo("communication", { tab }, true); this.returned(query.oauth); return; }
			this.json("c").setData({ tab, status: query?.status ?? "", q: query?.q ?? "" }, true);
			void this.load();
		});
	}
	private may(permission: string) { return this.session().permissions.includes(permission); }
	private tab() { return this.json("c").getProperty("/tab") as string; }
	private set(path: string, value: unknown) { this.json("c").setProperty(`/${path}`, value); }

	/** Lädt nur, solange nichts Ungesichertes dasteht; auch eine Eingabe, die während des Ladens begann, bleibt stehen. */
	private async fresh<T>(model: string, dirty: string, path: string, show: (data: T) => void) {
		const touched = () => !!this.json(model).getProperty(dirty);
		if (touched()) return;
		const data = await request<T>("GET", `${API}/${path}`);
		if (!touched()) show(data);
	}
	private async load() {
		const tab = this.tab();
		const status = this.json("c").getProperty("/status") as string;
		const query = status ? `?status=${encodeURIComponent(status)}` : "";
		try {
			if (tab === "outgoing" || tab === "incoming") {
				// Nicht gesicherte Eingaben überstehen Aktualisieren und den Wechsel zwischen den beiden Reitern
				await this.fresh<Settings>("c", "/dirty", "settings", (s) => this.show(s));
				const list = await request<List<Inbound>>("GET", `${API}/${tab === "outgoing" ? "outbound" : "inbound"}${query}`);
				this.set(tab === "outgoing" ? "outbound" : "inbound", list.value);
				if (list.counts) this.set("reviewCount", list.counts.review ?? 0);
			} else if (tab === "account") {
				await this.fresh<Account>("oa", "/dirty", "oauth", (a) => this.showAccount(a));
			} else if (tab === "review") {
				const list = await request<List<Inbound>>("GET", `${API}/inbound?status=review`);
				this.set("review", list.value);
				this.set("reviewCount", list.counts?.review ?? 0);
			} else if (tab === "notices") {
				await this.fresh<Notices>("c", "/noticesDirty", "notices", (n) => this.showNotices(n));
			} else if (tab === "templates") {
				if (!this.templates.length || !this.json("tpl").getProperty("/dirty")) await this.loadTemplates();
			} else if (tab === "escalation") this.set("steps", (await request<List<Step>>("GET", `${API}/escalations`)).value);
			else {
				const list = await request<List<Job>>("GET", `/api/v1/jobs${query}`);
				this.set("jobs", list.value.map((j) => ({ ...j, label: comm.jobKind.call(this, j.kind), shownAt: j.finishedAt ?? j.runAt })));
				this.set("jobCounts", list.counts);
				this.set("jobFilter", [{ key: "", text: this.text("comm.allStatus") }, ...["queued", "running", "done", "failed", "discarded"].map((key) => ({ key, text: `${this.text(`comm.jobStatus.${key}`)} (${list.counts?.[key] ?? 0})` }))]);
			}
			this.search();
		} catch (e) { this.showError(e); }
	}
	onTab(event: IconTabBar$SelectEvent) { this.router().navTo("communication", { tab: event.getParameter("key") }); }
	onRefresh() { void this.load(); }

	// ── Suche und Filter stehen in der Adresse ──
	private navigate() {
		const { tab, status, q } = this.json("c").getData() as Record<string, string>;
		this.router().navTo("communication", { tab, "?query": { ...(status ? { status } : {}), ...(q.trim() ? { q: q.trim() } : {}) } }, true);
	}
	onStatus() { this.navigate(); }
	onSearch() { this.navigate(); }
	private search() {
		const table = TABLES[this.tab()];
		if (!table) return;
		const q = (this.json("c").getProperty("/q") as string).trim();
		const filters = q ? [new Filter({ and: false, filters: table[1].map((path) => new Filter({ path, operator: FilterOperator.Contains, value1: q, caseSensitive: false })) })] : [];
		((this.byId(table[0]) as Table).getBinding("items") as ListBinding).filter(filters);
	}

	// ── Einstellungen ──
	modeHint(this: Communication, mode: string) { return mode ? this.text(`comm.modeHint.${mode}`) : ""; }
	private show(settings: Settings) {
		const data = { ...settings, domains: settings.allowedDomains.join(", "), smtpPassword: "", imapPassword: "", smtpClear: false, imapClear: false };
		this.json("s").setData(data);
		this.saved = JSON.stringify(data);
		this.set("dirty", false);
	}
	private suggestPort(kind: "smtp" | "imap") {
		const model = this.json("s");
		// Einen selbst gewählten Anschluss nicht überschreiben
		if (Object.values(PORTS[kind]).includes(Number(model.getProperty(`/${kind}Port`)))) model.setProperty(`/${kind}Port`, PORTS[kind][model.getProperty(`/${kind}Security`) as string]);
	}
	onSmtpSecurity() { this.suggestPort("smtp"); }
	onImapSecurity() { this.suggestPort("imap"); }
	async onSaveSettings() {
		const s = this.json("s").getData() as Settings;
		const password = (kind: "smtp" | "imap") => (s[`${kind}Clear`] ? { [`${kind}Password`]: "" } : s[`${kind}Password`] ? { [`${kind}Password`]: s[`${kind}Password`] } : {});
		const body = {
			...Object.fromEntries(Object.entries(s).filter(([k]) => !READ_ONLY.includes(k))), smtpPort: Number(s.smtpPort), imapPort: Number(s.imapPort),
			allowedDomains: s.domains.split(/[,;\s]+/).filter(Boolean), ...password("smtp"), ...password("imap")
		};
		const save = async () => {
			// Fehler im anderen Reiter wären hier unsichtbar; dann zeigt sie die Meldung
			const form = this.byId(this.tab() === "outgoing" ? "outgoingForm" : "incomingForm") as unknown as Dialog;
			if (!(await this.run(async () => { await request("PUT", `${API}/settings`, body, etag(s)); }, form))) return;
			this.set("dirty", false);
			MessageToast.show(this.text("saved"));
			await this.load();
		};
		const before = JSON.parse(this.saved) as Settings;
		if (s.mode !== "live" || before.mode === "live") { await save(); return; }
		const go = this.text("comm.goLive");
		MessageBox.warning(this.text("comm.goLiveConfirm"), { actions: [go, MessageBox.Action.CANCEL], emphasizedAction: go, onClose: (action: string | null) => { if (action === go) void save(); } });
	}
	async onSetupMailbox() {
		if (!(await setupMailbox(this))) return;
		await this.load();
		if (await checkMailbox(this)) await this.load();
	}
	async onCheckMailbox() { if (await checkMailbox(this)) await this.load(); }
	onRevert() { this.set("dirty", false); void this.load(); }
	private async test(url: string, body: object | undefined, success: string) {
		await this.run(async () => {
			const result = await request<{ ok: boolean; detail: string; messages?: number }>("POST", `${API}/${url}`, body);
			if (result.ok) MessageBox.success(this.text(success, [String(result.messages ?? 0)]));
			else MessageBox.error(this.text("comm.testFailed"), { details: result.detail });
		});
	}
	onTestSmtp() { void this.test("test-smtp", {}, "comm.testOk"); }
	onTestMail() {
		MessageBox.confirm(this.text("comm.testMailConfirm", [this.session().email]), { onClose: (a: string | null) => { if (a === (MessageBox.Action.OK as string)) void this.test("test-smtp", { send: true }, "comm.testMailOk"); } });
	}
	onTestImap() { void this.test("test-imap", undefined, "comm.testImapOk"); }

	// ── Anmeldung beim Mailanbieter (OAuth 2) ──
	private accountFields() {
		const { provider, directory, clientId, clientSecret, account } = this.json("oa").getData() as Account;
		return JSON.stringify([provider, provider === "google" ? "" : directory, clientId, clientSecret, account]);
	}
	private showAccount(account: Account) {
		this.json("oa").setData({ ...account, clientSecret: "", dirty: false });
		this.savedAccount = this.accountFields();
	}
	private returned(result: string) {
		if (!RETURNED.includes(result)) return;
		if (result === "ok") MessageBox.success(this.text("mbx.returned.ok"));
		else MessageBox.error(this.text(`mbx.returned.${result}`));
	}
	onOpenAccount() { this.router().navTo("communication", { tab: "account" }); }
	onUseAccount() { this.router().navTo("communication", { tab: "outgoing" }); }
	async onCopyRedirect() {
		try { await navigator.clipboard.writeText(this.json("oa").getProperty("/redirectUri") as string); MessageToast.show(this.text("copied")); } catch { MessageToast.show(this.text("mbx.copyFailed")); }
	}
	onRevertAccount() { this.json("oa").setProperty("/dirty", false); void this.load(); }
	onSaveAccount() {
		const { provider, directory, clientId, clientSecret, account, status, ...rest } = this.json("oa").getData() as Account;
		const before = JSON.parse(this.savedAccount) as string[];
		const moved = provider !== before[0] || (provider === "microsoft" && directory !== before[1]) || clientId !== before[2] || account !== before[4];
		const save = async () => {
			const body = { provider, directory: provider === "google" ? "" : directory, clientId, account, ...(clientSecret ? { clientSecret } : {}) };
			if (await this.run(async () => { this.showAccount(await request<Account>("PUT", `${API}/oauth`, body, etag(rest))); }, this.byId("accountForm") as unknown as Dialog)) MessageToast.show(this.text("saved"));
		};
		if (!moved || !["connected", "reauth"].includes(status)) { void save(); return; }
		MessageBox.warning(this.text("mbx.movedConfirm"), { actions: [MessageBox.Action.OK, MessageBox.Action.CANCEL], onClose: (a: string | null) => { if (a === (MessageBox.Action.OK as string)) void save(); } });
	}
	onConnectAccount() { void this.run(async () => { window.location.assign((await request<{ location: string }>("POST", `${API}/oauth/start`)).location); }); }
	onTestAccount() {
		void this.run(async () => {
			const result = await request<Record<"smtp" | "imap", { ok: boolean; detail: string }>>("POST", `${API}/oauth/test`);
			const failed = (["smtp", "imap"] as const).filter((k) => !result[k].ok);
			if (failed.length) MessageBox.error(this.text(failed.length === 2 ? "mbx.testFailed" : `mbx.testFailed.${failed[0]}`), { details: failed.map((k) => `${k.toUpperCase()}: ${result[k].detail}`).join("\n") });
			else MessageBox.success(this.text("mbx.testOk"));
			this.showAccount(await request<Account>("GET", `${API}/oauth`));
		});
	}
	onDisconnectAccount() {
		const go = this.text("mbx.disconnect"), provider = this.json("oa").getProperty("/provider") as string;
		MessageBox.warning(this.text(`mbx.disconnectConfirm.${provider}`), { actions: [go, MessageBox.Action.CANCEL], emphasizedAction: go, onClose: (a: string | null) => {
			if (a === go) void this.run(async () => {
				const { revoked, ...account } = await request<Account & { revoked: boolean | null }>("POST", `${API}/oauth/disconnect`);
				this.showAccount(account);
				if (revoked === false) MessageBox.information(this.text("mbx.notRevoked")); else MessageToast.show(this.text("mbx.disconnected"));
			});
		} });
	}

	onOpenMail(event: ListItemBase$PressEvent) {
		this.json("mail").setData({ ...(event.getSource().getBindingContext("c")!.getObject() as object) });
		void this.openDialog("CommMail");
	}
	onOpenMailTicket() {
		(this.byId("mailDialog") as Dialog).close();
		this.router().navTo("ticket", { id: this.json("mail").getProperty("/ticketId") as string });
	}

	// ── Prüfablage ──
	async onOpenInbound(event: ListItemBase$PressEvent) {
		const mail = event.getSource().getBindingContext("c")!.getObject() as Inbound;
		if (mail.status !== "review") {
			if (mail.ticketId) this.router().navTo("ticket", { id: mail.ticketId });
			else if (mail.documentId && this.may("purchase.read")) this.toDocument(mail);
			else if (mail.einvoiceId) this.router().navTo("finInbound", { "?query": { id: mail.einvoiceId } });
			return;
		}
		if (!(await this.run(async () => {
			const partners = await request<List<object>>("GET", "/odata/v4/BusinessPartners?$select=ID,Name&$filter=IsCustomer eq true and Status eq 'active'&$orderby=Name&$top=1000");
			this.json("in").setSizeLimit(1000);
			this.json("in").setData({ ...mail, partnerId: mail.partnerId ?? mail.suggestedPartnerId ?? "", target: "", tickets: [], partners: partners.value, createContact: false, mayContact: this.may("partner.write") });
			await this.loadTickets(mail.suggestedTicketId ?? "");
		}))) return;
		void this.openDialog("CommInbound");
	}
	private async loadTickets(selected = "") {
		const model = this.json("in");
		const partnerId = model.getProperty("/partnerId") as string;
		const tickets = partnerId
			? (await request<List<{ ID: string; Number: string; Title: string }>>("GET", `/odata/v4/Tickets?$select=ID,Number,Title&$filter=PartnerID eq ${partnerId} and Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected'&$orderby=UpdatedAt desc&$top=100`)).value : [];
		model.setProperty("/tickets", [{ key: "", text: this.text("comm.newTicket") }, ...tickets.map((t) => ({ key: t.ID, text: `${t.Number} · ${t.Title}` }))]);
		model.setProperty("/target", tickets.some((t) => t.ID === selected) ? selected : "");
	}
	/** Antworten von Lieferanten werden am Beleg entschieden, nicht als Ticket */
	private toDocument(mail: Inbound) { HashChanger.getInstance().setHash(`purchase/${mail.documentKind}/${mail.documentId}`); }
	onInboundDocument() { (this.byId("inboundDialog") as Dialog).close(); this.toDocument(this.json("in").getData() as Inbound); }
	onInboundPartner() { void this.run(() => this.loadTickets()); }
	private async decide(action: "accept" | "discard") {
		const mail = this.json("in").getData() as Inbound & { target: string; createContact: boolean };
		const dialog = this.byId("inboundDialog") as Dialog;
		let ticketId = "";
		const body = action === "accept" ? { partnerId: mail.partnerId!, ...(mail.target ? { ticketId: mail.target } : {}), createContact: mail.createContact } : undefined;
		if (!(await this.run(async () => { ticketId = (await request<{ ticketId: string } | undefined>("POST", `${API}/inbound/${mail.id}/${action}`, body, etag(mail)))?.ticketId ?? ""; }, dialog))) return;
		dialog.close();
		MessageToast.show(this.text(action === "accept" ? "comm.accepted" : "comm.discarded"));
		if (ticketId) this.router().navTo("ticket", { id: ticketId });
		else await this.load();
	}
	onAcceptInbound() { void this.decide("accept"); }
	onDiscardInbound() {
		const discard = this.text("comm.discard");
		MessageBox.confirm(this.text("comm.discardConfirm"), { actions: [discard, MessageBox.Action.CANCEL], emphasizedAction: discard, onClose: (a: string | null) => { if (a === discard) void this.decide("discard"); } });
	}

	// ── Vorlagen ──
	private async loadTemplates() {
		this.templates = (await request<List<Template>>("GET", `${API}/templates`)).value;
		this.json("tpl").setProperty("/keys", [...new Set(this.templates.map((t) => t.key))].map((key) => ({ key, text: this.text(`comm.template.${key}`) })));
		this.showTemplate();
	}
	private showTemplate() {
		const model = this.json("tpl");
		const t = this.templates.find((x) => x.key === model.getProperty("/key") && x.language === model.getProperty("/language"))!;
		for (const key of ["subject", "body", "version", "custom"] as const) model.setProperty(`/${key}`, t[key]);
		model.setProperty("/placeholders", t.placeholders.map((name) => ({ text: `{{${name}}}`, hint: this.text(`comm.placeholder.${name}`) })));
		model.setProperty("/dirty", false);
		void this.preview();
	}
	onTemplate() { this.showTemplate(); }
	onTemplateChange() {
		this.json("tpl").setProperty("/dirty", true);
		clearTimeout(this.previewTimer);
		this.previewTimer = setTimeout(() => void this.preview(), 400);
	}
	private template() {
		const { key, language, subject, body, version } = this.json("tpl").getData() as Template;
		return { url: `${API}/templates/${key}/${language}`, text: { subject, body }, version };
	}
	private async preview() {
		const { url, text } = this.template();
		const model = this.json("tpl");
		try {
			model.setProperty("/preview", await request("POST", `${url}/preview`, text));
			model.setProperty("/problem", "");
		} catch (e) {
			if (e instanceof ApiError && e.details.length) model.setProperty("/problem", [...new Set(e.details.map((d) => d.message))].join(" "));
			else this.showError(e);
		}
	}
	/** Setzt den Platzhalter an der Schreibmarke ein. */
	onPlaceholder(event: Button$PressEvent) {
		const area = this.byId("templateBody") as TextArea;
		const input = area.getFocusDomRef() as HTMLTextAreaElement;
		const value = area.getValue();
		const [from, to] = [input.selectionStart ?? value.length, input.selectionEnd ?? value.length];
		const name = event.getSource().getText();
		this.json("tpl").setProperty("/body", value.slice(0, from) + name + value.slice(to));
		area.focus();
		input.setSelectionRange(from + name.length, from + name.length);
		this.onTemplateChange();
	}
	async onSaveTemplate() {
		const { url, text, version } = this.template();
		if (!(await this.run(() => request("PUT", url, text, etag({ version })), this.byId("templateForm") as unknown as Dialog))) return;
		MessageToast.show(this.text("saved"));
		await this.run(() => this.loadTemplates());
	}
	onResetTemplate() {
		MessageBox.confirm(this.text("comm.resetTemplateConfirm"), {
			onClose: async (action: string | null) => {
				const { url, version } = this.template();
				if (action === (MessageBox.Action.OK as string)) await this.run(async () => { await request("DELETE", url, undefined, etag({ version })); await this.loadTemplates(); });
			}
		});
	}

	// ── Ereignisse ──
	private showNotices(notices: Notices) {
		this.savedNotices = JSON.stringify(notices);
		this.json("ntf").setData(notices);
		this.set("noticesDirty", false);
	}
	async onSaveNotices() {
		const { version, events, ...numbers } = this.json("ntf").getData() as Notices;
		const body = { ...numbers, disabledEvents: events.filter((e) => !e.active).map((e) => e.key) };
		if (await this.run(async () => this.showNotices(await request<Notices>("PUT", `${API}/notices`, body, etag({ version }))), this.byId("noticesForm") as unknown as Dialog)) MessageToast.show(this.text("saved"));
	}
	onRevertNotices() { this.set("noticesDirty", false); void this.load(); }

	// ── Eskalation ──
	private editStep(step: Step) {
		this.json("step").setData({ ...step, recipients: [...step.recipients], when: step.offsetMinutes < 0 ? "before" : step.offsetMinutes ? "after" : "at", minutes: Math.abs(step.offsetMinutes) || 60 });
		void this.openDialog("CommStep");
	}
	onAddStep() { this.editStep({ target: "response", offsetMinutes: -60, recipients: ["assignee"], active: true }); }
	onOpenStep(event: ListItemBase$PressEvent) { this.editStep(event.getSource().getBindingContext("c")!.getObject() as Step); }
	private async changeStep(action: (step: Step & { when: string; minutes: number }) => Promise<unknown>) {
		const dialog = this.byId("stepDialog") as Dialog;
		if (!(await this.run(() => action(this.json("step").getData() as Step & { when: string; minutes: number }), dialog))) return;
		dialog.close();
		MessageToast.show(this.text("saved"));
		await this.load();
	}
	onSaveStep() {
		if (!(this.json("step").getProperty("/recipients") as string[]).length) { MessageBox.error(this.text("comm.recipientRequired")); return; }
		void this.changeStep((s) => {
			const body = { target: s.target, offsetMinutes: s.when === "at" ? 0 : s.when === "before" ? -s.minutes : s.minutes, recipients: s.recipients, active: s.active };
			return s.id ? request("PUT", `${API}/escalations/${s.id}`, body, etag(s)) : request("POST", `${API}/escalations`, body);
		});
	}
	onDeleteStep() {
		MessageBox.confirm(this.text("comm.deleteStepConfirm"), {
			onClose: (a: string | null) => { if (a === (MessageBox.Action.OK as string)) void this.changeStep((s) => request("DELETE", `${API}/escalations/${s.id}`, undefined, etag(s))); }
		});
	}

	// ── Aufgaben ──
	private async job(event: Button$PressEvent, action: string) {
		const { id } = event.getSource().getBindingContext("c")!.getObject() as Job;
		if (await this.run(() => request("POST", `/api/v1/jobs/${id}/${action}`))) { MessageToast.show(this.text(action === "retry" ? "comm.retried" : "comm.discarded")); await this.load(); }
	}
	onRetryJob(event: Button$PressEvent) { void this.job(event, "retry"); }
	onDiscardJob(event: Button$PressEvent) { void this.job(event, "discard"); }
}
