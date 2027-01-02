import { printLabels, printPrices } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import MessageToast from "sap/m/MessageToast";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { request } from "../service/Api";
import { scanCodes } from "../service/camera";
import type Dialog from "sap/m/Dialog";
import { newId } from "../service/Timer";
import { toDecimal } from "../model/supplyFormatter";
import { R } from "./OrderBase";
import SupplyList from "./SupplyList";

interface BaseStock { locationId: string | null; tracked: number; tiers: { tier: string; quantity: string; products: number; cost?: string }[] }
interface Found { type: string; id: string; number: string; name: string }

/**
 * Bestandsübersicht mit Kennzahlen und Suche über Nummer oder Handscanner.
 * @namespace nexora.web.controller
 */
export default class Stock extends SupplyList {
	onInit() {
		this.setJson("sum", { found: [], selected: false });
		this.start({
			list: "stock", route: "stock",
			fields: [
				this.search, { key: "short", label: "pur.onlyShort", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Shortage", FilterOperator.EQ, true) : undefined) },
				{ key: "tracking", label: "pur.trackingLabel", kind: "select", initial: "all", path: "Tracking", options: this.choice("pur.tracking.", ["none", "serial", "batch"]) },
				{ key: "active", label: "status", kind: "select", initial: "active", options: [{ key: "active", text: this.text("status.active") }, { key: "all", text: this.text("status.all") }], filter: ([v]) => (v === "active" ? new Filter("Active", FilterOperator.EQ, true) : undefined) }
			],
			sorts: [{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "Available", label: "pur.available" }, { key: "OnOrder", label: "pur.onOrder", desc: true }],
			groups: [{ key: "manufacturer", label: "manufacturer", path: "Manufacturer", text: (r) => (r.getProperty("Manufacturer") as string) || "–" }]
		}, "stockProduct");
		this.onShown("stock", async () => { this.patchModel("sum", { ...await request<object>("GET", `${R}/stock/summary`), found: [] }); });
	}
	async onFind(event: SearchField$SearchEvent) {
		const code = (event.getParameter("query") ?? "").trim();
		if (event.getParameter("clearButtonPressed") || !code) { this.patchModel("sum", { found: [] }); return; }
		await this.find(code);
	}
	onCamera() { void scanCodes(this, { onCode: async (code) => { await this.find(code); } }); }
	private find(code: string) {
		return this.run(async () => {
			const { value } = await request<{ value: Found[] }>("GET", `${R}/stock/find?code=${encodeURIComponent(code)}`);
			// Lagerorte haben keine eigene Seite, sie filtern die Bewegungen
			if (value.length === 1) this.openFound(value[0]);
			else { this.patchModel("sum", { found: value }); if (!value.length) MessageToast.show(this.text("pur.notFound", [code])); }
		});
	}
	private openFound(f: Found) {
		if (f.type === "location") this.router().navTo("stockSerials", { "?query": { place: f.id } });
		else this.go(f.type, f.id);
	}
	onFound(event: ListItemBase$PressEvent) { this.openFound(this.row<Found>(event.getSource(), "sum")); }
	onSelect() { this.patchModel("sum", { selected: this.selected().length > 0 }); }
	onPriceLabels() { void printPrices(this, this.selected().map((c) => c.getProperty("ID") as string)); }
	onLabels() { void printLabels(this, "products", this.selected().map((c) => c.getProperty("ID") as string)); }
	onShortages() { this.list.set({ short: "1" }); }
	onReceiving() { this.router().navTo("receiving"); }
	onReady() { this.router().navTo("fulfilments", { "?query": { state: "ready" } }); }
	onOpenDeliveries() { this.router().navTo("deliveries", { "?query": { status: "draft,picked" } }); }
	// ── Grundbestand für Artikel, die noch nie gebucht wurden ──
	async onBaseStock() {
		await this.run(async () => {
			const [base, locations] = await Promise.all([request<BaseStock>("GET", `${R}/stock/base-stock`), this.supply.locations("Active eq true and Kind ne 'quarantine' and Kind ne 'transit'")]);
			this.setJson("base", {
				...base, locations, locationId: base.locationId ?? locations[0]?.key ?? "", progress: "", count: base.tiers.reduce((n, t) => n + t.products, 0), hasCost: base.tiers.some((t) => t.cost !== undefined),
				tiers: base.tiers.map((t) => ({ ...t, name: this.text(`pur.base.tier.${t.tier}`) })), trackedText: base.tracked ? this.text("pur.base.tracked", [String(base.tracked)]) : ""
			});
			await this.openDialog("StockBase");
		});
	}
	async onBaseRun() {
		const model = this.json("base"), dialog = this.byId("stockBase") as Dialog, b = model.getData() as { locationId: string; tiers: BaseStock["tiers"] };
		const quantities = Object.fromEntries(b.tiers.map((t) => [t.tier, toDecimal(t.quantity) || "0"]));
		let booked = 0;
		model.setProperty("/progress", this.text("pur.base.progress", ["0"]));
		// In Schüben, damit auch mehrere Tausend Artikel nicht an einer Zeitgrenze scheitern
		const ok = await this.run(async () => {
			for (let left = 1; left > 0;) {
				const done = await request<{ booked: number; remaining: number }>("POST", `${R}/stock/base-stock`, { operationId: newId(), locationId: b.locationId, quantities });
				booked += done.booked; left = done.remaining;
				model.setProperty("/progress", this.text("pur.base.progress", [String(booked)]));
			}
		}, dialog);
		model.setProperty("/progress", "");
		if (booked) this.list.refresh();
		if (!ok) return;
		dialog.close();
		MessageToast.show(this.text("pur.base.done", [String(booked)]));
	}
	onDemand() { void this.supply.demand([]); }
	onRequestSelected(_event: Button$PressEvent) {
		const lines = this.selected().map((c) => ({ productId: c.getProperty("ID") as string, name: c.getProperty("Name") as string, unit: c.getProperty("Unit") as string, quantity: "1" }));
		void this.supply.demand(lines).then((ok) => { if (ok) this.list.table().removeSelections(true); });
	}
	async onNewOrder() { const id = await this.supply.purchaseOrder(); if (id) this.router().navTo("purchaseOrder", { id }); }
}
