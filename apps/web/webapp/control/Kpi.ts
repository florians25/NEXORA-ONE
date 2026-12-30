import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

/**
 * Kennzahl als Schaltfläche: Bezeichnung, Wert, Zusatz. Ohne Ereignis `press` nur Anzeige.
 * @namespace nexora.web.control
 */
export default class Kpi extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			label: { type: "string", defaultValue: "" },
			value: { type: "string", defaultValue: "" },
			hint: { type: "string", defaultValue: "" },
			/** None, Error, Warning oder Success; die Bedeutung steht immer auch in Bezeichnung oder Zusatz */
			state: { type: "string", defaultValue: "None" },
			/** Schalter statt Sprung: true oder false; leer lassen, wenn der Klick nur weiterführt */
			selected: { type: "string", defaultValue: "" }
		},
		events: { press: {} }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, kpi: Kpi) {
			const get = (name: string) => kpi.getProperty(name) as string;
			const active = kpi.hasListeners("press");
			rm.openStart(active ? "button" : "div", kpi).class("nxKpi").class(`nxKpi${get("state")}`);
			if (active) rm.attr("type", "button");
			if (active && get("selected")) rm.attr("aria-pressed", get("selected"));
			rm.openEnd();
			for (const [name, css] of [["label", "nxKpiLabel"], ["value", "nxKpiValue"], ["hint", "nxKpiHint"]]) {
				if (name === "hint" && !get(name)) continue;
				// Leerzeichen trennt die Teile im vorgelesenen Namen
				rm.openStart("span").class(css).openEnd().text(`${get(name) || "–"} `).close("span");
			}
			rm.close(active ? "button" : "div");
		}
	};
	onclick() { this.fireEvent("press"); }
}
