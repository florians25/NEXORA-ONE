import type { Button$PressEvent } from "sap/m/Button";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const MONTHS = 12;
interface Account {
	id: string; name: string; unit: string; plannedAmount: string | null; overdraftRule: string; rolloverRule: string; rolloverLimit: string | null; rolloverClause: string;
}
interface Entry { accountId: string; amount: string; reserved: string; type: string; bookedOn: string; serviceFrom: string | null; serviceTo: string | null; document: string }
interface Item {
	unit: string; quantity: string; unitPrice: string | null; discountPercent: string; minQuantity: string; priceModel: string; intervalMonths: number; settlement: string; validFrom: string;
	changes: { validFrom: string; quantity: string; unitPrice: string | null }[];
}
interface Data {
	number: string; title: string; status: string; startDate: string; endDate: string | null; termEnd: string | null; noticeBy: string | null; earliestEnd: string; renewsOn: string | null; renewalMonths: number; minTermMonths: number; noticeCount: number; noticeUnit: string;
	accounts: Account[]; entries: Entry[]; items: Item[]; usage: { accountId: string; period: string; consumed: string }[]; services: { minutes: number }[];
}

/**
 * @namespace nexora.portal.controller
 */
export default class Contract extends PortalController {
	onInit() {
		this.page("contract", async () => {
			const k = await request<Data>("GET", `/api/v1/portal/contracts/${this.id}`);
			const unit = Object.fromEntries(k.accounts.map((a) => [a.id, a])), several = k.accounts.length > 1;
			return {
				...k, ...this.term(k),
				accounts: k.accounts.map((a) => ({ ...a, ...this.used(a, k), rules: this.rules(a), usage: k.usage.filter((u) => u.accountId === a.id && u.consumed !== "0.00").slice(0, MONTHS).map((u) => ({ ...u, unit: a.unit })) })),
				entries: k.entries.map((e) => ({
					...e, unit: unit[e.accountId]?.unit, change: e.type === "reserve" || e.type === "release" ? e.reserved : e.amount,
					meta: [several && unit[e.accountId]?.name, e.serviceFrom ? this.erp.period(e.serviceFrom, e.serviceTo) : this.fmt.day(e.bookedOn), e.document !== k.number && e.document].filter(Boolean).join(" · ")
				})),
				items: k.items.map((i) => ({ ...i, text: this.itemText(i), changes: i.changes.map((c) => ({ text: this.text("por.changesOn", [this.fmt.day(c.validFrom), this.erp.calculation.call(this, c.quantity, i.unit, c.unitPrice, null)]) })) })),
				services: k.services.map((s) => ({ ...s, time: String(s.minutes) }))
			};
		}, (k) => `${k.number}: ${k.title}`);
	}
	/** Laufzeit in Worten: was gilt, wann es sich verlängert, bis wann eine Kündigung zugehen muss */
	private term(k: Data) {
		const cancellable = !k.endDate && k.status !== "ended" && !!k.noticeBy;
		const notice = this.text(`por.notice.${k.noticeUnit}.${k.noticeCount === 1 ? "one" : "many"}`, [String(k.noticeCount)]);
		return {
			endText: k.endDate ?? k.termEnd ? this.fmt.day(k.endDate ?? k.termEnd) : "", cancellable,
			noticeText: cancellable ? this.text("por.noticeText", [this.fmt.day(k.noticeBy), this.fmt.day(k.earliestEnd)]) : "",
			termText: k.endDate ? (k.status === "terminated" ? this.text("por.terminatedText") : "") : [
				k.renewsOn ? this.text("por.renewalText", [this.fmt.day(k.renewsOn), String(k.renewalMonths)]) : this.text("por.openEndText"), this.text("por.noticePeriod", [notice])
			].join(" ")
		};
	}
	/** Balken nur, wo ein festes Budget vereinbart ist. Der Prozentwert steuert allein die Länge; die Beträge stehen unverändert daneben. */
	private used(a: Account, k: Data) {
		if (!a.plannedAmount) return { usedPercent: 0, usedText: "" };
		const used = k.usage.filter((u) => u.accountId === a.id).reduce((sum, u) => sum + BigInt(u.consumed.replace(".", "")), 0n), planned = BigInt(a.plannedAmount.replace(".", ""));
		const percent = Number((used * 100n) / planned);
		return { usedPercent: Math.max(0, Math.min(100, percent)), usedText: this.text("por.usedOf", [String(percent)]) };
	}
	private rules(a: Account) {
		const limit = a.rolloverLimit ? this.erp.amount.call(this, a.rolloverLimit, a.unit) : "";
		return [this.text(`por.overdraft.${a.overdraftRule}`), this.text(`por.rollover.${a.rolloverRule}`, [limit]), a.rolloverRule !== "keep" && a.rolloverClause && `(${a.rolloverClause})`].filter(Boolean).join(" ");
	}
	private itemText(i: Item) {
		return [
			i.priceModel === "agreed" ? this.erp.calculation.call(this, i.quantity, i.unit, i.unitPrice, i.discountPercent) : this.text("por.byUsage"), this.erp.interval.call(this, i.intervalMonths),
			i.settlement === "account" && this.text("por.fromAccount"), !/^0*(\.0*)?$/.test(i.minQuantity) && this.text("por.minimum", [this.erp.quantity(i.minQuantity, i.unit)])
		].filter(Boolean).join(" · ");
	}
	onRefill(event: Button$PressEvent) { this.askFor(this.text("por.ask.refill", [event.getSource().getBindingContext("m")!.getProperty("name") as string, (this.json("m").getData() as Data).number])); }
	onRenew() { this.askFor(this.text("por.ask.renewal", [(this.json("m").getData() as Data).number])); }
}
