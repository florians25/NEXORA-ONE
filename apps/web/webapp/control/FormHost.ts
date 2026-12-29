import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

/**
 * Platz für Eingabeseiten im Inhaltsbereich. Die Seite darunter bleibt mit Filter und Bildlauf stehen, ist aber weder sichtbar noch erreichbar.
 * @namespace nexora.web.control
 */
export default class FormHost extends Control {
	static readonly metadata: MetadataOptions = {};
	static current: FormHost | undefined;
	private forms: Control[] = [];
	private at = { form: false, hash: "" };
	/** Eine geschlossene Eingabeseite lässt ihren Eintrag im Verlauf zurück; „Zurück“ soll darüber hinweggehen */
	private readonly skip = (event: PopStateEvent) => {
		const { form, hash } = this.at, now = !!(event.state as { nxForm?: boolean } | null)?.nxForm;
		this.at = { form: now, hash: window.location.hash };
		if (!this.forms.length && form && !now && hash === window.location.hash) history.back();
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, host: FormHost) {
			rm.openStart("div", host).class("nxFormHost");
			if (host.forms.length) rm.class("nxFormOpen");
			rm.openEnd();
			host.forms.forEach((form, i) => {
				rm.openStart("div").class("nxFormLayer");
				if (i < host.forms.length - 1) rm.class("nxFormBelow");
				rm.openEnd();
				rm.renderControl(form);
				rm.close("div");
			});
			rm.close("div");
		}
	};
	init() { window.addEventListener("popstate", this.skip); }
	onAfterRendering() { FormHost.current = this; }
	/** Neuer Eintrag im Verlauf für eine geöffnete Eingabeseite */
	enter() { history.pushState({ nxForm: true }, ""); this.at = { form: true, hash: window.location.hash }; }
	exit() { window.removeEventListener("popstate", this.skip); if (FormHost.current === this) FormHost.current = undefined; }
	show(form: Control) { if (!this.forms.includes(form)) { this.forms.push(form); this.invalidate(); } }
	hide(form: Control) { this.forms = this.forms.filter((f) => f !== form); this.invalidate(); }
	top(): Control | undefined { return this.forms.at(-1); }
}
