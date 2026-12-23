import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";

interface Service { id: string; categoryId: string | null; category: string | null; name: string; summary: string }

/**
 * @namespace nexora.web.controller
 */
export default class Catalog extends BaseController {
	kb = knowledgeFormatter;
	private all: Service[] = [];
	private categories: { id: string; name: string }[] = [];

	onInit() {
		this.setJson("m", { q: "", category: "all", tabs: [], services: [], loading: true });
		this.router().getRoute("catalog")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.patch(this.json("m"), { q: query.q ?? "", category: query.category ?? "all" });
			void this.load();
		});
	}
	private async load() {
		try {
			const data = await request<{ categories: { id: string; name: string }[]; services: Service[] }>("GET", "/api/v1/catalog");
			this.all = data.services;
			this.categories = data.categories;
			this.apply();
		} catch (e) { this.showError(e); }
		finally { this.json("m").setProperty("/loading", false); }
	}
	private apply() {
		const model = this.json("m");
		const { q, category } = model.getData() as { q: string; category: string };
		const words = q.toLowerCase().split(/\s+/).filter(Boolean);
		const hits = this.all.filter((s) => words.every((w) => `${s.name} ${s.summary} ${s.category ?? ""}`.toLowerCase().includes(w)));
		const tabs = this.categories.map((c) => ({ ...c, count: String(hits.filter((s) => s.categoryId === c.id).length) })).filter((c) => this.all.some((s) => s.categoryId === c.id));
		model.setProperty("/tabs", [{ id: "all", name: this.text("view.all"), count: String(hits.length) }, ...tabs]);
		model.setProperty("/services", hits.filter((s) => category === "all" || s.categoryId === category));
		model.setProperty("/category", category);
	}
	private remember() {
		const { q, category } = this.json("m").getData() as { q: string; category: string };
		this.router().navTo("catalog", { "?query": { ...(q ? { q } : {}), ...(category !== "all" ? { category } : {}) } }, true);
	}
	onSearch(event: Event) {
		const parameters = (event as Event<{ newValue?: string; query?: string }>).getParameters();
		this.json("m").setProperty("/q", parameters.newValue ?? parameters.query ?? "");
		this.remember();
	}
	onCategory(event: Event) { this.json("m").setProperty("/category", (event as Event<{ key: string }>).getParameter("key")); this.remember(); }
	onOpen(event: Event) {
		let control = event.getSource() as Control;
		while (!control.getBindingContext("m")) control = control.getParent() as Control;
		this.router().navTo("catalogService", { id: (control.getBindingContext("m")!.getObject() as Service).id });
	}
	onOrders() { this.router().navTo("catalogOrders"); }
	onManage() { this.router().navTo("catalogManage"); }
}
