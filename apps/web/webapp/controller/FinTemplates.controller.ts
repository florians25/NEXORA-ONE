import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import AccountingBase, { L } from "./AccountingBase";
import { match, total, type List } from "./FinanceBase";

interface Template { id: string; version: number; name: string; intervalMonths: number | null; nextOn: string | null; due: boolean; lines: { debit: string }[] }

/**
 * Buchungsvorlagen und wiederkehrende Buchungen; gebucht wird nur auf Knopfdruck
 * @namespace nexora.web.controller
 */
export default class FinTemplates extends AccountingBase {
	onInit() { this.setJson("d", { value: [], loading: true }); this.onRoute("finTemplates", () => { this.reload(); }); }
	protected reload() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const [{ value }, { active }] = await Promise.all([request<List<Template>>("GET", `${L}/templates`), this.choices(true)]);
			this.patch(this.json("d"), { active, value: value.map((t) => ({ ...t, amount: total(t.lines.map((l) => l.debit)), intervalText: this.text(`acc.interval.${t.intervalMonths ?? 0}`) })) });
		});
		this.json("d").setProperty("/loading", false);
	}
	onCreate() { this.router().navTo("finPosting", { "?query": { template: "new" } }); }
	onOpen(event: { getSource(): Control }) { this.router().navTo("finPosting", { "?query": { template: this.row<Template>(event, "d").id } }); }
	async onUse(event: { getSource(): Control }) {
		const t = this.row<Template>(event, "d");
		if (!t.due) { this.router().navTo("finPosting", { "?query": { use: t.id } }); return; }
		if (await this.confirm(this.text("acc.postDueConfirm", [t.name, this.ff.day(t.nextOn)]), this.text("fin.book"))) this.done(this.run(() => request("POST", `${L}/templates/${t.id}/post`, undefined, match(t))));
	}
	async onDelete(event: { getSource(): Control }) {
		const t = this.row<Template>(event, "d");
		if (await this.confirm(this.text("acc.removeTemplateConfirm", [t.name]), this.text("acc.removeTemplate"))) this.done(this.run(() => request("DELETE", `${L}/templates/${t.id}`, undefined, match(t))));
	}
}
