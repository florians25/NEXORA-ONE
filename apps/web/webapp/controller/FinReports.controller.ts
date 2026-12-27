import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Link from "sap/m/Link";
import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import type { Select$ChangeEvent } from "sap/m/Select";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import { request } from "../service/Api";
import { addDays } from "../service/dates";
import { decideRecipientTax } from "../service/RecipientTax";
import AccountingBase, { L } from "./AccountingBase";

interface ReportRow { key: string; sum: boolean; values: string[]; percent?: (string | null)[]; accounts: { id: string; number: string; name: string; values: string[] }[] }
interface Result { columns: { key: string; from: string; to: string }[]; rows: ReportRow[] }
interface Balance { day: string; before: string; assets: ReportRow[]; liabilities: ReportRow[]; assetTotal: string[]; liabilityTotal: string[] }
interface VatRow { key: string; base?: string; tax?: string; accountBase?: string | null; difference?: string | null }
interface Vat { checks: unknown[]; accounting: string | null; taxed: VatRow[]; own: VatRow[]; free: VatRow[]; input: VatRow[]; due: string; deductible: string; payable: string; returns: unknown[]; change: string | null }
interface State { tab: string; from: string; to: string; compare: string; details: boolean; preset: string }

const first = (day: string, shift: number) => { const i = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + shift; return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`; };
/** Ganze Zeiträume, wie sie Auswertung und Voranmeldung brauchen */
export function presets(today: string): Record<string, [string, string]> {
	const span = (start: string, months: number): [string, string] => [start, addDays(first(start, months), -1)], quarter = first(today, -((Number(today.slice(5, 7)) - 1) % 3)), y = Number(today.slice(0, 4));
	return { month: span(first(today, 0), 1), last_month: span(first(today, -1), 1), quarter: span(quarter, 3), last_quarter: span(first(quarter, -3), 3), year: [`${y}-01-01`, `${y}-12-31`], last_year: [`${y - 1}-01-01`, `${y - 1}-12-31`] };
}

/**
 * Ergebnisrechnung, Vermögensübersicht und Zahlen zur Umsatzsteuer
 * @namespace nexora.web.controller
 */
export default class FinReports extends AccountingBase {
	private report: { header: string[]; rows: (ReportRow & { heading?: string })[] } = { header: [], rows: [] };

	onInit() {
		this.setJson("d", { ...this.spanOf({}), tab: "result", compare: "year", details: false, preset: "", presets: [{ key: "", text: this.text("acc.preset.own") }, ...this.options("acc.preset.", Object.keys(presets(this.today())))], loading: true });
		this.onRoute("finReports", (_a, q) => {
			const span = this.spanOf(q), tab = ["balance", "vat"].includes(q.tab) ? q.tab : "result", all = presets(this.today());
			// Die Voranmeldung braucht ganze Monate
			if (tab === "vat" && !q.from) [span.from, span.to] = all.last_month;
			this.patch(this.json("d"), { ...span, tab, compare: ["none", "previous", "months"].includes(q.compare) ? q.compare : "year", preset: Object.keys(all).find((k) => all[k][0] === span.from && all[k][1] === span.to) ?? "" });
			this.reload();
		});
	}
	private state() { return this.json("d").getData() as State; }
	private go(more: Partial<State> = {}) { const { tab, from, to, compare } = { ...this.state(), ...more }; this.router().navTo("finReports", { "?query": { tab, from, to, compare } }, true); }
	onFilter() { this.go(); }
	/** Beim Wechsel zur Umsatzsteuer beginnt sie mit dem letzten vollen Monat */
	onTab() { const { tab } = this.state(), [from, to] = presets(this.today()).last_month; this.go(tab === "vat" ? { from, to } : {}); }
	onPreset(event: Select$ChangeEvent) { const span = presets(this.today())[event.getSource().getSelectedKey()]; if (span) this.go({ from: span[0], to: span[1] }); }
	onDetails() { this.render(); }
	private url(format = "") { const { tab, from, to, compare } = this.state(), query = { ...(tab === "balance" ? { day: to } : { from, to }), ...(tab === "result" ? { compare } : {}), ...(format ? { format } : {}) }; return `${L}/${tab === "vat" ? "vat" : `reports/${tab}`}?${new URLSearchParams(query).toString()}`; }
	protected reload() { void this.load(); }
	private async load() {
		const { tab } = this.state();
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const { active } = await this.choices(true);
			this.json("d").setProperty("/active", active);
			if (!active) return;
			if (tab === "vat") { this.showVat(await request<Vat>("GET", this.url())); return; }
			if (tab === "balance") {
				const b = await request<Balance>("GET", this.url()), sum = (key: string, values: string[]): ReportRow => ({ key, sum: true, values, accounts: [] });
				this.report = { header: [this.ff.day(b.day), this.ff.day(b.before)], rows: [{ ...sum("assets", []), heading: "assets" }, ...b.assets, sum("asset_total", b.assetTotal), { ...sum("liabilities", []), heading: "liabilities" }, ...b.liabilities, sum("liability_total", b.liabilityTotal)] };
			} else {
				const r = await request<Result>("GET", this.url());
				this.report = { header: r.columns.map((c) => (/^\d/.test(c.key) ? this.ff.month(`${c.key}-01`) : this.text(`acc.column.${c.key}`))), rows: r.rows };
			}
			this.render();
		});
		this.json("d").setProperty("/loading", false);
	}
	onRecipientTax(event: { getSource(): unknown }) { const x = this.row<{ id: string; supplierNumber: string }>(event, "d"); void decideRecipientTax(this, (task) => this.run(task), { id: x.id, label: x.supplierNumber }).then((ok) => { if (ok) void this.load(); }); }
	private showVat(v: Vat) {
		const row = (r: VatRow) => ({ ...r, text: this.text(`acc.vat.${r.key}`), odd: !!r.difference && Math.abs(Number(r.difference)) >= 1 });
		this.patch(this.json("d"), { vat: v, vatRows: [...v.taxed, ...v.own, ...v.free, ...v.input].map(row), refund: v.payable.startsWith("-"), payable: v.payable.replace("-", ""), changed: !!v.change && Number(v.change) !== 0, changedText: v.change ? this.text("acc.vatChanged", [this.ff.money(v.change)]) : "" });
	}
	/** Die Zahl der Spalten hängt vom Vergleich ab, deshalb entsteht die Tabelle hier */
	private render() {
		const { details, tab, from, to } = this.state(), table = this.byId("report") as Table, { header, rows } = this.report, percent = tab === "result" && header.length <= 3, months = tab === "result" && header.length > 3;
		const span = tab === "balance" ? { from: `${to.slice(0, 4)}-01-01`, to } : { from, to };
		table.destroyColumns(); table.destroyItems();
		table.addColumn(new Column({ header: new Text({ text: this.text("acc.position") }) }));
		for (const h of header) { table.addColumn(new Column({ hAlign: "End", header: new Text({ text: h }) })); if (percent) table.addColumn(new Column({ hAlign: "End", header: new Text({ text: this.text("acc.share") }) })); }
		const cells = (values: string[], shares?: (string | null)[]) => header.flatMap((_h, i) => [new Text({ wrapping: false, text: values[i] === undefined ? "" : months ? this.ff.moneyOrEmpty(values[i]) : this.ff.money(values[i]) }), ...(percent ? [new Text({ wrapping: false, text: shares?.[i] ? this.ff.percent(shares[i]) : "" })] : [])]);
		for (const r of rows) {
			// Leere Zeilen nur im Monatsvergleich und bei Summen zeigen
			if (!r.sum && !r.accounts.length && r.values.every((v) => Number(v) === 0)) continue;
			const item = new ColumnListItem({ cells: [new Text({ text: this.text(`acc.group.${r.key}`) }), ...cells(r.values, r.percent)] });
			item.addStyleClass(r.heading ? "accHeading" : r.sum ? "accSum" : "accGroup");
			table.addItem(item);
			if (details) for (const a of r.accounts) table.addItem(new ColumnListItem({ cells: [new Link({ text: `${a.number} ${a.name}`, press: () => { this.router().navTo("finAccount", { id: a.id, "?query": span }); } }).addStyleClass("accIndent"), ...cells(a.values)] }));
		}
	}
	onExport(event: MenuItem$PressEvent) { void this.download(this.url(String(event.getSource().data("format")))); }
	onRecord() {
		const { from, to } = this.state(), vat = this.json("d").getProperty("/vat") as Vat;
		this.done(this.ask({
			title: this.text("acc.vatRecord"), data: { hint: this.text("acc.vatRecordHint", [this.ff.period(from, to), this.ff.money(vat.payable)]), submittedOn: this.today(), reference: "", note: "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "submittedOn", label: "acc.submittedOn", type: "date", required: true }, { name: "reference", label: "acc.reference", maxLength: 200 }, { name: "note", label: "acc.note", type: "area", maxLength: 1000 }],
			save: (v) => request("POST", `${L}/vat/returns`, { from, to, submittedOn: v.submittedOn, payable: vat.payable, reference: v.reference, note: v.note })
		}));
	}
}
