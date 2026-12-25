import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import AccountingBase, { L } from "./AccountingBase";
import type { List } from "./FinanceBase";

interface Row { id: string; status: string }

/**
 * Arbeitsliste: Eingangsrechnungen ohne eigenes Aufwandskonto
 * @namespace nexora.web.controller
 */
export default class FinCoding extends AccountingBase {
	private open: string | undefined;
	onInit() {
		this.setJson("d", { ...this.spanOf({}), value: [], loading: true });
		this.onRoute("finCoding", (_a, q) => { this.patch(this.json("d"), this.spanOf(q)); this.reload(); this.open = q.invoice; if (q.invoice) void this.showCoding(q.invoice); });
	}
	private span() { const { from, to } = this.json("d").getData() as { from: string; to: string }; return { from, to }; }
	protected reload() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const [{ value }, { active }] = await Promise.all([request<List<Row>>("GET", `${L}/coding?${new URLSearchParams(this.span()).toString()}`), this.choices()]);
			this.patch(this.json("d"), { active, value: value.map((v) => ({ ...v, statusText: this.text(`pur.invoice.${v.status}`) })) });
		});
		this.json("d").setProperty("/loading", false);
	}
	onFilter() { this.router().navTo("finCoding", { "?query": this.span() }, true); }
	onOpen(event: { getSource(): Control }) { void this.showCoding(this.row<Row>(event, "d").id); }
	/** Kam die Seite aus der Rechnung, führt Schließen dorthin zurück */
	onCodingClosed() { const id = this.open; this.open = undefined; if (id) this.router().navTo("supplierInvoice", { id }); }
}
