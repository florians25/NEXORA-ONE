import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const I = "/api/v1/portal/invoices";
interface Data {
	number: string; kind: string; state: string; format: string; open: string; dueOn: string | null; hasXml: boolean; paymentMethod: string; discountOn: string | null; discountPercent: string;
}

/**
 * @namespace nexora.portal.controller
 */
export default class Invoice extends PortalController {
	onInit() {
		this.page("invoice", async () => {
			const invoice = await request<Data>("GET", `${I}/${this.id}`);
			// "state" gehört dem Zustand der Seite
			return {
				...invoice, state0: invoice.state, payText: this.payText(invoice), formatText: invoice.hasXml && ["xrechnung", "zugferd"].includes(invoice.format) ? this.text(`por.format.${invoice.format}`) : "",
				correctsText: this.text(invoice.kind === "cancellation" ? "por.cancels" : "por.corrects")
			};
		}, (i) => i.number!);
	}
	private payText(i: Data) {
		if (!["open", "partial", "overdue"].includes(i.state)) return i.state === "credit" ? this.text("por.pay.credit") : "";
		const amount = this.erp.money(i.open), due = this.fmt.day(i.dueOn);
		if (i.paymentMethod === "direct_debit") return this.text("por.pay.debit", [amount, due]);
		return [this.text(i.state === "overdue" ? "por.pay.overdue" : "por.pay.transfer", [amount, due]), i.discountOn && this.text("por.pay.discount", [this.fmt.day(i.discountOn), this.erp.percent(i.discountPercent)])].filter(Boolean).join(" ");
	}
	onPdf() { this.open(`${I}/${this.id}/pdf`); }
	onXml() { window.location.assign(`${I}/${this.id}/xml`); }
	onAsk() { this.askFor(this.text("por.ask.invoice", [(this.json("m").getData() as Data).number])); }
}
