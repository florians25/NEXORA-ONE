import { itsmTarget } from "../model/itsmFormatter";
import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type ResponsivePopover from "sap/m/ResponsivePopover";
import InvisibleMessage from "sap/ui/core/InvisibleMessage";
import { InvisibleMessageMode } from "sap/ui/core/library";
import HashChanger from "sap/ui/core/routing/HashChanger";
import JSONModel from "sap/ui/model/json/JSONModel";
import formatter, { type Notice } from "../model/communicationFormatter";
import { request } from "../service/Api";
import type BaseController from "./BaseController";

const INTERVAL = 30_000;

/** Markiert als gelesen und öffnet das Objekt, um das es geht. */
export async function openNotice(host: BaseController, notice: Notice) {
	if (!notice.readAt) {
		try {
			const { unread } = await request<{ unread: number }>("POST", "/api/v1/notifications/read", { ids: [notice.id] });
			(host.getOwnerComponent()!.getModel("notices") as JSONModel).setProperty("/unread", unread);
		} catch (e) { host.showError(e); return; }
	}
	if (notice.ticketId) host.router().navTo("ticket", { id: notice.ticketId });
	else if (itsmTarget(notice.data)) host.router().navTo(...itsmTarget(notice.data)!);
	else if (notice.data.contractId) host.router().navTo("contract", { id: notice.data.contractId });
	else if (notice.data.alert === "billing_due") host.router().navTo("billingRuns");
	else if (notice.data.route) HashChanger.getInstance().setHash(notice.data.route); // Ziel aus dem Fachmodul, z. B. ein Angebot
	else if (notice.event === "mail_review") host.router().navTo("communication", { tab: "review" });
}

/** Baustein der Kopfleiste: Glocke mit Zähler und Liste der letzten Benachrichtigungen. */
export default class NotificationCenter {
	formatter = formatter;
	private host: BaseController;
	private model = new JSONModel({ unread: 0, value: [], loading: false });
	private popover: Promise<ResponsivePopover> | undefined;

	constructor(host: BaseController) { this.host = host; }

	/** Fragt den Zähler ab, solange das Fenster sichtbar ist. */
	start() {
		this.host.getOwnerComponent()!.setModel(this.model, "notices");
		void this.poll(true);
		setInterval(() => { if (!document.hidden) void this.poll(); }, INTERVAL);
		document.addEventListener("visibilitychange", () => { if (!document.hidden) void this.poll(); });
	}
	private async poll(first = false) {
		try {
			const before = this.model.getProperty("/unread") as number;
			const { unread } = await request<{ unread: number }>("GET", "/api/v1/notifications/unread");
			this.model.setProperty("/unread", unread);
			if (!first && unread > before) InvisibleMessage.getInstance().announce(this.host.text("comm.bellUnread", [String(unread)]), InvisibleMessageMode.Polite);
		} catch { /* Die nächste bewusste Aktion meldet eine abgelaufene Sitzung oder fehlende Verbindung */ }
	}
	private async load() {
		this.model.setProperty("/loading", true);
		try { this.model.setData(await request<object>("GET", "/api/v1/notifications?limit=15")); } catch (e) { this.host.showError(e); }
		this.model.setProperty("/loading", false);
	}
	private async close() { (await this.popover)?.close(); }

	onOpen = async (event: Button$PressEvent) => {
		const button = event.getSource();
		const popover = await (this.popover ??= this.host.loadFragment({ name: "nexora.web.fragment.Notifications" }) as Promise<ResponsivePopover>);
		if (popover.isOpen()) { popover.close(); return; }
		popover.openBy(button);
		await this.load();
	};
	onPress = async (event: ListItemBase$PressEvent) => {
		const notice = event.getSource().getBindingContext("notices")!.getObject() as Notice;
		await this.close();
		await openNotice(this.host, notice);
	};
	onReadAll = async () => {
		if (await this.host.run(() => request("POST", "/api/v1/notifications/read", {}))) await this.load();
	};
	onShowAll = async () => { await this.close(); this.host.router().navTo("notifications"); };
}
