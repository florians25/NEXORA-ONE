import type Control from "sap/ui/core/Control";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import LinePage from "./LinePage";
import { readableNumber } from "./LineEditor";
import { O, R } from "./OrderBase";
import { UNITS } from "./SalesBase";
import type SalesLines from "./SalesLines";
import type { EditLine } from "./SalesLines";
import type { Option } from "./RecordDialog";

const TAXES = ["standard", "reduced", "exempt"];
interface Fields { name: string; description: string; qty: string; unitCode: string; price: string; discount: string; taxClass: string; cost: string; optional: boolean; supplierId: string; sourcing: "stock" | "order"; neededOn: string; costFixed: boolean; internalNote: string }
interface Supplier { supplierId: string; name: string; supplierNumber: string; price: string | null; minimumQuantity: string | null; leadDays: number | null; preferred: boolean; blocked: boolean; expired: boolean }
interface Facts { unit: string; stock: { available: string; reserved: string; onOrder: string } | null; suppliers: Supplier[]; sold: { id: string; number: string; on: string; quantity: string; unit: string; unitPrice: string; discountPercent: string }[] }
interface Step { source: string; label: string; minQuantity: string; unitPrice: string | null; discountPercent: string | null; result: string }
const some = (value: string | null | undefined) => /[1-9]/.test(value ?? "");

/** Position in Angebot und Auftrag: Leistung, Preis und Beschaffung, dazu Lieferanten, Preisfindung und letzte Verkäufe */
export default class SalesLinePage extends LinePage<SalesLines, EditLine, Fields> {
	protected readonly fragment = "SalesLine";
	protected readonly controls = { name: "name", quantity: "qty", unitPrice: "price", discountPercent: "discount", unitCost: "cost", supplierId: "supplier" };
	private suppliers: Option[] | undefined;

	/** Lieferanten zur Auswahl; nur wer Kalkulation und Beschaffung sieht, braucht sie */
	protected async prepare() {
		if (this.suppliers || !this.lines.host.internal()) return;
		const { value } = await request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/BusinessPartners?$select=ID,Name&$orderby=Name&$top=500&$filter=${encodeURIComponent("IsSupplier eq true and Status eq 'active'")}`);
		this.suppliers = value.map((x) => ({ key: x.ID, text: x.Name }));
	}

	protected fields(row: EditLine): Fields {
		return {
			name: row.name, description: row.description, qty: row.qty, unitCode: row.unitCode, price: row.price, discount: row.discount, taxClass: row.taxClass, cost: this.lines.host.internal() ? showDecimal(row.unitCost, 2) : "", optional: row.optional,
			supplierId: row.supplierId ?? "", sourcing: row.sourcing ?? "stock", neededOn: row.neededOn ?? "", costFixed: !!row.costFixed, internalNote: row.internalNote ?? ""
		};
	}
	protected extras(row: EditLine) {
		const { host } = this.lines, item = row.kind === "item", units = UNITS.map(([key, text]) => ({ key, text }));
		if (item && !units.some((u) => u.key === row.unitCode)) units.unshift({ key: row.unitCode, text: row.unit });
		const suppliers = [...(this.suppliers ?? [])];
		if (row.supplierId && !suppliers.some((x) => x.key === row.supplierId)) suppliers.push({ key: row.supplierId, text: row.supplierName ?? "" });
		void this.look(row);
		return {
			productNumber: row.productNumber, suppliers, sourcings: ["stock", "order"].map((key) => ({ key, text: host.text(`sal.sourcing.${key}`) })), facts: null, steps: [],
			item, internal: host.internal(), units, taxes: TAXES.map((key) => ({ key, text: host.text(`sal.tax.${key}`) })), quote: host.isQuote(),
			title: this.isNew ? host.text(item ? "sal.addFree" : "sal.addText") : row.name || host.text("sal.editLine"), place: item ? host.text("sal.lineOf", [row.no ?? "", String(this.lines.rows().filter((x) => x.kind === "item").length)]) : host.text("sal.textOf"),
			marginText: "–", priceFrom: row.priceSource ? host.sf.priceSource.call(host, row.priceSource) : ""
		};
	}
	/** Bestand, Lieferanten, Preisfindung und letzte Verkäufe erscheinen, sobald sie da sind. */
	private async look(row: EditLine) {
		const { host } = this.lines, id = row.productId, quantity = parseDecimal(row.qty) || "1";
		if (!id || !some(quantity)) return;
		const { partner, documentDate } = host.doc(), query = (more: Record<string, string>) => new URLSearchParams({ partnerId: partner.id, quantity, ...more }).toString();
		try {
			const [facts, price] = await Promise.all([
				request<Facts>("GET", `${R}/sales/products/${id}/facts?${query({})}`),
				host.internal() ? request<{ steps: Step[] }>("GET", `${R}/sales/price?${query({ productId: id, day: documentDate })}`) : { steps: [] }
			]);
			if (this.row !== row) return;
			const amount = (value: string | null, unit = facts.unit) => (some(value) ? `${showDecimal(value)} ${unit}` : `0 ${unit}`), { stock } = facts, percent = (value: string | null) => (some(value) ? `${showDecimal(value)} %` : "");
			this.model.setProperty("/facts", {
				stockText: stock ? [amount(stock.available), some(stock.onOrder) ? host.text("sal.line.onOrder", [amount(stock.onOrder)]) : ""].filter(Boolean).join(" · ") : "",
				suppliers: facts.suppliers.map((x) => ({
					...x, priceText: x.price ? host.sf.money(x.price) : "–", minimumText: some(x.minimumQuantity) ? amount(x.minimumQuantity) : "–", leadText: x.leadDays === null ? "–" : host.text("sal.line.days", [String(x.leadDays)]),
					hint: x.blocked ? host.text("sal.line.blocked") : x.expired ? host.text("sal.line.expired") : x.preferred ? host.text("sal.line.preferred") : "", hintState: x.blocked ? "Error" : x.expired ? "Warning" : "Information"
				})),
				sold: facts.sold.map((x) => ({ ...x, onText: host.of.day(x.on), quantityText: amount(x.quantity, x.unit), priceText: host.sf.money(x.unitPrice), discountText: percent(x.discountPercent) }))
			});
			this.model.setProperty("/steps", price.steps.map((x) => ({
				result: x.result, name: [host.text(`sal.priceSource.${x.source}`), x.label].filter(Boolean).join(" · "), from: some(x.minQuantity) ? amount(x.minQuantity) : "", price: x.unitPrice === null ? "–" : host.sf.money(x.unitPrice), discount: percent(x.discountPercent), resultText: host.sf.step.call(host, x.result)
			})));
		} catch (e) { host.showError(e); }
	}
	onSupplier = () => { this.model.setProperty("/errors", {}); };
	/** Lieferant aus den Konditionen: Sein Preis wird zum Einkaufspreis der Position. */
	onChoose = (event: { getSource(): Control }) => {
		const x = event.getSource().getBindingContext("p")!.getObject() as Supplier, list = this.model.getProperty("/suppliers") as Option[];
		if (!list.some((s) => s.key === x.supplierId)) this.model.setProperty("/suppliers", [...list, { key: x.supplierId, text: x.name }]);
		this.model.setProperty("/supplierId", x.supplierId);
		if (some(x.price)) { this.model.setProperty("/cost", showDecimal(x.price, 2)); this.model.setProperty("/costFixed", false); }
		this.onChange();
	};
	onSold = (event: { getSource(): Control }) => {
		const { id } = event.getSource().getBindingContext("p")!.getObject() as { id: string };
		this.jump(() => { this.lines.host.router().navTo("salesOrder", { id }); });
	};
	protected fresh(row: EditLine) { return this.lines.fresh(row.kind); }
	protected check(f: Fields) {
		const text = (key: string) => this.lines.host.text(key), errors: Record<string, string> = {};
		if (!f.name.trim()) errors.name = text("order.required");
		if (this.row.kind === "item") {
			if (!f.qty.trim()) errors.quantity = text("order.required");
			for (const [field, raw] of [["quantity", f.qty], ["unitPrice", f.price], ["discountPercent", f.discount], ["unitCost", f.cost]]) if (!readableNumber(raw, 6)) errors[field] = text("sal.invalidNumber");
		}
		return errors;
	}
	protected assign(row: EditLine, f: Fields) {
		const internal = this.lines.host.internal();
		if (row.kind === "item") {
			if (row.price !== f.price && internal) row.priceSource = "manual";
			Object.assign(row, {
				qty: f.qty, price: f.price, discount: f.discount, taxClass: f.taxClass, optional: f.optional, unit: f.unitCode === row.unitCode ? row.unit : UNITS.find(([key]) => key === f.unitCode)?.[1] ?? row.unit, unitCode: f.unitCode,
				...(internal ? {
					unitCost: parseDecimal(f.cost) || null, supplierId: f.supplierId || null, supplierName: (this.model.getProperty("/suppliers") as Option[]).find((x) => x.key === f.supplierId)?.text ?? null,
					sourcing: f.sourcing, neededOn: f.neededOn || null, costFixed: f.costFixed && !!parseDecimal(f.cost), internalNote: f.internalNote
				} : {})
			});
		}
		Object.assign(row, { name: f.name.trim(), description: f.description });
	}
	/** Betrag und Marge */
	protected async evaluate(f: Fields, current: () => boolean) {
		if (this.row.kind !== "item") return;
		const { host } = this.lines;
		const body = this.lines.body({ ...this.row, name: f.name || "–", qty: f.qty, price: f.price, discount: f.discount, taxClass: f.taxClass, optional: false, ...(host.internal() ? { unitCost: parseDecimal(f.cost) || null } : {}) });
		const { nets, totals } = await request<{ nets: string[]; totals: { margin?: string; marginPercent?: string | null } }>("POST", `${R}/sales/calculate`, { items: [body], day: host.doc().documentDate });
		if (!current()) return;
		this.model.setProperty("/net", nets[0]);
		this.model.setProperty("/marginText", f.cost && totals.margin !== undefined ? [this.money(totals.margin), totals.marginPercent && `${showDecimal(totals.marginPercent)} %`].filter(Boolean).join(" · ") : "–");
	}
	money = (value: string) => this.lines.host.sf.money(value);
	onPrice = () => {
		if (this.lines.host.internal()) this.model.setProperty("/priceFrom", this.lines.host.text("sal.priceSource.manual"));
		this.onChange();
	};
}
