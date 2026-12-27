import { request } from "../service/Api";
import FinanceBase, { F, I, match, total, type List } from "./FinanceBase";

interface Item { id: string; version: number; name: string; quantity: string; unit: string; negative?: boolean; description: string; netAmount: string; status: string; stateText?: string; blockReason: string; selected?: boolean; partnerId: string }
interface Group { partnerId: string; partnerName: string; referenceType: string; referenceId: string | null; referenceLabel: string; openNet: string; items: Item[]; title: string }

/**
 * @namespace nexora.web.controller
 */
export default class FinBillables extends FinanceBase {
	private all: Group[] = [];

	onInit() {
		this.setJson("b", { q: "", state: "open", groups: [], shown: 0, count: 0, partners: 0, selectedNet: "0.00", openNet: "0.00", loading: true });
		this.onRoute("finBillables", () => void this.load());
	}
	onRefresh() { void this.load(); }
	private async load() {
		this.json("b").setProperty("/loading", true);
		await this.run(async () => {
			this.all = (await request<List<Group>>("GET", `${F}/billables`)).value.map((g) => ({
				...g, title: [g.partnerName, g.referenceLabel].filter(Boolean).join(" · "), items: g.items.map((i) => ({ ...i, partnerId: g.partnerId, selected: false, negative: i.quantity.startsWith("-"), stateText: this.text(`fin.billable.${i.status}`) }))
			}));
			this.json("b").setProperty("/openNet", total(this.all.map((g) => g.openNet)));
			this.onSearch();
		});
		this.json("b").setProperty("/loading", false);
	}
	onSearch() {
		const { q, state } = this.json("b").getData() as { q: string; state: string }, term = q.trim().toLowerCase();
		const groups = this.all.map((g) => ({ ...g, items: g.items.filter((i) => (!state || i.status === state) && (!term || `${g.title} ${i.name} ${i.description}`.toLowerCase().includes(term))) })).filter((g) => g.items.length);
		this.patch(this.json("b"), { groups, shown: groups.length });
		this.onSelect();
	}
	private selected() { return (this.json("b").getProperty("/groups") as Group[]).flatMap((g) => g.items.filter((i) => i.selected && i.status === "open").map((item) => ({ item, group: g }))); }
	onSelect() {
		const chosen = this.selected();
		this.patch(this.json("b"), { count: chosen.length, partners: new Set(chosen.map((x) => x.item.partnerId)).size, selectedNet: total(chosen.map((x) => x.item.netAmount)) });
	}
	/** Bezug nur übernehmen, wenn alle Zeilen denselben haben */
	private body() {
		const chosen = this.selected(), [{ group }] = chosen, same = chosen.every((x) => x.group === group);
		return { partnerId: group.partnerId, billableItemIds: chosen.map((x) => x.item.id), title: same ? group.referenceLabel : "", ...(same && group.referenceId ? { reference: { type: group.referenceType, id: group.referenceId, label: group.referenceLabel } } : {}) };
	}
	async onPreview() {
		await this.run(async () => {
			this.setJson("v", await request<object>("POST", `${I}/preview`, this.body()));
			await this.openDialog("FinPreview");
		});
	}
	async onCreate() {
		await this.run(async () => {
			const { id } = await request<{ id: string }>("POST", I, this.body());
			this.router().navTo("finInvoice", { id });
		});
	}
	/** Nur einen Teil abrechnen: die Zeile behält die Teilmenge, der Rest bleibt als eigene Zeile offen */
	onSplit(event: { getSource(): unknown }) {
		const item = this.row<Item>(event, "b");
		void this.ask({
			title: this.text("fin.splitTitle", [item.name]), numbers: ["quantity"], saveText: this.text("fin.split"), data: { quantity: "", hint: this.text("fin.splitHint", [`${this.ff.quantity(item.quantity)} ${item.unit}`]) },
			fields: [{ name: "hint", label: "fin.important", type: "strip", hint: "info" }, { name: "quantity", label: "fin.splitQuantity", type: "number", required: true }],
			save: (v) => request("POST", `${F}/billables/${item.id}/split`, { quantity: v.quantity }, match(item))
		}).then((ok) => { if (ok) void this.load(); });
	}
	onJoin(event: { getSource(): unknown }) { const item = this.row<Item>(event, "b"); void this.run(() => request("POST", `${F}/billables/${item.id}/join`, undefined, match(item))).then((ok) => { if (ok) void this.load(); }); }
	onBlock(event: { getSource(): unknown }) {
		const item = this.row<Item>(event, "b"), send = (reason: string) => request("POST", `${F}/billables/${item.id}/block`, { reason }, match(item));
		if (item.status === "blocked") void this.run(() => send("")).then((ok) => { if (ok) void this.load(); });
		else void this.reason(this.text("fin.block"), send).then((ok) => { if (ok) void this.load(); });
	}
}
