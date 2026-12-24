import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type { BarRow } from "../control/BarList";
import { request } from "../service/Api";
import ContractBase, { R } from "./ContractBase";

interface Analytics { byKind: { kind: string; count: number; mrr: string }[] }

/**
 * @namespace nexora.web.controller
 */
export default class ContractAnalytics extends ContractBase {
	onInit() {
		this.setJson("a", { ready: false });
		this.json("a").setSizeLimit(1000);
		// Kosten nur mit Recht laden und binden
		if (this.may("contract.internal")) void this.loadFragment({ name: "nexora.web.fragment.ContractMargins", addToDependents: false }).then((f) => (this.byId("internal") as VBox).addItem(f as Control));
		this.router().getRoute("contractAnalytics")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		try {
			const a = await request<Analytics>("GET", `${R}/contracts/analytics`);
			// Zahl nur für die Balkenlänge; der Betrag am Zeilenende bleibt genau
			const kinds: BarRow[] = a.byKind.map((k) => ({ label: `${this.cf.kind.call(this, k.kind)} (${k.count})`, end: this.cf.money(k.mrr), segments: [{ value: Math.round(Number(k.mrr)), css: "nxFill1", label: this.text("con.monthly") }] }));
			this.json("a").setData({ ...a, kinds, ready: true });
		} catch (e) { this.showError(e); }
	}
	private openContract(event: ListItemBase$PressEvent, key: string) { const id = event.getSource().getBindingContext("a")!.getProperty(key) as string | undefined; if (id) this.router().navTo("contract", { id }); }
	onOpenAlert(event: ListItemBase$PressEvent) { this.openContract(event, "contractId"); }
	onOpenContract(event: ListItemBase$PressEvent) { this.openContract(event, "contractId"); }
	onOpenMargin(event: ListItemBase$PressEvent) { this.openContract(event, "id"); }
	onNavBack() { this.router().navTo("contracts"); }
}
