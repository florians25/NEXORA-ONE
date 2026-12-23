import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { SlaPolicy } from "../model/types";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const DAYS = ["1", "2", "3", "4", "5", "6", "7"];
const newPolicy = (): SlaPolicy => ({
	name: "", isDefault: false, hours: Object.fromEntries(DAYS.slice(0, 5).map((d) => [d, [["08:00", "17:00"]]])), observeHolidays: true, closedDays: [],
	responseMinutes: [30, 60, 240, 480], resolutionMinutes: [240, 480, 1440, 2700], pauseReasons: ["customer", "appointment"]
});

/**
 * @namespace nexora.web.controller
 */
export default class Service extends BaseController {
	onInit() {
		this.setJson("s", { policies: [], categories: [], loading: true });
		this.setJson("policy", {});
		this.setJson("category", {});
		this.router().getRoute("service")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		await this.run(async () => {
			const [policies, categories] = await Promise.all([
				request<{ value: object[] }>("GET", "/api/v1/sla-policies"), request<{ value: object[] }>("GET", "/odata/v4/TicketCategories")
			]);
			this.json("s").setData({ policies: policies.value, categories: categories.value });
		});
		this.json("s").setProperty("/loading", false);
	}

	onAddPolicy() { this.editPolicy(newPolicy()); }
	onOpenPolicy(event: ListItemBase$PressEvent) { this.editPolicy(event.getSource().getBindingContext("s")!.getObject() as SlaPolicy); }
	private editPolicy(p: SlaPolicy) {
		this.json("policy").setData({
			...structuredClone(p), wasDefault: !!p.id && p.isDefault,
			days: Object.fromEntries(DAYS.map((d) => [d, (p.hours[d] ?? []).map((w) => w.join("-")).join(", ")])),
			closed: p.closedDays.map((d) => d.split("-").reverse().join(".")).join(", ")
		});
		void this.openDialog("SlaPolicy");
	}
	async onSavePolicy() {
		const p = this.json("policy").getData() as SlaPolicy & { days: Record<string, string>; closed: string };
		const parts = (text: string) => text.split(",").map((x) => x.trim()).filter(Boolean);
		const closed = parts(p.closed).map((d) => /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(d));
		const closedDays = closed.map((m) => (m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""));
		if (closedDays.some((d) => Number.isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)) { MessageBox.error(this.text("closedDaysInvalid")); return; }
		const [responseMinutes, resolutionMinutes] = [p.responseMinutes, p.resolutionMinutes].map((list) => list.map(Number));
		if ([...responseMinutes, ...resolutionMinutes].some((m) => !Number.isInteger(m) || m < 1)) { MessageBox.error(this.text("minutesInvalid")); return; }
		// Unvollständige Zeiten unverändert senden: der Server prüft und erklärt den Fehler
		const hours = Object.fromEntries(DAYS.filter((d) => p.days[d].trim()).map((d) => [d, parts(p.days[d]).map((w) => w.split(/\s*[-–]\s*/).map((x) => x.padStart(5, "0")))]));
		const body = { name: p.name, isDefault: p.isDefault, hours, observeHolidays: p.observeHolidays, closedDays: [...new Set(closedDays)], responseMinutes, resolutionMinutes, pauseReasons: p.pauseReasons };
		const dialog = this.byId("slaPolicy") as Dialog;
		await this.save(dialog, () => (p.id
			? request("PUT", `/api/v1/sla-policies/${p.id}`, body, { "If-Match": `W/"${p.version}"` })
			: request("POST", "/api/v1/sla-policies", body)));
	}

	onAddCategory() { this.editCategory({ Name: "", Active: true }); }
	onOpenCategory(event: ListItemBase$PressEvent) { this.editCategory(event.getSource().getBindingContext("s")!.getObject() as object); }
	private editCategory(category: object) {
		this.json("category").setData({ ...category });
		void this.openDialog("TicketCategory");
	}
	async onSaveCategory() {
		const c = this.json("category").getData() as Record<string, string>;
		const body = { Name: c.Name, Active: c.Active };
		await this.save(this.byId("ticketCategory") as Dialog, () => (c.ID
			? request("PATCH", `/odata/v4/TicketCategories(${c.ID})`, body, { "If-Match": c["@odata.etag"] })
			: request("POST", "/odata/v4/TicketCategories", body)));
	}
	private async save(dialog: Dialog, action: () => Promise<unknown>) {
		if (!(await this.run(action, dialog))) return;
		dialog.close();
		MessageToast.show(this.text("saved"));
		await this.load();
	}
}
