import type { Button$PressEvent } from "sap/m/Button";
import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type JSONModel from "sap/ui/model/json/JSONModel";
import comm, { type Notice } from "../model/communicationFormatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";
import { openNotice } from "./NotificationCenter";

interface Preference { event: string; app: boolean; email: boolean; mailable: boolean }

/**
 * @namespace nexora.web.controller
 */
export default class Notifications extends BaseController {
	comm = comm;

	onInit() {
		this.setJson("n", { value: [], preferences: [], events: [], filter: { unread: "", event: "" }, loading: true });
		this.router().getRoute("notifications")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			this.json("n").setProperty("/filter", { unread: query.unread ?? "", event: query.event ?? "" });
			void this.load();
		});
	}
	private async load() {
		const model = this.json("n");
		const { unread, event } = model.getProperty("/filter") as Record<string, string>;
		const query = new URLSearchParams({ limit: "200", ...(unread ? { unread: "true" } : {}), ...(event ? { event } : {}) });
		try {
			const [list, preferences] = await Promise.all([
				request<{ value: Notice[]; unread: number }>("GET", `/api/v1/notifications?${query.toString()}`), request<{ value: Preference[] }>("GET", "/api/v1/me/notification-preferences")
			]);
			model.setProperty("/value", list.value);
			model.setProperty("/preferences", preferences.value);
			model.setProperty("/events", [{ key: "", text: this.text("view.all") }, ...preferences.value.map((p) => ({ key: p.event, text: this.text(`comm.event.${p.event}`) }))]);
			this.setUnread(list.unread);
		} catch (e) { this.showError(e); }
		model.setProperty("/loading", false);
	}
	private setUnread(unread: number) { (this.getOwnerComponent()!.getModel("notices") as JSONModel).setProperty("/unread", unread); }
	private notice(event: { getSource(): Control }) { return event.getSource().getBindingContext("n")!.getObject() as Notice; }

	onFilter() {
		const filter = this.json("n").getProperty("/filter") as Record<string, string>;
		this.router().navTo("notifications", { "?query": Object.fromEntries(Object.entries(filter).filter(([, v]) => v)) }, true);
	}
	onReset() { this.router().navTo("notifications", {}, true); }
	onOpen(event: ListItemBase$PressEvent) { void openNotice(this, this.notice(event)); }
	async onToggle(event: Button$PressEvent) {
		const { id, readAt } = this.notice(event);
		if (await this.run(() => request("POST", "/api/v1/notifications/read", { ids: [id], read: !readAt }))) await this.load();
	}
	async onReadAll() { if (await this.run(() => request("POST", "/api/v1/notifications/read", {}))) await this.load(); }

	preferenceLabel(this: Notifications, event: string, channel: string) { return `${this.text(`comm.event.${event}`)}: ${channel}`; }
	async onPreference(event: CheckBox$SelectEvent) {
		const p = event.getSource().getBindingContext("n")!.getObject() as Preference;
		if (!(await this.run(() => request("PUT", `/api/v1/me/notification-preferences/${p.event}`, { app: p.app, email: p.email })))) await this.load();
	}
}
