import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import FinanceBase, { decimal, F, input } from "./FinanceBase";
import type { Field, Values } from "./RecordDialog";

const E = `${F}/expenses`;
interface Receipt { id: string; number: string; seller: string; receiptDate: string | null; amount: string | null; note: string }
interface Person { userId: string; name: string; total: string; unread: number; receipts: Receipt[] }
interface Refund { id: string; name: string; total: string; method: string; receipts: { number: string; seller: string }[] }

/**
 * Auslagen: Wer hat etwas selbst bezahlt und bekommt es zurück?
 * @namespace nexora.web.controller
 */
export default class FinExpenses extends FinanceBase {
	onInit() { this.setJson("d", { people: [], refunds: [], loading: true }).setSizeLimit(1000); this.onRoute("finExpenses", () => { void this.load(); }); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const v = await request<{ people: Person[]; refunds: Refund[] }>("GET", E), count = (n: number) => this.text(n === 1 ? "exp.receipt" : "exp.receipts", [String(n)]);
			this.patch(this.json("d"), {
				people: v.people.map((p) => ({ ...p, receiptText: [count(p.receipts.length), p.unread && this.text("exp.unread", [String(p.unread)])].filter(Boolean).join(", ") })),
				refunds: v.refunds.map((r) => ({ ...r, methodText: this.text(`exp.method.${r.method}`), receiptText: r.receipts.map((x) => x.seller || x.number).join(", ") }))
			});
		});
		this.json("d").setProperty("/loading", false);
	}
	/** Ein Betragsfeld je Beleg; leer heißt: noch nicht erstatten */
	async onRefund(event: { getSource(): Control }) {
		const p = this.row<Person>(event, "d"), name = (i: number) => `amount${i}`;
		const fields: Field[] = [{ name: "paidOn", label: "exp.paidOn", type: "date", required: true }, { name: "method", label: "exp.how", type: "select", options: this.options("exp.method.", ["transfer", "cash", "payroll"]) }, { name: "hint", label: "rep.note", type: "strip", hint: "info" },
			...p.receipts.map((_r, i): Field => ({ name: name(i), label: "fin.amount", type: "text" })), { name: "note", label: "pur.remark", maxLength: 500 }];
		const data: Values = { paidOn: this.today(), method: "transfer", hint: this.text("exp.amountHint"), note: "", ...Object.fromEntries(p.receipts.map((r, i) => [name(i), input(r.amount)])) };
		// Die Beschriftung nennt den Beleg; sie besteht aus Daten und wird nicht gebunden
		const captions: Record<string, string> = Object.fromEntries(p.receipts.map((r, i) => [name(i), [r.seller || r.number, r.receiptDate && this.ff.day(r.receiptDate), r.note].filter(Boolean).join(", ")]));
		const saved = await this.ask({ title: this.text("exp.refundTo", [p.name]), saveText: this.text("exp.refund"), data, fields: fields.map((f) => (captions[f.name] ? { ...f, caption: captions[f.name] } : f)), save: (v) => {
			const wrong = p.receipts.flatMap((_r, i) => { const text = String(v[name(i)] ?? "").trim(), n = decimal(text); return text && !(n && /^\d+(\.\d{1,2})?$/.test(n)) ? [{ code: "INVALID", message: this.text("fin.number"), target: name(i) }] : []; });
			if (wrong.length) throw new ApiError(422, "VALIDATION", wrong[0].message, wrong);
			const items = p.receipts.flatMap((r, i) => { const n = decimal(v[name(i)]); return n && Number(n) > 0 ? [{ receiptId: r.id, amount: n }] : []; });
			if (!items.length) throw new ApiError(422, "VALIDATION", this.text("exp.noneChosen"), [{ code: "REQUIRED", message: this.text("exp.noneChosen"), target: name(0) }]);
			return request("POST", E, { userId: p.userId, paidOn: v.paidOn, method: v.method, note: v.note, items });
		} });
		if (saved) { this.toast("exp.saved"); await this.load(); }
	}
	async onWithdraw(event: { getSource(): Control }) {
		const r = this.row<Refund>(event, "d");
		if (await this.reason(this.text("exp.withdraw"), (reason) => request("POST", `${E}/${r.id}/withdraw`, { reason }))) await this.load();
	}
}
