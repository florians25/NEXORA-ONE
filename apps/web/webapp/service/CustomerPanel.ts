import VBox from "sap/m/VBox";
import Fragment from "sap/ui/core/Fragment";
import type Control from "sap/ui/core/Control";
import JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";

interface Person { id: string; name: string; phone: string; mobile: string; email: string }
interface Place { id: string; name: string; street: string; postalCode: string; city: string; isPrimary: boolean }
interface Row { id: string; number: string; title?: string; deviceName?: string; status: string }
interface Context {
	partner: { id: string; number: string; customerNumber: string | null; name: string; phone: string; email: string; status: string; internalNote?: string };
	contacts: Person[]; sites: Place[]; sla: { name: string; response: number[]; resolution: number[] } | null;
	contracts: Row[] | null; open: Row[]; repairs: Row[] | null; followUps: { id: string }[]; disruptions: { id: string; title: string }[];
}

/** Wer der Kunde ist und was bei ihm gerade läuft: steht rechts neben jeder Maske, in der ein Kunde gewählt wird. */
export default class CustomerPanel {
	private readonly model = new JSONModel({ ready: false });
	private latest = "";
	readonly control = new VBox({ renderType: "Bare" });

	constructor(private readonly owner: BaseController, private readonly loaded?: (context: Context | null) => void) {
		this.control.addStyleClass("nxAside").setModel(this.model, "cx");
		void Fragment.load({ name: "nexora.web.fragment.CustomerPanel", controller: this }).then((content) => {
			const list = Array.isArray(content) ? content : [content];
			if (this.control.isDestroyed()) { list.forEach((c) => c.destroy()); return; }
			(list as Control[]).forEach((c, i) => this.control.insertItem(c, i));
		}).catch((e: unknown) => owner.showError(e));
	}
	/** Ohne diese Rechte gibt es die Übersicht nicht; Kundenzugänge sehen sie nie */
	static possible(owner: BaseController) {
		const { permissions } = owner.session();
		return permissions.includes("ticket.internal") && permissions.includes("partner.read");
	}
	async show(partnerId: string) {
		if (partnerId === this.latest) return;
		this.latest = partnerId;
		if (!partnerId) { this.model.setData({ ready: false }); this.loaded?.(null); return; }
		try {
			const x = await request<Context>("GET", `/api/v1/desk/partners/${partnerId}`);
			if (this.latest !== partnerId) return; // inzwischen anderer Kunde gewählt
			const site = x.sites[0], person = x.contacts[0];
			this.model.setData({
				...x, ready: true, number: x.partner.customerNumber ?? x.partner.number, phone: x.partner.phone || person?.phone || person?.mobile || "", email: x.partner.email || person?.email || "", person: person?.name ?? "",
				address: site ? [site.street, [site.postalCode, site.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "",
				open: x.open.map((t) => ({ ...t, statusText: this.owner.text(`ticketStatus.${t.status}`) })), contracts: x.contracts ?? [], repairs: x.repairs ?? []
			});
			this.loaded?.(x);
		} catch (e) { this.latest = ""; this.model.setData({ ready: false }); this.owner.showError(e); }
	}
	tel(value: string) { return value ? `tel:${value.replace(/[^\d+]/g, "")}` : ""; }
}
export type { Context as CustomerContext };
