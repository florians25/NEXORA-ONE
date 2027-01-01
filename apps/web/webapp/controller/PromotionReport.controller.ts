import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { berlinDay } from "../service/dates";
import PromotionBase, { P } from "./PromotionBase";

/**
 * Angebotsbericht über einen Zeitraum.
 * @namespace nexora.web.controller
 */
export default class PromotionReport extends PromotionBase {
	onInit() {
		const today = berlinDay();
		this.setJson("rep", { rows: [], totals: {} });
		this.setJson("d", { from: `${today.slice(0, 8)}01`, to: today, loading: true });
		const placed = this.loadFragment({ name: "nexora.web.fragment.PromotionReport", addToDependents: false }).then((x) => { (this.byId("reportHost") as unknown as { addItem(c: unknown): void }).addItem(x); });
		this.router().getRoute("promotionReport")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const q = (event.getParameter("arguments") as { "?query"?: { from?: string; to?: string } })["?query"] ?? {};
			this.patchModel("d", Object.fromEntries(Object.entries(q).filter(([, v]) => /^\d{4}-\d\d-\d\d$/.test(v ?? ""))));
			void placed.then(() => this.load());
		});
	}
	private days() { const { from, to } = this.json("d").getData() as { from: string; to: string }; return { from, to }; }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(() => this.loadReport(`${P}/report?${new URLSearchParams(this.days()).toString()}`));
		this.json("d").setProperty("/loading", false);
	}
	onFilter() { const { from, to } = this.days(); if (from && to) this.router().navTo("promotionReport", { "?query": { from, to } }, true); }
	onNavBack() { this.router().navTo("promotions"); }
}
