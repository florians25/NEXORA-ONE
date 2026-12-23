import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

interface Partner { Name: string; CustomerNumber: string | null; Email: string; Phone: string; Website: string; VatID: string | null }

/**
 * @namespace nexora.portal.controller
 */
export default class Company extends PortalController {
	onInit() {
		this.page("company", async () => {
			const partner = await request<Partner>("GET", `${O}/BusinessPartners(${this.session().partner!.id})?$expand=Sites($orderby=Name),Contacts($orderby=LastName)`);
			const facts = ([["por.customerNumber", partner.CustomerNumber], ["email", partner.Email], ["por.phone", partner.Phone], ["por.website", partner.Website], ["por.vatId", partner.VatID]] as [string, string | null][])
				.filter(([, value]) => value).map(([label, value]) => ({ label: this.text(label), value }));
			return { ...partner, facts };
		});
	}
	onReport() { this.router().navTo("ticketNew", { "?query": { type: "request" } }); }
}
