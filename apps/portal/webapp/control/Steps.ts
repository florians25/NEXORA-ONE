import Control from "sap/ui/core/Control";
import type RenderManager from "sap/ui/core/RenderManager";

/**
 * Fortschritt als geordnete Liste: erledigt, aktuell, offen. Der Zustand steht auch als Text für Vorleser.
 * @namespace nexora.portal.control
 */
export default class Steps extends Control {
	static readonly metadata = {
		properties: { steps: { type: "string[]", defaultValue: [] }, current: { type: "int", defaultValue: 0 }, label: { type: "string", defaultValue: "" }, doneText: { type: "string", defaultValue: "" } }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, control: Steps) {
			const current = control.getProperty("current") as number;
			rm.openStart("ol", control).class("porSteps").attr("aria-label", control.getProperty("label") as string).openEnd();
			(control.getProperty("steps") as string[]).forEach((text, i) => {
				rm.openStart("li").class(i < current ? "porStepDone" : i === current ? "porStepNow" : "porStepOpen");
				if (i === current) rm.attr("aria-current", "step");
				rm.openEnd();
				rm.openStart("span").class("porStepDot").attr("aria-hidden", "true").openEnd().text(i < current ? "✓" : String(i + 1)).close("span");
				rm.openStart("span").openEnd().text(text).close("span");
				if (i < current) rm.openStart("span").class("porHidden").openEnd().text(` (${control.getProperty("doneText") as string})`).close("span");
				rm.close("li");
			});
			rm.close("ol");
		}
	};
}
