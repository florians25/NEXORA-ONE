import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C } from "./CtlBase";

interface Unbilled { billables: { partnerId: string; days: number }[]; times: object[]; periods: { contractId: string }[]; total: { open: string; drafted: string; blocked: string; periods: string; minutes: number; old: number } }

/**
 * Nicht fakturierte Leistungen mit Sprung zur Abrechnung.
 * @namespace nexora.web.controller
 */
export default class CtlUnbilled extends CtlBase {
	onInit() {
		this.setJson("d", { loading: true, facts: [], billables: [], times: [], periods: [] });
		this.onRoute("ctlUnbilled", () => void this.load());
	}
	protected applyPeriod() { void this.load(); }
	private async load() {
		const model = this.json("d");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const d = await request<Unbilled>("GET", `${C}/unbilled`), { money } = this.ff, fact = (key: string, value: string, state = "None") => ({ label: this.text(`ctl.u.${key}`), value, state });
			this.patch(model, { ...d, facts: [fact("open", money(d.total.open)), fact("drafted", money(d.total.drafted)), fact("blocked", money(d.total.blocked), d.total.blocked === "0.00" ? "None" : "Warning"), fact("periods", money(d.total.periods)), fact("times", this.cf.hours(d.total.minutes))] });
		});
		model.setProperty("/loading", false);
	}
	onPeriodContract(event: { getSource(): Control }) { this.router().navTo("contract", { id: this.row<{ contractId: string }>(event, "d").contractId }); }
	/** Fakturavorrat dieses Kunden: von dort entsteht die Rechnung */
	onBill(event: { getSource(): Control }) { this.go("finBillables", { q: this.row<{ partner: string }>(event, "d").partner }); }
	onCustomer(event: { getSource(): Control }) { this.router().navTo("ctlDetail", { type: "partner", id: this.row<{ partnerId: string }>(event, "d").partnerId }); }
}
