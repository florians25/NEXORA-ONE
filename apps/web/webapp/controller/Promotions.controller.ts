import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import PromotionBase, { P, type Promotion } from "./PromotionBase";

const PAGE = 100;

/**
 * Aktionen und Angebote im Laden.
 * @namespace nexora.web.controller
 */
export default class Promotions extends PromotionBase {
	onInit() {
		this.setJson("d", { q: "", status: "", value: [], more: false, loading: true });
		this.router().getRoute("promotions")!.attachPatternMatched(() => void this.load());
	}
	private async load(skip = 0) {
		const model = this.json("d"), { q, status, value } = model.getData() as { q: string; status: string; value: object[] };
		model.setProperty("/loading", true);
		await this.run(async () => {
			const r = await request<{ value: Promotion[]; more: boolean }>("GET", `${P}?${new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(status ? { status } : {}), skip: String(skip) }).toString()}`);
			const rows = r.value.map((a) => ({ ...a, ...this.statusOf(a.status), span: this.span(a.validFrom, a.validTo) }));
			this.patchModel("d", { value: skip ? [...value, ...rows] : rows, more: r.more });
		});
		model.setProperty("/loading", false);
	}
	onFilter() { void this.load(); }
	onMore() { void this.load((this.json("d").getProperty("/value") as object[]).length || PAGE); }
	onOpen(event: { getSource(): Control }) { this.router().navTo("promotion", { id: this.row<Promotion>(event.getSource()).id }); }
	onCreate() { void this.editPromotion().then((id) => { if (id) this.router().navTo("promotion", { id }); }); }
	onReport() { this.router().navTo("promotionReport"); }
}
