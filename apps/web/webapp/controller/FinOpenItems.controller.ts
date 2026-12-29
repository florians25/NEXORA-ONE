import type Table from "sap/m/Table";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import { addDays } from "../service/dates";
import FinanceBase, { F, match, total, type List, type OpenItem } from "./FinanceBase";
import type { Option } from "./RecordDialog";

type Row = OpenItem & { credit: boolean; kindText: string; supplierNumber: string | null; supplierInvoiceId: string | null; linked: boolean };

/**
 * @namespace nexora.web.controller
 */
export default class FinOpenItems extends FinanceBase {
	private all: Row[] = [];
	private accounts: Option[] = [];

	onInit() {
		this.setJson("o", { side: "receivable", q: "", due: "", rows: [], count: 0, total: "0.00", overdue: "0.00", selectedTotal: "0.00", loading: true });
		this.setJson("i", {});
		this.onRoute("finOpenItems", (_a, q) => { this.patch(this.json("o"), { side: q.side === "payable" ? "payable" : "receivable", due: ["overdue", "week"].includes(q.due) ? q.due : "", q: q.q ?? "" }); void this.load(); });
	}
	private state() { return this.json("o").getData() as { side: string; q: string; due: string; rows: Row[] }; }
	onFilterChange() { const { side, due, q } = this.state(); this.router().navTo("finOpenItems", { "?query": { ...(side === "payable" ? { side } : {}), ...(due ? { due } : {}), ...(q ? { q } : {}) } }, true); }
	private async load() {
		this.json("o").setProperty("/loading", true);
		await this.run(async () => {
			const [{ value }, accounts] = await Promise.all([request<List<Row>>("GET", `${F}/open-items?side=${this.state().side}`), this.bankAccounts()]);
			this.all = value.map((r) => ({ ...r, credit: r.open.startsWith("-"), linked: !!r.invoiceId || (!!r.supplierInvoiceId && this.may("purchase.read")), kindText: r.kind === "on_account" ? this.text("fin.onAccount") : r.imported ? this.text("tko.imported") : "" }));
			this.accounts = accounts;
			this.onSearch();
		});
		this.json("o").setProperty("/loading", false);
	}
	onSearch() {
		const { q, due } = this.state(), term = q.trim().toLowerCase(), limit = addDays(this.today(), 7);
		const rows = this.all.filter((r) => (due !== "overdue" || r.daysOverdue > 0) && (due !== "week" || r.dueOn <= limit) && (!term || `${r.number} ${r.supplierNumber ?? ""} ${r.partnerName}`.toLowerCase().includes(term)));
		(this.byId("table") as Table).removeSelections(true);
		this.patch(this.json("o"), { rows, total: total(rows.map((r) => r.open)), overdue: total(rows.filter((r) => r.daysOverdue > 0).map((r) => r.open)), count: 0 });
	}
	private selection() { return (this.byId("table") as Table).getSelectedContexts().map((c) => c.getObject() as Row); }
	onSelect() { const chosen = this.selection(); this.patch(this.json("o"), { count: chosen.length, selectedTotal: total(chosen.map((r) => r.open)) }); }
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) { this.toast(); void this.load(); } }); }
	private of(event: Event<object, Control>) { return this.row<Row>(event, "o"); }

	onDocument(event: Event<object, Control>) { const item = this.of(event); this.router().navTo(item.invoiceId ? "finInvoice" : "supplierInvoice", { id: (item.invoiceId ?? item.supplierInvoiceId)! }); }
	onPay(event: Event<object, Control>) { this.after(this.recordPayment(this.of(event), this.accounts)); }
	onClear(event: Event<object, Control>) {
		const item = this.of(event), credits = this.all.filter((r) => r.partnerId === item.partnerId && r.credit);
		if (!credits.length) { this.toast("fin.noCredit"); return; }
		this.after(this.ask({
			title: this.text("fin.clear"), saveText: this.text("fin.clear"), data: { credit: credits[0].id }, fields: [{ name: "credit", label: "fin.creditItem", type: "select", options: credits.map((c) => ({ key: c.id, text: `${c.number}: ${this.ff.money(c.open)}` })) }],
			save: (v) => request("POST", `${F}/clearings`, { debitItemId: item.id, creditItemId: v.credit })
		}));
	}
	private update(item: Row, body: object) { return request("PATCH", `${F}/open-items/${item.id}`, body, match(item)); }
	onDunningBlock(event: Event<object, Control>) {
		const item = this.of(event);
		this.after(item.dunningBlocked ? this.run(() => this.update(item, { dunningBlocked: false, dunningNote: "" })) : this.reason(this.text("fin.dunningBlock"), (dunningNote) => this.update(item, { dunningBlocked: true, dunningNote })));
	}
	onPaymentBlock(event: Event<object, Control>) { const item = this.of(event); this.after(this.run(() => this.update(item, { paymentBlocked: !item.paymentBlocked }))); }
	onInterest(event: Event<object, Control>) {
		const item = this.of(event);
		void this.run(async () => {
			this.setJson("i", { number: item.number, ...(await request<object>("GET", `${F}/open-items/${item.id}/interest`)) });
			await this.openDialog("FinInterest");
		});
	}
	onCreateRun() {
		const chosen = this.selection(), debit = this.state().side === "receivable";
		let id = "";
		void this.ask({
			title: this.text(debit ? "fin.createDebit" : "fin.createTransfer"), saveText: this.text("create"), data: { hint: this.text("fin.runHint"), bankAccountId: this.accounts[0]?.key ?? "", executionOn: addDays(this.today(), debit ? 5 : 1), scheme: "CORE" },
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "bankAccountId", label: "fin.bankAccount", type: "select", required: true, options: this.accounts }, { name: "executionOn", label: "fin.executionOn", type: "date", required: true },
				...(debit ? [{ name: "scheme", label: "fin.scheme", type: "select" as const, options: [{ key: "CORE", text: "CORE" }, { key: "B2B", text: "B2B" }] }] : [])
			],
			save: async (v) => {
				const executionOn = v.executionOn as string;
				// Skonto wird nur in der Frist abgezogen; der Server prüft Frist und Satz erneut
				const discount = (r: Row) => (!debit && r.discountOn && r.discountOn >= executionOn && r.open === r.amount ? { discount: cent(r.amount, r.discountPercent) } : {});
				({ id } = await request<{ id: string }>("POST", `${F}/payment-runs`, { kind: debit ? "direct_debit" : "transfer", ...(debit ? { scheme: v.scheme } : {}), bankAccountId: v.bankAccountId, executionOn, items: chosen.map((r) => ({ openItemId: r.id, ...discount(r) })) }));
			}
		}).then((ok) => { if (ok) this.router().navTo("finPaymentRuns", { "?query": { id } }); });
	}
}
/** Prozentwert eines Betrags, abgerundet auf Cent, ohne Gleitkomma */
function cent(amount: string, percent: string): string {
	const digits = (v: string) => BigInt(v.replace(".", ""));
	const value = String((digits(amount) * digits(percent)) / 10_000n).padStart(3, "0");
	return `${value.slice(0, -2)}.${value.slice(-2)}`;
}
