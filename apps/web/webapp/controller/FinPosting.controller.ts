import type { Input$SuggestEvent } from "sap/m/Input";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import type Input from "sap/m/Input";
import type { ComboBox$ChangeEvent } from "sap/m/ComboBox";
import type { Select$ChangeEvent } from "sap/m/Select";
import type Table from "sap/m/Table";
import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import AccountingBase, { L, type Account, type Choices, type Entry, type List } from "./AccountingBase";
import { decimal, input, match, negate, total } from "./FinanceBase";

interface Line { no: number; accountId: string; partnerId: string; partnerName: string; needsPartner: boolean; partners: object[]; costCenterId: string; taxKey: string; debit: string; credit: string; errors: Record<string, string> }
interface Stored { accountId: string; partnerId: string | null; partnerName?: string | null; partner?: string | null; costCenterId: string | null; taxKey: string; debit: string; credit: string; role?: string }
interface Template { id: string; version: number; name: string; text: string; document: string; intervalMonths: number | null; startOn: string | null; endsOn: string | null; lines: Stored[] }
interface State { template: boolean; id: string; version: number; name: string; interval: string; startOn: string; endsOn: string; postedOn: string; documentDate: string; document: string; text: string; note: string; lines: Line[]; accounts: (Account & { text: string })[]; templates: Template[]; chosen: string; difference: string }

const amount = (v: string) => { const n = decimal(v); return n === undefined || Number(n) === 0 ? "0.00" : n; };
const used = (l: Line) => !!(l.accountId || l.debit.trim() || l.credit.trim());

/**
 * Buchungsmaske mit beliebig vielen Zeilen; dieselbe Maske bearbeitet Buchungsvorlagen.
 * @namespace nexora.web.controller
 */
export default class FinPosting extends AccountingBase {
	private timer: ReturnType<typeof setTimeout>;
	private checks = 0;

	onInit() {
		this.setJson("d", { loading: true, lines: [], errors: {}, preview: [], templates: [] }).setSizeLimit(2000);
		this.onRoute("finPosting", (_a, q) => { void this.load(q); });
	}
	private state() { return this.json("d").getData() as State; }
	private empty(): Line { return { no: 0, accountId: "", partnerId: "", partnerName: "", needsPartner: false, partners: [], costCenterId: "", taxKey: "", debit: "", credit: "", errors: {} }; }
	private setLines(lines: Line[]) { this.json("d").setProperty("/lines", lines.map((l, i) => ({ ...l, no: i + 1 }))); this.onChange(); }
	private fromStored(lines: Stored[]) { return lines.map((l) => ({ ...this.empty(), accountId: l.accountId, partnerId: l.partnerId ?? "", partnerName: l.partnerName ?? l.partner ?? "", needsPartner: this.needsPartner(l.accountId), costCenterId: l.costCenterId ?? "", taxKey: l.taxKey, debit: Number(l.debit) ? input(l.debit) : "", credit: Number(l.credit) ? input(l.credit) : "" })); }
	private needsCenter(id: string) { return this.state().accounts.find((a) => a.id === id)?.costCenterRequired ?? false; }
	/** Pflichtangaben, die am Konto hängen */
	private lacks(l: Line) { return { partner: this.needsPartner(l.accountId) && !l.partnerId, center: this.needsCenter(l.accountId) && !l.costCenterId }; }
	private needsPartner(id: string) { return ["receivable", "payable"].includes(this.state().accounts.find((a) => a.id === id)?.role ?? ""); }

	private async load(q: Record<string, string>) {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const [c, templates]: [Choices, List<Template>] = await Promise.all([this.choices(true), request<List<Template>>("GET", `${L}/templates`)]);
			const known = templates.value.find((t) => t.id === (q.template ?? q.use));
			this.patch(this.json("d"), {
				active: c.active, accounts: c.accounts.map((a) => ({ ...a, text: `${a.number} ${a.name}` })), centers: this.centerOptions(c.costCenters), taxKeys: [{ key: "", text: this.text("acc.tax.none") }, ...this.options("acc.tax.", c.taxKeys)], templates: templates.value, templateList: [{ id: "", name: this.text("acc.fromTemplate") }, ...templates.value],
				template: !!q.template, id: "", version: 0, name: "", interval: "", startOn: "", endsOn: "", chosen: "", postedOn: this.today(), documentDate: "", document: "", text: "", note: "", errors: {}, preview: []
			});
			this.setLines([this.empty(), this.empty()]);
			if (known) { this.fill(known); if (q.template) this.patch(this.json("d"), { id: known.id, version: known.version, name: known.name, interval: known.intervalMonths ? String(known.intervalMonths) : "", startOn: known.startOn ?? "", endsOn: known.endsOn ?? "" }); }
			if (q.copy) await this.copy(q.copy);
		});
		this.json("d").setProperty("/loading", false);
	}
	private fill(t: Template) { this.patch(this.json("d"), { text: t.text, document: t.document, chosen: t.id }); this.setLines(this.fromStored(t.lines)); }
	/** Gebuchte Zeilen sind netto; sie werden deshalb ohne Steuerschlüssel übernommen und ergeben dieselbe Buchung. */
	private async copy(id: string) {
		const e = await request<Omit<Entry, "lines"> & { lines: Stored[] }>("GET", `${L}/journal/${id}`);
		this.patch(this.json("d"), { text: e.text, document: e.document, note: e.note });
		this.setLines(this.fromStored(e.lines.map((l) => ({ ...l, taxKey: "" }))));
	}
	onTemplate(event: Select$ChangeEvent) { const t = this.state().templates.find((x) => x.id === event.getSource().getSelectedKey()); if (t) this.fill(t); }
	onClear() { this.patch(this.json("d"), { document: "", documentDate: "", text: "", note: "", chosen: "", errors: {} }); this.setLines([this.empty(), this.empty()]); }
	onBack() { this.router().navTo(this.state().template ? "finTemplates" : "finLedger", this.state().template ? {} : { "?query": { tab: "journal" } }); }

	// ── Zeilen ──
	private line(event: { getSource(): Control }) { const c = event.getSource().getBindingContext("d")!; return { path: c.getPath(), index: Number(c.getPath().split("/").pop()), line: c.getObject() as Line }; }
	onAdd() { this.setLines([...this.state().lines, this.empty()]); this.focusLast(); }
	private focusLast() { setTimeout(() => ((this.byId("lines") as Table).getItems().at(-1) as unknown as { getCells(): Control[] } | undefined)?.getCells()[1]?.focus(), 50); }
	onRemove(event: { getSource(): Control }) { const { index } = this.line(event), rest = this.state().lines.filter((_l, i) => i !== index); this.setLines(rest.length ? rest : [this.empty()]); }
	/** Differenz in die erste Zeile ohne Betrag, sonst in eine neue */
	onFill() {
		const { lines, difference } = this.state(), side = difference.startsWith("-") ? "debit" : "credit", value = input(difference.replace("-", ""));
		const free = lines.findIndex((l) => !l.debit.trim() && !l.credit.trim());
		this.setLines(free < 0 ? [...lines, { ...this.empty(), [side]: value }] : lines.map((l, i) => (i === free ? { ...l, [side]: value } : l)));
	}
	onAccount(event: ComboBox$ChangeEvent) {
		const box = event.getSource(), { path } = this.line(event), a = this.state().accounts.find((x) => x.id === box.getSelectedKey()), m = this.json("d");
		m.setProperty(`${path}/errors/accountId`, box.getValue() && !a ? this.text("acc.accountUnknown") : "");
		m.setProperty(`${path}/needsPartner`, this.needsPartner(a?.id ?? ""));
		if (a) m.setProperty(`${path}/taxKey`, a.taxKey && (m.getProperty("/taxKeys") as { key: string }[]).some((t) => t.key === a.taxKey) ? a.taxKey : "");
		this.onChange();
	}
	onSuggest(event: Input$SuggestEvent) {
		const { path } = this.line(event), term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.timer);
		this.timer = setTimeout(async () => {
			try {
				const query = new URLSearchParams({ $select: "ID,Name,Number", $top: "20", $filter: "Status ne 'archived'", ...(term ? { $search: term } : {}) }).toString();
				this.json("d").setProperty(`${path}/partners`, (await request<List<object>>("GET", `/odata/v4/BusinessPartners?${query}`)).value);
			} catch (e) { this.showError(e); }
		}, 250);
	}
	onPartner(event: InputBase$ChangeEvent) {
		const field = event.getSource() as Input, { path } = this.line(event);
		if (!field.getValue().trim()) this.json("d").setProperty(`${path}/partnerId`, "");
		this.json("d").setProperty(`${path}/errors/partnerId`, field.getValue().trim() && !field.getSelectedKey() ? this.text("acc.partnerUnknown") : "");
		this.onChange();
	}
	onDebit(event: InputBase$ChangeEvent) { this.money(event, "debit", "credit"); }
	onCredit(event: InputBase$ChangeEvent) { this.money(event, "credit", "debit"); }
	private money(event: InputBase$ChangeEvent, side: string, other: string) {
		const { path } = this.line(event), value = event.getSource().getValue().trim(), n = decimal(value), m = this.json("d"), wrong = !!value && (n === undefined || n.startsWith("-") || !/^\d+(\.\d{1,2})?$/.test(n));
		m.setProperty(`${path}/errors/debit`, wrong ? this.text("fin.number") : "");
		m.setProperty(`${path}/${side}`, wrong || !value ? value : input(total([n!])));
		if (value && !wrong) m.setProperty(`${path}/${other}`, "");
		this.onChange();
	}
	/** Eingabetaste im letzten Betrag öffnet die nächste Zeile, solange die Buchung nicht aufgeht */
	onSubmitLine(event: { getSource(): Control }) { const { index } = this.line(event); setTimeout(() => { if (index === this.state().lines.length - 1 && this.state().difference !== "0.00") this.onAdd(); }); }
	/** Eine Meldung am Feld verschwindet mit der nächsten Eingabe */
	onField(event: { getSource(): Control }) { this.json("d").setProperty(`/errors/${String(event.getSource().data("field"))}`, ""); this.onChange(); }
	onChange() {
		const { lines } = this.state(), debit = total(lines.map((l) => amount(l.debit))), credit = total(lines.map((l) => amount(l.credit)));
		this.patch(this.json("d"), { debitTotal: debit, creditTotal: credit, difference: total([debit, negate(credit)]) });
		void this.preview();
	}
	/** Vorschau nur, wenn Steuerzeilen entstehen; unvollständige Angaben meldet erst das Buchen */
	private async preview() {
		const run = ++this.checks, { lines, postedOn } = this.state(), ready = lines.filter((l) => l.accountId && (amount(l.debit) !== "0.00" || amount(l.credit) !== "0.00"));
		let preview: object[] = [];
		if (postedOn && ready.some((l) => l.taxKey) && !ready.some((l) => { const x = this.lacks(l); return x.partner || x.center; })) try { preview = (await request<{ lines: object[] }>("POST", `${L}/journal/preview`, { postedOn, text: "–", lines: ready.map((l) => this.body(l)) })).lines; } catch { /* Fehler zeigt das Buchen am Feld */ }
		if (run === this.checks) this.json("d").setProperty("/preview", preview);
	}
	private body(l: Line) { return { accountId: l.accountId, debit: amount(l.debit), credit: amount(l.credit), partnerId: l.partnerId || null, costCenterId: l.costCenterId || null, taxKey: l.taxKey }; }

	// ── Buchen und Speichern ──
	private async commit(): Promise<boolean> {
		(document.activeElement as HTMLElement | null)?.blur();
		const s = this.state(), m = this.json("d"), required = this.text("fin.required"), errors: Record<string, string> = {};
		for (const [k, needed] of [["text", true], ["postedOn", !s.template], ["name", s.template], ["startOn", s.template && !!s.interval]] as const) if (needed && !s[k]?.trim()) errors[k] = required;
		const kept = s.lines.map((l, i) => ({ l, i })).filter(({ l }) => used(l));
		m.setProperty("/lines", s.lines.map((l) => {
			const wrong = l.errors.debit && (decimal(l.debit || l.credit) === undefined || (l.debit || l.credit).startsWith("-"));
			return { ...l, errors: !used(l) ? {} : { ...(l.accountId ? {} : { accountId: l.errors.accountId || required }), ...(l.partnerName.trim() && !l.partnerId ? { partnerId: this.text("acc.partnerUnknown") } : !s.template && this.lacks(l).partner ? { partnerId: required } : {}), ...(!s.template && this.lacks(l).center ? { costCenterId: required } : {}), ...(wrong ? { debit: this.text("fin.number") } : s.template || amount(l.debit) !== "0.00" || amount(l.credit) !== "0.00" ? {} : { debit: required }) } };
		}));
		m.setProperty("/errors", errors);
		if (Object.keys(errors).length || this.state().lines.some((l) => Object.keys(l.errors).length)) { this.toast("acc.checkFields"); return false; }
		if (!s.template && (kept.length < 2 || s.difference !== "0.00")) { this.toast(kept.length < 2 ? "acc.twoLines" : "acc.unbalanced"); return false; }
		if (!kept.length) { this.toast("acc.oneLine"); return false; }
		const lines = kept.map(({ l }) => this.body(l));
		return this.run(async () => {
			try {
				if (!s.template) await request("POST", `${L}/journal`, { postedOn: s.postedOn, text: s.text.trim(), document: s.document.trim(), documentDate: s.documentDate || null, note: s.note.trim(), lines });
				else {
					const months = s.interval ? Number(s.interval) : null, body = { name: s.name.trim(), text: s.text.trim(), document: s.document.trim(), intervalMonths: months, startOn: months ? s.startOn : null, endsOn: months ? s.endsOn || null : null, lines };
					await request(s.id ? "PUT" : "POST", `${L}/templates${s.id ? `/${s.id}` : ""}`, body, s.id ? match(s) : undefined);
				}
			} catch (e) {
				if (!(e instanceof ApiError) || !e.details.length) throw e;
				const rest = e.details.filter((d) => {
					const [, i, field] = /^lines\/(\d+)\/(\w+)$/.exec(d.target ?? "") ?? [], at = kept[Number(i)]?.i;
					if (at !== undefined && field) { m.setProperty(`/lines/${at}/errors/${field === "credit" ? "debit" : field}`, d.message); return false; }
					if (["name", "text", "postedOn", "startOn", "endsOn"].includes(d.target ?? "")) { m.setProperty(`/errors/${d.target}`, d.message); return false; }
					return true;
				});
				if (rest.length) throw e;
				this.toast("acc.checkFields");
				throw Object.assign(new Error("shown"), { canceled: true });
			}
		});
	}
	async onSave() { if (await this.commit()) { this.toast(this.state().template ? "saved" : "acc.posted"); this.onBack(); } }
	async onSaveNext() { if (await this.commit()) { this.toast("acc.posted"); this.onClear(); this.byId("document")?.focus(); } }
	onSaveAsTemplate() { const { text } = this.state(); this.patch(this.json("d"), { template: true, id: "", name: text, interval: "", errors: {} }); this.byId("name")?.focus(); }
}
