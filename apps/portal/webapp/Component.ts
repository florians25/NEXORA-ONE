import Localization from "sap/base/i18n/Localization";
import UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import type { Session } from "nexora/ui/model/types";
import { ApiError, request } from "nexora/ui/service/Api";
import { takeInvite, takeSso } from "nexora/ui/service/entry";
import { installStepUp } from "nexora/ui/service/stepUp";
import { applyTheme } from "nexora/ui/service/theme";

/**
 * Kundenportal: eigene Oberfläche für externe Benutzer. Sitzung und Schnittstelle teilt es mit der internen Anwendung.
 * @namespace nexora.portal
 */
export default class Component extends UIComponent {
	public static metadata = { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] };

	/** Vor dem Melden gewählte Dateien; die Ticketseite lädt sie nach dem Anlegen hoch. */
	handover: { ticketId: string; files: File[] } | undefined;

	init(): void {
		super.init();
		void this.start();
	}

	private async show(target: string) {
		await this.rootControlLoaded();
		void this.getTargets()!.display(target);
	}

	private async start() {
		const invite = takeInvite();
		if (invite) {
			applyTheme("auto");
			this.setModel(new JSONModel({ token: invite }), "invite");
			return this.show("invite");
		}
		let session: Session;
		try {
			session = await request<Session>("GET", "/api/v1/me");
		} catch (e) {
			applyTheme("auto");
			this.setModel(new JSONModel({ unavailable: !(e instanceof ApiError && e.status === 401), message: "" }), "login");
			return this.show("login");
		}
		// Interne arbeiten in der Hauptanwendung. Nur unter /portal/ umleiten: sonst entstünde im Entwicklungsserver eine Schleife
		if (!session.external && window.location.pathname.startsWith("/portal/")) { window.location.replace("/"); return; }
		const returned = takeSso();
		Localization.setLanguage(session.language);
		document.documentElement.lang = session.language;
		applyTheme(session.theme);
		this.setModel(new JSONModel({ ...session, can: Object.fromEntries(session.permissions.map((p) => [p.replace(".", "_"), true])) }), "session");
		installStepUp(this, returned);
		if (session.mfaEnroll) return this.show("enroll");
		await this.rootControlLoaded();
		await this.getTargets()!.display("main");
		this.getRouter().attachBypassed(() => void this.getTargets()!.display("notFound"));
		this.getRouter().initialize();
	}
}
