import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import { choices, enumOptions, etag, orNull } from "../service/itsmTools";
import { SetupTable } from "../service/setupTable";
import ItsmBase from "./ItsmBase";
import { openRecord, toInstant, toLocal } from "./RecordDialog";

interface StatusEvent { id: string; version: number; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; published: boolean; general: boolean; components: { id: string; name: string }[]; partners: { id: string; name: string }[] }
interface Portal { overall: string; subscribedAll: boolean; components: { id: string; name: string; subscribed: boolean }[]; events: StatusEvent[] }
const FINAL = ["resolved", "completed", "cancelled"];
const STATES = { incident: ["investigating", "identified", "monitoring", "resolved"], maintenance: ["scheduled", "in_progress", "completed", "cancelled"] };

/**
 * Statusseite: für Kunden die eigene Sicht samt Abonnement, für das Team zusätzlich die Pflege.
 * @namespace nexora.web.controller
 */
export default class ItsmStatus extends ItsmBase {
	private services: SetupTable | undefined;

	onInit() {
		this.setJson("s", { state: "loading", groups: [], team: [] });
		const team = this.may("ticket.internal") ? this.addTeam() : Promise.resolve();
		this.router().getRoute("status")!.attachPatternMatched(() => void team.then(() => this.load()));
	}
	private async addTeam() {
		const body = this.byId("body") as VBox;
		body.addItem(await this.loadFragment({ name: "nexora.web.fragment.ItsmStatusTeam", addToDependents: false }) as VBox);
		this.services = new SetupTable(this, {
			id: "services", set: "StatusComponents", query: "$expand=Partner($select=Name)&$orderby=Position,Name", title: "itm.sp.services", add: "itm.sp.addService", write: this.may("tenant.write"), saved: () => void this.load(),
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Description as string }, { label: "itm.sp.visibility", text: (r) => (r.Partner as { Name: string } | null)?.Name ?? this.text("itm.allCustomers") }, { label: "itm.position", width: "7rem", low: true, text: (r) => String(r.Position) }],
			empty: { Name: "", Description: "", Position: "10", PartnerID: "" },
			fields: async (row) => [
				{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Description", label: "description", maxLength: 1000 }, { name: "Position", label: "itm.position", type: "number" },
				{ name: "PartnerID", label: "itm.sp.onlyFor", type: "select", options: [{ key: "", text: this.text("itm.allCustomers") }, ...await this.partnerChoices([row.PartnerID as string])] }
			],
			body: (d) => ({ Name: d.Name, Description: d.Description, Position: Number(d.Position), PartnerID: orNull(d.PartnerID) })
		});
		body.addItem(this.services.table);
	}
	private async load() {
		try {
			const [portal, team] = await Promise.all([request<Portal>("GET", "/api/v1/portal/status"), this.services ? request<{ value: StatusEvent[] }>("GET", "/api/v1/itsm/status-events") : { value: [] }, this.services?.load()]);
			const events = portal.events.map((e) => ({ ...e, names: e.components.map((k) => k.name).join(", ") }));
			const group = (key: string, filter: (e: StatusEvent) => boolean) => ({ title: this.text(`itm.sp.${key}`), none: this.text(`itm.sp.${key}None`), events: events.filter(filter) });
			this.json("s").setData({
				...portal, state: "ready", subscribed: portal.subscribedAll || portal.components.some((k) => k.subscribed),
				groups: [group("current", (e) => !e.final && e.state !== "scheduled"), group("upcoming", (e) => e.state === "scheduled"), group("past", (e) => e.final)],
				team: team.value.map((e) => ({ ...e, final: FINAL.includes(e.state), audience: !e.published ? this.text("itm.sp.isDraft") : e.general ? this.text("itm.allCustomers") : e.partners.map((p) => p.name).join(", ") || this.text("itm.sp.byService") }))
			});
		} catch (e) { this.json("s").setProperty("/state", "failed"); this.showError(e); }
	}
	async onSubscribe() {
		const { subscribedAll, components } = this.json("s").getData() as Portal;
		if (await openRecord(this, {
			title: this.text("itm.sp.subscribe"),
			fields: [{ name: "all", label: "itm.sp.subscribe", type: "check", hint: "itm.sp.subscribeAll" }, { name: "componentIds", label: "itm.sp.components", type: "multi", options: components.map((k) => ({ key: k.id, text: k.name })), visible: "!${r>/all}" }],
			data: { all: subscribedAll, componentIds: components.filter((k) => k.subscribed).map((k) => k.id) },
			save: (d) => request("PUT", "/api/v1/portal/status/subscription", { all: d.all, componentIds: d.all ? [] : d.componentIds })
		})) { this.toast(); await this.load(); }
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
				{ name: "title", label: "itm.sp.title", required: true }, ...(e.kind === "incident" ? [{ name: "severity", label: "itm.sp.severity", type: "select" as const, options: enumOptions(this, "itm.sev.", ["degraded", "partial", "major"]) }] : []),
				{ name: "startsAt", label: "itm.begin", type: "datetime" }, { name: "endsAt", label: "itm.end", type: "datetime" }, { name: "componentIds", label: "itm.sp.components", type: "multi", options: components }, ...this.audience(partners)
			],
			data: { title: e.title, severity: e.severity, startsAt: toLocal(e.startsAt), endsAt: e.endsAt ? toLocal(e.endsAt) : "", published: e.published, general: e.general, componentIds: e.components.map((k) => k.id), partnerIds: e.partners.map((p) => p.id) },
			save: (d) => request("PUT", `/api/v1/itsm/status-events/${e.id}`, {
				title: d.title, ...(e.kind === "incident" ? { severity: d.severity } : {}), ...(toInstant(d.startsAt) ? { startsAt: toInstant(d.startsAt) } : {}), endsAt: toInstant(d.endsAt) ?? null, published: d.published, general: d.general, componentIds: d.componentIds, partnerIds: d.general ? [] : d.partnerIds
			}, etag(e.version))
		})) { this.toast(); await this.load(); }
	}
}
