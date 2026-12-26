import type Input from "sap/m/Input";
import type { Input$SuggestionItemSelectedEvent } from "sap/m/Input";
import MessageToast from "sap/m/MessageToast";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import type { PurchaseItem } from "../model/supplyTypes";
import { request } from "../service/Api";
import LineEditor, { type EditorRow, type NumberField } from "./LineEditor";
import { R } from "./OrderBase";
import PurchaseLineDialog from "./PurchaseLineDialog";
import type PurchaseOrder from "./PurchaseOrder.controller";

export interface PurchaseRow extends EditorRow {
	agreementNumber: string | null; productId: string | null; productNumber: string | null; supplierNumber: string; manufacturerNumber: string; description: string; unit: string; taxClass: string; expectedOn: string; costCenterId: string; salesItemId: string | null; salesDocumentId: string | null; salesNumber: string | null;
	/** Bestellmenge nach Mindestmenge und Gebinde des Lieferanten, wenn die eingegebene nicht passt */
	suggested: string | null; hint: string;
	/** gespeicherter Stand mit Lieferfortschritt; fehlt bei neuen Zeilen */
	stored?: PurchaseItem;
}
/** Konditionen eines Lieferanten zu einem Artikel */
export interface Offer {
	productId: string; productNumber: string; name: string; unit: string; stocked: boolean; taxClass: string; supplierNumber: string; manufacturerNumber: string; unitPrice: string; purchaseText: string; tiers: { minimum: string; price: string }[]; source: "supplier" | "product"; quantity: string; minimumQuantity: string | null; packSize: string | null; leadDays: number | null;
	available: string | null; onOrder: string | null; lastNumber: string | null; lastOn: string | null; lastPrice: string | null; lastSupplier: string | null;
}
/** Preis zur Menge: die höchste erreichte Staffel, sonst der Grundpreis. Die Staffeln kommen absteigend. */
export const offerPrice = (offer: Offer, quantity: string) => showDecimal(offer.tiers.find((t) => Number(t.minimum) <= Number(parseDecimal(quantity)))?.price ?? offer.unitPrice, 2);
const some = (value: string) => /[1-9]/.test(value);

/** Positionen einer Bestellung. Die View erreicht den Editor über `onLine…` am Controller. */
export default class PurchaseLines extends LineEditor<PurchaseOrder, PurchaseItem, PurchaseRow> {
	protected productFilter = "Active eq true and Kind ne 'bundle'";
	protected evaluateOnShow = true;
	private readonly dialog = new PurchaseLineDialog(this);

	protected describe(rows: PurchaseRow[]) {
		const { host } = this;
		rows.forEach((x, i) => {
			x.no = String(i + 1);
			x.info = [x.agreementNumber, x.productNumber, x.supplierNumber, x.manufacturerNumber && host.text("pur.mpn", [x.manufacturerNumber]), x.salesNumber, x.expectedOn && host.of.day(x.expectedOn), x.description.split("\n")[0]].filter(Boolean).join(" · ");
			x.summary = `${x.qty} ${x.unit} × ${x.price} €${x.discount ? ` − ${x.discount} %` : ""}`;
			x.hint = x.suggested ? host.text("pur.line.packHint", [showDecimal(x.suggested), x.unit]) : "";
			x.problem = Object.entries(x.errors).filter(([field]) => window.innerWidth < 600 || !["quantity", "unitPrice", "discountPercent"].includes(field)).map(([, text]) => text).join(" ");
		});
	}
	protected edit(x: PurchaseItem): PurchaseRow {
		return {
			id: x.id, agreementNumber: x.agreementNumber, productId: x.productId, productNumber: x.productNumber, supplierNumber: x.supplierNumber, manufacturerNumber: x.manufacturerNumber, name: x.name, description: x.description, unit: x.unit, taxClass: x.taxClass, expectedOn: x.expectedOn ?? "", costCenterId: x.costCenterId ?? "", salesItemId: x.salesItemId, salesDocumentId: x.salesDocumentId,
			salesNumber: x.salesNumber, qty: showDecimal(x.quantity), price: showDecimal(x.unitPrice, 2), discount: some(x.discountPercent) ? showDecimal(x.discountPercent) : "", net: x.netAmount, errors: {}, suggested: null, hint: "", stored: x
		};
	}
	fresh(): PurchaseRow {
		return { agreementNumber: null, productId: null, productNumber: null, supplierNumber: "", manufacturerNumber: "", name: "", description: "", unit: "Stück", taxClass: "standard", expectedOn: "", costCenterId: "", salesItemId: null, salesDocumentId: null, salesNumber: null, qty: "1", price: "", discount: "", net: "0", errors: {}, suggested: null, hint: "" };
	}
	body(x: PurchaseRow) {
		return {
			...(x.id ? { id: x.id } : {}), productId: x.productId, name: x.name, supplierNumber: x.supplierNumber, manufacturerNumber: x.manufacturerNumber, description: x.description, quantity: parseDecimal(x.qty) || "0", unit: x.unit, unitPrice: parseDecimal(x.price) || "0", discountPercent: parseDecimal(x.discount) || "0",
			taxClass: x.taxClass, expectedOn: x.expectedOn || null, costCenterId: x.costCenterId || null, salesItemId: x.salesItemId
		};
	}
	protected numbers(x: PurchaseRow): NumberField[] { return [["quantity", x.qty, 3], ["unitPrice", x.price, 4], ["discountPercent", x.discount, 2]]; }
	calculateFor(items: object[]) {
		const { supplierId, orderDate } = this.host.order();
		return request<{ nets: string[]; suggested: (string | null)[]; totals: object }>("POST", `${R}/purchase/calculate`, { supplierId, day: orderDate, items });
	}
	protected async evaluate(rows: PurchaseRow[], current: () => boolean) {
		const { nets, suggested, totals } = await this.calculateFor(rows.map((x) => this.body(x)));
		if (!current()) return null;
		rows.forEach((x, i) => { x.net = nets[i]; x.suggested = suggested[i]; });
		return totals;
	}
	protected store(items: object[], headers: Record<string, string>) { return request("PUT", `${R}/purchase/orders/${this.id}/items`, { items }, headers); }
	protected reload() { return this.host.refreshOrder(); }
	protected menu(row: PurchaseRow) {
		return row.suggested ? [{ key: "pur.line.fitPack", icon: "product", press: () => { row.qty = showDecimal(row.suggested); this.touched(); } }] : [];
	}
	onAddFree = () => this.dialog.open(this.fresh(), true);
	onDetail = (event: { getSource(): unknown }) => this.dialog.open(this.row(event), false);

	/** Details aus der Tabelle mit dem Lieferstand */
	openStored(id: string) { const row = this.rows().find((x) => x.id === id); if (row) this.dialog.open(row, false); }

	// ── Artikel ──
	async offers(productIds: string[]) {
		return (await request<{ value: Offer[] }>("POST", `${R}/purchase/offers`, { supplierId: this.host.order().supplierId, productIds: [...new Set(productIds)] })).value;
	}
	onProduct = async (event: Input$SuggestionItemSelectedEvent) => {
		const input: Input = event.getSource(), context = event.getParameter("selectedItem")?.getBindingContext("l");
		if (!context) return;
		const { ID } = context.getObject() as { ID: string };
		setTimeout(() => { input.setValue(""); });
		await this.host.run(async () => {
			const [offer] = await this.offers([ID]);
			if (offer) this.setRows([...this.rows(), {
				...this.fresh(), productId: ID, productNumber: offer.productNumber, name: offer.name, supplierNumber: offer.supplierNumber, manufacturerNumber: offer.manufacturerNumber, unit: offer.unit, taxClass: offer.taxClass, description: offer.purchaseText, qty: showDecimal(offer.quantity), price: offerPrice(offer, showDecimal(offer.quantity))
			}]);
		});
	};
	/** Übernimmt Preis und Artikelnummer des Lieferanten neu; Artikel ohne Konditionen, freie Positionen und Abrufe zum Rahmenpreis bleiben. */
	onReprice = () => this.host.run(async () => {
		const rows = this.rows().filter((x) => x.productId && !x.agreementNumber);
		if (!rows.length) return;
		const offers = new Map((await this.offers(rows.map((x) => x.productId!))).filter((x) => x.source === "supplier").map((x) => [x.productId, x]));
		let changed = 0;
		for (const row of rows) {
			const offer = offers.get(row.productId!), price = offer && offerPrice(offer, row.qty);
			if (!offer || !price || (price === row.price && offer.supplierNumber === row.supplierNumber)) continue;
			Object.assign(row, { price, supplierNumber: offer.supplierNumber });
			changed++;
		}
		MessageToast.show(this.host.text("pur.line.repriced", [String(changed), String(rows.length)]), { duration: 5000 });
		if (changed) this.touched();
	});
}
