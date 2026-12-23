import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type Dialog from "sap/m/Dialog";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const K = "/api/v1/knowledge";
interface Row { id: string; version: number; status: string; title: string }
interface Category { id: string; name: string; description: string; active: boolean; version: number }

/**
 * @namespace nexora.web.controller
 */
export default class KnowledgeList extends BaseController {
	kb = knowledgeFormatter;

	onInit() {
		this.setJson("m", { q: "", status: "", category: "", due: false, value: [], options: [], selected: 0, loading: true });
		this.setJson("cat", { list: [], id: "", name: "", description: "", active: true });
		this.router().getRoute("editorial")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.patch(this.json("m"), { q: query.q ?? "", status: query.status ?? "", category: query.category ?? "", due: query.due === "true" });
			void this.load();
		});
	}
	private filters() {
		const { q, status, category, due } = this.json("m").getData() as { q: string; status: string; category: string; due: boolean };
		return { ...(q ? { q } : {}), ...(status ? { status } : {}), ...(category ? { category } : {}), ...(due ? { due: "true" } : {}) };
	}
	private async load() {
		const model = this.json("m");
		model.setProperty("/loading", true);
		try {
			const [list, categories] = await Promise.all([
				request<{ value: Row[] }>("GET", `${K}/editorial?${new URLSearchParams(this.filters()).toString()}`),
				request<{ value: Category[] }>("GET", `${K}/categories`)
			]);
			this.patch(model, { value: list.value, options: [{ id: "", name: this.text("view.all") }, ...categories.value], selected: 0 });
			this.json("cat").setProperty("/list", categories.value);
			(this.byId("table") as Table).removeSelections(true);
		} catch (e) { this.showError(e); }
		finally { model.setProperty("/loading", false); }
	}
	onFilter() { this.router().navTo("editorial", { "?query": this.filters() }, true); }
	onReset() { this.router().navTo("editorial", {}, true); }
	onBack() { this.router().navTo("knowledge"); }
	onNew() { this.router().navTo("articleEdit", { id: "new" }); }
	onOpen(event: Event) { this.router().navTo("articleEdit", { id: ((event.getSource() as Control).getBindingContext("m")!.getObject() as Row).id }); }
	onSelection() { this.json("m").setProperty("/selected", (this.byId("table") as Table).getSelectedItems().length); }

	/** Jeder Eintrag einzeln mit seinem gesehenen Stand; Abweisungen werden gezählt und gemeldet. */
	async onBulk(event: Event) {
		const action = (event.getSource() as Control).data("action") as string;
		const rows = (this.byId("table") as Table).getSelectedItems().map((i) => i.getBindingContext("m")!.getObject() as Row);
		const failed: string[] = [];
		await this.run(async () => {
			for (const row of rows)
				try { await request("POST", `${K}/editorial/${row.id}/status`, { action }, { "If-Match": `W/"${row.version}"` }); }
				catch (e) { failed.push(`${row.title}: ${(e as Error).message}`); }
		});
		await this.load();
		if (failed.length) this.showError({ status: 409, message: `${this.text("kb.bulkFailed")}\n${failed.join("\n")}` });
		else MessageToast.show(this.text("saved"));
	}

	onCategories() { this.onNewCategory(); void this.openDialog("KnowledgeCategory"); }
	onNewCategory() { this.patch(this.json("cat"), { id: "", version: 0, name: "", description: "", active: true }); }
	onPickCategory(event: Event) { this.patch(this.json("cat"), { ...(event.getSource() as Control).getBindingContext("cat")!.getObject() }); }
	async onSaveCategory() {
		const { id, version: rowVersion, name, description, active } = this.json("cat").getData() as Category;
		const body = { name, description, active };
		const done = await this.run(() => (id ? request("PUT", `${K}/categories/${id}`, body, { "If-Match": `W/"${rowVersion}"` }) : request("POST", `${K}/categories`, body)), this.byId("kbCategory") as Dialog);
		if (done) { MessageToast.show(this.text("saved")); this.onNewCategory(); await this.load(); }
	}
}
