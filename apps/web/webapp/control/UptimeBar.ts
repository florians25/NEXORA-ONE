import { uptimeLevel, uptimePercent } from "nexora/ui/model/uptime";
import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import formatter from "../model/formatter";

export interface UptimeDay { day: string; percent: number | null }

/**
 * Verfügbarkeit je Tag als schmale Säulen. Höhe und Farbe sagen dasselbe; Tage mit Ausfall stehen zusätzlich als aufklappbare Tabelle bereit.
 * @namespace nexora.web.control
 */
export default class UptimeBar extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** UptimeDay[] */
			days: { type: "object", defaultValue: null },
			/** Zusammenfassung für Vorleseprogramme */
			label: { type: "string", defaultValue: "" },
			/** Kurzer Text zwischen Anfang und Ende, etwa der Gesamtwert */
			middle: { type: "string", defaultValue: "" },
			from: { type: "string", defaultValue: "" },
			to: { type: "string", defaultValue: "" },
			unmeasured: { type: "string", defaultValue: "" },
			tableText: { type: "string", defaultValue: "" },
			dayHeader: { type: "string", defaultValue: "" },
			percentHeader: { type: "string", defaultValue: "" }
		}
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, bar: UptimeBar) {
			const days = (bar.getProperty("days") as UptimeDay[] | null) ?? [], get = (name: string) => bar.getProperty(name) as string, lang = document.documentElement.lang || "de";
			const bad = days.filter((d) => d.percent !== null && d.percent < 100).reverse();
			rm.openStart("div", bar).class("nxDays").openEnd();
			rm.openStart("div").class("nxUptime").attr("role", "img").attr("aria-label", get("label")).openEnd();
			for (const d of days) rm.openStart("span").class(`nxUptime-${uptimeLevel(d.percent)}`).attr("title", `${formatter.day(d.day)}: ${d.percent === null ? get("unmeasured") : uptimePercent(d.percent, lang)}`).openEnd().close("span");
			rm.close("div").openStart("div").class("nxUptimeAxis").attr("aria-hidden", "true").openEnd();
			for (const text of [get("from"), get("middle"), get("to")]) rm.openStart("span").openEnd().text(text).close("span");
			rm.close("div");
			if (bad.length) {
				rm.openStart("details").openEnd().openStart("summary").openEnd().text(`${get("tableText")} (${bad.length})`).close("summary");
				rm.openStart("table").class("nxDataTable").openEnd().openStart("thead").openEnd().openStart("tr").openEnd();
				for (const h of [get("dayHeader"), get("percentHeader")]) rm.openStart("th").attr("scope", "col").openEnd().text(h).close("th");
				rm.close("tr").close("thead").openStart("tbody").openEnd();
				for (const d of bad) rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd().text(formatter.day(d.day)).close("th").openStart("td").openEnd().text(uptimePercent(d.percent, lang)).close("td").close("tr");
				rm.close("tbody").close("table").close("details");
			}
			rm.close("div");
		}
	};
}
