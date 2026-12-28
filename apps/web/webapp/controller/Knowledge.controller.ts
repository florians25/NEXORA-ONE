import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { request } from "../service/Api";
import BaseController from "./BaseController";

interface Home { categories: { id: string; name: string; count: number }[]; recent: object[]; helpful: object[]; editorial: object | null }

/**
 * @namespace nexora.web.controller
 */
export default class Knowledge extends BaseController {
	private query: Record<string, string> = {};

	onInit() {
		this.setJson("m", { q: "", category: "", searching: false, loading: true, results: [], categories: [], recent: [], helpful: [], editorial: null, options: [] });
		this.router().getRoute("knowledge")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			void this.load();
		});
	}
	private async load() {
		const model = this.json("m");
		const { q = "", category = "" } = this.query;
		model.setProperty("/q", q);
		model.setProperty("/category", category);
		model.setProperty("/searching", !!(q || category));
		model.setProperty("/loading", true);
		try {
			const home = await request<Home>("GET", "/api/v1/knowledge/home");
			const categories = home.categories.map((c) => ({ ...c, countText: this.text(c.count === 1 ? "kb.article1" : "kb.articles", [String(c.count)]) }));
			this.patch(model, { ...home, categories, options: [{ id: "", name: this.text("view.all") }, ...categories] });
			if (q || category) {
				const params = new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}) }).toString();
				const { value } = await request<{ value: object[] }>("GET", `/api/v1/knowledge/search?${params}`);
				model.setProperty("/results", value);
				model.setProperty("/resultTitle", this.text("kb.results", [String(value.length)]));
			}
		} catch (e) { this.showError(e); }
		finally { model.setProperty("/loading", false); }
	}
	private go(q: string, category: string) {
		this.router().navTo("knowledge", { "?query": { ...(q ? { q } : {}), ...(category ? { category } : {}) } }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.go(event.getParameter("query")?.trim() ?? "", this.json("m").getProperty("/category") as string); }
	onCategory() { this.go(this.json("m").getProperty("/q") as string, this.json("m").getProperty("/category") as string); }
	onClear() { this.go("", ""); }
	private row(event: Event) { return (event.getSource() as Control).getBindingContext("m")!.getObject() as { id: string }; }
	onOpenCategory(event: Event) {
		let control = event.getSource() as Control;
		while (!control.getBindingContext("m")) control = control.getParent() as Control;
		this.go("", (control.getBindingContext("m")!.getObject() as { id: string }).id);
	}
	onOpen(event: Event) { this.router().navTo("article", { id: this.row(event).id }); }
	onTile(event: Event) {
		const status = (event.getSource() as Control).data("status") as string;
		this.router().navTo("editorial", { "?query": status === "due" ? { due: "true" } : { status } });
	}
	onFaq() { this.router().navTo("faq"); }
	onEditorial() { this.router().navTo("editorial"); }
	onNew() { this.router().navTo("articleEdit", { id: "new" }); }
}
