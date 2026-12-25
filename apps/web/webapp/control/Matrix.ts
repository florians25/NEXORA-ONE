import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

/** state: Error oder Success färbt den Text; die Bedeutung steht immer auch im Vorzeichen */
export interface MatrixCell { text: string; state?: string; press?: boolean; hint?: string }
export interface MatrixRow { key: string; name: string; detail?: string; level?: number; strong?: boolean; press?: boolean; cells: MatrixCell[] }
export interface MatrixColumn { key: string; name: string; press?: boolean; strong?: boolean }

/**
 * Dichte Zahlentabelle mit fester erster Spalte. Breite Tabellen rollen in sich, nicht die Seite. Zellen, Zeilen und Spaltenköpfe können zu Details führen.
 * @namespace nexora.web.control
 */
export default class Matrix extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** MatrixColumn[] */
			columns: { type: "object", defaultValue: null },
			/** MatrixRow[] */
			rows: { type: "object", defaultValue: null },
			caption: { type: "string", defaultValue: "" },
			rowHeader: { type: "string", defaultValue: "" },
			noDataText: { type: "string", defaultValue: "" }
		},
		events: { cellPress: { parameters: { row: { type: "string" }, column: { type: "string" } } }, rowPress: { parameters: { row: { type: "string" } } }, columnPress: { parameters: { column: { type: "string" } } } }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, matrix: Matrix) {
			const columns = (matrix.getProperty("columns") as MatrixColumn[] | null) ?? [], rows = (matrix.getProperty("rows") as MatrixRow[] | null) ?? [], get = (name: string) => matrix.getProperty(name) as string;
			// Eigene Kennung je Schaltfläche: So behält sie beim Neuzeichnen den Fokus
			const link = (id: string, text: string, row: string | null, column: string | null, label?: string) => {
				rm.openStart("button", `${matrix.getId()}-${id}`).class("nxLink").attr("type", "button");
				if (row !== null) rm.attr("data-row", row);
				if (column !== null) rm.attr("data-column", column);
				if (label) rm.attr("aria-label", label);
				rm.openEnd().text(text).close("button");
			};
			rm.openStart("div", matrix).class("nxMatrix");
			if (!rows.length) { rm.openEnd().openStart("p").openEnd().text(get("noDataText")).close("p").close("div"); return; }
			rm.attr("role", "region").attr("aria-label", get("caption")).attr("tabindex", "0").openEnd();
			rm.openStart("table").openEnd().openStart("caption").class("nxHidden").openEnd().text(get("caption")).close("caption").openStart("thead").openEnd().openStart("tr").openEnd();
			rm.openStart("th").attr("scope", "col").openEnd().text(get("rowHeader")).close("th");
			columns.forEach((c, i) => {
				rm.openStart("th").attr("scope", "col").openEnd();
				if (c.press) link(`c${i}`, c.name, null, c.key); else rm.text(c.name);
				rm.close("th");
			});
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			rows.forEach((r, n) => {
				rm.openStart("tr");
				if (r.strong) rm.class("nxMatrixSum");
				rm.openEnd().openStart("th").attr("scope", "row").openEnd().openStart("div").style("padding-inline-start", `${(r.level ?? 0) * 1.25}rem`).openEnd();
				if (r.press) link(`r${n}`, r.name, r.key, null); else rm.text(r.name);
				if (r.detail) rm.openStart("small").openEnd().text(r.detail).close("small");
				rm.close("div").close("th");
				r.cells.forEach((c, i) => {
					rm.openStart("td");
					if (c.state === "Error" || c.state === "Success") rm.class(`nxMatrix${c.state}`);
					if (columns[i]?.strong) rm.class("nxMatrixStrong");
					rm.openEnd();
					if (c.press) link(`${n}-${i}`, c.text, r.key, columns[i].key, `${r.name}, ${columns[i].name}: ${c.text}`); else rm.text(c.text);
					if (c.hint) rm.openStart("small").openEnd().text(c.hint).close("small");
					rm.close("td");
				});
				rm.close("tr");
			});
			rm.close("tbody").close("table").close("div");
		}
	};
	onclick(event: { target: HTMLElement }) {
		const source = event.target.closest?.("button");
		if (!source) return;
		const row = source.getAttribute("data-row"), column = source.getAttribute("data-column");
		if (row !== null && column !== null) this.fireEvent("cellPress", { row, column });
		else if (row !== null) this.fireEvent("rowPress", { row });
		else if (column !== null) this.fireEvent("columnPress", { column });
	}
}
