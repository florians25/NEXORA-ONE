import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const Q = "/api/v1/oauth/requests";

/**
 * Eine App bittet um Zugriff mit dem eigenen Zugang (OAuth, Authorization Code mit PKCE).
 * @namespace nexora.web.controller
 */
export default class Authorize extends BaseController {
	private id = "";
	onInit() {
		this.setJson("a", { state: "loading", app: "", deviceName: "" });
		this.router().getRoute("authorize")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.id = (event.getParameter("arguments") as { id: string }).id;
			void this.load();
		});
	}
	private async load() {
		const model = this.json("a");
		try { model.setData({ ...(await request<object>("GET", `${Q}/${this.id}`)), state: "ready" }); } catch (e) { model.setData({ state: "failed", message: this.message(e) }); }
	}
	private async answer(decision: "approve" | "deny") {
		let target = "";
		if (!(await this.run(async () => { target = (await request<{ location: string }>("POST", `${Q}/${this.id}/${decision}`)).location; }))) return;
		this.json("a").setProperty("/state", decision === "approve" ? "approved" : "denied");
		window.location.assign(target); // öffnet die App
	}
	onApprove() { void this.answer("approve"); }
	onDeny() { void this.answer("deny"); }
}
