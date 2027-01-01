import { price, quantity, toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { groupOptions, loadGroups } from "../service/productGroups";
import { R } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

export const P = `${R}/cash/coupons`;
export interface Coupon {
	id: string; kind: "advert" | "coupon"; title: string; text: string; percent: string | null; amount: string | null; minimum: string; groupId: string | null; group: string; excludesReduced: boolean; singleUse: boolean; code: string | null; validDays: number | null; validTo: string | null;
	printFrom: string | null; printTo: string | null; printMinimum: string; status: string; state: string; fixed: boolean; printed: number; used: number; granted: string; revenue: string; createdBy: string; version: number;
}

/**
 * Gemeinsames der Seiten für Coupons und Werbetexte auf dem Kassenbon.
 * @namespace nexora.web.controller
 */
export default abstract class CouponBase extends SupplyBase {
	/** Anzeigetexte zu einem Coupon oder Werbetext */
	protected shown(a: Coupon) {
		const coupon = a.kind === "coupon";
		return {
			statusText: this.text(`coupon.status.${a.state}`), statusState: { active: "Success", planned: "Information", blocked: "Error" }[a.state] ?? "None", kindText: this.text(coupon ? "coupon.one" : "coupon.advert"), coupon,
			worth: a.percent ? `${quantity(a.percent)} %` : a.amount ? price(a.amount) : "–", onBons: a.printFrom && a.printTo ? `${this.of.day(a.printFrom)} – ${this.of.day(a.printTo)}` : this.text("coupon.notOnBons"), usedText: coupon ? String(a.used) : "–",
			validity: a.validTo ? this.text("coupon.until", [this.of.day(a.validTo)]) : a.validDays ? this.text("coupon.daysOf", [String(a.validDays)]) : "–"
		};
	}
	/** Anlegen oder ändern. Ist der Coupon ausgegeben, stehen Wert und Bedingungen fest. */
	protected async editCoupon(a?: Coupon): Promise<string | undefined> {
		let id = a?.id, groups: Option[] = [];
		if (!(await this.run(async () => { groups = groupOptions(await loadGroups()); }))) return undefined;
		const fixed = !!a?.fixed, coupon = "${r>/kind} === 'coupon'", terms = `${String(!fixed)} && ${coupon}`, shared = `${terms} && \${r>/use} === 'shared'`, number = (v?: string | null) => (v && Number(v) ? toInput(v) : "");
		const ok = await openRecord(this, {
			title: this.text(a ? "coupon.edit" : "coupon.newTitle"), saveText: this.text(a ? "save" : "create"), wide: true,
			data: {
				kind: a?.kind ?? "coupon", title: a?.title ?? "", text: a?.text ?? "", info: this.text("coupon.fixed"), off: a?.percent ? `${toInput(a.percent)}%` : number(a?.amount), minimum: number(a?.minimum), groupId: a?.groupId ?? "", excludesReduced: a?.excludesReduced ?? false,
				use: a && !a.singleUse ? "shared" : "single", code: a?.code ?? "", validDays: String(a?.validDays ?? 60), validTo: a?.validTo ?? "", printFrom: a?.printFrom ?? "", printTo: a?.printTo ?? "", printMinimum: number(a?.printMinimum)
			},
			fields: [
				{ name: "info", group: "coupon.one", label: "coupon.notes", type: "strip", visible: String(fixed) },
				{ name: "kind", label: "coupon.kind", type: "select", required: true, visible: String(!a), options: [{ key: "coupon", text: this.text("coupon.kindCoupon") }, { key: "advert", text: this.text("coupon.advert") }] },
				{ name: "title", label: "coupon.head", required: true, maxLength: 60 }, { name: "text", label: "coupon.text", type: "area", maxLength: 500, hint: "coupon.textHint" },
				{ name: "off", label: "coupon.off", maxLength: 12, hint: "coupon.offHint", visible: terms }, { name: "minimum", label: "coupon.minimum", type: "number", hint: "coupon.minimumHint", visible: terms },
				{ name: "groupId", label: "coupon.scope", type: "select", options: [{ key: "", text: this.text("coupon.allGoods") }, ...groups], visible: terms }, { name: "excludesReduced", label: "coupon.excludes", type: "check", visible: terms },
				{ name: "use", label: "coupon.use", type: "select", visible: terms, options: [{ key: "single", text: this.text("coupon.single") }, { key: "shared", text: this.text("coupon.shared") }] },
				{ name: "code", label: "coupon.code", maxLength: 16, hint: "coupon.codeHint", visible: shared }, { name: "validDays", label: "coupon.days", hint: "coupon.daysHint", maxLength: 4, visible: `${terms} && \${r>/use} !== 'shared'` },
				{ name: "validTo", label: "coupon.validTo", type: "date", visible: fixed ? String(!!a?.validTo) : shared },
				{ name: "printFrom", group: "coupon.gPrint", label: "coupon.printFrom", type: "date", hint: "coupon.printHint" }, { name: "printTo", label: "coupon.printTo", type: "date" }, { name: "printMinimum", label: "coupon.printMinimum", type: "number" }
			],
			save: async (v) => {
				const open = v.kind === "coupon" && !fixed, off = (v.off as string).replace(/[\s€]/g, ""), percent = off.endsWith("%"), share = v.use === "shared", amount = (x: unknown) => (x ? toDecimal(x) : "0");
				if (open) for (const key of ["off", ...(share ? ["code", "validTo"] : ["validDays"])]) if (!v[key]) throw this.supply.invalid(key);
				const body = {
					...(a ? {} : { kind: v.kind }), title: v.title, text: v.text, printFrom: v.printFrom || null, printTo: v.printTo || null, printMinimum: amount(v.printMinimum),
					...(open ? { percent: percent ? toDecimal(off.slice(0, -1)) : null, amount: percent ? null : toDecimal(off), minimum: amount(v.minimum), groupId: v.groupId || null, excludesReduced: v.excludesReduced, singleUse: !share, code: share ? v.code : null, validDays: share ? null : Number(v.validDays), validTo: share ? v.validTo : null } : a?.validTo ? { validTo: v.validTo } : {})
				};
				id = (await request<Coupon>(a ? "PATCH" : "POST", a ? `${P}/${a.id}` : P, body, a ? { "If-Match": `W/"${a.version}"` } : {})).id;
			}
		});
		return ok ? id : undefined;
	}
}
