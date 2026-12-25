import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import AccountingBase, { L } from "./AccountingBase";

interface Row { entryId: string; partner: string | null; costCenter: string; taxKey: string; reversed: boolean }
interface Statement { account: { id: string; reportGroup: string; type: string }; partners: { id: string; name: string; balance: string }[]; value: Row[] }

/**
 * Kontoblatt mit laufendem Saldo; mit Partner als Personenkonto
 * @namespace nexora.web.controller
 */
export default class FinAccount extends AccountingBase {
	private key = "";

	onInit() {
		this.setJson("d", { ...this.spanOf({}), partnerId: "", partners: [], value: [], loading: true }).setSizeLimit(5000);
		this.onRoute("finAccount", (a, q) => { this.key = a.id; this.patch(this.json("d"), { ...this.spanOf(q), partnerId: q.partnerId ?? "", account: null, value: [] }); this.reload(); });
	}
	private state() { return this.json("d").getData() as { from: string; to: string; partnerId: string }; }
	private query() { const { from, to, partnerId } = this.state(); return { from, to, ...(partnerId ? { partnerId } : {}) }; }
	private url(format = "") { return `${L}/accounts/${this.key}/statement?${new URLSearchParams({ ...this.query(), ...(format ? { format } : {}) }).toString()}`; }
	protected reload() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const r = await request<Statement>("GET", this.url());
			this.patch(this.json("d"), {
				...r, lineText: r.account.reportGroup ? this.text(`acc.group.${r.account.reportGroup}`) : this.text(`fin.account.${r.account.type}`),
				partnerList: [{ key: "", text: this.text("view.all") }, ...r.partners.map((b) => ({ key: b.id, text: `${b.name} · ${this.ff.money(b.balance)}` }))],
				value: r.value.map((l) => ({ ...l, sub: [l.partner, l.costCenter, l.taxKey && this.text(`acc.tax.${l.taxKey}`), l.reversed && this.text("acc.reversed")].filter(Boolean).join(" · ") }))
			});
		});
		this.json("d").setProperty("/loading", false);
	}
	onFilter() { this.router().navTo("finAccount", { id: this.key, "?query": this.query() }, true); }
	onEntry(event: { getSource(): Control }) { void this.showEntry(this.row<Row>(event, "d").entryId); }
	onExport(event: MenuItem$PressEvent) { void this.download(this.url(String(event.getSource().data("format")))); }
}
