import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import knowledgeFormatter from "../model/knowledgeFormatter";
import icons from "../model/catalogIcons";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const C = "/api/v1/catalog";
interface Category { id: string; name: string; description: string; icon: string; position: number; version: number }

/**
 * @namespace nexora.web.controller
 */
export default class CatalogManage extends BaseController {
	kb = knowledgeFormatter;

	onInit() {
		this.setJson("m", { services: [], categories: [], loading: true });
		this.setJson("cat", { icons });
		this.router().getRoute("catalogManage")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		try {
			const [services, catalog] = await Promise.all([request<{ value: object[] }>("GET", `${C}/manage/services`), request<{ categories: Category[] }>("GET", C)]);
			this.json("m").setData({ services: services.value, categories: catalog.categories, loading: false });
		} catch (e) { this.showError(e); }
	}
	onBack() { this.router().navTo("catalog"); }
	onNew() { this.router().navTo("catalogEdit", { id: "new" }); }
	onOpen(event: Event) { this.router().navTo("catalogEdit", { id: ((event.getSource() as Control).getBindingContext("m")!.getObject() as { id: string }).id }); }
	private edit(category: Partial<Category>) {
		this.json("cat").setData({ id: "", name: "", description: "", icon: "sap-icon://product", position: 0, version: 0, ...category, icons });
		void this.openDialog("CatalogCategory");
	}
	onNewCategory() { this.edit({}); }
	onCategory(event: Event) { this.edit((event.getSource() as Control).getBindingContext("m")!.getObject() as Category); }
	async onSaveCategory() {
		const { id, version: rowVersion, name, description, icon, position } = this.json("cat").getData() as Category;
		const dialog = this.byId("catCategory") as Dialog;
		const body = { name, description, icon, position };
		const done = await this.run(() => (id ? request("PUT", `${C}/categories/${id}`, body, { "If-Match": `W/"${rowVersion}"` }) : request("POST", `${C}/categories`, body)), dialog);
		if (done) { dialog.close(); MessageToast.show(this.text("saved")); await this.load(); }
	}
}
