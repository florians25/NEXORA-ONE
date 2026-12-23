import MessageBox from "sap/m/MessageBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import FinanceBase, { F, input, match, negate, type List, type OpenItem, type Versioned } from "./FinanceBase";
import type { Option } from "./RecordDialog";

interface Suggestion { itemId: string; amount: string; discount: string; number: string; partnerName: string; open: string; best?: boolean }
interface Transaction extends Versioned { amount: string; status: string; purpose: string; suggestions: Suggestion[]; bookedOn: string }
interface Payment { id: string; kind: string; partnerId: string | null; partnerName: string | null; amount: string; allocated: string; unallocated: string; reference: string; paidOn: string; returnedBy: string | null; allocations: { number: string; amount: string }[] }
const TABS = ["open", "done", "payments", "statements"];

/**
 * @namespace nexora.web.controller
 */
export default class FinBank extends FinanceBase {
	private accounts: Option[] = [];

	onInit() {
		this.setJson("b", { tab: "open", open: [], done: [], payments: [], statements: [], loading: true });
		this.onRoute("finBank", (_a, q) => { this.json("b").setProperty("/tab", TABS.includes(q.tab) ? q.tab : "open"); void this.load(); });
	}
	onTab() { const tab = this.json("b").getProperty("/tab") as string; this.router().navTo("finBank", tab === "open" ? {} : { "?query": { tab } }, true); }
	private async load() {
		const b = this.json("b"), tab = b.getProperty("/tab") as string;
		b.setProperty("/loading", true);
		await this.run(async () => {
			this.accounts = await this.bankAccounts();
			if (tab === "open") b.setProperty("/open", (await request<List<Transaction>>("GET", `${F}/bank-transactions?status=open`)).value.map((t) => ({ ...t, suggestions: t.suggestions.map((s, i) => ({ ...s, best: i === 0 })) })));
			else if (tab === "done") b.setProperty("/done", (await request<List<Transaction>>("GET", `${F}/bank-transactions`)).value.filter((t) => t.status !== "open"));
			else if (tab === "payments") b.setProperty("/payments", (await request<List<Payment>>("GET", `${F}/payments`)).value.map((p) => ({ ...p, documents: [...new Set(p.allocations.map((a) => a.number))].join(", "), changeable: this.may("finance.write") && !p.returnedBy && ["payment", "refund"].includes(p.kind) })));
			else b.setProperty("/statements", (await request<List<object>>("GET", `${F}/statements`)).value);
		});
		b.setProperty("/loading", false);
	}
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) this.toast(); void this.load(); }); }

	// ── Kontoauszug ──
	async onImport() {
		if (!this.accounts.length && !(await this.run(async () => { this.accounts = await this.bankAccounts(); }))) return;
		if (!this.accounts.length) { MessageBox.information(this.text("fin.noBankAccount")); return; }
		let accountId = this.accounts[0].key;
		if (this.accounts.length > 1 && !(await this.ask({ title: this.text("fin.importStatement"), saveText: this.text("fin.chooseFile"), data: { accountId }, fields: [{ name: "accountId", label: "fin.bankAccount", type: "select", options: this.accounts }], save: (v) => { accountId = v.accountId as string; return Promise.resolve(); } }))) return;
		const file = await this.pickFile(".xml,.csv,.camt,.txt");
		if (!file) return;
		await this.run(async () => {
			const r = await request<{ entries: number; created: number; skipped: number; similar: number }>("POST", `${F}/bank-accounts/${accountId}/statements?fileName=${encodeURIComponent(file.name)}`, file, { "Content-Type": "application/octet-stream" });
			MessageBox.success([this.text("fin.importResult", [String(r.created), String(r.skipped)]), r.similar ? this.text("fin.importSimilar", [String(r.similar)]) : ""].filter(Boolean).join("\n"));
		});
		await this.load();
	}

	// ── Zuordnen ──
	private transaction(event: Event<object, Control>): Transaction {
		const context = event.getSource().getBindingContext("b")!, path = context.getPath().replace(/\/suggestions\/\d+$/, "");
		return this.json("b").getProperty(path) as Transaction;
	}
	onAccept(event: Event<object, Control>) {
		const t = this.transaction(event), s = this.row<Suggestion>(event, "b");
		this.after(this.run(() => request("POST", `${F}/bank-transactions/${t.id}/assign`, { allocations: [{ openItemId: s.itemId, amount: s.amount, ...(s.discount !== "0" && s.discount !== "0.00" ? { discount: s.discount } : {}) }] }, match(t))));
	}
	/** Offene Posten in Zahlungsrichtung; Guthaben laufen umgekehrt */
	private async candidates(amount: string) {
		const incoming = !amount.startsWith("-");
		return (await request<List<OpenItem>>("GET", `${F}/open-items`)).value.filter((i) => ((i.side === "receivable") !== i.open.startsWith("-")) === incoming);
	}
	private async assign(amount: string, title: string, done: (allocation: object, partnerId: string | undefined, onAccount: boolean) => Promise<unknown>) {
		let items: OpenItem[] = [];
		if (!(await this.run(async () => { items = await this.candidates(amount); }))) return;
		const absolute = amount.replace("-", "");
		this.after(this.ask({
			title, saveText: this.text("fin.book"), numbers: ["amount", "discount", "writeOff"], data: { itemId: items[0]?.id ?? "", amount: input(absolute), discount: "", writeOff: "", note: "", onAccount: false },
			fields: [
				{ name: "itemId", label: "fin.openItem", type: "select", options: items.map((i) => ({ key: i.id, text: `${i.number} · ${i.partnerName} · ${this.ff.money(i.open)}` })) }, { name: "amount", label: "fin.amount", type: "number", required: true },
				{ name: "discount", label: "fin.discountTaken", type: "number" }, { name: "writeOff", label: "fin.writeOff", type: "number" }, { name: "note", label: "fin.differenceReason" }, { name: "onAccount", label: "fin.rest", type: "check", hint: "fin.restOnAccount" }
			],
			save: async (v) => {
				const item = items.find((i) => i.id === v.itemId);
				if (!item) throw new ApiError(422, "VALIDATION", this.text("fin.noOpenItems"), [{ code: "REQUIRED", message: this.text("fin.noOpenItems"), target: "itemId" }]);
				const value = v.amount as string;
				await done({ openItemId: item.id, amount: item.open.startsWith("-") ? negate(value) : value, ...(v.discount ? { discount: v.discount } : {}), ...(v.writeOff ? { writeOff: v.writeOff } : {}), note: v.note ?? "" }, item.partnerId, v.onAccount === true);
			}
		}));
	}
	onAssign(event: Event<object, Control>) {
		const t = this.transaction(event);
		void this.assign(t.amount, this.text("fin.assignManual"), (allocation, partnerId, onAccount) => request("POST", `${F}/bank-transactions/${t.id}/assign`, { partnerId, allocations: [allocation], onAccount }, match(t)));
	}
	onIgnore(event: Event<object, Control>) { const t = this.transaction(event); this.after(this.reason(this.text("fin.ignore"), (reason) => request("POST", `${F}/bank-transactions/${t.id}/ignore`, { reason }, match(t)))); }
	onReopen(event: Event<object, Control>) { const t = this.transaction(event); this.after(this.run(() => request("POST", `${F}/bank-transactions/${t.id}/ignore`, { reason: "" }, match(t)))); }
	/** Rückgabe zu einer früheren Zahlung; der Umsatz enthält meist das Bankentgelt. */
	onReturned(event: Event<object, Control>) {
		const t = this.transaction(event);
		void (async () => {
			let payments: Payment[] = [];
			if (!(await this.run(async () => { payments = (await request<List<Payment>>("GET", `${F}/payments`)).value.filter((p) => p.kind === "payment" && !p.returnedBy && !p.amount.startsWith("-")); }))) return;
			if (!payments.length) { MessageBox.information(this.text("fin.noPayments")); return; }
			this.after(this.ask({
				title: this.text("fin.returned"), saveText: this.text("fin.book"), numbers: ["fee"], data: { paymentId: payments[0].id, fee: "", reason: "" },
				fields: [{ name: "paymentId", label: "fin.payment", type: "select", options: payments.map((p) => ({ key: p.id, text: `${this.ff.day(p.paidOn)} · ${p.partnerName ?? ""} · ${this.ff.money(p.amount)}` })) }, { name: "fee", label: "fin.fee", type: "number" }, { name: "reason", label: "fin.reason", required: true }],
				save: (v) => request("POST", `${F}/payments/${v.paymentId as string}/chargeback`, { returnedOn: t.bookedOn, fee: (v.fee as string) || "0", reason: v.reason, bankTransactionId: t.id })
			}));
		})();
	}

	// ── Zahlungen ──
	onAllocate(event: Event<object, Control>) {
		const p = this.row<Payment>(event, "b");
		void this.assign(p.unallocated, this.text("fin.assignRest"), (allocation, partnerId, onAccount) => request("POST", `${F}/payments/${p.id}/allocations`, { partnerId, allocations: [allocation], onAccount }));
	}
	onRelease(event: Event<object, Control>) { const p = this.row<Payment>(event, "b"); this.after(this.reason(this.text("fin.releasePayment"), (reason) => request("POST", `${F}/payments/${p.id}/release`, { reason }))); }
	onChargeback(event: Event<object, Control>) {
		const p = this.row<Payment>(event, "b");
		this.after(this.ask({
			title: this.text("fin.chargeback"), saveText: this.text("fin.book"), numbers: ["fee"], data: { returnedOn: this.today(), fee: "", reason: "" }, fields: [{ name: "returnedOn", label: "fin.returnedOn", type: "date", required: true }, { name: "fee", label: "fin.fee", type: "number" }, { name: "reason", label: "fin.reason", required: true }],
			save: (v) => request("POST", `${F}/payments/${p.id}/chargeback`, { returnedOn: v.returnedOn, fee: (v.fee as string) || "0", reason: v.reason })
		}));
	}
}
