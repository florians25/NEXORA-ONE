import Device from "sap/ui/Device";
import MessageBox from "sap/m/MessageBox";
import type { Button$PressEvent } from "sap/m/Button";
import type { ComboBox$ChangeEvent } from "sap/m/ComboBox";
import type { Select$ChangeEvent } from "sap/m/Select";
import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import { preview } from "../service/documents";
import { contentUrl, R, uploadReceipts, type ReceiptFile } from "../service/receipts";
import AccountingBase, { type Account, type Choices } from "./AccountingBase";
import { decimal, F, input, match, negate, total, type Versioned } from "./FinanceBase";

interface Match { id: string; bookedOn: string; amount: string; counterparty: string; purpose: string; entryId: string | null; entryNo: number | null }
interface Receipt extends ReceiptFile, Versioned { state: string; scanStatus: string; readState: string; direction: "in" | "out"; amount: string | null; receiptDate: string | null; seller: string; documentNo: string; taxes: { rate: "19" | "7" | "0"; gross: string }[]; twin: string | null; usual: { accountId: string; costCenterId: string | null } | null; matches?: Match[]; entries: { id: string; no: number; reversed: boolean }[]; paidWith: "" | "cash" | "company" | "private"; note: string; orderNumber: string | null; createdBy: string }
interface Line { accountId: string; taxKey: string; amount: string; costCenterId: string; read: boolean; errors: Record<string, string> }
/** Ohne Beleg wird ein Kontoumsatz aufgeteilt */
interface Draft { receipt: Receipt | null; transaction: Versioned | null; title: string; src: string; out: boolean; amount: string; receiptDate: string; seller: string; document: string; text: string; paid: string; paidOptions: { key: string; text: string }[]; lines: Line[]; rest: string; errors: Record<string, string>; saving: boolean; twin: string; hint: string; submitted: string; advice: string }
export interface Splittable extends Versioned { amount: string; counterparty: string; purpose: string; accountId: string; taxKey: string }

/**
 * Belege im Schnellbuchen: ablegen, Vorschlag prüfen, buchen, anhängen, verwerfen. Teilt auch Kontoumsätze auf mehrere Konten auf.
 * @namespace nexora.web.controller
 */
export default abstract class QuickReceipts extends AccountingBase {
	protected loaded!: Choices;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private asked = 0;

	protected taxFor(id: string) { const key = this.loaded.accounts.find((a) => a.id === id)?.taxKey ?? ""; return this.loaded.taxKeys.includes(key) ? key : ""; }

	// ── Liste ──
	protected initReceipts() { this.setJson("b", { value: [], state: "open", counts: {}, loading: false, touch: Device.system.phone || Device.system.tablet, states: this.options("rc.state.", ["open", "booked", "discarded"]) }); }
	protected stopReceipts() { this.asked++; clearTimeout(this.timer); }
	protected async loadReceipts(quiet = false) {
		clearTimeout(this.timer);
		const ticket = ++this.asked, m = this.json("b");
		if (!quiet) m.setProperty("/loading", true);
		const load = async () => {
			const v = await request<{ value: Receipt[]; counts: Record<string, number> }>("GET", `${R}?state=${m.getProperty("/state")}`);
			if (ticket !== this.asked) return;
			this.patch(m, { value: v.value.map((r) => ({ ...r, ...this.status(r) })), counts: v.counts, open: v.counts.open ?? 0 });
			if (v.value.some((r) => r.state === "open" && this.busy(r))) this.timer = setTimeout(() => { if (ticket === this.asked) void this.loadReceipts(true); }, 1500);
		};
		// Beim stillen Nachladen keine Fehlermeldung im Sekundentakt
		if (quiet) await load().catch(() => undefined); else await this.run(load);
		if (ticket === this.asked) m.setProperty("/loading", false);
	}
	private busy(r: Receipt) { return r.readState === "pending"; }
	private status(r: Receipt): { hint: string; hintState: string; entryId: string | null } {
		const entry = r.entries.find((e) => !e.reversed), at = (key: string, hintState: string, args: string[] = []) => ({ hint: this.text(key, args), hintState, entryId: entry?.id ?? null });
		if (entry) return at("rc.posted", "Success", [String(entry.no)]);
		if (r.scanStatus === "infected") return at("rc.infected", "Error");
		if (r.state === "discarded") return at("rc.state.discarded", "None");
		if (this.busy(r)) return at("rc.reading", "Information");
		if (r.twin) return at("rc.twin", "Warning", [r.twin]);
		const [first, more] = r.matches ?? [];
		if (first) return more ? at("rc.matches", "Information", [String(r.matches!.length)]) : at(first.entryId ? "rc.matchBooked" : "rc.match", "Success", [this.ff.day(first.bookedOn)]);
		return r.amount ? at("rc.read", "None") : at("rc.unread", "Warning");
	}
	onReceiptState() { void this.loadReceipts(); }
	async onReceiptUpload(camera = false) {
		const { stored, problems } = await uploadReceipts(this, { camera });
		if (problems.length) MessageBox.warning(problems.join("\n"));
		if (stored) { this.json("b").setProperty("/state", "open"); await this.loadReceipts(); }
	}
	onReceiptPhoto() { void this.onReceiptUpload(true); }
	onReceiptPick() { void this.onReceiptUpload(); }
	private receiptAt(event: { getSource(): Control }) { return this.row<Receipt>(event, "b"); }
	onReceiptPreview(event: { getSource(): Control }) { this.look(this.receiptAt(event)); }
	private look(r: ReceiptFile) { preview(this, { title: `${r.number} · ${r.fileName}`, fileName: r.fileName, mimeType: r.mimeType }, contentUrl(r.id)); }
	onReceiptOpen(event: { getSource(): Control }) { this.open(this.receiptAt(event)); }
	private open(r: Receipt) {
		const entry = r.entries.find((e) => !e.reversed);
		if (entry) void this.showEntry(entry.id);
		else if (r.state === "open" && r.scanStatus !== "infected" && this.json("d").getProperty("/active") && this.may("finance.write")) void this.bookReceipt(r);
		else this.look(r);
	}
	/** Aus der Dokumentensuche: genau diesen Beleg zeigen */
	protected async openReceipt(id: string) {
		await this.run(async () => {
			const r = await request<Receipt>("GET", `${R}/${id}`);
			this.open((this.json("b").getProperty("/value") as Receipt[]).find((x) => x.id === id) ?? r);
		});
	}
	onReceiptDiscard(event: { getSource(): Control }) { const r = this.receiptAt(event); this.settled(this.reason(this.text("rc.discard"), (reason) => request("POST", `${R}/${r.id}/discard`, { reason }, match(r)))); }
	onReceiptRestore(event: { getSource(): Control }) { const r = this.receiptAt(event); this.settled(this.run(() => request("POST", `${R}/${r.id}/restore`, undefined, match(r)))); }
	private settled(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) this.toast(); void this.loadReceipts(); }); }

	// ── Buchen ──
	private line(x: Partial<Line> = {}): Line { return { accountId: "", taxKey: "", amount: "", costCenterId: "", read: false, errors: {}, ...x }; }
	private async bookReceipt(r: Receipt) {
		const out = r.direction === "out", side = out ? "input" : "output", key = (rate: string) => (this.loaded.taxKeys.includes(`${side}_${rate}`) ? `${side}_${rate}` : "");
		const known = r.usual && this.loaded.accounts.some((a) => a.id === r.usual!.accountId) ? r.usual : null, usual = { accountId: known?.accountId ?? "", costCenterId: known?.costCenterId ?? "" };
		// Ohne Vorsteuerabzug lohnt keine Aufteilung nach Steuersätzen
		const rated = r.taxes.some((t) => key(t.rate)) ? r.taxes.map((t) => this.line({ ...usual, taxKey: key(t.rate), amount: input(t.gross), read: true })) : [this.line({ ...usual, taxKey: usual.accountId ? this.taxFor(usual.accountId) : "", amount: input(r.amount) })];
		const paid = this.json("d").getProperty("/paid") as (Account & { text: string })[];
		const paidOptions = [
			...(r.matches ?? []).map((m) => ({ key: m.entryId ? `entry:${m.entryId}` : `bank:${m.id}`, text: this.text(m.entryId ? "rc.paidEntry" : "rc.paidBank", [this.ff.day(m.bookedOn), m.counterparty || m.purpose.slice(0, 60) || this.text("fin.unknownParty"), String(m.entryNo ?? "")]) })),
			// Karte und Auslage brauchen eine bewusste Wahl; Kasse als Vorgabe wäre dort falsch
			...(!r.matches?.length && ["company", "private"].includes(r.paidWith) ? [{ key: "", text: this.text("fin.choose") }] : []),
			// „Später erstatten“ gibt es nur bei Auslagen; der Betrag steht dann als Verbindlichkeit im Journal
			...paid.filter((a) => a.type !== "liability" || r.paidWith === "private").map((a) => ({ key: `account:${a.id}`, text: a.text }))
		];
		await this.openDraft({ receipt: r, title: this.text("rc.book", [r.number]), src: contentUrl(r.id), out, amount: input(r.amount), receiptDate: r.receiptDate ?? "", seller: r.seller, document: r.documentNo, paidOptions, paid: paidOptions[0]?.key ?? "", lines: rated, twin: r.twin ? this.text("rc.twinHint", [r.twin]) : "", hint: this.text(r.amount ? "rc.checkHint" : "rc.typeHint"),
			submitted: r.paidWith ? [this.text(`rc.by.${r.paidWith}`, [r.createdBy]), r.note, r.orderNumber && this.text("rc.forOrder", [r.orderNumber])].filter(Boolean).join(" · ") : "", advice: this.text(r.paidWith === "private" ? "rc.privateHint" : "rc.cardHint")
		});
	}
	protected async splitTransaction(t: Splittable) {
		await this.openDraft({ transaction: t, title: this.text("rc.split"), out: t.amount.startsWith("-"), amount: input(t.amount.replace("-", "")), text: t.purpose.slice(0, 200) || t.counterparty.slice(0, 200), lines: [this.line({ accountId: t.accountId, taxKey: t.taxKey }), this.line()], hint: `${t.counterparty} · ${t.purpose}` });
	}
	private async openDraft(x: Partial<Draft>) {
		this.setJson("r", { receipt: null, transaction: null, src: "", receiptDate: "", seller: "", document: "", text: "", paid: "", paidOptions: [], errors: {}, rest: "0.00", saving: false, twin: "", submitted: "", advice: "", ...x }).setSizeLimit(2000);
		this.balance();
		await this.openDialog("FinReceipt");
	}
	private receiptDraft() { return this.json("r").getData() as Draft; }
	private gross(v: string) { const n = decimal(v); return n && /^\d+(\.\d{1,2})?$/.test(n) ? total([n]) : null; }
	/** Was auf die Zeilen noch zu verteilen ist */
	private balance() { const d = this.receiptDraft(); this.json("r").setProperty("/rest", total([this.gross(d.amount) ?? "0.00", ...d.lines.map((l) => negate(this.gross(l.amount) ?? "0.00"))])); }
	onDraft(event: { getSource(): Control }) { const field = event.getSource().data("field") as string | null; if (field) this.json("r").setProperty(`/errors/${field}`, ""); this.json("r").setProperty("/errors/lines", ""); this.balance(); }
	onDraftSide(event: Select$ChangeEvent) {
		const m = this.json("r");
		m.setProperty("/out", event.getParameter("selectedItem")?.getKey() !== "in");
		const d = this.receiptDraft();
		d.lines.forEach((l, i) => { m.setProperty(`/lines/${i}/taxKey`, this.swap(l.taxKey, d.out)); });
		// Kontoumsätze passen nur in der gelesenen Richtung
		const same = d.receipt?.direction === (d.out ? "out" : "in"), options = d.paidOptions.filter((o) => same || o.key.startsWith("account:"));
		if (!options.some((o) => o.key === d.paid)) m.setProperty("/paid", options[0]?.key ?? "");
	}
	private swap(key: string, out: boolean) { const to = key.replace(/^(input|output)_/, out ? "input_" : "output_"); return this.loaded.taxKeys.includes(to) ? to : ""; }
	onDraftAmount(event: { getSource(): Control }) {
		const m = this.json("r"), d = this.receiptDraft(), n = this.gross(d.amount);
		if (n) m.setProperty("/amount", input(n));
		if (d.lines.length === 1) m.setProperty("/lines/0/amount", d.amount);
		this.onDraft(event);
	}
	private lineAt(event: { getSource(): Control }) { return event.getSource().getBindingContext("r")!.getPath(); }
	onLineAccount(event: ComboBox$ChangeEvent) {
		const box = event.getSource(), path = this.lineAt(event), m = this.json("r");
		m.setProperty(`${path}/errors/accountId`, box.getValue() && !box.getSelectedKey() ? this.text("acc.accountUnknown") : "");
		// Der gelesene Steuersatz gilt vor der Voreinstellung des Kontos
		if (!m.getProperty(`${path}/read`)) m.setProperty(`${path}/taxKey`, this.taxFor(box.getSelectedKey()));
	}
	onLineTax(event: { getSource(): Control }) { this.json("r").setProperty(`${this.lineAt(event)}/read`, true); this.json("r").setProperty(`${this.lineAt(event)}/errors/taxKey`, ""); }
	onLineAmount(event: { getSource(): Control }) {
		const path = this.lineAt(event), m = this.json("r"), n = this.gross(m.getProperty(`${path}/amount`) as string);
		if (n) m.setProperty(`${path}/amount`, input(n));
		m.setProperty(`${path}/errors/amount`, ""); m.setProperty("/errors/lines", "");
		this.balance();
	}
	onLineCenter(event: { getSource(): Control }) { this.json("r").setProperty(`${this.lineAt(event)}/errors/costCenterId`, ""); }
	onLineAdd() { const d = this.receiptDraft(); this.json("r").setProperty("/lines", [...d.lines, this.line({ amount: d.rest.startsWith("-") || d.rest === "0.00" ? "" : input(d.rest) })]); this.balance(); }
	onLineRemove(event: { getSource(): Control }) {
		const at = Number(this.lineAt(event).split("/").at(-1)), d = this.receiptDraft(), lines = d.lines.filter((_l, i) => i !== at);
		if (lines.length === 1) lines[0]!.amount = d.amount;
		this.json("r").setProperty("/lines", lines);
		this.balance();
	}
	async onDraftSave(event: Button$PressEvent) {
		const m = this.json("r"), d = this.receiptDraft(), required = this.text("fin.required"), source = event.getSource(), [kind, target] = d.paid.split(":") as [string, string];
		if (d.receipt && kind === "entry") return this.finish(source, () => request("POST", `${R}/${d.receipt!.id}/attach`, { entryId: target }, match(d.receipt!)));
		const amount = this.gross(d.amount), errors: Record<string, string> = {
			...(!amount || amount === "0.00" ? { amount: this.text("fin.number") } : {}), ...(d.receipt && !d.receiptDate ? { receiptDate: required } : {}), ...(d.receipt && !target ? { paid: required } : {}), ...(amount && d.rest !== "0.00" ? { lines: this.text("rc.restOpen", [this.ff.money(d.rest)]) } : {})
		};
		const lines = d.lines.map((l) => {
			const account = this.loaded.accounts.find((a) => a.id === l.accountId), n = this.gross(l.amount);
			return { ...l, errors: { ...(account ? {} : { accountId: this.text("qb.chooseCategory") }), ...(!n || n === "0.00" ? { amount: this.text("fin.number") } : {}), ...(account?.costCenterRequired && !l.costCenterId ? { costCenterId: required } : {}) } };
		});
		m.setProperty("/errors", errors); m.setProperty("/lines", lines);
		if (Object.keys(errors).length || lines.some((l) => Object.keys(l.errors).length)) return undefined;
		const parts = lines.map((l) => ({ accountId: l.accountId, taxKey: l.taxKey, amount: this.gross(l.amount), costCenterId: l.costCenterId || null }));
		return this.finish(source, () => (d.transaction
			? request("POST", `${F}/bank-transactions/${d.transaction.id}/book`, { text: d.text.trim(), lines: parts }, match(d.transaction))
			: request("POST", `${R}/${d.receipt!.id}/book`, { direction: d.out ? "out" : "in", receiptDate: d.receiptDate, seller: d.seller.trim(), document: d.document.trim(), text: d.text.trim(), lines: parts, ...(kind === "bank" ? { bankTransactionId: target } : { paidId: target }) }, match(d.receipt!))));
	}
	private async finish(source: Control, save: () => Promise<unknown>) {
		const m = this.json("r");
		m.setProperty("/saving", true);
		await this.run(async () => {
			try {
				await save();
				this.onCloseDialog({ getSource: () => source });
				this.toast("qb.booked");
				this.reload();
			} catch (error) {
				if (!(error instanceof ApiError) || !error.details?.length) throw error;
				// Zeilenfehler ans Feld der Zeile, alles Übrige an das gleichnamige Feld
				const other: string[] = [];
				for (const x of error.details) {
					const [, row, field] = /^lines\/(\d+)\/(accountId|taxKey|amount|costCenterId)$/.exec(x.target ?? "") ?? [];
					if (field && this.receiptDraft().lines[Number(row)]) m.setProperty(`/lines/${row}/errors/${field}`, x.message);
					else if (x.target === "paidId" || x.target === "postedOn") m.setProperty(`/errors/${x.target === "paidId" ? "paid" : "receiptDate"}`, x.message);
					else other.push(x.message);
				}
				if (other.length) m.setProperty("/errors/lines", other.join(" "));
			}
		});
		m.setProperty("/saving", false);
	}
}
