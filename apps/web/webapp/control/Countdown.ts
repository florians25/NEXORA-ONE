import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import DateFormat from "sap/ui/core/format/DateFormat";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";

/**
 * Laufende Frist mit Restzeit und Fortschritt. Der Server berechnet den Zeitpunkt in Geschäftszeit; hier wird nur die Uhrzeit bis dahin gezählt.
 * @namespace nexora.web.control
 */
export default class Countdown extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			label: { type: "string", defaultValue: "" },
			started: { type: "string", defaultValue: "" },
			due: { type: "string", defaultValue: "" },
			paused: { type: "string", defaultValue: "" },
			stopped: { type: "string", defaultValue: "" }
		}
	};
	private timer: ReturnType<typeof setTimeout> | undefined;

	/** Zustand, Text und verstrichener Anteil (0 bis 1) zum Zeitpunkt `now`. */
	status(now = Date.now()) {
		const at = (name: string) => { const v = this.getProperty(name) as string; return v ? new Date(v).getTime() : null; };
		const [started, due, paused, stopped] = [at("started"), at("due"), at("paused"), at("stopped")];
		const t = (key: string, args: string[] = []) => ((this.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args)!;
		if (due === null) return { css: "None", text: "–", share: 0, running: false };
		const share = started === null || due <= started ? 1 : Math.min(1, Math.max(0, ((stopped ?? paused ?? now) - started) / (due - started)));
		if (stopped !== null) return stopped > due ? { css: "Error", text: t("clock.stoppedLate"), share: 1, running: false } : { css: "Success", text: t("clock.stopped"), share, running: false };
		if (paused !== null) return { css: paused > due ? "Error" : "None", text: t(paused > due ? "clock.pausedLate" : "clock.paused"), share, running: false };
		const rest = Math.abs(due - now);
		const [d, h, m, s] = [Math.floor(rest / 86_400_000), Math.floor(rest / 3_600_000) % 24, Math.floor(rest / 60_000) % 60, Math.floor(rest / 1000) % 60];
		const span = d ? t("tk.spanDays", [String(d), String(h)]) : h ? t("tk.spanHours", [String(h), String(m)]) : t("tk.spanMinutes", [String(m), String(s).padStart(2, "0")]);
		return { css: now > due ? "Error" : rest < 3_600_000 ? "Warning" : "None", text: t(now > due ? "tk.late" : "tk.left", [span]), share, running: true, rest };
	}

	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, clock: Countdown) {
			const { css, text, share } = clock.status();
			const [label, due] = [clock.getProperty("label") as string, clock.getProperty("due") as string];
			const dueText = due ? DateFormat.getDateTimeInstance({ style: "medium/short" }).format(new Date(due)) : "";
			rm.openStart("div", clock).class("nxClock").class(`nxClock${css}`).openEnd();
			rm.openStart("span").class("nxClockLabel").openEnd().text(label).close("span");
			rm.openStart("span").class("nxClockText").openEnd().text(text).close("span");
			rm.openStart("div").class("nxMeter").attr("role", "progressbar").attr("aria-label", label).attr("aria-valuemin", 0).attr("aria-valuemax", 100).attr("aria-valuenow", Math.round(share * 100)).attr("aria-valuetext", text).openEnd();
			rm.openStart("div").style("width", `${share * 100}%`).openEnd().close("div").close("div");
			rm.openStart("span").class("nxClockDue").openEnd().text(dueText).close("span");
			rm.close("div");
		}
	};
	onAfterRendering() {
		clearTimeout(this.timer);
		const { running, rest = 0 } = this.status();
		// Sekundengenau nur in der letzten Stunde
		if (running) this.timer = setTimeout(() => this.invalidate(), rest < 3_600_000 ? 1000 : 30_000);
	}
	exit() { clearTimeout(this.timer); }
}
