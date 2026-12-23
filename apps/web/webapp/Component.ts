import Localization from "sap/base/i18n/Localization";
import Device from "sap/ui/Device";
import UIComponent from "sap/ui/core/UIComponent";
import Theming from "sap/ui/core/Theming";
import JSONModel from "sap/ui/model/json/JSONModel";
import ODataModel from "sap/ui/model/odata/v4/ODataModel";
import type { Session } from "./model/types";
import { ApiError, request } from "./service/Api";

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

/**
 * @namespace nexora.web
 */
export default class Component extends UIComponent {
	public static metadata = { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] };

	init(): void {
		super.init();
		// Größere Bedienflächen für die Arbeit mit dem Finger
		if (Device.system.phone) document.body.classList.replace("sapUiSizeCompact", "sapUiSizeCozy");
		void this.start();
	}

	private async start() {
		const invite = /^#\/?invite\/([\w-]+)$/.exec(window.location.hash);
		if (invite) {
			this.applyTheme("auto");
			// Token sofort aus Adresszeile und Verlauf entfernen
			window.history.replaceState(null, "", "/");
			this.setModel(new JSONModel({ token: invite[1] }), "invite");
			await this.rootControlLoaded();
			void this.getTargets()!.display("invite");
			return;
		}
		let session: Session;
		try {
			session = await request<Session>("GET", "/api/v1/me");
		} catch (e) {
			this.applyTheme("auto");
			this.setModel(new JSONModel({ unavailable: !(e instanceof ApiError && e.status === 401), message: "" }), "login");
			await this.rootControlLoaded();
			void this.getTargets()!.display("login");
			return;
		}
		Localization.setLanguage(session.language);
		document.documentElement.lang = session.language;
		this.applyTheme(session.theme);
		this.setModel(new JSONModel({
			...session,
			can: Object.fromEntries(session.permissions.map((p) => [p.replace(".", "_"), true]))
		}), "session");
		// Erst nach der Anmeldung anlegen, damit keine Anfrage ohne Sitzung hinausgeht
		this.setModel(new ODataModel({ serviceUrl: "/odata/v4/", operationMode: "Server", autoExpandSelect: true, earlyRequests: true }));
		await this.rootControlLoaded();
		this.getRouter().attachBypassed(() => void this.getTargets()!.display("notFound"));
		this.getRouter().initialize();
	}

	applyTheme(theme: Session["theme"]) {
		const set = () => Theming.setTheme(theme === "dark" || (theme === "auto" && darkQuery.matches) ? "sap_horizon_dark" : "sap_horizon");
		darkQuery.onchange = theme === "auto" ? set : null;
		set();
	}
}
