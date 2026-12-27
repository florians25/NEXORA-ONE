import { showDecimal } from "../model/salesFormatter";
import { NONE } from "../service/SupplyDialogs";
import LineDialog from "./LineDialog";
import { readableNumber } from "./LineEditor";
import type PurchaseLines from "./PurchaseLines";
import type { Offer, PurchaseRow } from "./PurchaseLines";
import type { Option } from "./RecordDialog";

interface Fields { name: string; supplierNumber: string; manufacturerNumber: string; description: string; qty: string; unit: string; price: string; discount: string; taxClass: string; expectedOn: string; costCenterId: string }
const some = (value: string | null | undefined) => /[1-9]/.test(value ?? "");

/** Details einer Bestellposition: im Entwurf zum Bearbeiten, danach mit Lieferung, Bestätigung und Berechnung */
export default class PurchaseLineDialog extends LineDialog<PurchaseLines, PurchaseRow, Fields> {
	protected readonly fragment = "PurchaseLine";
	protected readonly controls = { name: "name", quantity: "qty", unit: "unit", unitPrice: "price", discountPercent: "discount" };
	private centers: Option[] | undefined;
	private readonly offers = new Map<string, Offer>();

	protected async prepare() {
		this.offers.clear();
		if (this.lines.isEditable()) this.centers ??= await this.lines.host.supply.costCenters();
	}
	protected fields(row: PurchaseRow): Fields {
		return { name: row.name, supplierNumber: row.supplierNumber, manufacturerNumber: row.manufacturerNumber, description: row.description, qty: row.qty, unit: row.unit, price: row.price, discount: row.discount, taxClass: row.taxClass, expectedOn: row.expectedOn, costCenterId: row.costCenterId };
	}
	protected extras(row: PurchaseRow) {
		const { host } = this.lines, { stored } = row, centers = [...(this.centers ?? [NONE])], { status } = host.order();
		// Gesperrte Kostenstellen bleiben an der Position sichtbar
		if (row.costCenterId && !centers.some((x) => x.key === row.costCenterId)) centers.push({ key: row.costCenterId, text: stored?.costCenter ?? "" });
		void this.loadOffer(row);
		const amount = (value: string | null) => host.sf.amount(value, row.unit);
		return {
			centers, taxes: host.supply.options("pur.tax.", ["standard", "reduced", "exempt"]), title: this.isNew ? host.text("sal.addFree") : row.name || host.text("sal.editLine"), place: host.text("sal.lineOf", [row.no ?? "", String(this.lines.rows().length)]),
			productNumber: row.productNumber, salesNumber: row.salesNumber, salesDocumentId: row.salesDocumentId, suggestText: "", offer: null,
			progress: stored && !["draft", "approval", "approved"].includes(status) ? {
				received: amount(stored.received), returned: some(stored.returned) ? amount(stored.returned) : "", open: amount(stored.open), invoiced: amount(stored.invoiced),
				confirmed: [stored.confirmedQuantity && amount(stored.confirmedQuantity), stored.confirmedPrice && host.sf.price(stored.confirmedPrice), stored.confirmedOn && host.of.day(stored.confirmedOn)].filter(Boolean).join(" · "), closed: some(stored.closedQuantity) ? `${amount(stored.closedQuantity)}, ${stored.closeReason}` : ""
			} : null
		};
	}
	/** Konditionen und letzter Einkauf erscheinen, sobald sie da sind. */
	private async loadOffer(row: PurchaseRow) {
		const id = row.productId, { host } = this.lines;
		if (!id) return;
		try {
			const offer = this.offers.get(id) ?? (await this.lines.offers([id]))[0];
			if (!offer) return;
			this.offers.set(id, offer);
			if (this.row !== row) return;
			const price = (v: string) => host.sf.price(v), amount = (v: string | null) => host.sf.amount(v, offer.unit);
			this.model.setProperty("/offer", {
				terms: offer.source === "supplier" ? host.text("pur.line.terms", [price(offer.unitPrice), amount(offer.minimumQuantity), amount(offer.packSize), String(offer.leadDays)]) : host.text("pur.line.noTerms"),
				last: offer.lastNumber ? host.text("pur.line.last", [price(offer.lastPrice!), host.of.day(offer.lastOn), offer.lastSupplier!, offer.lastNumber]) : host.text("pur.line.never"),
				stock: offer.stocked ? host.text("pur.line.stock", [amount(offer.available), amount(offer.onOrder)]) : ""
			});
		} catch (e) { host.showError(e); }
	}
	protected fresh() { return this.lines.fresh(); }
	protected check(f: Fields) {
		const text = (key: string) => this.lines.host.text(key), errors: Record<string, string> = {};
		if (!f.name.trim()) errors.name = text("order.required");
		if (!some(f.qty)) errors.quantity = text("pur.line.positive");
		if (!f.unit.trim()) errors.unit = text("order.required");
		for (const [field, raw, digits] of [["quantity", f.qty, 3], ["unitPrice", f.price, 4], ["discountPercent", f.discount, 2]] as const) if (!readableNumber(raw, digits)) errors[field] = text("sal.invalidNumber");
		return errors;
	}
	protected assign(row: PurchaseRow, f: Fields) { Object.assign(row, { ...f, name: f.name.trim(), unit: f.unit.trim() }); }
	protected async evaluate(f: Fields, current: () => boolean) {
		// Mit unbrauchbaren Zahlen gibt es nichts zu rechnen; die Meldung kommt beim Übernehmen
		const errors = this.check(f);
		if (errors.quantity || errors.unitPrice || errors.discountPercent) return;
		const { nets, suggested } = await this.lines.calculateFor([this.lines.body({ ...this.row, ...f, name: f.name || "–", unit: f.unit || "–" })]);
		if (!current()) return;
		this.model.setProperty("/net", nets[0]);
		this.model.setProperty("/suggested", suggested[0]);
		this.model.setProperty("/suggestText", suggested[0] ? this.lines.host.text("pur.line.useFit", [showDecimal(suggested[0]), f.unit]) : "");
	}
	money = (value: string) => this.lines.host.of.money(value);
	onSuggested = () => {
		this.model.setProperty("/qty", showDecimal(this.model.getProperty("/suggested") as string));
		this.model.setProperty("/suggestText", "");
		this.onChange();
	};
	onSalesOrder = () => { this.onCancel(); this.lines.host.go("order", this.row.salesDocumentId); };
}
