import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import FixedAssetBase, { FA, type Asset } from "./FixedAssetBase";
import { match, type Versioned } from "./FinanceBase";

interface Candidate { id: string; name: string; netAmount: string; invoiceDate: string; costCenterId: string | null; accountId: string }
interface Run extends Versioned { month: string; kind: string; entryId: string | null; reversedAt: string | null }
interface Data { value: Asset[]; totals: { count: number }; runs: Run[]; candidates: Candidate[] }

/**
 * Anlagenverzeichnis mit Abschreibungsläufen
 * @namespace nexora.web.controller
 */
export default class FinAssets extends FixedAssetBase {
	onInit() { this.setJson("d", { value: [], runs: [], candidates: [], totals: {}, loading: true }); this.onRoute("finAssets", () => { this.reload(); }); }
	protected reload() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const r = await request<Data>("GET", FA), last = r.runs.find((x) => !x.reversedAt);
			// Zurücknehmen lässt sich nur der jüngste Lauf
			this.patch(this.json("d"), { ...r, totals: { ...r.totals, count: String(r.totals.count) }, value: r.value.map((a) => ({ ...a, methodText: this.methodText(a) })), runs: r.runs.map((x) => ({ ...x, undoable: x === last && x.kind === "monthly" })) });
		});
		this.json("d").setProperty("/loading", false);
	}
	private async create(start = {}) { const a = await this.editAsset(undefined, start); if (a) { this.toast(); this.router().navTo("finAsset", { id: a.id }); } }
	onCreate() { void this.create(); }
	onCandidate(event: { getSource(): Control }) { const c = this.row<Candidate>(event, "d"); void this.create({ name: c.name, cost: this.ff.money(c.netAmount).replace(/[^\d,.-]/g, ""), purchasedOn: c.invoiceDate, inServiceOn: c.invoiceDate, assetAccountId: c.accountId, costCenterId: c.costCenterId ?? "", invoiceItemId: c.id }); }
	onOpen(event: { getSource(): Control }) { this.router().navTo("finAsset", { id: this.row<Asset>(event, "d").id }); }
	onEntry(event: { getSource(): Control }) { const { entryId } = this.row<Run>(event, "d"); if (entryId) void this.showEntry(entryId); }
	onDepreciate() {
		const today = this.today(), index = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
		const months = Array.from({ length: 24 }, (_, i) => { const n = index - i, key = `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`; return { key, text: this.ff.month(key) }; });
		void this.ask({ title: this.text("acc.depreciate"), saveText: this.text("acc.next"), data: { month: months[0].key }, fields: [{ name: "month", label: "acc.until", type: "select", options: months }], save: async (v) => { await this.preview(v.month as string); } });
	}
	/** Zeigt die Beträge, bevor gebucht wird */
	private async preview(month: string) {
		const p = await request<{ total: string; value: { number: string; name: string; amount: string }[] }>("GET", `${FA}/depreciation?month=${month}`);
		if (!p.value.length) { this.toast("acc.nothingDue"); return; }
		const list = p.value.slice(0, 20).map((a) => `${a.number} ${a.name}: ${this.ff.money(a.amount)}`).join("\n");
		setTimeout(() => void (async () => {
			if (await this.confirm(`${this.text("acc.depreciateConfirm", [String(p.value.length), this.ff.money(p.total), this.ff.month(month)])}\n\n${list}`, this.text("acc.depreciate"))) this.done(this.run(() => request("POST", `${FA}/depreciation`, { month })));
		})(), 300);
	}
	onUndo(event: { getSource(): Control }) { const r = this.row<Run>(event, "d"); this.done(this.reason(this.text("acc.undoRun"), (reason) => request("POST", `${FA}/depreciation/${r.id}/reverse`, { reason }, match(r)))); }
}
