import type OrderBase from "../controller/OrderBase";
import salesFormatter, { showDecimal } from "../model/salesFormatter";

export interface Supplier { supplierId: string; name: string; supplierNumber: string; price: string | null; minimumQuantity: string | null; leadDays: number | null; preferred: boolean; blocked: boolean; expired: boolean }
export interface Facts { unit: string; stock: { available: string; reserved: string; onOrder: string } | null; suppliers: Supplier[]; sold: { id: string; number: string; on: string; quantity: string; unit: string; unitPrice: string; discountPercent: string }[] }
export const some = (value: string | null | undefined) => /[1-9]/.test(value ?? "");
export const amount = (value: string | null, unit: string) => (some(value) ? `${showDecimal(value)} ${unit}` : `0 ${unit}`);
export const percent = (value: string | null) => (some(value) ? `${showDecimal(value)} %` : "");

/** Bestand, Lieferanten und letzte Verkäufe eines Artikels, lesbar für die Positionsseite */
export function lineFacts(host: OrderBase, facts: Facts) {
	const { stock, unit } = facts;
	return {
		stockText: stock ? [amount(stock.available, unit), some(stock.onOrder) ? host.text("sal.line.onOrder", [amount(stock.onOrder, unit)]) : ""].filter(Boolean).join(" · ") : "",
		suppliers: facts.suppliers.map((x) => ({
			...x, priceText: x.price ? salesFormatter.money(x.price) : "–", minimumText: some(x.minimumQuantity) ? amount(x.minimumQuantity, unit) : "–", leadText: x.leadDays === null ? "–" : host.text("sal.line.days", [String(x.leadDays)]),
			hint: x.blocked ? host.text("sal.line.blocked") : x.expired ? host.text("sal.line.expired") : x.preferred ? host.text("sal.line.preferred") : "", hintState: x.blocked ? "Error" : x.expired ? "Warning" : "Information"
		})),
		sold: facts.sold.map((x) => ({ ...x, onText: host.of.day(x.on), quantityText: amount(x.quantity, x.unit), priceText: salesFormatter.money(x.unitPrice), discountText: percent(x.discountPercent) }))
	};
}
