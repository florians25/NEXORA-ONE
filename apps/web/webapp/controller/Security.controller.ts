import type { Button$PressEvent } from "sap/m/Button";
import type { DateRangeSelection$ChangeEvent } from "sap/m/DateRangeSelection";
import type { IconTabBar$SelectEvent } from "sap/m/IconTabBar";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { Switch$ChangeEvent } from "sap/m/Switch";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import securityFormatter from "../model/securityFormatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";
import SecuritySso from "./SecuritySso";

export const S = "/api/v1/security";
export const match = (row: { version: number }) => ({ "If-Match": `W/"${row.version}"` });
type Query = Record<string, string | undefined>;
interface Policy { mfaScope: string; mfaGraceDays: number; mfaRoles: string[]; version: number }
interface Person { displayName: string; email: string; partnerName: string | null; factor: boolean; deadline: string | null; external: boolean }
interface Role { id: string; key: string; name: string; external: boolean; system: boolean }
interface Session { id: string; memberId: string; kind: "browser" | "app"; displayName: string; email: string; device: string; current: boolean }
interface Overview { policy: Policy; people: Person[]; roles: Role[]; failures: number; confirmation: { minutes: number; routes: { reason: string }[] } }

/**
 * Anmelderegeln, Rollen, Sitzungen, Firmenanmeldung, Protokoll und Funktionsschalter. Filter stehen in der Adresse.
 * @namespace nexora.web.controller
 */
export default class Security extends BaseController {
	sf = securityFormatter;
	sso = new SecuritySso(this);
	private tab = "";
	private query: Query = {};
	private people: Person[] = [];
	private roles: Role[] = [];
	private sessions: Session[] = [];

	onInit() {
		const can = (key: string) => this.session().permissions.includes(key);
		this.setJson("s", { tab: "", loading: false, manage: can("security.manage"), audit: can("audit.read"), owner: this.session().roles.includes("owner"), q: "", show: "all", group: "", from: "", to: "", policy: {}, people: [], kpis: [], reasons: [], roles: [], sessions: [], features: [], events: [], providers: [] });
		this.router().getRoute("security")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const args = event.getParameter("arguments") as { tab?: string; "?query"?: Query };
			const tab = args.tab ?? (can("security.manage") ? "overview" : "events"), same = tab === this.tab;
			this.tab = tab;
			this.query = args["?query"] ?? {};
			this.patch(this.json("s"), { tab, q: this.query.q ?? "", show: this.query.show ?? "all", group: this.query.group ?? "", from: this.query.from ?? "", to: this.query.to ?? "" });
			// Listen im Speicher filtert die Seite selbst; das Protokoll sucht auf dem Server
			if (same && this.filtering && tab !== "events") this.filter(); else void this.load();
			this.filtering = false;
		});
	}
	private filtering = false;

	// ── Zustand in der Adresse ──
	onTab(event: IconTabBar$SelectEvent) { this.router().navTo("security", { tab: event.getParameter("key") }, true); }
	private narrow(change: Query) {
		this.filtering = true;
		const query = Object.fromEntries(Object.entries({ ...this.query, ...change }).filter(([, v]) => v && v !== "all")) as Record<string, string>;
		this.router().navTo("security", { tab: this.tab, "?query": query }, true);
	}
	onSearch() { this.narrow({ q: (this.json("s").getProperty("/q") as string).trim() }); }
	onShow() { this.narrow({ show: this.json("s").getProperty("/show") as string }); }
	onGroup() { this.narrow({ group: this.json("s").getProperty("/group") as string }); }
	onPeriod(event: DateRangeSelection$ChangeEvent) {
		const iso = (d?: Date) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "");
		this.narrow({ from: iso(event.getParameter("from") as Date | undefined), to: iso(event.getParameter("to") as Date | undefined) });
	}
	period = (from: string, to: string) => (from && to ? `${from} - ${to}` : "");
	onResetFilter() { this.query = {}; this.narrow({}); }
	/** Kennzahl führt zur passenden Liste */
	onKpi(event: Event<object, Control>) {
		const target = event.getSource().getBindingContext("s")!.getProperty("target") as { tab: string; query: Record<string, string> };
		this.router().navTo("security", { tab: target.tab, "?query": target.query }, true);
	}

	async load() {
		const model = this.json("s"), loaders: Record<string, () => Promise<void>> = {
			overview: () => this.loadOverview(), roles: () => this.loadRoles(), sessions: () => this.loadSessions(), sso: () => this.sso.load(), events: () => this.loadEvents(), features: () => this.loadFeatures()
		};
		model.setProperty("/loading", true);
		try { await loaders[this.tab]?.(); } catch (e) { this.showError(e); }
		model.setProperty("/loading", false);
	}
	private filter() {
		const { q, show } = this.json("s").getData() as { q: string; show: string }, term = q.toLowerCase();
		const hit = (...values: (string | null)[]) => values.some((v) => v?.toLowerCase().includes(term));
		if (this.tab === "overview") this.json("s").setProperty("/people", this.people.filter((p) => hit(p.displayName, p.email, p.partnerName) && (show === "all" || (show === "missing" ? !p.factor : !p.factor && !!p.deadline))));
		if (this.tab === "roles") this.json("s").setProperty("/roles", this.roles.filter((r) => hit(this.roleText(r)) && (show === "all" || (show === "own" ? !r.system : show === "external" ? r.external : !r.external))));
		if (this.tab === "sessions") this.json("s").setProperty("/sessions", this.sessions.filter((x) => hit(x.displayName, x.email, x.device) && (show === "all" || x.kind === show)));
	}
	roleText(role: Role) { return role.name || this.sf.roleName.call(this, role.key, role.name); }

	// ── Übersicht und Pflicht zum zweiten Faktor ──
	private async loadOverview() {
		const data = await request<Overview>("GET", `${S}/overview`), covered = data.people.filter((p) => p.factor).length, due = data.people.filter((p) => !p.factor && p.deadline).length;
		this.people = data.people;
		this.patch(this.json("s"), {
			policy: data.policy, roleOptions: data.roles.map((r) => ({ ...r, text: this.roleText(r) })), minutes: data.confirmation.minutes, reasons: [...new Set(data.confirmation.routes.map((r) => r.reason))].map((reason) => ({ reason })),
			kpis: [
				{ label: this.text("sec.kpi.covered"), value: `${covered} / ${data.people.length}`, hint: this.text("sec.kpi.coveredHint"), state: covered === data.people.length ? "Success" : "None", target: { tab: "overview", query: { show: "missing" } } },
				{ label: this.text("sec.kpi.due"), value: String(due), hint: this.text("sec.kpi.dueHint"), state: due ? "Warning" : "None", target: { tab: "overview", query: { show: "due" } } },
				...(this.json("s").getProperty("/audit") ? [{ label: this.text("sec.kpi.failures"), value: String(data.failures), hint: this.text("sec.kpi.failuresHint"), state: data.failures > 20 ? "Warning" : "None", target: { tab: "events", query: { group: "login" } } }] : [])
			]
		});
		this.filter();
	}
	async onSavePolicy() {
		const { mfaScope, mfaGraceDays, mfaRoles, version } = this.json("s").getProperty("/policy") as Policy;
		if (mfaScope === "roles" && !mfaRoles.length) { MessageBox.error(this.text("sec.rolesNeeded")); return; }
		if (mfaScope !== "off" && !(await this.ask(this.text("sec.policyConfirm", [String(mfaGraceDays)]), this.text("save")))) return;
		if (await this.run(() => request("PUT", `${S}/policy`, { mfaScope, mfaGraceDays, mfaRoles: mfaScope === "roles" ? mfaRoles : [] }, match({ version })))) { MessageToast.show(this.text("saved")); await this.load(); }
	}

	// ── Rollen ──
	private async loadRoles() { this.roles = (await request<{ value: Role[] }>("GET", "/api/v1/roles")).value; this.filter(); }
	onOpenRole(event: ListItemBase$PressEvent) { this.router().navTo("securityRole", { id: event.getSource().getBindingContext("s")!.getProperty("id") as string }); }
	onAddRole() { this.router().navTo("securityRole", { id: "new" }); }
	onCopyRole(event: Button$PressEvent) { this.router().navTo("securityRole", { id: "new", "?query": { from: event.getSource().getBindingContext("s")!.getProperty("id") as string } }); }

	// ── Sitzungen ──
	private async loadSessions() { this.sessions = (await request<{ value: Session[] }>("GET", `${S}/sessions`)).value; this.filter(); }
	onEndSession(event: Button$PressEvent) {
		const s = event.getSource().getBindingContext("s")!.getObject() as Session;
		void this.after(this.text("sec.endConfirm", [s.device, s.displayName]), this.text("endSession"), () => request("DELETE", `${S}/${s.kind === "app" ? "devices" : "sessions"}/${s.id}`));
	}
	onEndAll(event: Button$PressEvent) {
		const s = event.getSource().getBindingContext("s")!.getObject() as Session;
		void this.after(this.text("sec.endAllConfirm", [s.displayName]), this.text("sec.endAll"), () => request("POST", `${S}/members/${s.memberId}/sessions/end`));
	}
	/** Nachfrage, Aktion, neu laden */
	async after(question: string, action: string, work: () => Promise<unknown>) { if (await this.ask(question, action) && await this.run(work)) await this.load(); }
	ask(question: string, action: string): Promise<boolean> {
		return new Promise((resolve) => MessageBox.confirm(question, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen: string | null) => resolve(chosen === action) }));
	}

	// ── Protokoll ──
	private eventsRun = 0;
	private async loadEvents(before?: string) {
		const run = ++this.eventsRun;
		const { q, group, from, to } = this.json("s").getData() as Record<string, string>;
		const query = new URLSearchParams(Object.entries({ q, group, from, to, before: before ?? "" }).filter(([, v]) => v)).toString();
		const page = await request<{ value: object[]; next: string | null }>("GET", `${S}/events?${query}`);
		// Nach einem schnellen Filterwechsel darf die ältere Antwort die neue nicht überschreiben
		if (run !== this.eventsRun) return;
		this.patch(this.json("s"), { events: before ? [...(this.json("s").getProperty("/events") as object[]), ...page.value] : page.value, next: page.next });
	}
	onMore() { void this.run(() => this.loadEvents(this.json("s").getProperty("/next") as string)); }

	// ── Funktionsschalter ──
	private async loadFeatures() { this.json("s").setProperty("/features", (await request<{ value: object[] }>("GET", `${S}/features`)).value); }
	async onFeature(event: Switch$ChangeEvent) {
		const f = event.getSource().getBindingContext("s")!.getObject() as { key: string; enabled: boolean; version: number };
		if ((f.enabled || await this.ask(this.text("sec.featureOffConfirm", [this.sf.feature.call(this, f.key)]), this.text("mfaDisable"))) && await this.run(() => request("PUT", `${S}/features/${f.key}`, { enabled: f.enabled }, match(f)))) MessageToast.show(this.text("saved"));
		await this.load();
	}
}
