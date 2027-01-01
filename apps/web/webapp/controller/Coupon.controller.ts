import { request } from "../service/Api";
import { preview } from "../service/documents";
import { R } from "./OrderBase";
import CouponBase, { P, type Coupon as Doc } from "./CouponBase";

/**
 * Ein Coupon oder Werbetext: Nachlass, Druckzeitraum und was er gebracht hat.
 * @namespace nexora.web.controller
 */
export default class Coupon extends CouponBase {
	onInit() {
		this.page("coupon", "cash/coupons", (a: Doc) => Promise.resolve({
			...this.shown(a), manage: this.may("cash.manage"), scope: [a.group || this.text("coupon.allGoods"), a.excludesReduced && this.text("coupon.excluded")].filter(Boolean).join(", "), useText: this.text(a.singleUse ? "coupon.single" : "coupon.shared"),
			hasMinimum: Number(a.minimum) > 0, hasPrintMinimum: Number(a.printMinimum) > 0
		}));
	}
	onNavBack() { this.router().navTo("coupons"); }
	private send(method: string, path: string, body?: object) { return request(method, `${P}/${this.key}${path}`, body, { "If-Match": `W/"${this.doc<Doc>().version}"` }); }
	onEdit() { void this.after(this.editCoupon(this.doc<Doc>())); }
	private async set(status: string, ask?: string, action?: string) { if (!ask || await this.confirm(this.text(ask), this.text(action!))) await this.change(() => this.send("POST", "/status", { status })); }
	onEnd() { void this.set("ended", "coupon.endAsk", "coupon.end"); }
	onStart() { void this.set("active"); }
	onBlock() { void this.set("blocked", "coupon.blockAsk", "coupon.block"); }
	async onDelete() { if (await this.confirm(this.text("coupon.dropsAsk", [this.doc<Doc>().title]), this.text("delete")) && await this.run(() => this.send("DELETE", ""))) { this.toast(); this.onNavBack(); } }
	/** Einzelner Coupon ohne Einkauf, als PDF für den Bondrucker */
	async onPrint() {
		if (!(await this.confirm(this.text("coupon.printAsk"), this.text("coupon.print")))) return;
		let id = "";
		if (await this.change(async () => { id = (await request<{ id: string }>("POST", `${P}/${this.key}/hand-out`)).id; })) { const title = this.text("coupon.one"); preview(this, { title, fileName: title, mimeType: "application/pdf" }, `${R}/cash/coupon-prints/${id}/print?format=pdf`); }
	}
}
