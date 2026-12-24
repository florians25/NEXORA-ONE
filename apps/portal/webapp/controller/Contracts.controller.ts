import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

interface Contract { id: string; status: string; startDate: string; endDate: string | null; renewsOn: string | null }

/**
 * @namespace nexora.portal.controller
 */
export default class Contracts extends PortalController {
	onInit() {
		this.page("contracts", async () => {
			const { value } = await request<{ value: Contract[] }>("GET", "/api/v1/portal/contracts");
			return {
				value: value.map((k) => ({ ...k, term: k.endDate ? this.text(k.status === "ended" ? "por.endedOn" : "por.runsUntil", [this.fmt.day(k.endDate)]) : k.renewsOn ? this.text("por.renewsOn", [this.fmt.day(k.renewsOn)]) : this.text("por.since", [this.fmt.day(k.startDate)]) })),
				empty: value.length ? null : { icon: "sap-icon://document-text", title: this.text("por.noContracts"), text: this.text("por.noContractsText") }
			};
		});
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("contract", { id: event.getSource().getBindingContext("m")!.getProperty("id") as string }); }
}
