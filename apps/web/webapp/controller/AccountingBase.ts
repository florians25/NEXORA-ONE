import type { Button$PressEvent } from "sap/m/Button";
import type { ComboBox$ChangeEvent } from "sap/m/ComboBox";
import type Control from "sap/ui/core/Control";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import MessageBox from "sap/m/MessageBox";
import { request } from "../service/Api";
import { preview } from "../service/documents";
import { contentUrl, R, uploadReceipts, type ReceiptFile } from "../service/receipts";
import FinanceBase, { F, match, type List } from "./FinanceBase";
import { openRecord, type Field, type Option, type Values } from "./RecordDialog";

export const L = `${F}/ledger`;
export interface Account { id: string; number: string; name: string; type: string; role: string; reportGroup: string; taxKey: string; costCenterRequired: boolean }
export interface Choices { active: boolean; taxKeys: string[]; groups: Record<string, string[]>; accounts: Account[]; costCenters: { id: string; code: string; name: string }[] }
interface EntryLine { accountId: string; account: string; accountName: string; partner: string | null; costCenter: string | null; taxKey: string }
export interface Entry { id: string; source: string; sourceId: string | null; sourceLabel: string | null; postedOn: string; document: string; documentDate: string | null; text: string; note: string; reversesId: string | null; reversesNo: number | null; reversedId: string | null; reversedNo: number | null; lines: EntryLine[] }
interface CodingItem { id: string; ownAccountId: string | null; origin: string; account: string; accountName: string; assetNumber: string | null; assetId: string | null; fixedAsset: boolean; chosen: string; invalid?: boolean }
interface Coding { id: string; version: number; number: string; status: string; active: boolean; items: CodingItem[]; all?: string }

/** Seite zum Beleg, aus dem eine Buchung entstand */
const SOURCE: Record<string, string> = { invoice: "finInvoice", supplier_invoice: "supplierInvoice" };
const isDay = (v: string | undefined): v is string => /^\d{4}-\d\d-\d\d$/.test(v ?? "");

/**
 * Gemeinsames der Buchhaltungsseiten: Buchung ansehen, Kontierung, Auswahllisten.
 * @namespace nexora.web.controller
 */
export default abstract class AccountingBase extends FinanceBase {
	private choicesLoaded: Promise<Choices> | undefined;

	protected choices(fresh = false): Promise<Choices> {
		if (fresh || !this.choicesLoaded) { this.choicesLoaded = request<Choices>("GET", `${L}/choices`); this.choicesLoaded.catch(() => { this.choicesLoaded = undefined; }); }
		return this.choicesLoaded;
	}
	protected accountOptions(list: Account[], fits: (a: Account) => boolean, empty?: string): Option[] { return [...(empty === undefined ? [] : [{ key: "", text: empty }]), ...list.filter(fits).map((a) => ({ key: a.id, text: `${a.number} ${a.name}` }))]; }
	protected centerOptions(list: Choices["costCenters"]): Option[] { return [{ key: "", text: this.text("acc.none") }, ...list.map((k) => ({ key: k.id, text: `${k.code} ${k.name}` }))]; }
	/** Zeitraum aus der Adresse, sonst laufendes Jahr */
	protected spanOf(q: Record<string, string>) { return { from: isDay(q.from) ? q.from : `${this.today().slice(0, 4)}-01-01`, to: isDay(q.to) ? q.to : this.today() }; }
	protected reload(): void { /* Seiten laden hier neu */ }
	protected done(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) { this.toast(); this.reload(); } }); }
	/** Ausleitungen mit Buchungsdaten verlangen eine frische Bestätigung der Anmeldung */
	protected async download(url: string) { let ok = false; await this.run(async () => { ok = await ensureConfirmed(); }); if (ok) await this.openFile(url); }

	onLedger() { this.router().navTo("finLedger", {}); }
	onChart() { this.router().navTo("finAccounts", {}); }

	// ── Buchung ansehen ──
	protected async showEntry(id: string) {
		await this.run(async () => {
			const e = await request<Entry>("GET", `${L}/journal/${id}`), route = SOURCE[e.source];
			const allowed = e.source === "supplier_invoice" ? this.may("purchase.read") : this.may("invoice.internal");
			this.setJson("e", {
				...e, canAttach: this.may("finance.write") && !e.reversedId && !e.reversesId, linked: !!route && !!e.sourceId && allowed, sourceText: `${this.text(`acc.source.${e.source}`)}${e.sourceLabel ? ` ${e.sourceLabel}` : ""}`,
				reversalText: e.reversesNo ? this.text("acc.reverses", [String(e.reversesNo)]) : e.reversedNo ? this.text("acc.reversedBy", [String(e.reversedNo)]) : "",
				lines: e.lines.map((l) => ({ ...l, assigned: [l.partner, l.costCenter, l.taxKey && this.text(`acc.tax.${l.taxKey}`)].filter(Boolean).join(" · ") }))
			});
			await this.openDialog("FinEntry");
		});
	}
	private entry() { return this.json("e").getData() as Entry; }
	onEntryClose(event: Button$PressEvent) { this.onCloseDialog(event); }
	onEntryClosed() { /* Seiten mit Adresse je Buchung überschreiben das */ }
	onEntrySource(event: { getSource(): Control }) { const e = this.entry(); this.onCloseDialog(event); this.router().navTo(SOURCE[e.source], { id: e.sourceId! }); }
	onEntryReversal() { const e = this.entry(); void this.showEntry((e.reversesId ?? e.reversedId)!); }
	onEntryReceipt(event: { getSource(): Control }) { const r = this.row<ReceiptFile>(event, "e"); preview(this, { title: `${r.number} · ${r.fileName}`, fileName: r.fileName, mimeType: r.mimeType }, contentUrl(r.id)); }
	async onEntryAttach() {
		const { id } = this.entry(), { stored, problems } = await uploadReceipts(this, { entryId: id });
		if (problems.length) MessageBox.warning(problems.join("\n"));
		if (stored) void this.showEntry(id);
	}
	async onEntryDetach(event: { getSource(): Control }) {
		const r = this.row<ReceiptFile>(event, "e"), { id } = this.entry();
		if (await this.confirm(this.text("rc.detachConfirm", [r.number]), this.text("rc.detach")) && await this.run(() => request("DELETE", `${R}/${r.id}/entries/${id}`, undefined, match(r)))) void this.showEntry(id);
	}
	onEntryAccount(event: { getSource(): Control }) { const { accountId } = this.row<EntryLine>(event, "e"), year = this.entry().postedOn.slice(0, 4), today = this.today(); this.onCloseDialog(event); this.router().navTo("finAccount", { id: accountId, "?query": { from: `${year}-01-01`, to: year === today.slice(0, 4) ? today : `${year}-12-31` } }); }
	onEntryCopy(event: Button$PressEvent) { const { id } = this.entry(); this.onCloseDialog(event); this.router().navTo("finPosting", { "?query": { copy: id } }); }
	onEntryReverse(event: Button$PressEvent) {
		const { id } = this.entry(), source = event.getSource();
		void this.askReversal(id).then((ok) => { if (ok) { this.onCloseDialog({ getSource: () => source }); this.toast(); this.reload(); } });
	}
	protected askReversal(id: string) {
		return this.ask({
			title: this.text("fin.reverseEntry"), saveText: this.text("fin.reverseEntry"), data: { postedOn: this.today(), reason: "" },
			fields: [{ name: "postedOn", label: "fin.day", type: "date", required: true }, { name: "reason", label: "fin.reason", required: true, maxLength: 120 }], save: (v) => request("POST", `${L}/journal/${id}/reverse`, { postedOn: v.postedOn, reason: v.reason })
		});
	}

	// ── Kontierung einer Eingangsrechnung ──
	protected async showCoding(invoiceId: string) {
		await this.run(async () => {
			const [k, { accounts }] = await Promise.all([request<Coding>("GET", `${F}/supplier-invoices/${invoiceId}/accounts`), this.choices()]);
			const fits = accounts.filter((a) => (a.type === "expense" || a.type === "asset") && ["", "purchase"].includes(a.role)).map((a) => ({ id: a.id, text: `${a.number} ${a.name}` }));
			this.setJson("k", {
				...k, all: "", accounts: fits,
				items: k.items.map((i) => ({ ...i, active: k.active && !["rejected", "cancelled"].includes(k.status), chosen: i.ownAccountId ?? "", default: i.ownAccountId ? this.text("acc.useDefault") : `${i.account ?? ""} ${i.accountName ?? ""}`.trim(), originText: i.assetNumber ? this.text("acc.isAsset", [i.assetNumber]) : this.text(`acc.origin.${i.origin}`) }))
			}).setSizeLimit(2000);
			await this.openDialog("FinCodingDialog");
		});
	}
	onCodingChange(event: ComboBox$ChangeEvent) {
		const box = event.getSource(), path = box.getBindingContext("k")!.getPath();
		this.json("k").setProperty(`${path}/invalid`, !!box.getValue() && !box.getSelectedKey());
	}
	onCodingAll() {
		const k = this.json("k"), { all, items } = k.getData() as Coding;
		if (all) k.setProperty("/items", items.map((i) => (i.assetId ? i : { ...i, chosen: all, invalid: false })));
	}
	onCodingClose(event: Button$PressEvent) { this.onCloseDialog(event); }
	onCodingClosed() { /* Seiten mit Adresse je Rechnung überschreiben das */ }
	async onCodingSave(event: Button$PressEvent) {
		const k = this.json("k").getData() as Coding, source = event.getSource();
		if (k.items.some((i) => i.invalid)) { this.toast("acc.accountUnknown"); return; }
		const items = k.items.filter((i) => (i.chosen || null) !== i.ownAccountId).map((i) => ({ id: i.id, accountId: i.chosen || null }));
		if (!items.length) { this.onCloseDialog({ getSource: () => source }); return; }
		if (await this.run(() => request("PUT", `${F}/supplier-invoices/${k.id}/accounts`, { items }, match(k)))) { this.onCloseDialog({ getSource: () => source }); this.toast(); this.reload(); }
	}

	// ── Vorgabekonten ──
	async onDefaults() {
		await this.run(async () => {
			type Row = { id: string; version: number; name: string; accountId: string | null };
			const [d, { accounts }] = await Promise.all([request<{ groups: Row[]; suppliers: Row[] }>("GET", `${L}/defaults`), this.choices()]);
			const options = this.accountOptions(accounts, (a) => (a.type === "expense" || a.type === "asset") && ["", "purchase"].includes(a.role), this.text("acc.noDefault"));
			const name = (r: Row) => `${r.name}${r.accountId ? ` · ${options.find((o) => o.key === r.accountId)?.text ?? ""}` : ""}`, list = (rows: Row[]) => rows.map((r) => ({ key: r.id, text: name(r) }));
			const rows = (kind: unknown) => (kind === "group" ? d.groups : d.suppliers), kinds = [...(d.groups.length ? ["group"] : []), ...(d.suppliers.length ? ["supplier"] : [])];
			if (!kinds.length) { this.toast("acc.noDefaults"); return; }
			const start = rows(kinds[0])[0];
			const fields: Field[] = [{ name: "kind", label: "acc.defaultFor", type: "select", options: this.options("acc.default.", kinds) }, { name: "target", label: "name", type: "select", options: list(rows(kinds[0])) }, { name: "accountId", label: "fin.account", type: "select", options }];
			this.done(openRecord(this, {
				title: this.text("acc.defaults"), fields, data: { kind: kinds[0], target: start.id, accountId: start.accountId ?? "" },
				changed: (field, model) => {
					const v = model.getData() as Values;
					if (field === "kind") { model.setProperty("/options/target", list(rows(v.kind))); model.setProperty("/target", rows(v.kind)[0]?.id ?? ""); }
					if (field !== "accountId") model.setProperty("/accountId", rows(v.kind).find((r) => r.id === (model.getProperty("/target") as string))?.accountId ?? "");
				},
				save: (v) => { const r = rows(v.kind).find((x) => x.id === v.target)!; return request("PUT", `${L}/defaults/${v.kind as string}/${r.id}`, { accountId: v.accountId || null }, match(r)); }
			}));
		});
	}
}
export type { List };
