import type Input from "sap/m/Input";
import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import fileFormatter from "nexora/ui/model/fileFormatter";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { ApiError, request } from "../service/Api";
import type VBox from "sap/m/VBox";
import { foldCard } from "../service/foldCard";
import BaseController from "./BaseController";

const K = "/api/v1/knowledge/articles";

/**
 * @namespace nexora.web.controller
 */
export default class KnowledgeArticle extends BaseController {
	kb = knowledgeFormatter;
	file = fileFormatter;
	private id = "";

	onInit() {
		this.setJson("m", { state: "loading", tags: [], headings: [], files: [], related: [], tickets: [] });
		for (const id of ["tocCard", "fileCard", "relatedCard", "ticketCard"]) foldCard(this, `article-${id}`, this.byId(id) as VBox, true);
		this.router().getRoute("article")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.id = (event.getParameter("arguments") as { id: string }).id;
			void this.load();
		});
	}
	private async load() {
		const id = this.id;
		const missing = { state: "missing", tags: [], headings: [], files: [], related: [], tickets: [] };
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("m").setData(missing); return; }
		try {
			const article = await request<object>("GET", `${K}/${id}`);
			if (id === this.id) this.json("m").setData({ ...article, state: "ready" });
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("m").setData(missing);
			else this.showError(e);
		}
	}
	private row(event: Event) { return (event.getSource() as Control).getBindingContext("m")!.getObject() as { id: string; text: string }; }
	onBack() { this.router().navTo("knowledge"); }
	onCategory() { this.router().navTo("knowledge", { "?query": { category: this.json("m").getProperty("/categoryId") as string } }); }
	onEdit() { this.router().navTo("articleEdit", { id: this.id }); }
	onOpen(event: Event) { this.router().navTo("article", { id: this.row(event).id }); }
	onFile(event: Event) { window.open((this.row(event) as unknown as { url: string }).url, "_blank", "noopener"); }
	onTicket(event: Event) { this.router().navTo("ticket", { id: this.row(event).id }); }
	/** Sprungziel über die Reihenfolge der Überschriften; der Darsteller entfernt Kennungen. */
	onHeading(event: Event) {
		const path = (event.getSource() as Control).getBindingContext("m")!.getPath();
		const headings = this.getView()!.getDomRef()?.querySelectorAll<HTMLElement>(".nxArticle :is(h2, h3, h4)");
		const target = headings?.[Number(path.split("/").pop())];
		if (!target) return;
		target.tabIndex = -1;
		target.scrollIntoView({ behavior: "smooth", block: "start" });
		target.focus({ preventScroll: true });
	}
	async onVote(event: Event) {
		const helpful = (event.getSource() as Control).getId().endsWith("helpfulYes");
		const comment = (this.byId("comment") as Input).getValue();
		if (await this.run(() => request("POST", `${K}/${this.id}/feedback`, { helpful, comment }))) await this.load();
	}
}
