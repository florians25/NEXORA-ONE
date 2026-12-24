import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

export interface LoadRow { id: string; name: string; cells: { text: string; detail: string; css: string; label: string }[] }

/**
 * Auslastung je Person und Woche als Tabelle. Jede Zelle ist eine Schaltfläche; Überlast steht auch als Text darin.
 * @namespace nexora.web.control
 */
export default class LoadTable extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** LoadRow[] */
			rows: { type: "object", defaultValue: null },
			/** Überschriften der Wochen */
			weeks: { type: "object", defaultValue: null },
			caption: { type: "string", defaultValue: "" },
			rowHeader: { type: "string", defaultValue: "" }
		},
		events: { cellPress: { parameters: { id: { type: "string" }, index: { type: "int" } } } }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, load: LoadTable) {
			const rows = (load.getProperty("rows") as LoadRow[] | null) ?? [], weeks = (load.getProperty("weeks") as string[] | null) ?? [];
			rm.openStart("div", load).class("prjLoad").openEnd();
			if (rows.length) {
				rm.openStart("table").openEnd().openStart("caption").class("nxHidden").openEnd().text(load.getProperty("caption") as string).close("caption").openStart("thead").openEnd().openStart("tr").openEnd();
				for (const text of [load.getProperty("rowHeader") as string, ...weeks]) rm.openStart("th").attr("scope", "col").openEnd().text(text).close("th");
				rm.close("tr").close("thead").openStart("tbody").openEnd();
				for (const r of rows) {
					rm.openStart("tr").openEnd().openStart("th").attr("scope", "row").openEnd().text(r.name).close("th");
					r.cells.forEach((c, i) => {
						rm.openStart("td").openEnd().openStart("button", `${load.getId()}-${r.id}-${i}`).attr("type", "button").attr("data-person", r.id).attr("data-index", String(i)).attr("aria-label", c.label).class(c.css).openEnd();
						rm.openStart("strong").openEnd().text(c.text).close("strong").openStart("span").openEnd().text(c.detail).close("span").close("button").close("td");
					});
					rm.close("tr");
				}
				rm.close("tbody").close("table");
			}
			rm.close("div");
		}
	};
	onclick(event: { target: HTMLElement }) {
		const cell = event.target.closest?.("[data-person]");
		if (cell) this.fireEvent("cellPress", { id: cell.getAttribute("data-person"), index: Number(cell.getAttribute("data-index")) });
	}
}
