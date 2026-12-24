import type { Button$PressEvent } from "sap/m/Button";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const D = "/api/v1/portal/deliveries";
interface Delivery { id: string; number: string; orderNumber: string | null; customerReference: string | null; trackingNumber: string; items: { name: string; quantity: string; unit: string; serials: string[] }[] }
interface Outstanding { items: { name: string; unit: string; ordered: string; open: string }[] }

/**
 * @namespace nexora.portal.controller
 */
export default class Deliveries extends PortalController {
	onInit() {
		this.page("deliveries", async () => {
			const data = await request<{ value: Delivery[]; outstanding: Outstanding[] }>("GET", D);
			const value = data.value.map((d) => ({ ...d, items: d.items.map((i) => ({ ...i, text: `${this.erp.quantity(i.quantity, i.unit)} ${i.name}` })) }));
			return {
				value, shown: value,
				outstanding: data.outstanding.map((o) => ({ ...o, items: o.items.map((i) => ({ text: this.text("por.openOf", [this.erp.quantity(i.open, ""), this.erp.quantity(i.ordered, i.unit), i.name]) })) })),
				empty: value.length || data.outstanding.length ? null : { icon: "sap-icon://shipping-status", title: this.text("por.noDeliveries"), text: this.text("por.noDeliveriesText") }
			};
		});
	}
	onSearch(event: SearchField$LiveChangeEvent) {
		const q = (event.getParameter("newValue") ?? "").trim().toLowerCase(), model = this.json("m");
		const text = (d: Delivery) => [d.number, d.orderNumber, d.customerReference, d.trackingNumber, ...d.items.flatMap((i) => [i.name, ...i.serials])].join(" ").toLowerCase();
		model.setProperty("/shown", (model.getProperty("/value") as Delivery[]).filter((d) => text(d).includes(q)));
	}
	onPdf(event: Button$PressEvent) { this.open(`${D}/${event.getSource().getBindingContext("m")!.getProperty("id") as string}/pdf`); }
}
