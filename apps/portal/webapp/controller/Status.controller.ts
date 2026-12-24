import type Dialog from "sap/m/Dialog";
import { ValueState } from "sap/ui/core/library";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const S = "/api/v1/portal/status";
interface Service { id: string; name: string; description: string; state: string; subscribed: boolean }
interface Notice { id: string; kind: "incident" | "maintenance"; title: string; state: string; severity: string; startsAt: string; endsAt: string | null; final: boolean; components: { name: string }[]; updates: { state: string; body: string; createdAt: string }[] }
interface StatusPage { overall: string; subscribedAll: boolean; components: Service[]; events: Notice[] }

const STATES: Record<string, ValueState> = {
	operational: ValueState.Success, maintenance: ValueState.Information, degraded: ValueState.Warning, partial: ValueState.Warning, major: ValueState.Error,
	investigating: ValueState.Error, identified: ValueState.Warning, monitoring: ValueState.Information, resolved: ValueState.Success,
	scheduled: ValueState.Information, in_progress: ValueState.Warning, completed: ValueState.Success, cancelled: ValueState.None
};

/**
 * Statusseite: Dienste, laufende Störungen und Wartungen, die den Kunden betreffen, und seine Benachrichtigungen dazu.
 * @namespace nexora.portal.controller
 */
export default class Status extends PortalController {
	state = (value: string | null) => STATES[value ?? ""] ?? ValueState.None;
	word(value: string | null) { return value ? this.text(`por.status.service.${value}`) : ""; }
	when(from: string | null, to: string | null) { return [from, to].filter(Boolean).map((x) => this.fmt.dateTime(x)).join(" – "); }

	onInit() {
		this.setJson("sub", {});
		this.page("status", async () => {
			const data = await request<StatusPage>("GET", S);
			const events = data.events.map((e) => ({ ...e, names: e.components.map((k) => k.name).join(", ") }));
			const group = (key: string, filter: (e: Notice) => boolean) => ({ title: this.text(`por.status.${key}`), events: events.filter(filter) });
			return {
				...data, overallText: this.text(`por.status.overall.${data.overall}`), subscribed: data.subscribedAll || data.components.some((k) => k.subscribed),
				// Leere Abschnitte entfallen; ob etwas vorliegt, sagt die Zeile ganz oben
				groups: [group("current", (e) => !e.final && e.state !== "scheduled"), group("upcoming", (e) => e.state === "scheduled"), group("past", (e) => e.final)].filter((g) => g.events.length)
			};
		});
	}
	onSubscribe() {
		const { subscribedAll, components } = this.json("m").getData() as StatusPage;
		this.json("sub").setData({ all: subscribedAll, components: components.map(({ id, name, subscribed }) => ({ id, name, subscribed })) });
		void this.openDialog("StatusSubscription");
	}
	async onSaveSubscription() {
		const { all, components } = this.json("sub").getData() as { all: boolean; components: Service[] };
		const dialog = this.byId("subscriptionDialog") as Dialog;
		if (!(await this.run(() => request("PUT", `${S}/subscription`, { all, componentIds: all ? [] : components.filter((k) => k.subscribed).map((k) => k.id) }), dialog))) return;
		dialog.close();
		this.announce(this.text("por.status.saved"));
		await this.reload();
	}
}
