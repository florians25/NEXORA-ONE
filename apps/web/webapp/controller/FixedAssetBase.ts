import AccountingBase, { type Account, type Choices } from "./AccountingBase";
import { decimal, F, input, match } from "./FinanceBase";
import { openRecord, type Field, type Values } from "./RecordDialog";
import { ApiError, request } from "../service/Api";

export const FA = `${F}/fixed-assets`;
export interface Asset {
	id: string; version: number; number: string; name: string; description: string; serialNumber: string; location: string; purchasedOn: string; inServiceOn: string; cost: string; residual: string; method: string; months: number;
	assetAccountId: string | null; expenseAccountId: string | null; costCenterId: string | null; status: string; bookValue: string; depreciated: string; invoiceId: string | null; runs: { entryId: string | null }[];
}

/**
 * Gemeinsames der Anlagenseiten.
 * @namespace nexora.web.controller
 */
export default abstract class FixedAssetBase extends AccountingBase {
	protected methodText(a: { method: string; months: number }) { return a.method === "linear" ? this.text("acc.method.linearMonths", [String(a.months)]) : this.text(`acc.method.${a.method}`); }
	/** Maske für Anlagen; nach der ersten Abschreibung stehen Kosten, Dauer und Anlagekonto fest. */
	protected async editAsset(a?: Asset, start: Values = {}): Promise<Asset | undefined> {
		let choices: Choices | undefined;
		// Nur das Laden mit Wartesperre: der Dialog bliebe sonst gesperrt
		if (!(await this.run(async () => { choices = await this.choices(true); }))) return undefined;
		const { accounts, costCenters, active } = choices!, fixed = !!a && Number(a.depreciated) !== 0, own = (x: Account) => x.role === "";
		const group = (id: string) => accounts.filter((x) => x.reportGroup === id && own(x));
		const fields: Field[] = [
			{ name: "hint", label: "fin.important", type: "strip" },
			{ name: "name", group: "mc.g.basics", label: "name", required: true, maxLength: 200 }, ...(fixed ? [] : [{ name: "cost", label: "acc.cost", type: "number" as const, required: true }]),
			...(fixed ? [] : [{ name: "purchasedOn", label: "acc.purchasedOn", type: "date" as const, required: true }]),
			...(fixed ? [] : [{ name: "inServiceOn", label: "acc.inService", type: "date" as const, required: true }]),
			...(fixed ? [] : [{ name: "method", group: "mc.g.depreciation", label: "acc.method", type: "select" as const, options: this.options("acc.method.", ["linear", "immediate", "none"]) }, { name: "months", label: "acc.usefulMonths", type: "number" as const, hint: "mc.ph.months", visible: "${r>/method} === 'linear'" }, { name: "residual", label: "acc.residual", type: "number" as const, hint: "mc.ph.zero" }]),
			...(active ? [...(fixed && a.assetAccountId ? [] : [{ name: "assetAccountId", label: "acc.assetAccount", type: "select" as const, options: this.accountOptions(accounts, (x) => x.type === "asset" && own(x), this.text("acc.none")) }]), { name: "expenseAccountId", label: "acc.expenseAccount", type: "select" as const, options: this.accountOptions(accounts, (x) => x.type === "expense" && own(x), this.text("acc.none")) }] : []),
			{ name: "costCenterId", group: "mc.g.assignment", label: "acc.costCenter", type: "select", options: this.centerOptions(costCenters) }, { name: "location", label: "acc.location", maxLength: 200 }, { name: "serialNumber", label: "acc.serial", maxLength: 100 }, { name: "description", label: "description", type: "area", maxLength: 2000 }
		];
		let saved: Asset | undefined;
		await openRecord(this, {
			title: a ? `${a.number} ${a.name}` : this.text("acc.assetNew"), wide: true, fields,
			data: a ? { ...a, hint: this.text(fixed ? "acc.assetFixed" : "mc.asset.hint"), cost: input(a.cost), residual: Number(a.residual) ? input(a.residual) : "", months: a.months ? String(a.months) : "", assetAccountId: a.assetAccountId ?? "", expenseAccountId: a.expenseAccountId ?? "", costCenterId: a.costCenterId ?? "" }
				: { hint: this.text("mc.asset.hint"), name: "", cost: "", serialNumber: "", location: "", purchasedOn: this.today(), inServiceOn: this.today(), method: "linear", months: "", residual: "", assetAccountId: group("fixed_assets")[0]?.id ?? "", expenseAccountId: group("depreciation")[0]?.id ?? "", costCenterId: "", description: "", ...start },
			save: async (v) => {
				const errors: { code: string; message: string; target: string }[] = [], body: Values = {}, bad = (target: string, key: string) => errors.push({ code: "INVALID_VALUE", message: this.text(key), target });
				for (const f of fields) {
					if (f.type === "strip") continue;
					const value = typeof v[f.name] === "string" ? (v[f.name] as string).trim() : v[f.name];
					if (f.required && !value) { bad(f.name, "fin.required"); continue; }
					if (f.name === "cost" || f.name === "residual") { const n = value ? decimal(value) : "0"; if (n === undefined) bad(f.name, "fin.number"); body[f.name] = n; }
					else if (f.name === "months") { const n = v.method === "linear" ? Number(value) : 0; if (v.method === "linear" && (!Number.isInteger(n) || n < 1 || n > 600)) bad("months", "acc.monthsInvalid"); body.months = n; }
					else body[f.name] = f.name.endsWith("Id") ? value || null : value;
				}
				if (errors.length) throw new ApiError(422, "VALIDATION", errors[0].message, errors);
				if (start.invoiceItemId) body.invoiceItemId = start.invoiceItemId;
				saved = await request<Asset>(a ? "PATCH" : "POST", a ? `${FA}/${a.id}` : FA, body, a ? match(a) : undefined);
			}
		});
		return saved;
	}
}
