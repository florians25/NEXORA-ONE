import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import Control from "sap/ui/core/Control";

/** Auswirkung (Zeile) mal Eintrittswahrscheinlichkeit (Spalte); wie RISK_MATRIX in @nexora/domain, die der Server verbindlich anwendet. */
const RISK = [1, 1, 2, 1, 2, 3, 2, 3, 3];
const CSS = ["", "nxFillBad", "nxFillWait", "nxFillGood"];

/**
 * Risikomatrix als echte Tabelle; das zutreffende Feld ist umrandet und zusätzlich beschriftet.
 * @namespace nexora.web.control
 */
export default class RiskMatrix extends Control {
	static readonly metadata: MetadataOptions = { properties: { impact: { type: "int", defaultValue: 0 }, likelihood: { type: "int", defaultValue: 0 } } };
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, control: RiskMatrix) {
			const bundle = (control.getModel("i18n") as ResourceModel | undefined)?.getResourceBundle() as ResourceBundle | undefined;
			const text = (key: string) => bundle?.getText(key) ?? "";
			const impact = control.getProperty("impact") as number, likelihood = control.getProperty("likelihood") as number;
			rm.openStart("table", control).class("itmMatrix").openEnd();
			rm.openStart("caption").class("nxHidden").openEnd().text(text("itm.riskMatrix")).close("caption");
			rm.openStart("thead").openEnd().openStart("tr").openEnd().openStart("th").attr("scope", "col").openEnd().text(`${text("itm.impactShort")} / ${text("itm.likelihoodShort")}`).close("th");
			for (const l of [1, 2, 3]) rm.openStart("th").attr("scope", "col").openEnd().text(text(`itm.level.${l}`)).close("th");
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			for (const i of [1, 2, 3]) {
				rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd().text(text(`itm.level.${i}`)).close("th");
				for (const l of [1, 2, 3]) {
					const risk = RISK[(i - 1) * 3 + l - 1], here = i === impact && l === likelihood;
					rm.openStart("td").class(CSS[risk]);
					if (here) rm.class("itmHere").attr("aria-current", "true");
					rm.openEnd().text(text(`itm.level.${risk}`)).close("td");
				}
				rm.close("tr");
			}
			rm.close("tbody").close("table");
		}
	};
}
