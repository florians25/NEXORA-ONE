import type { IconTabHeader$SelectEvent } from "sap/m/IconTabHeader";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import searchFormatter, { scanRoute, target, type Hit, type Results } from "../model/searchFormatter";
import { request } from "../service/Api";
import { resolveScan } from "nexora/ui/service/scan";
import BaseController from "./BaseController";

const ALL = "all", OVERVIEW = 10, DETAIL = 100;

/**
 * Ergebnisse der globalen Suche. Begriff und Art stehen in der Adresse, damit „Zurück“ aus einem Treffer hierher führt.
 * @namespace nexora.web.controller
 */
export default class Search extends BaseController {
	sf = searchFormatter;
	private overview: Results | undefined;
	private last = "";
	private turn = 0;

	onInit() {
		this.setJson("s", { q: "", term: "", type: ALL, tabs: [], rows: [], note: "", busy: false });
		this.router().getRoute("search")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { q, type } = ((event.getParameter("arguments") as { "?query"?: { q?: string; type?: string } })["?query"]) ?? {};
			void this.show((q ?? "").trim(), type ?? ALL);
		});
	}
	private async show(q: string, type: string) {
		const run = ++this.turn, model = this.json("s");
		this.patch(model, { q, term: q, type, note: "", ...(q === this.last ? {} : { rows: [], tabs: [] }) });
		if (q.length < 2) { this.overview = undefined; this.last = ""; this.patch(model, { rows: [], tabs: [], busy: false }); return; }
		model.setProperty("/busy", true);
		try {
			const fetch = (query: Record<string, string>) => request<Results>("GET", `/api/v1/search?${new URLSearchParams({ q, ...query }).toString()}`);
			// Beim Wechsel der Art bleiben die Anzahlen stehen; nachgeladen wird nur, was die Übersicht nicht schon vollständig zeigt
			const overview = q === this.last && this.overview ? this.overview : await fetch({ top: String(OVERVIEW) });
			const group = overview.groups.find((g) => g.type === type);
			const detail = type !== ALL && group?.more ? await fetch({ type, top: String(DETAIL) }) : overview;
			if (run !== this.turn) return;
			this.overview = overview; this.last = q;
			const count = (g: { count: number; more: boolean }) => (g.more ? this.text("search.more", [String(g.count)]) : String(g.count));
			const shown = overview.groups.some((g) => g.type === type) ? type : ALL;
			this.patch(model, {
				type: shown,
				tabs: overview.groups.length ? [{ key: ALL, text: this.text("view.all"), count: "" }, ...overview.groups.map((g) => ({ key: g.type, text: this.text(`search.type.${g.type}`), count: count(g) }))] : [],
				rows: detail.value.filter((h) => shown === ALL || h.type === shown),
				note: shown !== ALL && detail.groups[0]?.more && detail !== overview ? this.text("search.refine", [String(DETAIL)]) : shown === ALL && overview.groups.some((g) => g.more) ? this.text("search.overview", [String(OVERVIEW)]) : ""
			});
		} catch (e) { if (run === this.turn) this.showError(e); }
		if (run === this.turn) model.setProperty("/busy", false);
	}
	private go(q: string, type: string, replace: boolean) { this.router().navTo("search", { "?query": { q, ...(type === ALL ? {} : { type }) } }, replace); }
	async onSearch(event: SearchField$SearchEvent) {
		if (event.getParameter("clearButtonPressed")) return;
		const q = event.getParameter("query")!.trim(), hit = await resolveScan(q).catch(() => undefined);
		if (hit) this.router().navTo(scanRoute(hit.type), { id: hit.id }); else this.go(q, ALL, false);
	}
	onType(event: IconTabHeader$SelectEvent) { this.go(this.json("s").getProperty("/term") as string, event.getParameter("key")!, true); }
	onOpen(event: ListItemBase$PressEvent) { const { route, id } = target(event.getSource().getBindingContext("s")!.getObject() as Hit); this.router().navTo(route, { id }); }
}
