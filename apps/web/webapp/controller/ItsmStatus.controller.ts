import { uptimePercent } from "nexora/ui/model/uptime";
import type DynamicPage from "sap/f/DynamicPage";
import IconTabBar from "sap/m/IconTabBar";
import IconTabFilter from "sap/m/IconTabFilter";
import MessageBox from "sap/m/MessageBox";
import type Table from "sap/m/Table";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { UptimeDay } from "../control/UptimeBar";
import { request } from "../service/Api";
import { choices, enumOptions, etag, orNull } from "../service/itsmTools";
import { editMonitor, MONITORS, showAddress, type MonitorRow } from "../service/monitorTools";
import { SetupTable } from "../service/setupTable";
import ItsmBase from "./ItsmBase";
import { openRecord, toInstant, toLocal } from "./RecordDialog";

interface StatusEvent { id: string; version: number; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; published: boolean; general: boolean; public?: boolean; components: { id: string; name: string }[]; partners: { id: string; name: string }[] }
interface PublicPage { version: number; enabled: boolean; url: string | null }
interface Portal { byMail: boolean; overall: string; subscribedAll: boolean; components: { id: string; name: string; subscribed: boolean; uptime: { percent: number | null; days: UptimeDay[] } | null }[]; events: StatusEvent[] }
const P = "/api/v1/itsm/status-page", FINAL = ["resolved", "completed", "cancelled"];
const STATES = { incident: ["investigating", "identified", "monitoring", "resolved"], maintenance: ["scheduled", "in_progress", "completed", "cancelled"] };

/**
 * Statusseite: für Kunden die eigene Sicht samt Abonnement, für das Team zusätzlich die Pflege.
 * @namespace nexora.web.controller
 */
export default class ItsmStatus extends ItsmBase {
	private services: SetupTable | undefined;
	private tabs: IconTabBar | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;

	onInit() {
		this.setJson("s", { state: "loading", groups: [], team: [] });
		const team = this.may("ticket.internal") ? this.addTeam() : Promise.resolve();
		this.router().getRoute("status")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { tab } = (event.getParameter("arguments") as { "?query"?: { tab?: string } })["?query"] ?? {};
			void team.then(() => { this.tabs?.setSelectedKey(tab === "monitors" ? "monitors" : "overview"); return this.show(); });
		});
		this.timer = this.everyMinute(() => (this.onMonitors() ? this.loadMonitors(true) : Promise.resolve()));
	}
	onExit() { clearInterval(this.timer); }
	private onMonitors() { return this.tabs?.getSelectedKey() === "monitors"; }
	private show() { return this.onMonitors() ? this.loadMonitors() : this.load(); }
	private async addTeam() {
		const body = this.byId("body") as VBox;
		body.addItem(await this.loadFragment({ name: "nexora.web.fragment.ItsmStatusTeam", addToDependents: false }) as VBox);
		this.services = new SetupTable(this, {
			id: "services", set: "StatusComponents", query: "$expand=Partner($select=Name)&$orderby=Position,Name", title: "itm.sp.services", add: "itm.sp.addService", write: this.may("tenant.write"), saved: () => void this.load(),
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Description as string }, { label: "itm.sp.visibility", text: (r) => (r.Partner as { Name: string } | null)?.Name ?? this.text(r.Public ? "itm.pub.everyone" : "itm.allCustomers") }, { label: "itm.position", width: "7rem", low: true, text: (r) => String(r.Position) }],
			empty: { Name: "", Description: "", Position: "10", PartnerID: "", Public: false },
			fields: async (row) => [
				{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Description", label: "description", maxLength: 1000 }, { name: "Position", label: "itm.position", type: "number" },
				{ name: "PartnerID", label: "itm.sp.onlyFor", type: "select", options: [{ key: "", text: this.text("itm.allCustomers") }, ...await this.partnerChoices([row.PartnerID as string])] },
				{ name: "Public", label: "itm.pub.title", type: "check", hint: "itm.pub.service", visible: "!${r>/PartnerID}" }
			],
			body: (d) => ({ Name: d.Name, Description: d.Description, Position: Number(d.Position), PartnerID: orNull(d.PartnerID), Public: !!d.Public && !d.PartnerID })
		});
		body.addItem(this.services.table);
		// Reiter nur für das Team: Kunden sehen allein die Übersicht
		this.setJson("w", { value: [] });
		const monitors = await this.loadFragment({ name: "nexora.web.fragment.ItsmMonitors", addToDependents: false }) as Table, page = this.byId("page") as DynamicPage;
		this.tabs = new IconTabBar(this.createId("tabs"), {
			headerMode: "Inline", expandable: false, backgroundDesign: "Transparent",
			items: [new IconTabFilter({ key: "overview", text: this.text("itm.mon.overview"), content: [body] }), new IconTabFilter({ key: "monitors", text: this.text("itm.mon.title"), content: [monitors] })],
			select: () => this.router().navTo("status", (this.onMonitors() ? { "?query": { tab: "monitors" } } : {}) as never, true)
		}).addStyleClass("nxTabs");
		page.setContent(this.tabs);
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
	onOpenMonitor(event: Event) { this.router().navTo("monitor", { id: ((event.getSource() as unknown as Control).getBindingContext("w")!.getObject() as MonitorRow).id }); }
	private async load() {
		try {
			const [portal, team, , page] = await Promise.all([request<Portal>("GET", "/api/v1/portal/status"), this.services ? request<{ value: StatusEvent[] }>("GET", "/api/v1/itsm/status-events") : { value: [] }, this.services?.load(), this.services ? request<PublicPage>("GET", P) : null]);
			const events = portal.events.map((e) => ({ ...e, names: e.components.map((k) => k.name).join(", ") }));
			const group = (key: string, filter: (e: StatusEvent) => boolean) => ({ title: this.text(`itm.sp.${key}`), none: this.text(`itm.sp.${key}None`), events: events.filter(filter) });
			this.json("s").setData({
				...portal, components: portal.components.map((k) => ({ ...k, uptimeText: uptimePercent(k.uptime?.percent ?? null, document.documentElement.lang || "de"), uptimeLabel: k.uptime ? this.uptimeLabel(k.uptime.percent, k.uptime.days) : "" })), state: "ready", page, subscribed: portal.subscribedAll || portal.components.some((k) => k.subscribed),
				groups: [group("current", (e) => !e.final && e.state !== "scheduled"), group("upcoming", (e) => e.state === "scheduled"), group("past", (e) => e.final)],
				team: team.value.map((e) => ({ ...e, final: FINAL.includes(e.state), audience: !e.published ? this.text("itm.sp.isDraft") : e.public ? this.text("itm.pub.everyone") : e.general ? this.text("itm.allCustomers") : e.partners.map((p) => p.name).join(", ") || this.text("itm.sp.byService") }))
			});
		} catch (e) { this.json("s").setProperty("/state", "failed"); this.showError(e); }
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
	private async setPublic(enabled: boolean, renew = false) {
		const { version } = this.json("s").getProperty("/page") as PublicPage;
		if (await this.run(async () => { this.json("s").setProperty("/page", await request("PUT", P, { enabled, renew }, etag(version))); })) this.toast();
	}
	private confirm(key: string, action: string, go: () => Promise<void>) {
		MessageBox.confirm(this.text(key), { actions: [this.text(action), MessageBox.Action.CANCEL], emphasizedAction: this.text(action), onClose: (chosen: string | null) => { if (chosen === this.text(action)) void go(); } });
	}
	onSwitchPublic() {
		if (this.json("s").getProperty("/page/enabled")) this.confirm("itm.pub.offConfirm", "itm.pub.switchOff", () => this.setPublic(false));
		else void this.setPublic(true);
	}
	onRenewPublic() { this.confirm("itm.pub.renewConfirm", "itm.pub.renew", () => this.setPublic(true, true)); }
	async onCopyPublic() {
		if (await this.run(() => navigator.clipboard.writeText(this.json("s").getProperty("/page/url") as string))) this.toast("copied");
	}

	// ── Pflege ──
	private event(event: Event) { return (event.getSource() as unknown as Control).getBindingContext("s")!.getObject() as StatusEvent; }
	async onCreateEvent() { if (await this.createStatusEvent()) { this.toast(); await this.load(); } }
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
