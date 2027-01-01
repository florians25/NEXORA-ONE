import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CouponBase, { P, type Coupon } from "./CouponBase";

/**
 * Coupons und Werbetexte auf dem Kassenbon.
 * @namespace nexora.web.controller
 */
export default class Coupons extends CouponBase {
	onInit() {
		this.setJson("d", { q: "", status: "", value: [], more: false, loading: true });
		this.router().getRoute("coupons")!.attachPatternMatched(() => void this.load());
	}
	private async load(skip = 0) {
		const model = this.json("d"), { q, status, value } = model.getData() as { q: string; status: string; value: object[] };
		model.setProperty("/loading", true);
		await this.run(async () => {
			const r = await request<{ value: Coupon[]; more: boolean }>("GET", `${P}?${new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(status ? { status } : {}), skip: String(skip) }).toString()}`);
			const rows = r.value.map((a) => ({ ...a, ...this.shown(a) }));
			this.patchModel("d", { value: skip ? [...value, ...rows] : rows, more: r.more });
		});
		model.setProperty("/loading", false);
	}
	onFilter() { void this.load(); }
	onMore() { void this.load((this.json("d").getProperty("/value") as object[]).length); }
	onOpen(event: { getSource(): Control }) { this.router().navTo("coupon", { id: this.row<Coupon>(event.getSource()).id }); }
	onCreate() { void this.editCoupon().then((id) => { if (id) this.router().navTo("coupon", { id }); }); }
}
