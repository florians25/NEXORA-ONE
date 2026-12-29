import type VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import type Control from "sap/ui/core/Control";
import type { Versioned } from "./FinanceBase";
import { request } from "../service/Api";
import { foldCard } from "../service/foldCard";
import { calmActions } from "../service/tidyPages";
import DocBase, { P } from "./DocBase";
import { match } from "./FinanceBase";
import type { AskOptions } from "./FinanceBase";

/**
 * Gemeinsames von Betroffenenanfrage und Vorfall: laden, Vermerke, Schritte mit If-Match.
 * @namespace nexora.web.controller
 */
export default abstract class PrivacyCase<T extends Versioned & { status: string }> extends DocBase {
	protected abstract path: "requests" | "incidents";
	protected id = "";

	protected start(route: string, cards: string[]) {
		this.setJson("d", { state: "loading" });
		for (const id of cards) foldCard(this, `${route}-${id}`, this.byId(id) as VBox, true);
		this.onRoute(route, ({ id }) => { this.id = id; this.json("d").setData({ state: "loading" }); void this.load(); });
	}
	protected current() { return this.json("d").getProperty("/x") as T; }
	/** Ergänzt abgeleitete Werte der Seite */
	protected abstract extend(x: T): Promise<object>;
	protected async load() {
		const id = this.id;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("d").setData({ state: "missing" }); return; }
		await this.run(async () => {
			try {
				const x = await request<T>("GET", `${P}/${this.path}/${id}`), more = await this.extend(x);
				if (id === this.id) this.json("d").setData({ state: "ready", x, open: x.status === "open", ...more });
				calmActions((this.byId("page") as DynamicPage).getTitle().getActions() as Control[]);
			} catch (e) {
				if ((e as { status?: number }).status !== 404) throw e;
				this.json("d").setData({ state: "missing" });
			}
		});
	}
	protected post(step: string, body?: object) { const x = this.current(); return request("POST", `${P}/${this.path}/${x.id}/${step}`, body, match(x)); }
	protected change(body: object) { const x = this.current(); return request("PATCH", `${P}/${this.path}/${x.id}`, body, match(x)); }
	protected step(options: AskOptions) { void this.ask(options).then((ok) => { if (ok) { this.toast(); void this.load(); } }); }
	onNote() { this.step({ title: this.text("doc.addNote"), data: { body: "" }, fields: [{ name: "body", label: "doc.text", type: "area", required: true, maxLength: 5000 }], save: (v) => this.post("notes", { body: v.body }) }); }
	onBack() { this.router().navTo("privacy", { "?query": { tab: this.path } }); }
}
