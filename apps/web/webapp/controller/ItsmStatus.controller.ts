import { uptimePercent } from "nexora/ui/model/uptime";
import type DynamicPage from "sap/f/DynamicPage";
import type CheckBox from "sap/m/CheckBox";
import IconTabBar from "sap/m/IconTabBar";
import IconTabFilter from "sap/m/IconTabFilter";
import { URLHelper } from "sap/m/library";
import MessageBox from "sap/m/MessageBox";
import type Table from "sap/m/Table";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { UptimeDay } from "../control/UptimeBar";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { choices, enumOptions, etag, orNull, pick } from "../service/itsmTools";
import { editMonitor, milliseconds, MONITORS, reason, showAddress, type MonitorRow } from "../service/monitorTools";
import { SetupTable } from "../service/setupTable";
import { centerView, type Center } from "../service/statusCenter";
import ItsmBase from "./ItsmBase";
import { openRecord, toInstant, toLocal, type Option, type Values } from "./RecordDialog";

interface StatusEvent { id: string; version: number; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; published: boolean; general: boolean; public?: boolean; cause?: string; measures?: string; reviewPublished?: boolean; review?: { cause: string; measures: string } | null; components: { id: string; name: string }[]; partners: { id: string; name: string }[] }
interface PublicPage { version: number; enabled: boolean; url: string | null; main: boolean; taken: boolean; address: string | null }
interface Portal { byMail: boolean; overall: string; subscribedAll: boolean; components: { id: string; name: string; subscribed: boolean; group: string | null; uptime: { percent: number | null; percentDay: number | null; percentWeek: number | null; percentMonth: number | null; days: UptimeDay[] } | null }[]; events: StatusEvent[] }
interface Suggested { kind: string; name: string; target: string; ok: boolean; responseMs: number | null; failure: string; detail: string; certExpiresAt: string | null }
interface Template { ID: string; Name: string; Kind: string; Title: string; Severity: string; Body: string }
const P = "/api/v1/itsm/status-page", SUB = "/api/v1/itsm/status-subscribers", TABS = ["overview", "monitors", "setup"], FINAL = ["resolved", "completed", "cancelled"];
const STATES = { incident: ["investigating", "identified", "monitoring", "resolved"], maintenance: ["scheduled", "in_progress", "completed", "cancelled"] };

/**
 * Statusseite: für Kunden die eigene Sicht samt Abonnement, für das Team zusätzlich die Pflege.
 * @namespace nexora.web.controller
 */
export default class ItsmStatus extends ItsmBase {
	/** Dienste, Gruppen und Vorlagen; nur für das Team */
	private setup: SetupTable[] = [];
	private tabs: IconTabBar | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;

	onInit() {
		this.setJson("s", { state: "loading", groups: [], team: [] });
		const team = this.may("ticket.internal") ? this.addTeam() : Promise.resolve();
		this.router().getRoute("status")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { tab } = (event.getParameter("arguments") as { "?query"?: { tab?: string } })["?query"] ?? {};
			void team.then(() => { this.tabs?.setSelectedKey(TABS.includes(tab ?? "") ? tab! : "center"); return this.show(); });
		});
		this.timer = this.everyMinute(() => (this.onMonitors() ? this.loadMonitors(true) : this.onCenter() ? this.loadCenter(true) : Promise.resolve()));
	}
	onExit() { clearInterval(this.timer); }
	private onMonitors() { return this.tabs?.getSelectedKey() === "monitors"; }
	private onCenter() { return this.tabs?.getSelectedKey() === "center"; }
	private show() { return this.onMonitors() ? this.loadMonitors() : this.onCenter() ? Promise.all([this.loadCenter(), this.loadPage()]).then(() => undefined) : Promise.all([this.load(), this.tabs?.getSelectedKey() === "setup" ? this.loadSetup() : null]).then(() => undefined); }
	private async addTeam() {
		const body = this.byId("body") as VBox;
		body.addItem(await this.loadFragment({ name: "nexora.web.fragment.ItsmStatusTeam", addToDependents: false }) as VBox);
		const setup = await this.loadFragment({ name: "nexora.web.fragment.ItsmStatusSetup", addToDependents: false }) as VBox, write = this.may("tenant.write"), saved = () => void this.show();
		const severities = enumOptions(this, "itm.sev.", ["degraded", "partial", "major"]);
		this.setup = [
			new SetupTable(this, {
				id: "services", set: "StatusComponents", query: "$expand=Partner($select=Name),Group($select=Name)&$orderby=Position,Name", title: "itm.sp.services", add: "itm.sp.addService", write, saved,
				columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Description as string }, { label: "itm.sg.group", text: (r) => (r.Group as { Name: string } | null)?.Name ?? "" }, { label: "itm.sp.visibility", text: (r) => (r.Partner as { Name: string } | null)?.Name ?? this.text(r.Public ? "itm.pub.everyone" : "itm.allCustomers") }, { label: "itm.position", width: "7rem", low: true, text: (r) => String(r.Position) }],
				empty: { Name: "", Description: "", Position: "10", GroupID: "", PartnerID: "", Public: false, Live: true },
				fields: async (row) => [
					{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Description", label: "description", maxLength: 1000 }, { name: "GroupID", label: "itm.sg.group", type: "select", options: await this.groupChoices() }, { name: "Position", label: "itm.position", type: "number", hint: "itm.sg.inGroup" },
					{ name: "PartnerID", label: "itm.sp.onlyFor", type: "select", options: [{ key: "", text: this.text("itm.allCustomers") }, ...await this.partnerChoices([row.PartnerID as string])] },
					{ name: "Public", label: "itm.pub.title", type: "check", hint: "itm.pub.service", visible: "!${r>/PartnerID}" }, { name: "Live", label: "itm.sp.live", type: "check", hint: "itm.sp.liveHint" }
				],
				body: (d) => ({ Name: d.Name, Description: d.Description, Position: Number(d.Position), GroupID: orNull(d.GroupID), PartnerID: orNull(d.PartnerID), Public: !!d.Public && !d.PartnerID, Live: !!d.Live })
			}),
			new SetupTable(this, {
				id: "groups", set: "StatusGroups", query: "$orderby=Position,Name", title: "itm.sg.title", add: "itm.sg.add", write, saved, active: false, remove: true,
				columns: [{ label: "name", text: (r) => r.Name as string }, { label: "itm.position", width: "7rem", text: (r) => String(r.Position) }], empty: { Name: "", Position: "10" },
				fields: () => [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Position", label: "itm.position", type: "number" }], body: (d) => ({ Name: d.Name, Position: Number(d.Position) })
			}),
			new SetupTable(this, {
				id: "templates", set: "StatusTemplates", query: "$orderby=Name", title: "itm.st.title", add: "itm.st.add", write, saved, remove: true,
				columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Title as string }, { label: "itm.sp.kind", width: "10rem", text: (r) => this.text(`itm.kind.${r.Kind as string}`) }], empty: { Name: "", Kind: "incident", Title: "", Severity: "degraded", Body: "" },
				fields: () => [
					{ name: "Name", label: "itm.st.name", required: true, maxLength: 100 }, { name: "Kind", label: "itm.sp.kind", type: "select", options: enumOptions(this, "itm.kind.", ["incident", "maintenance"]) }, { name: "Title", label: "itm.sp.title", required: true, maxLength: 200 },
					{ name: "Severity", label: "itm.sp.severity", type: "select", options: severities, visible: "${r>/Kind} === 'incident'" }, { name: "Body", label: "itm.sp.text", type: "area", required: true, maxLength: 5000, hint: "itm.sp.textHint" }
				],
				body: (d) => ({ Name: d.Name, Kind: d.Kind, Title: d.Title, Severity: d.Severity, Body: d.Body })
			})
		];
		this.setup.forEach((s, i) => setup.insertItem(s.table, i));
		// Reiter nur für das Team: Kunden sehen allein die Übersicht
		this.setJson("w", { value: [] });
		const monitors = await this.loadFragment({ name: "nexora.web.fragment.ItsmMonitors", addToDependents: false }) as Table, page = this.byId("page") as DynamicPage;
		this.setJson("c", { worst: "operational", problems: [], customers: [], log: [], figures: [], announced: [] });
		const center = await this.loadFragment({ name: "nexora.web.fragment.ItsmStatusCenter", addToDependents: false }) as VBox;
		this.tabs = new IconTabBar(this.createId("tabs"), {
			headerMode: "Inline", expandable: false, backgroundDesign: "Transparent",
			items: [new IconTabFilter({ key: "center", text: this.text("itm.ce.title"), content: [center] }), new IconTabFilter({ key: "overview", text: this.text("itm.mon.overview"), content: [body] }), new IconTabFilter({ key: "monitors", text: this.text("itm.mon.title"), content: [monitors] }), new IconTabFilter({ key: "setup", text: this.text("itm.sp.setup"), content: [setup] })],
			select: () => this.router().navTo("status", (this.tabs!.getSelectedKey() === "center" ? {} : { "?query": { tab: this.tabs!.getSelectedKey() } }) as never, true)
		}).addStyleClass("nxTabs");
		page.setContent(this.tabs);
	}

	private async groupChoices() {
		const { value } = await request<{ value: { ID: string; Name: string }[] }>("GET", "/odata/v4/StatusGroups?$orderby=Position,Name");
		return [{ key: "", text: this.text("itm.sg.none") }, ...value.map((g) => ({ key: g.ID, text: g.Name }))];
	}
	private async loadSetup() {
		try { await Promise.all(this.setup.map((s) => s.load())); } catch (e) { this.showError(e); }
	}

	// ── Zentrale ──
	private async loadCenter(quiet = false) {
		try { this.json("c").setData(centerView(this, await request<Center>("GET", "/api/v1/itsm/status-center"))); } catch (e) { if (!quiet) this.showError(e); }
	}
	private async loadPage() {
		try { this.json("s").setProperty("/page", await request<PublicPage>("GET", P)); this.json("s").setProperty("/state", "ready"); } catch (e) { this.showError(e); }
	}
	private row<T>(event: Event) { return (event.getSource() as unknown as Control).getBindingContext("c")!.getObject() as T; }
	onOpenProblem(event: Event) { this.router().navTo("monitor", { id: this.row<{ monitorId: string }>(event).monitorId }); }
	onProblemTicket(event: Event) { this.router().navTo("ticket", { id: this.row<{ ticketId: string }>(event).ticketId }); }
	onCenterCustomer(event: Event) { this.router().navTo("partner", { id: this.row<{ id: string }>(event).id }); }
	onFigure(event: Event) { const { tab } = this.row<{ tab: string }>(event); this.router().navTo("status", { "?query": { tab } } as never, true); }
	onOpenPublic() { const page = this.json("s").getProperty("/page") as PublicPage; URLHelper.redirect(page.address ?? page.url!, true); }
	async onCheckAll() {
		if (!(await this.run(() => request("POST", `${MONITORS}/check`)))) return;
		this.toast("itm.ce.checking");
		// Der Hintergrunddienst braucht einen Augenblick
		setTimeout(() => { if (this.onCenter()) void this.loadCenter(true); }, 8000);
	}
	/** Für einen Bildschirm im Büro: nur die Zentrale, sie lädt sich jede Minute neu */
	onFullScreen() { void this.byId("center")!.getDomRef()?.requestFullscreen(); }
	/** Adresse eingeben, Vorschläge prüfen lassen, gewünschte übernehmen */
	async onAddApplication() {
		let customers: Option[] = [], groups: Option[] = [], found: { host: string; value: Suggested[] } | undefined;
		if (!(await this.run(async () => { [customers, groups] = await Promise.all([this.partnerChoices(), this.groupChoices()]); }))) return;
		let first: Values = {};
		if (!(await openRecord(this, {
			title: this.text("itm.ce.add"), saveText: this.text("itm.ce.find"),
			fields: [{ name: "host", label: "itm.ce.address", required: true, maxLength: 1000, hint: "itm.ce.addressHint" }, { name: "partnerId", label: "customer", type: "select", options: [{ key: "own", text: this.text("itm.ce.ours") }, ...customers] }],
			data: { host: "", partnerId: "own" }, save: async (d) => { first = d; found = await request("POST", `${MONITORS}/suggest`, { host: d.host }); }
		})) || !found) return;
		const { host, value } = found, partnerId = first.partnerId === "own" ? null : orNull(first.partnerId);
		if (await openRecord(this, {
			title: this.text("itm.ce.takeOver", [host]), saveText: this.text("itm.ce.start"), page: true,
			fields: [
				{ name: "name", group: "itm.ce.service", label: "itm.ce.serviceName", required: true, maxLength: 100 }, { name: "groupId", label: "itm.sg.group", type: "select", options: groups },
				...(partnerId ? [{ name: "openTicket", label: "ticket", type: "check" as const, hint: "itm.mon.openTicket" }] : [{ name: "public", label: "itm.pub.title", type: "check" as const, hint: "itm.pub.service" }]),
				{ name: "publish", label: "itm.statusPage", type: "check", hint: "itm.mon.publish" },
				...value.map((v, i) => ({ name: `check${i}`, ...(i ? {} : { group: "itm.ce.found" }), label: `itm.mon.kind.${v.kind}`, type: "check" as const, hint: `${v.target}: ${v.ok ? this.text("itm.mon.testOk", [milliseconds(v.responseMs)]) : reason(this, v.failure, v.detail)}` }))
			],
			data: { name: host, groupId: "", public: !partnerId, publish: false, openTicket: !!partnerId, ...Object.fromEntries(value.map((v, i) => [`check${i}`, v.ok])) },
			save: (d) => request("POST", `${MONITORS}/bundle`, {
				service: { name: d.name, groupId: orNull(d.groupId), public: !!d.public }, partnerId, openTicket: !!d.openTicket, publish: !!d.publish,
				checks: value.filter((_, i) => d[`check${i}`]).map(({ ok: _ok, responseMs: _ms, failure: _f, detail: _d, certExpiresAt: _c, ...check }) => check)
			})
		})) { this.toast(); await this.loadCenter(); }
	}

	// ── Überwachung ──
	private async loadMonitors(quiet = false) {
		try {
			const { value } = await request<{ value: MonitorRow[] }>("GET", MONITORS);
			this.json("w").setData({ value: value.map((m) => ({ ...m, ...this.monitorTexts(m) })) });
		} catch (e) { if (!quiet) this.showError(e); }
	}
	async onAddMonitor() {
		const made = await editMonitor(this, () => this.partnerChoices());
		if (!made) return;
		this.toast();
		if (made.url) await showAddress(this, made.url);
		await this.loadMonitors();
	}
	/** Monatsbericht je Kunde als CSV */
	async onReport() {
		let customers: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { customers = await this.partnerChoices(); }))) return;
		await openRecord(this, {
			title: this.text("itm.mon.report"), saveText: this.text("itm.mon.reportLoad"),
			fields: [{ name: "month", label: "itm.mon.reportMonth", type: "month", required: true }, { name: "partnerId", label: "customer", type: "select", options: [{ key: "", text: this.text("itm.allCustomers") }, ...customers] }],
			data: { month: berlinDay().slice(0, 7), partnerId: "" },
			save: (d) => { URLHelper.redirect(`/api/v1/itsm/uptime-report.csv?${new URLSearchParams({ month: d.month as string, ...(d.partnerId ? { partnerId: d.partnerId as string } : {}) }).toString()}`); return Promise.resolve(); }
		});
	}
	onOpenMonitor(event: Event) { this.router().navTo("monitor", { id: ((event.getSource() as unknown as Control).getBindingContext("w")!.getObject() as MonitorRow).id }); }
	private async load() {
		try {
			const inside = this.setup.length > 0;
			const [portal, team, page, templates, subscribers] = await Promise.all([request<Portal>("GET", "/api/v1/portal/status"), inside ? request<{ value: StatusEvent[] }>("GET", "/api/v1/itsm/status-events") : { value: [] }, inside ? request<PublicPage>("GET", P) : null,
				inside ? request<{ value: Template[] }>("GET", "/odata/v4/StatusTemplates?$filter=Active eq true&$select=ID&$top=1") : { value: [] }, inside && this.may("tenant.write") ? request<{ value: { email: string; confirmedAt: string | null }[] }>("GET", SUB) : { value: [] }]);
			const events = portal.events.map((e) => ({ ...e, names: e.components.map((k) => k.name).join(", "), reviewText: e.review ? [this.text("itm.sp.review"), `${this.text("itm.sp.cause")}: ${e.review.cause}`, ...(e.review.measures ? [`${this.text("itm.sp.measures")}: ${e.review.measures}`] : [])].join("\n") : "" }));
			const group = (key: string, filter: (e: StatusEvent) => boolean) => ({ title: this.text(`itm.sp.${key}`), none: this.text(`itm.sp.${key}None`), events: events.filter(filter) });
			this.json("s").setData({
				...portal, serviceGroups: this.grouped(portal), hasTemplates: templates.value.length > 0,
				subscribers: subscribers.value.map((x) => ({ ...x, since: x.confirmedAt ? this.text("itm.sub.since", [this.formatter.dateTime(x.confirmedAt)]) : this.text("itm.sub.waiting") })), state: "ready", page, subscribed: portal.subscribedAll || portal.components.some((k) => k.subscribed),
				groups: [group("current", (e) => !e.final && e.state !== "scheduled"), group("upcoming", (e) => e.state === "scheduled"), group("past", (e) => e.final)],
				team: team.value.map((e) => ({ ...e, final: FINAL.includes(e.state), audience: !e.published ? this.text("itm.sp.isDraft") : e.public ? this.text("itm.pub.everyone") : e.general ? this.text("itm.allCustomers") : e.partners.map((p) => p.name).join(", ") || this.text("itm.sp.byService") }))
			});
		} catch (e) { this.json("s").setProperty("/state", "failed"); this.showError(e); }
	}
	/** Dienste in der Reihenfolge des Servers, je Gruppe ein Abschnitt */
	private grouped({ components }: Portal) {
		const percent = (value: number | null) => value === null ? this.text("itm.mon.unmeasured") : uptimePercent(value, document.documentElement.lang || "de"), groups: { name: string | null; title: string; services: object[] }[] = [];
		if (!components.length) return [{ name: null, title: this.text("itm.sp.components"), services: [] }];
		for (const { group, ...k } of components) {
			if (groups.at(-1)?.name !== group || !groups.length) groups.push({ name: group, title: group ?? this.text(groups.length ? "itm.sg.more" : "itm.sp.components"), services: [] });
			const u = k.uptime;
			groups.at(-1)!.services.push({ ...k, periods: u ? this.text("itm.sp.periods", [percent(u.percentDay), percent(u.percentWeek), percent(u.percentMonth), percent(u.percent)]) : "", uptimeLabel: u ? this.uptimeLabel(u.percent, u.days) : "" });
		}
		return groups;
	}
	async onSubscribe() {
		const { subscribedAll, components, byMail } = this.json("s").getData() as Portal;
		if (await openRecord(this, {
			title: this.text("itm.sp.subscribe"),
			fields: [{ name: "all", label: "itm.sp.subscribe", type: "check", hint: "itm.sp.subscribeAll" }, { name: "componentIds", label: "itm.sp.components", type: "multi", options: components.map((k) => ({ key: k.id, text: k.name })), visible: "!${r>/all}" },
				{ name: "byMail", label: "email", type: "check", hint: "itm.sp.byMail" }],
			data: { byMail, all: subscribedAll, componentIds: components.filter((k) => k.subscribed).map((k) => k.id) },
			save: (d) => request("PUT", "/api/v1/portal/status/subscription", { all: d.all, componentIds: d.all ? [] : d.componentIds, byMail: d.byMail })
		})) { this.toast(); await this.load(); }
	}

	// ── Öffentliche Statusseite ──
	private async setPublic(enabled: boolean, renew = false, main?: boolean) {
		const { version } = this.json("s").getProperty("/page") as PublicPage;
		if (await this.run(async () => { this.json("s").setProperty("/page", await request("PUT", P, { enabled, renew, ...(main === undefined ? {} : { main }) }, etag(version))); })) this.toast();
	}
	private confirm(key: string, action: string, go: () => Promise<void>) {
		MessageBox.confirm(this.text(key), { actions: [this.text(action), MessageBox.Action.CANCEL], emphasizedAction: this.text(action), onClose: (chosen: string | null) => { if (chosen === this.text(action)) void go(); } });
	}
	onSwitchPublic() {
		if (this.json("s").getProperty("/page/enabled")) this.confirm("itm.pub.offConfirm", "itm.pub.switchOff", () => this.setPublic(false));
		else void this.setPublic(true);
	}
	onMainAddress(event: Event) { void this.setPublic(true, false, (event.getSource() as unknown as CheckBox).getSelected()); }
	onRenewPublic() { this.confirm("itm.pub.renewConfirm", "itm.pub.renew", () => this.setPublic(true, true)); }
	async onCopyPublic() {
		if (await this.run(() => navigator.clipboard.writeText((this.json("s").getProperty("/page/address") ?? this.json("s").getProperty("/page/url")) as string))) this.toast("copied");
	}

	// ── Pflege ──
	private event(event: Event) { return (event.getSource() as unknown as Control).getBindingContext("s")!.getObject() as StatusEvent; }
	async onCreateEvent() { if (await this.createStatusEvent()) { this.toast(); await this.showEvents(); } }
	/** Die Meldung steht in der Übersicht und lässt sich dort fortschreiben */
	private async showEvents() { if (this.tabs!.getSelectedKey() === "overview") await this.load(); else this.router().navTo("status", { "?query": { tab: "overview" } } as never, true); }
	async onFromTemplate() {
		const [id] = await pick(this, {
			title: this.text("itm.sp.fromTemplate"), search: async (q) => (await request<{ value: Template[] }>("GET", `/odata/v4/StatusTemplates?${new URLSearchParams({ $filter: "Active eq true", $orderby: "Name", ...(q ? { $search: q } : {}) }).toString()}`)).value.map((x) => ({ id: x.ID, title: x.Name, description: x.Title, info: this.text(`itm.kind.${x.Kind}`) }))
		});
		if (!id) return;
		let found: Template | undefined;
		if (!(await this.run(async () => { found = await request<Template>("GET", `/odata/v4/StatusTemplates(${id})`); })) || !found) return;
		if (await this.createStatusEvent({ kind: found.Kind, title: found.Title, severity: found.Severity, body: found.Body })) { this.toast(); await this.showEvents(); }
	}
	/** Ursache und Maßnahmen nach dem Ende einer Störung */
	async onReview(event: Event) {
		const e = this.event(event);
		if (await openRecord(this, {
			title: `${this.text("itm.sp.review")}: ${e.title}`,
			fields: [{ name: "cause", label: "itm.sp.cause", type: "area", maxLength: 5000 }, { name: "measures", label: "itm.sp.measures", type: "area", maxLength: 5000, hint: "itm.sp.measuresHint" }, { name: "published", label: "itm.sp.published", type: "check", hint: "itm.sp.reviewPublish" }],
			data: { cause: e.cause ?? "", measures: e.measures ?? "", published: !!e.reviewPublished },
			save: (d) => request("PUT", `/api/v1/itsm/status-events/${e.id}/review`, { cause: d.cause, measures: d.measures, published: !!d.published }, etag(e.version))
		})) { this.toast(); await this.load(); }
	}
	onRemoveSubscriber(event: Event) {
		const s = (event.getSource() as unknown as Control).getBindingContext("s")!.getObject() as { id: string; email: string };
		MessageBox.confirm(this.text("itm.sub.confirm", [s.email]), { actions: [this.text("itm.sub.remove"), MessageBox.Action.CANCEL], emphasizedAction: this.text("itm.sub.remove"), onClose: (chosen: string | null) => { if (chosen === this.text("itm.sub.remove")) void this.run(() => request("DELETE", `${SUB}/${s.id}`)).then(() => this.load()); } });
	}
	async onUpdate(event: Event) {
		const e = this.event(event);
		if (await openRecord(this, {
			title: e.title, saveText: this.text("itm.sp.update"),
			fields: [{ name: "state", label: "status", type: "select", options: enumOptions(this, "itm.state.", STATES[e.kind]) }, { name: "body", label: "itm.sp.text", type: "area", required: true, maxLength: 5000, hint: "itm.sp.textHint" }],
			data: { state: e.state, body: "" }, save: (d) => request("POST", `/api/v1/itsm/status-events/${e.id}/updates`, { state: d.state, body: d.body })
		})) { this.toast(); await this.load(); }
	}
	async onEditEvent(event: Event) {
		const e = this.event(event);
		let components: Awaited<ReturnType<typeof choices>> = [], partners: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { [components, partners] = await Promise.all([choices("StatusComponents", false), this.partnerChoices(e.partners.map((p) => p.id))]); }))) return;
		if (await openRecord(this, {
			title: e.title,
			fields: [
				{ name: "title", group: "mc.g.message", label: "itm.sp.title", required: true }, ...(e.kind === "incident" ? [{ name: "severity", label: "itm.sp.severity", type: "select" as const, options: enumOptions(this, "itm.sev.", ["degraded", "partial", "major"]) }] : []),
				{ name: "startsAt", group: "mc.g.timeServices", label: "itm.begin", type: "datetime" }, { name: "endsAt", label: "itm.end", type: "datetime" }, { name: "componentIds", label: "itm.sp.components", type: "multi", options: components }, ...this.audience(partners)
			],
			data: { title: e.title, severity: e.severity, startsAt: toLocal(e.startsAt), endsAt: e.endsAt ? toLocal(e.endsAt) : "", published: e.published, general: e.general, public: !!e.public, componentIds: e.components.map((k) => k.id), partnerIds: e.partners.map((p) => p.id) },
			save: (d) => request("PUT", `/api/v1/itsm/status-events/${e.id}`, {
				title: d.title, ...(e.kind === "incident" ? { severity: d.severity } : {}), ...(toInstant(d.startsAt) ? { startsAt: toInstant(d.startsAt) } : {}), endsAt: toInstant(d.endsAt) ?? null, published: d.published, general: d.general, public: this.isPublic(d), componentIds: d.componentIds, partnerIds: d.general ? [] : d.partnerIds
			}, etag(e.version))
		})) { this.toast(); await this.load(); }
	}
}
