import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

export interface PeriodCell { span: number; state: "billed" | "due" | "open" | "none"; text: string }
export interface PeriodRow { label: string; cells: PeriodCell[] }

const SIGN = { billed: "✓", due: "!", open: "·", none: "" };

/**
 * Periodenkalender: je Position eine Zeile, je Monat eine Spalte. Echte Tabelle; der Zustand steht als Zeichen und als Text, nie nur als Farbe.
 * @namespace nexora.web.control
 */
export default class ContractPeriods extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** string[]: Beschriftung je Monat */
			months: { type: "object", defaultValue: null },
			/** Spalte des laufenden Monats */
			current: { type: "int", defaultValue: -1 },
			/** PeriodRow[] */
			rows: { type: "object", defaultValue: null },
			caption: { type: "string", defaultValue: "" },
			rowHeader: { type: "string", defaultValue: "" },
			/** { billed, due, open }: Bezeichnungen der Zustände */
			legend: { type: "object", defaultValue: null }
		}
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, grid: ContractPeriods) {
			const months = (grid.getProperty("months") as string[] | null) ?? [];
			const rows = (grid.getProperty("rows") as PeriodRow[] | null) ?? [];
			const legend = (grid.getProperty("legend") as Record<string, string> | null) ?? {};
			const current = grid.getProperty("current") as number;
			const caption = grid.getProperty("caption") as string;
			rm.openStart("div", grid).class("conPeriods").openEnd();
			rm.openStart("div").class("nxLegend").attr("aria-hidden", "true").openEnd();
			for (const state of ["billed", "due", "open"] as const) rm.openStart("span").openEnd().openStart("i").class("conCell").class(`conCell-${state}`).openEnd().text(SIGN[state]).close("i").text(legend[state] ?? "").close("span");
			rm.close("div");
			// Waagerecht scrollbar, deshalb per Tastatur erreichbar
			rm.openStart("div").class("conScroll").attr("tabindex", "0").attr("role", "region").attr("aria-label", caption).openEnd();
			rm.openStart("table").openEnd().openStart("caption").class("nxHidden").openEnd().text(caption).close("caption").openStart("thead").openEnd().openStart("tr").openEnd();
			rm.openStart("th").attr("scope", "col").openEnd().text(grid.getProperty("rowHeader") as string).close("th");
			months.forEach((m, i) => {
				rm.openStart("th").attr("scope", "col");
				if (i === current) rm.class("conNow").attr("aria-current", "date");
				rm.openEnd().text(m).close("th");
			});
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			for (const row of rows) {
				rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd().text(row.label).close("th");
				for (const cell of row.cells) {
					rm.openStart("td").attr("colspan", String(cell.span));
					if (cell.text) rm.attr("title", cell.text);
					rm.openEnd();
					if (cell.state !== "none") {
						rm.openStart("span").class("conCell").class(`conCell-${cell.state}`).attr("aria-hidden", "true").openEnd().text(SIGN[cell.state]).close("span");
						rm.openStart("span").class("nxHidden").openEnd().text(cell.text).close("span");
					}
					rm.close("td");
				}
				rm.close("tr");
			}
			rm.close("tbody").close("table").close("div").close("div");
		}
	};
}
