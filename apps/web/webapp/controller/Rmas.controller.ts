import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import repairFormatter from "../model/repairFormatter";
import { request } from "../service/Api";
import OrderBase, { R } from "./OrderBase";

interface Row { id: string; orderId: string; orderNumber: string; partnerName: string; supplierName: string; itemName: string; serialNumber: string; rmaNumber: string; trackingNumber: string; status: string; dueOn: string | null; overdue: boolean }

/**
 * Alle Herstellervorgänge (RMA) über die Reparaturen hinweg.
 * @namespace nexora.web.controller
 */
export default class Rmas extends OrderBase {
	rf = repairFormatter;
	private all: Row[] = [];

	onInit() {
		this.setJson("m", { q: "", scope: "open", rows: [], busy: false });
		this.router().getRoute("rmas")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		const model = this.json("m");
		model.setProperty("/busy", true);
		await this.run(async () => {
			this.all = (await request<{ value: Row[] }>("GET", `${R}/repair-rmas?scope=${model.getProperty("/scope") as string}`)).value;
			this.onFilter();
		});
		model.setProperty("/busy", false);
	}
	onScope() { void this.load(); }
	onFilter() {
		const term = (this.json("m").getProperty("/q") as string).trim().toLowerCase();
		this.json("m").setProperty("/rows", this.all.filter((r) => !term || [r.itemName, r.serialNumber, r.rmaNumber, r.trackingNumber, r.partnerName, r.supplierName, r.orderNumber].join(" ").toLowerCase().includes(term)));
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("repair", { id: (event.getSource().getBindingContext("m")!.getObject() as Row).orderId }); }
}
