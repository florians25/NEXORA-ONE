import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import type VBox from "sap/m/VBox";
import { foldCard } from "../service/foldCard";
import { loadDocumentFlow } from "../service/documentFlow";
import { addRelated } from "../service/related";
import FixedAssetBase, { FA, type Asset } from "./FixedAssetBase";
import { match } from "./FinanceBase";
import type { Field } from "./RecordDialog";

/**
 * Eine Anlage mit Abschreibungsplan und gebuchten Läufen
 * @namespace nexora.web.controller
 */
export default class FinAsset extends FixedAssetBase {
	private key = "";
	onInit() {
		this.setJson("d", { loading: true });
		this.setJson("flow", { rows: [], related: [] });
		addRelated(this, 0);
		for (const id of ["assetCard", "purchaseCard", "depreciationCard"]) foldCard(this, `fin-asset-${id}`, this.byId(id) as VBox, true);
		this.onRoute("finAsset", (a) => { this.key = a.id; this.json("d").setData({ loading: true }); this.reload(); });
	}
	private asset() { return this.json("d").getData() as Asset; }
	protected reload() { void this.load(); }
	private async load() {
		await this.run(async () => { const a = await request<Asset>("GET", `${FA}/${this.key}`); this.json("d").setData({ ...a, methodText: this.methodText(a) }); await loadDocumentFlow(this, "fixed_asset", a.id); });
		this.json("d").setProperty("/loading", false);
	}
	onBack() { this.router().navTo("finAssets"); }
	async onEdit() { if (await this.editAsset(this.asset())) { this.toast(); this.reload(); } }
	onInvoice() { this.router().navTo("supplierInvoice", { id: this.asset().invoiceId! }); }
	onSupplier() { this.router().navTo("partner", { id: (this.asset() as Asset & { supplierId: string }).supplierId }); }
	onCenter() { this.router().navTo("ctlCenter", { id: this.asset().costCenterId! }); }
	onAccount(event: { getSource(): Control }) { this.router().navTo("finAccount", { id: String(event.getSource().data("id")) }); }
	onEntry(event: { getSource(): Control }) { const { entryId } = this.row<{ entryId: string | null }>(event, "d"); if (entryId) void this.showEntry(entryId); }
	onDispose() {
		void this.run(async () => {
			const { accounts, active } = await this.choices(true), a = this.asset(), options = this.accountOptions(accounts, (x) => x.type === "expense" && x.role === "", this.text("acc.none"));
			const fields: Field[] = [{ name: "hint", label: "fin.important", type: "strip" }, { name: "disposedOn", label: "acc.disposedOn", type: "date", required: true }, { name: "reason", label: "fin.reason", required: true, maxLength: 500 }, ...(active ? [{ name: "residualAccountId", label: "acc.residualAccount", type: "select" as const, options }] : [])];
			this.done(this.ask({
				title: this.text("acc.dispose"), saveText: this.text("acc.dispose"), fields, data: { hint: this.text("acc.disposeHint"), disposedOn: this.today(), reason: "", residualAccountId: accounts.find((x) => x.reportGroup === "neutral" && x.type === "expense" && !x.role)?.id ?? "" },
				save: (v) => request("POST", `${FA}/${a.id}/dispose`, { disposedOn: v.disposedOn, reason: v.reason, ...(active ? { residualAccountId: v.residualAccountId || null } : {}) }, match(a))
			}));
		});
	}
}
