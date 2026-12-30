import Log from "sap/base/Log";
import Localization from "sap/base/i18n/Localization";
import Device from "sap/ui/Device";
import UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import ODataModel from "sap/ui/model/odata/v4/ODataModel";
import type { Session } from "./model/types";
import { applyTheme } from "nexora/ui/service/theme";
import { portalAddress, takeInvite, takeSso } from "nexora/ui/service/entry";
import { startMaintenance } from "nexora/ui/service/maintenance";
import { installStepUp } from "nexora/ui/service/stepUp";
import { ApiError, request } from "./service/Api";
import { showMaintenance } from "./service/MaintenanceNotice";
import { keepDialogFocus } from "./service/dialogFocus";
import { nameSuggestionLists } from "./service/suggestions";
import { pageFailed } from "./service/pageFailed";
import { tidyPages } from "./service/tidyPages";

/**
 * @namespace nexora.web
 */
export default class Component extends UIComponent {
	public static metadata = { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] };

	init(): void {
		super.init();
		showMaintenance(this);
		nameSuggestionLists();
		keepDialogFocus();
		// Größere Bedienflächen für die Arbeit mit dem Finger
		if (Device.system.phone) document.body.classList.replace("sapUiSizeCompact", "sapUiSizeCozy");
		this.start().catch((e: unknown) => {
			Log.error("Start fehlgeschlagen", e as Error);
			void this.getTargets()!.display("startFailed");
		});
		// Eine Seite lässt sich nicht laden: Fehlerseite statt leerer Fläche. OpenUI5 meldet das nur im Protokoll.
		Log.addLogListener({ __implements__sap_base_Log_Listener: true, onLogEntry: (entry) => {
			if (entry.message.startsWith("The following error occurred while displaying routing target") && !entry.message.includes("'failed'")) void pageFailed(this, entry.message);
		} });
	}

	private async start() {
		const invite = takeInvite();
		if (invite) {
			applyTheme("auto");
			this.setModel(new JSONModel({ token: invite }), "invite");
			await this.rootControlLoaded();
			void this.getTargets()!.display("invite");
			return;
		}
		let session: Session;
		try {
			session = await request<Session>("GET", "/api/v1/me");
		} catch (e) {
			applyTheme("auto");
			this.setModel(new JSONModel({ unavailable: !(e instanceof ApiError && e.status === 401), message: "" }), "login");
			await this.rootControlLoaded();
			void this.getTargets()!.display("login");
			void startMaintenance(false);
			return;
		}
		// Bequemlichkeit, keine Grenze: was Externe sehen dürfen, entscheidet der Server
		if (session.external) { window.location.replace(portalAddress(window.location.hash).replace("/portal/", `/portal/${/^\?sso=\w+$/.exec(window.location.search)?.[0] ?? ""}`)); return; }
		const returned = takeSso();
		Localization.setLanguage(session.language);
		document.documentElement.lang = session.language;
		applyTheme(session.theme);
		this.setModel(new JSONModel({
			...session,
			can: Object.fromEntries(session.permissions.map((p) => [p.replace(".", "_"), true]))
		}), "session");
		installStepUp(this, returned);
		if (session.mfaEnroll) {
			await this.rootControlLoaded();
			void this.getTargets()!.display("enroll");
			return;
		}
		// Erst nach der Anmeldung anlegen, damit keine Anfrage ohne Sitzung hinausgeht
		this.setModel(new ODataModel({ serviceUrl: "/odata/v4/", operationMode: "Server", autoExpandSelect: true, earlyRequests: true }));
		await this.rootControlLoaded();
		this.getRouter().attachBypassed(() => void this.getTargets()!.display("notFound"));
		tidyPages();
		this.getRouter().initialize();
		void startMaintenance(true);
	}
}
