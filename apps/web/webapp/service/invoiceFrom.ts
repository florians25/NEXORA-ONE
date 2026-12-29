import MessageToast from "sap/m/MessageToast";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";
import type { NextStep } from "./related";

interface Group { partnerId: string; referenceType: string; referenceId: string; referenceLabel: string; items: { id: string; status: string }[] }

/** Rechnung direkt aus dem Vorgang: alle Leistungen, die er offen in den Fakturavorrat gelegt hat. */
export class InvoiceFrom {
	private readonly owner: BaseController;
	private group: Group | undefined;
	constructor(owner: BaseController) { this.owner = owner; }

	/** In `onInit` aufrufen, vorher gibt es noch keine Ansicht */
	step(): NextStep {
		this.owner.setJson("bill", { open: 0 });
		return { id: "relInvoice", text: this.owner.text("rep.createInvoice"), model: "bill", path: "/open", press: () => void this.create() };
	}
	async load(id: string) {
		this.group = undefined;
		this.owner.json("bill").setProperty("/open", 0);
		const { permissions } = this.owner.session();
		if (!permissions.includes("invoice.write") || !permissions.includes("invoice.internal")) return;
		await this.owner.run(async () => {
			const { value } = await request<{ value: Group[] }>("GET", `/api/v1/finance/billables?referenceId=${id}`);
			this.group = value.find((g) => g.items.some((i) => i.status === "open"));
			this.owner.json("bill").setProperty("/open", this.group?.items.filter((i) => i.status === "open").length ?? 0);
		});
	}
	/** Lädt den aktuellen Stand und legt die Rechnung gleich an */
	async createFor(id: string) { await this.load(id); await this.create(); }
	async create() {
		const g = this.group;
		if (!g) return;
		let id: string | undefined;
		await this.owner.run(async () => {
			({ id } = await request<{ id: string }>("POST", "/api/v1/invoices", {
				partnerId: g.partnerId, title: g.referenceLabel, billableItemIds: g.items.filter((i) => i.status === "open").map((i) => i.id), reference: { type: g.referenceType, id: g.referenceId, label: g.referenceLabel }
			}));
		});
		if (!id) return;
		MessageToast.show(this.owner.text("rep.invoiceCreated"));
		this.owner.router().navTo("finInvoice", { id });
	}
}
