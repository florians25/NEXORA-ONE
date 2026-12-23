import type { Router$RouteMatchedEvent } from "sap/ui/core/routing/Router";
import { request } from "nexora/ui/service/Api";
import { clearDrafts } from "nexora/ui/service/drafts";
import type PortalFrame from "../control/PortalFrame";
import { AREAS } from "../model/areas";
import PortalController from "./PortalController";

const ACTING = ["keydown", "input", "pointerdown"] as const;

/**
 * @namespace nexora.portal.controller
 */
export default class Main extends PortalController {
	private timer: ReturnType<typeof setInterval>;
	private focusTimer: ReturnType<typeof setTimeout>;
	/** Angezeigter Eintrag und ob dessen Überschrift noch den Fokus bekommen soll */
	private place = "";
	private focusDue = false;

	onInit() {
		const { roles } = this.session();
		const items = AREAS.filter((a) => (!a.permission || this.may(a.permission)) && (!a.role || roles.includes(a.role)))
			.map((a) => ({ key: a.key, text: this.text(`por.nav.${a.key}`), icon: a.icon, hash: a.hash }));
		this.setJson("frame", { items, current: "", unread: 0, texts: this.labels(0) });
		this.router().attachRouteMatched((event: Router$RouteMatchedEvent) => {
			const route = event.getParameter("name")!;
			const place = `${route}/${(event.getParameter("arguments") as { id?: string }).id ?? ""}`;
			// Beim ersten Aufruf und beim Filtern derselben Liste bleibt der Fokus, wo er ist
			this.focusDue = this.place !== "" && this.place !== place;
			this.place = place;
			this.json("frame").setProperty("/current", AREAS.find((a) => a.routes.includes(route))?.key ?? route);
			this.setTitle(this.text(`por.title.${route}`));
			void this.count();
		});
		this.getOwnerComponent()!.getEventBus().subscribe("portal", "bell", () => void this.count());
		this.getOwnerComponent()!.getEventBus().subscribe("portal", "ready", () => this.onNavigated());
		for (const type of ACTING) document.addEventListener(type, this.onActing, true);
		// Verlängert die Sitzung nicht; ruht, solange die Seite im Hintergrund liegt
		this.timer = setInterval(() => { if (!document.hidden) void this.count(); }, 60_000);
	}
	/** Wer auf der neuen Seite schon tippt oder klickt, behält seinen Fokus; sonst ginge der Rest der Eingabe verloren. */
	private onActing = () => { this.focusDue = false; };
	onExit() { for (const type of ACTING) document.removeEventListener(type, this.onActing, true); clearInterval(this.timer); clearTimeout(this.focusTimer); }

	private labels(unread: number) {
		const t = (key: string, args?: string[]) => this.text(`por.${key}`, args);
		return { skip: t("skip"), notifications: t("title.notifications"), unread: t("unread", [String(unread)]), account: t("title.profile"), signOut: this.text("signOut"), navigation: t("navigation"), more: t("more") };
	}
	private async count() {
		try {
			const { unread } = await request<{ unread: number }>("GET", "/api/v1/notifications/unread");
			this.patch(this.json("frame"), { unread, texts: this.labels(unread) });
		} catch { /* Die Glocke ist Beiwerk: Fehler zeigt die Seite selbst */ }
	}
	/** Nach dem Seitenwechsel zur Überschrift, sobald sie da ist; kurz verzögert, weil OpenUI5 danach selbst noch einen Fokus setzt. */
	onNavigated() {
		clearTimeout(this.focusTimer);
		this.focusTimer = setTimeout(() => { if (this.focusDue && (this.byId("frame") as PortalFrame).focusTitle()) this.focusDue = false; }, 200);
	}
	async onSignOut() {
		if (!(await this.run(() => request("POST", "/api/v1/auth/logout")))) return;
		clearDrafts();
		window.location.href = window.location.pathname;
	}
}
