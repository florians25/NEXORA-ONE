import MessageToast from "sap/m/MessageToast";
import type BaseController from "../controller/BaseController";
import type { Repair } from "../model/repairTypes";
import { request } from "./Api";

/** Rechnung zu einer Reparatur: was abzurechnen ist, was schon auf einer Rechnung steht und der Entwurf dazu. */
const STATES = { open: "Warning", drafted: "Information", invoiced: "Success", blocked: "Error" } as const;
const cents = (value: string) => { const [, sign, whole, part = ""] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value)!; return BigInt(`${sign}${whole}${part.padEnd(2, "0").slice(0, 2)}`); };
const money = (value: bigint) => { const digits = String(value < 0n ? -value : value).padStart(3, "0"); return `${value < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`; };

export function billing(owner: BaseController, o: Repair, settled: boolean) {
	const lines = (o.billables ?? []).filter((b) => b.status !== "cancelled"), billed = lines.length > 0, free = ["warranty", "contract", "goodwill"].includes(o.billing);
	const shown = billed ? lines.map((b) => ({
		...b, statusText: owner.text(`rep.bill.${b.status}`), statusState: STATES[b.status as keyof typeof STATES] ?? "None", invoiceText: b.invoiceId ? b.invoiceNumber ?? owner.text("rep.invoiceDraft") : ""
	})) : settled ? [] : o.costLines;
	const hint = billed ? "" : free ? owner.text("rep.billFree", [owner.text(`rep.billing.${o.billing}`)]) : settled ? "" : owner.text("rep.billLater");
	return {
		billed, billLines: shown, billSum: shown.length ? money(shown.reduce((sum, x) => sum + cents(x.net), 0n)) : "", billingHint: hint,
		mayInvoice: owner.session().permissions.includes("invoice.write") && lines.some((b) => b.status === "open")
	};
}
export async function createInvoice(owner: BaseController, o: Repair): Promise<string | undefined> {
	let id: string | undefined;
	await owner.run(async () => {
		({ id } = await request<{ id: string }>("POST", "/api/v1/invoices", {
			partnerId: o.partnerId, billableItemIds: o.billables!.filter((b) => b.status === "open").map((b) => b.id), title: `${owner.text("rep.repair")} ${o.number}, ${o.deviceName}`.slice(0, 200), reference: { type: "repair", id: o.id, label: o.number }
		}));
	});
	if (id) MessageToast.show(owner.text("rep.invoiceCreated"));
	return id;
}
