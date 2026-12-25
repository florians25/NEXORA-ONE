import type Dialog from "sap/m/Dialog";
import type Input from "sap/m/Input";
import Fragment from "sap/ui/core/Fragment";
import JSONModel from "sap/ui/model/json/JSONModel";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import { R } from "./OrderBase";
import { UNITS } from "./SalesBase";
import type SalesDocument from "./SalesDocument.controller";
import type SalesLines from "./SalesLines";
import type { EditLine } from "./SalesLines";

const TAXES = ["standard", "reduced", "exempt"];
interface Fields { name: string; description: string; qty: string; unitCode: string; price: string; discount: string; taxClass: string; cost: string; optional: boolean }

/**
 * Details einer Position, mit Blättern zur vorigen und nächsten. Arbeitet auf einer Kopie:
 * Erst „Übernehmen“ oder Blättern ändert die Zeile, gespeichert wird mit dem Beleg.
 */
export default class SalesLineDialog {
	private readonly lines: SalesLines;
	private readonly model = new JSONModel({});
	private host: SalesDocument;
	private dialog: Dialog | undefined;
	private row: EditLine;
	private isNew = false;
	private timer: ReturnType<typeof setTimeout>;
	private turn = 0;
	private before = "";

	constructor(lines: SalesLines) { this.lines = lines; }

	open = (host: SalesDocument, row: EditLine, isNew: boolean) => {
		this.host = host;
		void host.run(async () => {
			this.show(row, isNew);
			if (!this.dialog) {
				this.dialog = (await Fragment.load({ id: host.getView()!.createId("line"), name: "nexora.web.fragment.SalesLine", controller: this as never })) as Dialog;
				this.dialog.setModel(this.model, "p");
				host.getView()!.addDependent(this.dialog);
			}
			this.dialog.open();
		});
	};
	private show(row: EditLine, isNew: boolean) {
		const { host } = this, rows = this.lines.rows(), at = rows.indexOf(row), item = row.kind === "item", internal = host.internal();
		const units = UNITS.map(([key, text]) => ({ key, text }));
		if (item && !units.some((u) => u.key === row.unitCode)) units.unshift({ key: row.unitCode, text: row.unit });
		this.row = row;
		this.isNew = isNew;
		const fields: Fields = { name: row.name, description: row.description, qty: row.qty, unitCode: row.unitCode, price: row.price, discount: row.discount, taxClass: row.taxClass, cost: internal ? showDecimal(row.unitCost, 2) : "", optional: row.optional };
		this.before = JSON.stringify(fields);
		this.model.setData({
			...fields, item, internal, isNew, at, last: rows.length - 1, units, taxes: TAXES.map((key) => ({ key, text: host.text(`sal.tax.${key}`) })), editable: this.lines.model.getProperty("/editable") as boolean, quote: host.isQuote(),
			title: isNew ? host.text(item ? "sal.addFree" : "sal.addText") : row.name || host.text("sal.editLine"), place: item ? host.text("sal.lineOf", [row.no ?? "", String(rows.filter((x) => x.kind === "item").length)]) : host.text("sal.textOf"),
			net: row.net, marginText: "–", priceFrom: row.priceSource ? host.sf.priceSource.call(host, row.priceSource) : "", errors: { ...row.errors }
		});
		this.calculate();
	}
	private fields() { return this.model.getData() as Fields; }
	private field(id: string) { return Fragment.byId(this.host.getView()!.createId("line"), id) as Input; }
	private changed() {
		const { name, description, qty, unitCode, price, discount, taxClass, cost, optional } = this.fields();
		return JSON.stringify({ name, description, qty, unitCode, price, discount, taxClass, cost, optional }) !== this.before;
	}
	/** Prüft Pflichtfelder und Zahlen; Meldungen stehen am Feld. */
	private valid(): boolean {
		const f = this.fields(), text = (key: string) => this.host.text(key), errors: Record<string, string> = {};
		if (!f.name.trim()) errors.name = text("order.required");
		if (this.row.kind === "item") {
			if (!f.qty.trim()) errors.quantity = text("order.required");
			for (const [field, raw] of [["quantity", f.qty], ["unitPrice", f.price], ["discountPercent", f.discount], ["unitCost", f.cost]]) {
				const value = parseDecimal(raw);
				if (value === null || value.startsWith("-") || (value.split(".")[1]?.length ?? 0) > 6) errors[field] = text("sal.invalidNumber");
			}
		}
		this.model.setProperty("/errors", errors);
		const [first] = Object.keys(errors);
		if (first) this.field(({ name: "name", quantity: "qty", unitPrice: "price", discountPercent: "discount", unitCost: "cost" } as Record<string, string>)[first]).focus();
		return !first;
	}
	/** Übernimmt die Eingaben in die Zeile; false, solange etwas nicht stimmt. */
	private apply(): boolean {
		(document.activeElement as HTMLElement | null)?.blur(); // letzte Eingabe übernehmen
		if (!(this.model.getProperty("/editable") as boolean) || (!this.isNew && !this.changed())) return true;
		if (!this.valid()) return false;
		const f = this.fields(), { row } = this, internal = this.host.internal();
		if (row.kind === "item") {
			if (row.price !== f.price && internal) row.priceSource = "manual";
			Object.assign(row, {
				qty: f.qty, price: f.price, discount: f.discount, taxClass: f.taxClass, optional: f.optional, unit: f.unitCode === row.unitCode ? row.unit : UNITS.find(([key]) => key === f.unitCode)?.[1] ?? row.unit, unitCode: f.unitCode,
				...(internal ? { unitCost: parseDecimal(f.cost) || null } : {})
			});
		}
		Object.assign(row, { name: f.name.trim(), description: f.description, errors: {} });
		if (this.isNew) this.lines.setRows([...this.lines.rows(), row]); else this.lines.touched();
		return true;
	}
	/** Betrag und Marge der Position rechnet der Server. */
	private calculate() {
		clearTimeout(this.timer);
		const turn = ++this.turn;
		if (this.row.kind !== "item" || !(this.model.getProperty("/editable") as boolean)) return;
		this.timer = setTimeout(async () => {
			const f = this.fields(), body = this.lines.body({ ...this.row, name: f.name || "–", qty: f.qty, price: f.price, discount: f.discount, taxClass: f.taxClass, optional: false, ...(this.host.internal() ? { unitCost: parseDecimal(f.cost) || null } : {}) });
			try {
				const { nets, totals } = await request<{ nets: string[]; totals: { margin?: string; marginPercent?: string | null } }>("POST", `${R}/sales/calculate`, { items: [body], day: this.host.doc().documentDate });
				if (turn !== this.turn) return;
				this.model.setProperty("/net", nets[0]);
				if (f.cost && totals.margin !== undefined) this.model.setProperty("/marginText", [this.money(totals.margin), totals.marginPercent && `${showDecimal(totals.marginPercent)} %`].filter(Boolean).join(" · "));
				else this.model.setProperty("/marginText", "–");
			} catch { /* ungültige Eingabe: Die Prüfung beim Übernehmen nennt das Feld */ }
		}, 250);
	}
	money = (value: string) => this.host.sf.money(value);
	onChange = () => { this.model.setProperty("/errors", {}); this.calculate(); };
	onPrice = () => {
		if (this.host.internal()) this.model.setProperty("/priceFrom", this.host.text("sal.priceSource.manual"));
		this.onChange();
	};
	private step(by: number) {
		if (!this.apply()) return;
		const rows = this.lines.rows(), next = rows[rows.indexOf(this.row) + by] as EditLine | undefined;
		if (next) this.show(next, false);
	}
	onPrevious = () => this.step(-1);
	onNext = () => this.step(1);
	onApply = () => { if (this.apply()) this.dialog!.close(); };
	onApplyMore = () => {
		if (!this.apply()) return;
		this.show(this.lines.fresh(this.row.kind), true);
		this.field("name").focus();
	};
	onCancel = () => { this.dialog!.close(); };
	onEscape = (pending: { resolve(): void }) => { pending.resolve(); };
	onClosed = () => { clearTimeout(this.timer); this.turn++; };
}
