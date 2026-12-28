import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import { legendList } from "./BarList";

export interface DaySeries { css: string; label: string; values: number[] }

const HEIGHT = 150, TOP = 14, BASE = 126;

/**
 * Säulen je Tag, Woche oder Monat für bis zu zwei Reihen, als SVG ohne Skalierung (Schrift bleibt lesbar). Die Werte stehen zusätzlich als aufklappbare Tabelle bereit.
 * @namespace nexora.web.control
 */
export default class DayBars extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** string[]: Beschriftung je Säulengruppe */
			days: { type: "object", defaultValue: null },
			/** DaySeries[] */
			series: { type: "object", defaultValue: null },
			caption: { type: "string", defaultValue: "" },
			dayHeader: { type: "string", defaultValue: "" },
			tableText: { type: "string", defaultValue: "" }
		}
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, chart: DayBars) {
			const days = (chart.getProperty("days") as string[] | null) ?? [];
			const series = (chart.getProperty("series") as DaySeries[] | null) ?? [];
			const highest = Math.max(1, ...series.flatMap((s) => s.values));
			// Achse endet auf einer glatten, geraden Zahl: die Mittellinie ist dann ebenfalls ganzzahlig
			const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000].find((n) => n * 2 >= highest) ?? Math.ceil(highest / 2);
			const max = step * 2;
			const y = (v: number) => BASE - ((BASE - TOP) * v) / max;
			const at = (i: number, part: number) => `${6 + ((i + part) * 94) / Math.max(1, days.length)}%`;
			const text = (x: string, yy: number, anchor: string, content: string) =>
				rm.openStart("text").attr("x", x).attr("y", yy).attr("text-anchor", anchor).openEnd().text(content).close("text");

			rm.openStart("div", chart).class("nxDays").openEnd();
			legendList(rm, series);
			rm.openStart("svg").attr("width", "100%").attr("height", HEIGHT).attr("aria-hidden", "true").attr("focusable", "false").openEnd();
			for (const v of [0, step, max]) {
				rm.openStart("line").class("nxGridLine").attr("x1", "5%").attr("x2", "100%").attr("y1", y(v)).attr("y2", y(v)).openEnd().close("line");
				text("4%", y(v) + 4, "end", String(v));
			}
			days.forEach((day, i) => {
				rm.openStart("g").class("nxDay").openEnd();
				rm.openStart("title").openEnd().text([day, ...series.map((s) => `${s.label}: ${s.values[i]}`)].join("\n")).close("title");
				rm.openStart("rect").class("nxDayHit").attr("x", at(i, 0)).attr("y", 0).attr("width", `${94 / days.length}%`).attr("height", BASE).openEnd().close("rect");
				series.forEach((s, n) => {
					if (s.values[i]) rm.openStart("rect").class(s.css).attr("x", at(i, 0.16 + n * 0.36)).attr("y", y(s.values[i])).attr("width", `${(94 / days.length) * 0.32}%`).attr("height", BASE - y(s.values[i])).attr("rx", 2).openEnd().close("rect");
				});
				rm.close("g");
				if ((days.length - 1 - i) % Math.ceil(days.length / 7) === 0) text(at(i, 0.5), HEIGHT - 6, "middle", day);
			});
			rm.close("svg");
			rm.openStart("details").openEnd().openStart("summary").openEnd().text(chart.getProperty("tableText") as string).close("summary");
			rm.openStart("table").class("nxDataTable").openEnd().openStart("caption").openEnd().text(chart.getProperty("caption") as string).close("caption");
			rm.openStart("thead").openEnd().openStart("tr").openEnd();
			for (const h of [chart.getProperty("dayHeader") as string, ...series.map((s) => s.label)]) rm.openStart("th").attr("scope", "col").openEnd().text(h).close("th");
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			days.forEach((day, i) => {
				rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd().text(day).close("th");
				for (const s of series) rm.openStart("td").openEnd().text(String(s.values[i])).close("td");
				rm.close("tr");
			});
			rm.close("tbody").close("table").close("details").close("div");
		}
	};
}
