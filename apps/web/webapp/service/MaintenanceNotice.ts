import Localization from "sap/base/i18n/Localization";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import BusyIndicator from "sap/m/BusyIndicator";
import Dialog from "sap/m/Dialog";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import GlobalBusy from "sap/ui/core/BusyIndicator";
import type UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import type ODataModel from "sap/ui/model/odata/v4/ODataModel";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { maintenance, maintenanceTime, subscribeMaintenance } from "nexora/ui/service/maintenance";

/** Warnleiste vor einer Wartung (App.view.xml) und Wartefenster, solange sie läuft. Eingaben dahinter bleiben stehen. */
export function showMaintenance(owner: UIComponent) {
	const model = new JSONModel({ state: "none", message: "" });
	const text = (key: string, args?: string[]) => ((owner.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args)!;
	let wait: Dialog | undefined;
	owner.setModel(model, "maintenance");
	const show = () => {
		const m = maintenance();
		const message = m.state === "updated" ? text("mnt.updated") : m.at ? text("mnt.planned", [maintenanceTime(m.at, Localization.getLanguage())]) : text("mnt.soon");
		model.setData({ state: m.state, message: [message, m.text].filter(Boolean).join(" ") });
		if (m.state !== "now" && m.state !== "down") {
			if (!wait) return;
			const done = wait;
			wait = undefined;
			done.close();
			// Listen, deren Abruf in die Unterbrechung fiel, füllen sich wieder; offene Änderungen bleiben unberührt
			const data = owner.getModel() as ODataModel | undefined;
			if (data && !data.hasPendingChanges()) data.refresh();
			return;
		}
		const down = m.state === "down";
		if (wait?.data("down") === down) return;
		wait?.close();
		GlobalBusy.hide(); // läge sonst über dem Fenster
		const body = new Text({ text: text(down ? "mnt.downText" : "mnt.nowText") });
		wait = new Dialog({
			title: text(down ? "mnt.down" : "mnt.now"), type: "Message", state: down ? "Error" : "Warning", ariaDescribedBy: [body],
			closeOnNavigation: false,
			escapeHandler: (p: { reject: () => void }) => { p.reject(); },
			content: [new VBox({ renderType: "Bare", items: [body, new BusyIndicator({ text: "", size: "1.5rem" })] }).addStyleClass("nxStack")],
			afterClose: (e) => { if (wait === e.getSource()) wait = undefined; e.getSource().destroy(); }
		});
		wait.data("down", down);
		wait.open();
	};
	subscribeMaintenance(show);
}
