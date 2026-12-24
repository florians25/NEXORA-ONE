import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { DateRangeSelection$ChangeEvent } from "sap/m/DateRangeSelection";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type { BarRow } from "../control/BarList";
import repairFormatter from "../model/repairFormatter";
import { request } from "../service/Api";
import { addDays, berlinDay } from "../service/dates";
import { R } from "./OrderBase";
import SupplyBase from "./SupplyBase";

interface Analytics { finished: number; repaired: number; warranty: number; promised: number; onTime: number; firstTime: number; byFault: { name: string; code: string; count: number; averageDays: string }[] }
const share = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)} %` : "–");
const local = (day: string) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d); };
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Auswertung der Werkstatt.
 * @namespace nexora.web.controller
 */
export default class RepairAnalytics extends SupplyBase {
	rf = repairFormatter;
	onInit() {
		const to = berlinDay(), from = addDays(to, -89);
		this.setJson("a", { ready: false });
		this.json("a").setSizeLimit(1000);
		this.setJson("range", { from: local(from), to: local(to) });
		const name = this.may("sales.internal") ? "RepairResults" : "RepairRows";
		void this.loadFragment({ name: `nexora.web.fragment.${name}`, addToDependents: false }).then((f) => (this.byId("rows") as VBox).addItem(f as Control), (e: unknown) => this.showError(e));
		this.router().getRoute("repairAnalytics")!.attachPatternMatched(() => void this.load());
	}
	onRange(event: DateRangeSelection$ChangeEvent) { if (event.getParameter("valid") && event.getParameter("to")) void this.load(); }
	private async load() {
		const range = this.json("range");
		try {
			const a = await request<Analytics>("GET", `${R}/repairs/analytics?from=${iso(range.getProperty("/from") as Date)}&to=${iso(range.getProperty("/to") as Date)}`);
			const faults: BarRow[] = a.byFault.map((f) => ({ label: f.name || this.text("rep.noFaultCode"), end: String(f.count), segments: [{ value: f.count, css: "nxFill1", label: this.text("rep.repairs") }] }));
			this.json("a").setData({ ...a, faults, ready: true, firstTimeShare: share(a.firstTime, a.repaired), warrantyShare: share(a.warranty, a.finished), onTimeShare: share(a.onTime, a.promised), firstTimeOf: this.text("rep.ofCount", [String(a.firstTime), String(a.repaired)]), warrantyOf: this.text("rep.ofCount", [String(a.warranty), String(a.finished)]), onTimeOf: this.text("rep.ofCount", [String(a.onTime), String(a.promised)]) });
		} catch (e) { this.showError(e); }
	}
	private id(event: ListItemBase$PressEvent) { return this.row<{ id: string }>(event.getSource(), "a").id; }
	onOpenRepair(event: ListItemBase$PressEvent) { this.router().navTo("repair", { id: this.id(event) }); }
	onOpenDevice(event: ListItemBase$PressEvent) { this.go("asset", this.id(event)); }
	onOpenProduct(event: ListItemBase$PressEvent) { this.go("product", this.id(event)); }
}
