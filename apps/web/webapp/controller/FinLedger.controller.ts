import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import FinanceBase, { F, match, total, type List, type Versioned } from "./FinanceBase";
import { ensureConfirmed } from "nexora/ui/service/stepUp";

interface Line { no: number; entryId: string; day: string; document: string; text: string; source: string; debit: string; credit: string; account: string; accountName: string; partner: string | null }
interface Settings { settings: { version: number; ledgerChart: string | null; ledgerFrom: string | null }; accounts: { id: string; number: string; name: string; active: boolean }[] }

/**
 * @namespace nexora.web.controller
 */
export default class FinLedger extends FinanceBase {
	private settings: Settings;

	onInit() {
		const today = this.today();
		this.setJson("l", { tab: "balances", from: `${today.slice(0, 4)}-01-01`, to: today, balances: [], journal: [], periods: [], loading: true });
		this.onRoute("finLedger", (_a, q) => {
			this.patch(this.json("l"), { tab: ["journal", "periods"].includes(q.tab) ? q.tab : "balances", from: /^\d{4}-\d\d-\d\d$/.test(q.from ?? "") ? q.from : `${today.slice(0, 4)}-01-01`, to: /^\d{4}-\d\d-\d\d$/.test(q.to ?? "") ? q.to : today });
			void this.load();
		});
	}
	private state() { return this.json("l").getData() as { tab: string; from: string; to: string }; }
	private range() { const { from, to } = this.state(); return `from=${from}&to=${to}`; }
	onFilter() { const { tab, from, to } = this.state(); this.router().navTo("finLedger", { "?query": { tab, from, to } }, true); }
	private async load() {
		this.json("l").setProperty("/loading", true);
		await this.run(async () => {
			this.settings = await request<Settings>("GET", `${F}/settings`);
			const active = !!this.settings.settings.ledgerChart, { tab } = this.state();
			this.json("l").setProperty("/active", active);
			if (!active) return;
			if (tab === "balances") {
				const { value } = await request<List<{ debit: string; credit: string }>>("GET", `${F}/ledger/balances?${this.range()}`);
				this.patch(this.json("l"), { balances: value, debit: total(value.map((b) => b.debit)), credit: total(value.map((b) => b.credit)) });
			} else if (tab === "periods") this.json("l").setProperty("/periods", (await request<List<object>>("GET", `${F}/ledger/periods`)).value);
			else {
				const { value, more } = await request<{ value: Line[]; more: boolean }>("GET", `${F}/ledger/journal?${this.range()}`);
				// Kopfangaben nur an der ersten Zeile einer Buchung
				const journal = value.map((l, i) => { const first = value[i - 1]?.entryId !== l.entryId; return { ...l, head: first ? `${l.no}${l.document ? ` · ${l.document}` : ""}` : "", shownDay: first ? l.day : null, shownText: first ? l.text : "", reversible: first && l.source === "manual" && this.may("finance.write") }; });
				this.patch(this.json("l"), { journal, more });
			}
		});
		this.json("l").setProperty("/loading", false);
	}
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) this.toast(); void this.load(); }); }
	onActivate() {
		this.after(this.ask({
			title: this.text("fin.activate"), saveText: this.text("fin.activate"), data: { hint: this.text("fin.activateHint"), chart: "SKR03", from: `${this.today().slice(0, 4)}-01-01` },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "chart", label: "fin.chart", type: "select", options: [{ key: "SKR03", text: "SKR03" }, { key: "SKR04", text: "SKR04" }] }, { name: "from", label: "fin.ledgerFrom", type: "date", required: true, hint: "fin.firstOfMonth" }],
			save: (v) => request("POST", `${F}/ledger/activate`, { chart: v.chart, from: v.from }, match(this.settings.settings))
		}));
	}
	onPost() {
		const accounts = this.settings.accounts.filter((a) => a.active).map((a) => ({ key: a.id, text: `${a.number} ${a.name}` }));
		this.after(this.ask({
			title: this.text("fin.postManual"), saveText: this.text("fin.book"), numbers: ["amount"], data: { postedOn: this.today(), text: "", document: "", debit: accounts[0]?.key, credit: accounts[1]?.key, amount: "" },
			fields: [{ name: "postedOn", label: "fin.day", type: "date", required: true }, { name: "text", label: "fin.postingText", required: true }, { name: "document", label: "fin.document", maxLength: 100 }, { name: "debit", label: "fin.debitAccount", type: "select", options: accounts }, { name: "credit", label: "fin.creditAccount", type: "select", options: accounts }, { name: "amount", label: "fin.amount", type: "number", required: true }],
			save: (v) => request("POST", `${F}/ledger/journal`, { postedOn: v.postedOn, text: v.text, document: v.document, lines: [{ accountId: v.debit, debit: v.amount, credit: "0" }, { accountId: v.credit, debit: "0", credit: v.amount }] })
		}));
	}
	onReverse(event: Event<object, Control>) {
		const l = this.row<Line>(event, "l");
		this.after(this.ask({ title: this.text("fin.reverseEntry"), saveText: this.text("fin.reverseEntry"), data: { postedOn: this.today(), reason: "" }, fields: [{ name: "postedOn", label: "fin.day", type: "date", required: true }, { name: "reason", label: "fin.reason", required: true, maxLength: 120 }], save: (v) => request("POST", `${F}/ledger/journal/${l.entryId}/reverse`, { postedOn: v.postedOn, reason: v.reason }) }));
	}
	async onPeriod(event: Event<object, Control>) {
		const p = this.row<Versioned & { status: string; month: string }>(event, "l"), close = p.status !== "closed", action = this.text(close ? "fin.closePeriod" : "fin.reopen");
		if (await this.confirm(this.text(close ? "fin.closeConfirm" : "fin.reopenConfirm", [this.ff.month(p.month)]), action)) this.after(this.run(() => request("PUT", `${F}/ledger/periods/${p.id}`, { status: close ? "closed" : "open" }, match(p))));
	}
	async onDatev() { if (await this.confirm(this.text("fin.datevHint"), this.text("fin.exportDatev")) && await this.mayExport()) await this.openFile(`${F}/exports/datev?${this.range()}`); }
	async onAudit() { if (await this.mayExport()) await this.openFile(`${F}/exports/audit?${this.range()}`); }
	private async mayExport() { let ok = false; await this.run(async () => { ok = await ensureConfirmed(); }); return ok; }
}
