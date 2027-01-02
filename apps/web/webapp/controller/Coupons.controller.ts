import MessageToast from "sap/m/MessageToast";
import type { Select$ChangeEvent } from "sap/m/Select";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import { R } from "./OrderBase";
import CouponBase, { P, type Coupon } from "./CouponBase";

interface Register { id: string; code: string; active: boolean; couponCut: boolean; version: number }

/**
 * Coupons und Werbetexte auf dem Kassenbon.
 * @namespace nexora.web.controller
 */
export default class Coupons extends CouponBase {
	onInit() {
		this.setJson("d", { q: "", status: "", registers: [], value: [], more: false, loading: true });
		this.router().getRoute("coupons")!.attachPatternMatched(() => { void this.load(); void this.loadRegisters(); });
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
	/** Ob Coupons am Bon oder als eigener Zettel kommen, gilt je Kasse und stellt um, wer sie verwaltet */
	private async loadRegisters() {
		if (!this.may("cash.manage")) return;
		await this.run(async () => { this.json("d").setProperty("/registers", (await request<{ value: Register[] }>("GET", `${R}/cash/registers`)).value.filter((r) => r.active)); });
	}
	async onPlace(event: Select$ChangeEvent) {
		const r = this.row<Register>(event.getSource()), couponCut = event.getSource().getSelectedKey() === "apart";
		if (await this.run(() => request("PATCH", `${R}/cash/registers/${r.id}`, { couponCut }, { "If-Match": `W/"${r.version}"` }))) MessageToast.show(this.text(couponCut ? "coupon.printApartDone" : "coupon.printBonDone"));
		await this.loadRegisters();
	}
	onFilter() { void this.load(); }
	onMore() { void this.load((this.json("d").getProperty("/value") as object[]).length); }
	onOpen(event: { getSource(): Control }) { this.router().navTo("coupon", { id: this.row<Coupon>(event.getSource()).id }); }
	onCreate() { void this.editCoupon().then((id) => { if (id) this.router().navTo("coupon", { id }); }); }
}
