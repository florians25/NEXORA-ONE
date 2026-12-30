import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import type { FlowRow } from "../service/flowTree";

/**
 * Belegfluss als Baum: ein Beleg je Zeile, eingerückt unter dem, aus dem er entstanden ist. Texte kommen übersetzt vom Aufrufer.
 * @namespace nexora.web.control
 */
export default class FlowTree extends Control {
	static readonly metadata: MetadataOptions = {
		properties: { rows: { type: "object", defaultValue: null }, heads: { type: "object", defaultValue: null }, label: { type: "string", defaultValue: "" } }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, tree: FlowTree) {
			const rows = (tree.getProperty("rows") as FlowRow[] | null) ?? [], heads = (tree.getProperty("heads") as string[] | null) ?? [];
			rm.openStart("div", tree).class("nxFlow").attr("tabindex", "0").attr("role", "region").attr("aria-label", tree.getProperty("label") as string).openEnd();
			rm.openStart("table").attr("aria-label", tree.getProperty("label") as string).openEnd().openStart("thead").openEnd().openStart("tr").openEnd();
			heads.forEach((h, i) => { rm.openStart("th").attr("scope", "col"); if (i === heads.length - 1) rm.class("nxFlowEnd"); rm.openEnd().text(h).close("th"); });
			rm.close("tr").close("thead").openStart("tbody").openEnd();
			for (const r of rows) {
				rm.openStart("tr"); if (r.self) rm.class("nxFlowSelf").attr("aria-current", "true"); if (!r.readable) rm.class("nxFlowOff");
				rm.openEnd().openStart("th").attr("scope", "row").openEnd().openStart("div").class("nxFlowDoc").openEnd();
				for (const css of r.lead) rm.openStart("span").class("nxFlowLead").class(css).attr("aria-hidden", "true").openEnd().close("span");
				rm.openStart("span").class("nxFlowName").openEnd();
				if (r.href) rm.openStart("a").class("nxLink").attr("href", r.href).openEnd().text(r.name).close("a"); else rm.text(r.name);
				rm.openStart("span").class("nxHidden").openEnd().text(`, ${r.relation}`).close("span").close("span").close("div").close("th");
				rm.openStart("td").openEnd().text(r.title);
				if (r.quantities) rm.openStart("div").class("nxFlowMore").openEnd().text(r.quantities).close("div");
				rm.close("td");
				for (const v of [r.status, r.date]) rm.openStart("td").openEnd().text(v).close("td");
				rm.openStart("td").class("nxFlowEnd").openEnd().text(r.amount).close("td").close("tr");
			}
			rm.close("tbody").close("table").close("div");
		}
	};
}
