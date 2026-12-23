import type Control from "sap/ui/core/Control";
import SelectionPanel from "sap/m/p13n/SelectionPanel";
import Popup from "sap/m/p13n/Popup";
import type BaseController from "../controller/BaseController";

export interface Choice { name: string; label: string; visible: boolean }

/** Dialog zum Ein-, Ausblenden und Umsortieren (Maus, Tastatur und Schaltflächen). `reset` stellt den Auslieferungszustand her. */
export function arrange(owner: BaseController, source: Control, title: string, items: Choice[], done: (items: Choice[]) => void, reset: () => void) {
	const panel = new SelectionPanel({ title, showHeader: true, enableCount: true });
	panel.setP13nData(items.map((i) => ({ ...i })) as never);
	const popup = new Popup({
		title, mode: "Dialog",
		reset: () => { reset(); popup.destroy(); },
		close: (event) => {
			const accepted = event.getParameter("reason") === "Ok";
			const data = panel.getP13nData(false) as unknown as Choice[];
			// Erst nach dem Schließen aufräumen, sonst verliert der Dialog seinen Fokus-Rücksprung
			setTimeout(() => popup.destroy());
			if (accepted) done(data);
		}
	});
	popup.addPanel(panel as never);
	owner.getView()!.addDependent(popup);
	popup.open(source, { contentWidth: "28rem", contentHeight: "34rem", enableReset: true } as never);
}
