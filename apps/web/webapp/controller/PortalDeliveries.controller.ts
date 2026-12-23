import type { Button$PressEvent } from "sap/m/Button";
import { request } from "../service/Api";
import { R } from "./OrderBase";
import SupplyBase from "./SupplyBase";

/**
 * Lieferungen des angemeldeten Kunden.
 * @namespace nexora.web.controller
 */
export default class PortalDeliveries extends SupplyBase {
	plain = (list: string[] | null) => (list ?? []).join(", ");
	onInit() {
		this.setJson("d", { state: "loading", value: [] });
		this.router().getRoute("myDeliveries")!.attachPatternMatched(() => void this.run(async () => { this.json("d").setData({ ...await request<object>("GET", `${R}/portal/deliveries`), state: "ready" }); }));
	}
	onPdf(event: Button$PressEvent) { this.open(`${R}/portal/deliveries/${this.row<{ id: string }>(event.getSource()).id}/pdf`); }
}
