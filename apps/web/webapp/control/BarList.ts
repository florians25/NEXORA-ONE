import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

export interface BarSegment { value: number; css: string; label: string }
export interface BarRow { key?: string; label: string; end?: string; segments: BarSegment[]; /** Wert auch bei nur einem Segment in den Balken schreiben, weil am Zeilenende etwas anderes steht */ inside?: boolean }

/**
 * Waagerechte, gestapelte Balken als echte Tabelle: Vorleseprogramme lesen die Werte je Spalte, Sehende die Balken.
 * Alle Zeilen haben dieselben Segmente in derselben Reihenfolge. Farben: nxFill* in style.css.
 * @namespace nexora.web.control
 */
export default class BarList extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** BarRow[] */
			rows: { type: "object", defaultValue: null },
			/** Beschreibung der Tabelle für Vorleseprogramme */
			caption: { type: "string", defaultValue: "" },
			/** Überschrift der ersten Spalte */
			rowHeader: { type: "string", defaultValue: "" },
			/** Überschrift der Spalte am Zeilenende */
			endHeader: { type: "string", defaultValue: "" },
			/** Jede Zeile füllt die volle Breite (Anteile statt Mengen) */
			share: { type: "boolean", defaultValue: false }
		},
		events: { rowPress: { parameters: { key: { type: "string" } } } }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, bars: BarList) {
			const rows = (bars.getProperty("rows") as BarRow[] | null) ?? [];
			const sum = (r: BarRow) => r.segments.reduce((n, s) => n + s.value, 0);
			const max = Math.max(1, ...rows.map(sum));
			const active = bars.hasListeners("rowPress");
			const legend = rows[0]?.segments ?? [];
			const hidden = (tag: "th" | "td", text: string) => { rm.openStart(tag).class("nxHidden"); if (tag === "th") rm.attr("scope", "col"); rm.openEnd().text(text).close(tag); };
			rm.openStart("div", bars).class("nxBars").openEnd();
			if (legend.length > 1) legendList(rm, legend);
			rm.openStart("table").openEnd();
			rm.openStart("caption").class("nxHidden").openEnd().text(bars.getProperty("caption") as string).close("caption");
			rm.openStart("thead").class("nxHidden").openEnd().openStart("tr").openEnd();
			rm.openStart("th").attr("scope", "col").openEnd().text(bars.getProperty("rowHeader") as string).close("th");
			for (const s of legend) rm.openStart("th").attr("scope", "col").openEnd().text(s.label).close("th");
			rm.openStart("th").attr("scope", "col").openEnd().text(bars.getProperty("endHeader") as string).close("th");
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			for (const row of rows) {
				const total = sum(row);
				rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd();
				if (active && row.key !== undefined) rm.openStart("button").attr("type", "button").attr("data-key", row.key).class("nxLink").openEnd().text(row.label).close("button");
				else rm.text(row.label);
				rm.close("th");
				for (const s of row.segments) hidden("td", String(s.value));
				rm.openStart("td").class("nxBarCell").attr("aria-hidden", "true").openEnd().openStart("div").class("nxBar").openEnd();
				for (const s of row.segments) {
					if (!s.value) continue;
					const width = (100 * s.value) / ((bars.getProperty("share") as boolean) ? total : max);
					rm.openStart("span").class(s.css).style("width", `${width}%`).attr("title", `${row.label} · ${s.label}: ${s.value}`).openEnd();
					// Bei nur einem Segment steht der Wert schon am Zeilenende
					if (width >= 8 && (legend.length > 1 || row.inside)) rm.text(String(s.value));
					rm.close("span");
				}
				rm.close("div").close("td");
				rm.openStart("td").class("nxBarEnd").openEnd().text(row.end ?? String(total)).close("td").close("tr");
			}
			rm.close("tbody").close("table").close("div");
		}
	};
	onclick(event: { target: HTMLElement }) {
		const key = event.target.closest?.("[data-key]")?.getAttribute("data-key");
		if (key !== null && key !== undefined) this.fireEvent("rowPress", { key });
	}
}

export function legendList(rm: RenderManager, items: { css: string; label: string }[]) {
	rm.openStart("div").class("nxLegend").attr("aria-hidden", "true").openEnd();
	for (const s of items) rm.openStart("span").openEnd().openStart("i").class(s.css).openEnd().close("i").text(s.label).close("span");
	rm.close("div");
}
