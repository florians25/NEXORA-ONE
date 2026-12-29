import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import { legendList } from "./BarList";

/** css: nxFill1 oder nxFill2 (Legende), line: ctlLine1 oder ctlLine2; texts sind die genauen, formatierten Werte */
export interface TrendSeries { css: string; line: string; label: string; /** null: kein Wert, die Linie hat dort eine Lücke */
	values: (number | null)[]; texts: string[] }

const TOP = 14, BASE = 170, HEIGHT = 196;
/** Glatte Achse, die null einschließt */
export function axis(values: number[]): number[] {
	const low = Math.min(0, ...values), high = Math.max(0, ...values), span = Math.max(1, high - low);
	const raw = span / 4, power = 10 ** Math.floor(Math.log10(raw)), step = Math.max(1, [1, 2, 5, 10].map((n) => n * power).find((n) => n >= raw)!);
	const from = Math.floor(low / step), to = Math.ceil(high / step);
	return Array.from({ length: Math.max(1, to - from) + 1 }, (_, i) => (from + i) * step);
}

/**
 * Verlauf als Linien für bis zu zwei Reihen derselben Einheit, auch unter null. SVG ohne Skalierung, damit die Schrift lesbar bleibt; genaue Werte je Punkt und als Tabelle.
 * @namespace nexora.web.control
 */
export default class TrendLines extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** string[]: Beschriftung je Punkt */
			labels: { type: "object", defaultValue: null },
			/** TrendSeries[] */
			series: { type: "object", defaultValue: null },
			caption: { type: "string", defaultValue: "" },
			rowHeader: { type: "string", defaultValue: "" },
			tableText: { type: "string", defaultValue: "" }
		}
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, chart: TrendLines) {
			const labels = (chart.getProperty("labels") as string[] | null) ?? [], series = (chart.getProperty("series") as TrendSeries[] | null) ?? [], get = (name: string) => chart.getProperty(name) as string;
			const ticks = axis(series.flatMap((s) => s.values).filter((v) => v !== null)), low = ticks[0], high = ticks.at(-1)!, count = Math.max(1, labels.length);
			const y = (v: number) => BASE - ((BASE - TOP) * (v - low)) / (high - low || 1), x = (i: number) => `${((i + 0.5) * 100) / count}%`;
			const line = (css: string, x1: string, y1: number, x2: string, y2: number) => rm.openStart("line").class(css).attr("x1", x1).attr("y1", y1).attr("x2", x2).attr("y2", y2).openEnd().close("line");
			rm.openStart("div", chart).class("nxDays").class("ctlTrend").openEnd();
			if (series.length > 1) legendList(rm, series);
			rm.openStart("svg").attr("width", "100%").attr("height", HEIGHT).attr("aria-hidden", "true").attr("focusable", "false").openEnd();
			for (const v of ticks) {
				line(v === 0 ? "ctlZero" : "nxGridLine", "0%", y(v), "100%", y(v));
				rm.openStart("text").attr("x", -6).attr("y", y(v) + 4).attr("text-anchor", "end").openEnd().text(v.toLocaleString(document.documentElement.lang || "de")).close("text");
			}
			const every = Math.ceil(count / 6);
			labels.forEach((label, i) => {
				if ((count - 1 - i) % every === 0) rm.openStart("text").attr("x", x(i)).attr("y", HEIGHT - 6).attr("text-anchor", "middle").openEnd().text(label).close("text");
			});
			for (const s of series) s.values.forEach((v, i) => { const before = i ? s.values[i - 1] : null; if (v !== null && before !== null) line(s.line, x(i - 1), y(before), x(i), y(v)); });
			labels.forEach((label, i) => {
				rm.openStart("g").class("nxDay").openEnd().openStart("title").openEnd().text([label, ...series.map((s) => `${s.label}: ${s.texts[i]}`)].join("\n")).close("title");
				rm.openStart("rect").class("nxDayHit").attr("x", `${(i * 100) / count}%`).attr("y", 0).attr("width", `${100 / count}%`).attr("height", BASE).openEnd().close("rect");
				// Bei sehr vielen Punkten trägt die Linie; ein Kreis bleibt nur, wo sonst nichts zu sehen wäre
				for (const s of series) if (s.values[i] !== null && (count <= 48 || ((s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null))) rm.openStart("circle").class(s.css).class("ctlDot").attr("cx", x(i)).attr("cy", y(s.values[i]!)).attr("r", count > 14 ? 2.5 : 4).openEnd().close("circle");
				rm.close("g");
			});
			rm.close("svg").openStart("details").openEnd().openStart("summary").openEnd().text(get("tableText")).close("summary");
			rm.openStart("table").class("nxDataTable").openEnd().openStart("caption").openEnd().text(get("caption")).close("caption").openStart("thead").openEnd().openStart("tr").openEnd();
			for (const h of [get("rowHeader"), ...series.map((s) => s.label)]) rm.openStart("th").attr("scope", "col").openEnd().text(h).close("th");
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			labels.forEach((label, i) => {
				rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd().text(label).close("th");
				for (const s of series) rm.openStart("td").openEnd().text(s.texts[i]).close("td");
				rm.close("tr");
			});
			rm.close("tbody").close("table").close("details").close("div");
		}
	};
}
