import MessageBox from "sap/m/MessageBox";
import type { ComboBox$ChangeEvent } from "sap/m/ComboBox";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import type { SegmentedButton$SelectionChangeEvent } from "sap/m/SegmentedButton";
import type { Switch$ChangeEvent } from "sap/m/Switch";
import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import { L, type Account } from "./AccountingBase";
import { decimal, F, input, match, negate, total, type List, type Versioned } from "./FinanceBase";
import QuickReceipts from "./QuickReceipts";
import type { Field, Values } from "./RecordDialog";

const Q = `${F}/quick-booking`, TABS = ["bank", "receipts", "entry", "rules", "recent"];
interface Proposal { kind: "item" | "rule" | "history"; sure: boolean; itemId?: string; number?: string; partnerName?: string; amount?: string; discount?: string; ruleId?: string; ruleName?: string; accountId?: string; taxKey?: string; costCenterId?: string | null; text?: string }
interface Transaction extends Versioned { amount: string; counterparty: string; purpose: string; iban: string; similar: boolean; proposal: Proposal | null; receipt: { id: string; number: string; seller: string } | null }
interface Row extends Transaction { item: boolean; accountId: string; taxKey: string; hint: string; state: string; error: string }
interface Rule extends Versioned { name: string; direction: string; counterparty: string; purpose: string; iban: string; amountMin: string | null; amountMax: string | null; accountId: string; account: string; accountName: string; taxKey: string; costCenterId: string | null; costCenter: string | null; text: string; auto: boolean; active: boolean }
interface Recent extends Versioned { purpose: string; entryId: string | null; documents: string | null }
interface Entry { out: boolean; amount: string; accountId: string; taxKey: string; paidId: string; postedOn: string; document: string; text: string; costCenterId: string; errors: Record<string, string>; net: string; tax: string }

const RATE: Record<string, bigint> = { input_19: 19n, input_7: 7n, output_19: 19n, output_7: 7n };
/** Steueranteil des Bruttobetrags nur zur Anzeige; gebucht wird, was der Server rechnet */
const taxOf = (gross: string, key: string) => { const r = RATE[key], cents = BigInt(gross.replace(".", "")); if (!r) return "0.00"; const t = String((cents * r * 2n + (100n + r)) / ((100n + r) * 2n)).padStart(3, "0"); return `${t.slice(0, -2)}.${t.slice(-2)}`; };

/**
 * Schnellbuchen: Kontoumsätze mit Vorschlag, einfache Einnahme/Ausgabe, Buchungsregeln
 * @namespace nexora.web.controller
 */
export default class FinQuick extends QuickReceipts {

	onInit() {
		this.setJson("d", { tab: "bank", loading: true, value: [], recent: [], rules: [], sure: 0, entry: {}, posted: [] }).setSizeLimit(2000);
		this.initReceipts();
		this.onRoute("finQuick", (_a, q) => { this.json("d").setProperty("/tab", TABS.includes(q.tab) ? q.tab : "bank"); void this.load(true).then(() => { if (q.tab === "receipts" && q.id) void this.openReceipt(q.id); }); });
		this.router().attachRouteMatched((e) => { if (e.getParameter("name") !== "finQuick") this.stopReceipts(); });
	}
	private page() { return this.json("d"); }
	onTab() { const tab = this.page().getProperty("/tab") as string; this.router().navTo("finQuick", tab === "bank" ? {} : { "?query": { tab } }, true); }
	protected reload() { void this.load(); }

	private async load(fresh = false) {
		this.page().setProperty("/loading", true);
		await this.run(async () => {
			const [v, rules, c] = await Promise.all([request<{ version: number; active: boolean; auto: boolean; value: Transaction[]; recent: Recent[] }>("GET", Q), request<List<Rule>>("GET", `${Q}/rules`), this.choices(fresh)]);
			this.loaded = c;
			const named = c.accounts.map((a) => ({ ...a, text: a.name })), role = (a: Account, ...r: string[]) => a.role === "" || r.includes(a.role);
			const till = (a: Account) => a.reportGroup === "cash" && role(a, "cash");
			const value = v.value.map((t) => this.toRow(t));
			this.patch(this.page(), {
				...v, value, sure: value.filter((t) => t.proposal?.sure).length, rules: rules.value.map((r) => ({ ...r, conditions: this.conditions(r), booking: [`${r.accountName}`, r.taxKey && this.text(`acc.tax.${r.taxKey}`), r.costCenter].filter(Boolean).join(" · ") })),
				recent: v.recent.map((r) => ({ ...r, target: r.documents ?? (r.entryId ? `${(r as unknown as Rule).account} ${(r as unknown as Rule).accountName}` : this.text("qb.payment")) })),
				accounts: named.filter((a) => role(a, "purchase", "bank_fee", "cash", "private_in", "private_out") && a.reportGroup !== "depreciation"), paid: named.filter((a) => till(a) || a.type === "equity" || a.role === "bank" || (a.type === "liability" && a.reportGroup === "other_liability" && a.role === "")).sort((a, b) => Number(till(b)) - Number(till(a))),
				centers: this.centerOptions(c.costCenters), taxKeys: [{ key: "", text: this.text("acc.tax.none") }, ...this.options("acc.tax.", c.taxKeys)]
			});
			if (fresh) { this.patch(this.page(), { posted: [] }); this.clearEntry(); }
		});
		await this.loadReceipts(this.page().getProperty("/tab") !== "receipts");
		this.page().setProperty("/loading", false);
	}
	private toRow(t: Transaction): Row {
		const p = t.proposal, item = p?.kind === "item";
		const hint = !p ? "" : item ? `${p.number} · ${p.partnerName}` : p.kind === "rule" ? this.text("qb.byRule", [p.ruleName!]) : this.text("qb.asBefore");
		return { ...t, item, accountId: p?.accountId ?? "", taxKey: p?.taxKey ?? "", hint, state: p?.sure ? "Success" : "Information", error: "" };
	}
	private conditions(r: Rule) {
		const range = [r.amountMin && this.text("qb.fromAmount", [this.ff.money(r.amountMin)]), r.amountMax && this.text("qb.toAmount", [this.ff.money(r.amountMax)])].filter(Boolean).join(" ");
		return [this.text(`qb.${r.direction}`), r.counterparty && `„${r.counterparty}“`, r.purpose && `${this.text("qb.purpose")} „${r.purpose}“`, r.iban, range].filter(Boolean).join(" · ");
	}

	// ── Kontoumsätze ──
	private at(event: { getSource(): Control }) { const c = event.getSource().getBindingContext("d")!; return { path: c.getPath(), row: c.getObject() as Row }; }
	onAccount(event: ComboBox$ChangeEvent) {
		const box = event.getSource(), { path } = this.at(event);
		this.page().setProperty(`${path}/error`, box.getValue() && !box.getSelectedKey() ? this.text("acc.accountUnknown") : "");
		this.page().setProperty(`${path}/taxKey`, this.taxFor(box.getSelectedKey()));
	}
	/** Beleg passt nicht: Zeile auf freie Kontenwahl umstellen */
	onOther(event: { getSource(): Control }) { const { path } = this.at(event); this.page().setProperty(`${path}/item`, false); this.page().setProperty(`${path}/hint`, ""); }
	onNoReceipt(event: { getSource(): Control }) { this.page().setProperty(`${this.at(event).path}/receipt`, null); }
	onSplit(event: { getSource(): Control }) { void this.splitTransaction(this.at(event).row); }
	async onBook(event: { getSource(): Control }) {
		const { path, row } = this.at(event), p = row.proposal;
		if (!row.item && !row.accountId) { this.page().setProperty(`${path}/error`, this.text("qb.chooseCategory")); return; }
		const taken = p?.accountId === row.accountId && p?.taxKey === row.taxKey;
		const saved = this.run(() => (row.item
			? request("POST", `${F}/bank-transactions/${row.id}/assign`, { allocations: [{ openItemId: p!.itemId, amount: p!.amount, ...(Number(p!.discount) ? { discount: p!.discount } : {}) }] }, match(row))
			: request("POST", `${F}/bank-transactions/${row.id}/book`, { accountId: row.accountId, taxKey: row.taxKey, ...(row.receipt ? { receiptId: row.receipt.id } : {}), ...(taken ? { costCenterId: p!.costCenterId ?? null, text: p!.text ?? "", ruleId: p!.ruleId ?? null } : {}) }, match(row))));
		this.done(saved);
	}
	async onRun() {
		const sure = String(this.page().getProperty("/sure"));
		if (!(await this.confirm(this.text("qb.runConfirm", [sure]), this.text("qb.run")))) return;
		await this.run(async () => {
			const r = await request<{ assigned: number; booked: number; failed: { id: string; code: string }[] }>("POST", `${Q}/run`);
			MessageBox.success([this.text("qb.runResult", [String(r.assigned), String(r.booked)]), r.failed.length ? this.text("qb.runFailed", [String(r.failed.length)]) : ""].filter(Boolean).join("\n"));
		});
		this.reload();
	}
	async onAuto(event: Switch$ChangeEvent) {
		const auto = event.getParameter("state") ?? false, version = this.page().getProperty("/version") as number;
		if (await this.run(() => request("PATCH", Q, { auto }, match({ version })))) this.toast();
		this.reload();
	}
	async onImport() { if (await this.importStatement()) this.reload(); }
	onAssign() { this.router().navTo("finBank", {}); }
	onIgnore(event: { getSource(): Control }) { const { row } = this.at(event); this.done(this.reason(this.text("fin.ignore"), (reason) => request("POST", `${F}/bank-transactions/${row.id}/ignore`, { reason }, match(row)))); }

	// ── Einnahme oder Ausgabe ──
	private draft() { return this.page().getProperty("/entry") as Entry; }
	private clearEntry() {
		const old = this.draft(), paid = this.page().getProperty("/paid") as Account[];
		this.page().setProperty("/entry", { out: old.out ?? true, amount: "", accountId: "", taxKey: "", paidId: old.paidId || (paid[0]?.id ?? ""), postedOn: old.postedOn || this.today(), document: "", text: "", costCenterId: "", errors: {}, net: "0.00", tax: "0.00" });
	}
	onEntry(event?: { getSource(): Control }) {
		const field = event?.getSource().data("field") as string | null;
		if (field) this.page().setProperty(`/entry/errors/${field}`, "");
		const e = this.draft(), n = decimal(e.amount), gross = n && /^\d+(\.\d{1,2})?$/.test(n) ? total([n]) : "0.00", tax = taxOf(gross, e.taxKey);
		this.page().setProperty("/entry/tax", tax); this.page().setProperty("/entry/net", total([gross, negate(tax)]));
	}
	onDirection(event: SegmentedButton$SelectionChangeEvent) { this.page().setProperty("/entry/out", event.getParameter("item")?.getKey() !== "in"); }
	onEntryAmount(event: InputBase$ChangeEvent) { const n = decimal(event.getSource().getValue()); if (n !== undefined) this.page().setProperty("/entry/amount", input(total([n]))); this.onEntry(event); }
	onEntryAccountChange(event: ComboBox$ChangeEvent) {
		const box = event.getSource();
		this.page().setProperty("/entry/taxKey", this.taxFor(box.getSelectedKey()));
		this.onEntry(event);
		if (box.getValue() && !box.getSelectedKey()) this.page().setProperty("/entry/errors/accountId", this.text("acc.accountUnknown"));
	}
	async onEntrySave() {
		const e = this.draft(), n = decimal(e.amount), required = this.text("fin.required"), account = this.loaded.accounts.find((a) => a.id === e.accountId);
		const errors = {
			...(!n || !/^\d+(\.\d{1,2})?$/.test(n) || Number(n) === 0 ? { amount: this.text("fin.number") } : {}), ...(account ? {} : { accountId: required }), ...(e.postedOn ? {} : { postedOn: required }), ...(e.paidId ? {} : { paidId: required }),
			...(account?.costCenterRequired && !e.costCenterId ? { costCenterId: required } : {})
		};
		this.page().setProperty("/entry/errors", errors);
		if (Object.keys(errors).length) return;
		const gross = total([n!]), side = (own: boolean) => (own === e.out ? { debit: gross, credit: "0.00" } : { debit: "0.00", credit: gross });
		await this.run(async () => {
			try {
				const { id } = await request<{ id: string }>("POST", `${L}/journal`, { postedOn: e.postedOn, documentDate: e.postedOn, document: e.document.trim(), text: e.text.trim() || account!.name, lines: [{ accountId: e.accountId, taxKey: e.taxKey, costCenterId: e.costCenterId || null, ...side(true) }, { accountId: e.paidId, ...side(false) }] });
				this.page().setProperty("/posted", [{ id, day: e.postedOn, text: e.text.trim() || account!.name, account: account!.name, amount: e.out ? negate(gross) : gross }, ...(this.page().getProperty("/posted") as object[])]);
				this.toast("qb.booked");
				this.clearEntry();
				(this.byId("amount") as Control).focus();
			} catch (error) {
				if (!(error instanceof ApiError) || !error.details?.length) throw error;
				this.page().setProperty("/entry/errors", Object.fromEntries(error.details.map((x) => [(x.target ?? "").replace(/^lines\/\d+\//, ""), x.message])));
			}
		});
	}
	onPostedOpen(event: { getSource(): Control }) { void this.showEntry(this.row<{ id: string }>(event, "d").id); }

	// ── Regeln ──
	private editRule(data: Values, rule?: Rule) {
		const { accounts } = this.page().getData() as { accounts: Account[] }, select = (name: string, label: string, options: Field["options"]): Field => ({ name, label, type: "select", options });
		this.done(this.ask({
			title: this.text(rule ? "qb.ruleEdit" : "qb.ruleNew"), saveText: this.text("save"), numbers: ["amountMin", "amountMax"],
			data: { name: "", direction: "out", counterparty: "", purpose: "", iban: "", amountMin: "", amountMax: "", accountId: accounts[0]?.id ?? "", taxKey: "", costCenterId: "", text: "", auto: false, active: true, ...data },
			fields: [
				{ name: "name", group: "mc.g.rule", label: "name", required: true, maxLength: 100 }, select("direction", "qb.direction", this.options("qb.", ["out", "in"])),
				{ name: "counterparty", group: "mc.g.recognise", label: "fin.counterparty", maxLength: 200, hint: "qb.wordHint" }, { name: "purpose", label: "qb.purpose", maxLength: 200 }, { name: "iban", label: "fin.iban", maxLength: 50 },
				{ name: "amountMin", label: "qb.amountMin", type: "number" }, { name: "amountMax", label: "qb.amountMax", type: "number" },
				select("accountId", "qb.category", accounts.map((a) => ({ key: a.id, text: `${a.name} (${a.number})` }))), select("taxKey", "acc.taxKey", this.page().getProperty("/taxKeys") as Field["options"]), select("costCenterId", "acc.costCenter", this.page().getProperty("/centers") as Field["options"]),
				{ name: "text", group: "mc.g.more", label: "fin.postingText", maxLength: 200 }, { name: "auto", label: "qb.ruleAuto", type: "check", hint: "qb.ruleAutoHint" }, ...(rule ? [{ name: "active", label: "qb.ruleActive", type: "check" } as Field] : [])
			],
			save: (v) => {
				const body = { name: v.name, direction: v.direction, counterparty: v.counterparty, purpose: v.purpose, iban: v.iban, amountMin: v.amountMin || null, amountMax: v.amountMax || null, accountId: v.accountId, taxKey: v.taxKey, costCenterId: v.costCenterId || null, text: v.text, auto: v.auto, active: v.active };
				return rule ? request("PUT", `${Q}/rules/${rule.id}`, body, match(rule)) : request("POST", `${Q}/rules`, body);
			}
		}));
	}
	onRuleNew() { this.editRule({}); }
	onRuleEdit(event: { getSource(): Control }) { const r = this.row<Rule>(event, "d"); this.editRule({ ...r, amountMin: input(r.amountMin), amountMax: input(r.amountMax), costCenterId: r.costCenterId ?? "" }, r); }
	/** Aus einem Umsatz: Merkmale und gewähltes Konto sind schon eingetragen */
	onRuleFrom(event: { getSource(): Control }) {
		const { row } = this.at(event);
		this.editRule({ name: (row.counterparty || row.purpose).slice(0, 100), direction: row.amount.startsWith("-") ? "out" : "in", counterparty: row.counterparty, purpose: row.counterparty ? "" : row.purpose.slice(0, 200), ...(row.accountId ? { accountId: row.accountId, taxKey: row.taxKey } : {}) });
	}
	async onRuleDelete(event: { getSource(): Control }) {
		const r = this.row<Rule>(event, "d");
		if (await this.confirm(this.text("qb.ruleDeleteConfirm", [r.name]), this.text("qb.ruleDelete"))) this.done(this.run(() => request("DELETE", `${Q}/rules/${r.id}`, undefined, match(r))));
	}

	// ── Zuletzt gebucht ──
	onRecentOpen(event: { getSource(): Control }) { const r = this.row<Recent>(event, "d"); if (r.entryId) void this.showEntry(r.entryId); else this.router().navTo("finBank", { "?query": { tab: "payments" } }); }
	async onUndo(event: { getSource(): Control }) {
		const r = this.row<Recent>(event, "d");
		if (await this.confirm(this.text("qb.undoConfirm", [r.purpose]), this.text("qb.undo"))) this.done(this.run(() => request("POST", `${F}/bank-transactions/${r.id}/unbook`, undefined, match(r))));
	}
}
