import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const K = "/api/v1/knowledge";

/**
 * @namespace nexora.portal.controller
 */
export default class Article extends PortalController {
	onInit() {
		this.page("article", async () => {
			const article = await request<{ feedback: { helpful: boolean } | null }>("GET", `${K}/articles/${this.id}`);
			return { ...article, answered: "", comment: "" };
		}, (a) => a.title!);
	}
	private async vote(helpful: boolean, comment = "") {
		if (!(await this.run(() => request("POST", `${K}/articles/${this.id}/feedback`, { helpful, ...(comment ? { comment } : {}) })))) return;
		this.json("m").setProperty("/answered", helpful || comment ? "yes" : "no");
	}
	onYes() { void this.vote(true); }
	onNo() { void this.vote(false); }
	onComment() { void this.vote(false, (this.json("m").getProperty("/comment") as string).trim()); }
	onReport() { this.router().navTo("ticketNew"); }
}
