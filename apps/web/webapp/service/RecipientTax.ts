import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { request } from "./Api";

interface State { version: number; recipientTax: string; decidedBy: string; decidedAt: string | null; suggestion: string }
const CASES = ["in_eu_service", "in_eu_acquisition", "in_foreign_service", "in_domestic"];

/** Fragt, ob der Betrieb die Umsatzsteuer einer Eingangsrechnung selbst schuldet; gebucht wird mit der Freigabe der Rechnung. */
export async function decideRecipientTax(owner: BaseController, load: (task: () => Promise<unknown>) => Promise<boolean>, invoice: { id: string; label: string }): Promise<boolean> {
	const url = `/api/v1/finance/supplier-invoices/${invoice.id}/recipient-tax`;
	let x!: State;
	// Nur das Laden zeigt die Warteanzeige; sie läge sonst über dem Dialog
	if (!(await load(async () => { x = await request<State>("GET", url); }))) return false;
	const start = x.recipientTax || x.suggestion || "none";
	return openRecord(owner, {
		title: `${owner.text("acc.reverseCharge")}: ${invoice.label}`, data: { recipientTax: start, info: owner.text("acc.recipientTaxInfo") },
		fields: [
			{ name: "info", label: "fin.important", type: "strip", hint: "info" },
			{ name: "recipientTax", label: "acc.recipientTax", type: "select", required: true, options: ["none", ...CASES].map((key) => ({ key, text: owner.text(`fin.tax.${key}`) + (key === x.suggestion ? ` (${owner.text("acc.suggested")})` : "") })) }
		],
		save: (v) => request("PUT", url, { recipientTax: v.recipientTax }, { "If-Match": `W/"${x.version}"` })
	});
}
