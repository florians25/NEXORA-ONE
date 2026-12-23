import type { Button$PressEvent } from "sap/m/Button";
import type { Panel$ExpandEvent } from "sap/m/Panel";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type { ToggleButton$PressEvent } from "sap/m/ToggleButton";
import type Context from "sap/ui/model/Context";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const K = "/api/v1/knowledge";

/**
 * Hilfe als Fragen und Antworten: der Artikel klappt an Ort und Stelle auf und wird erst dann geladen.
 * @namespace nexora.portal.controller
 */
export default class Knowledge extends PortalController {
	onInit() {
		this.page("knowledge", async () => {
			const { q = "", category = "" } = this.query;
			const [home, found] = await Promise.all([
				request<{ categories: { id: string; name: string; count: number }[] }>("GET", `${K}/home`),
				request<{ value: object[] }>("GET", `${K}/search?${new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}) }).toString()}`)
			]);
			const n = found.value.length;
			return {
				q, category, value: found.value.map((a) => ({ ...a, html: "", expanded: false, answered: false })),
				categories: [{ id: "", text: this.text("por.show.all"), selected: !category }, ...home.categories.filter((c) => c.count > 0).map((c) => ({ id: c.id, text: c.name, selected: c.id === category }))],
				found: n ? this.text(n === 1 ? "por.foundOne" : "por.found", [String(n)]) : this.text("por.foundNone")
			};
		});
	}
	private filter(values: Record<string, string>) {
		const { q, category } = { ...(this.json("m").getData() as { q: string; category: string }), ...values };
		this.router().navTo("knowledge", { "?query": { ...(q ? { q } : {}), ...(category ? { category } : {}) } }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.filter({ q: (event.getParameter("query") ?? "").trim() }); }
	onCategory(event: ToggleButton$PressEvent) {
		const id = event.getSource().getBindingContext("m")!.getProperty("id") as string;
		// Der Zustand der Schalter folgt der Adresse, nicht dem Klick
		const model = this.json("m");
		model.setProperty("/categories", (model.getProperty("/categories") as { id: string }[]).map((c) => ({ ...c, selected: c.id === id })));
		this.filter({ category: id });
	}
	async onExpand(event: Panel$ExpandEvent) {
		if (!event.getParameter("expand")) return;
		const context = event.getSource().getBindingContext("m")!;
		if (context.getProperty("html")) return;
		const path = context.getPath();
		try {
			const { html } = await request<{ html: string }>("GET", `${K}/articles/${context.getProperty("id") as string}`);
			this.json("m").setProperty(`${path}/html`, html);
		} catch (e) { this.json("m").setProperty(`${path}/expanded`, false); this.showError(e); }
	}
	private async vote(context: Context, helpful: boolean) {
		const id = context.getProperty("id") as string;
		if (await this.run(() => request("POST", `${K}/articles/${id}/feedback`, { helpful }))) this.json("m").setProperty(`${context.getPath()}/answered`, true);
	}
	onYes(event: Button$PressEvent) { void this.vote(event.getSource().getBindingContext("m")!, true); }
	onNo(event: Button$PressEvent) { void this.vote(event.getSource().getBindingContext("m")!, false); }
	onReport() { this.router().navTo("ticketNew"); }
}
