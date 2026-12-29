import MessageToast from "sap/m/MessageToast";
import type JSONModel from "sap/ui/model/json/JSONModel";
import contractFormatter from "../model/contractFormatter";
import type { ContractHead, ContractItem } from "../model/contractTypes";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { CONTRACT_KINDS } from "../service/listFields";
import OrderBase, { O, R, type List } from "./OrderBase";
import { openRecord, type Option, type Values } from "./RecordDialog";

export { O, R, type List };
export const NONE: Option = { key: "", text: "–" };
export const KINDS = CONTRACT_KINDS;
/** Liest über OData. Ohne die Kennung kämen Beträge als Gleitkommazahl an. */
export const read = <T>(url: string) => request<T>("GET", url, undefined, { Accept: "application/json;IEEE754Compatible=true" });
/** Eingaben mit Komma oder Punkt; Beträge bleiben Zeichenketten. "1.234,50", "1.234" (Tausender) und "1234.50" sind erlaubt. */
export const decimal = (value: unknown) => {
	const text = String(value ?? "").trim().replace(/[\s€]/g, "");
	return text.includes(",") || /^-?[1-9]\d{0,2}(\.\d{3})+$/.test(text) ? text.replace(/\./g, "").replace(",", ".") : text;
};
/** Für Eingabefelder: ohne überflüssige Nullen, mit Komma */
export const input = (value: string | null | undefined) => (value === null || value === undefined ? "" : value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "").replace(".", ","));
const integer = (value: unknown) => Number.parseInt(String(value), 10) || 0;
/** Stunden "4,5" oder "4:30" in Minuten als Zeichenkette */
export const toMinutes = (value: unknown) => {
	const text = String(value ?? "").trim();
	const clock = /^(\d+):([0-5]\d)$/.exec(text);
	if (clock) return String(Number(clock[1]) * 60 + Number(clock[2]));
	return text && /^-?\d+(\.\d+)?$/.test(decimal(text)) ? String(Math.round(Number(decimal(text)) * 60)) : text;
};
export const fromMinutes = (value: string | null | undefined) => (value === null || value === undefined ? "" : input(String(Math.round((Number(value) / 60) * 100) / 100)));
export const etag = (tag: string) => ({ "If-Match": tag });

/**
 * Gemeinsame Dialoge für Verträge, Konten und Abrechnung.
 * @namespace nexora.web.controller
 */
export default abstract class ContractBase extends OrderBase {
	cf = contractFormatter;

	/** Feldfehler für Eingaben, die gar nicht erst zum Server gehen */
	protected require(values: Values, ...names: string[]) {
		const missing = names.filter((n) => !String(values[n] ?? "").trim());
		if (missing.length) throw new ApiError(422, "VALIDATION", this.text("order.checkInput"), missing.map((target) => ({ code: "REQUIRED", target, message: this.text("order.required") })));
	}
	protected async suppliers(): Promise<Option[]> {
		if (!this.may("partner.read")) return [NONE];
		return [NONE, ...await this.pickList("BusinessPartners", "Name", "IsSupplier eq true and Status ne 'archived'")];
	}
	/** Begründung abfragen und ausführen */
	protected async withReason(title: string, save: (reason: string) => Promise<unknown>, saveText = "save"): Promise<boolean> {
		const saved = await openRecord(this, {
			title: this.text(title), saveText: this.text(saveText), data: { reason: "" }, fields: [{ name: "reason", label: "con.reason", type: "area", required: true, maxLength: 1000 }],
			save: (v) => { this.require(v, "reason"); return save(String(v.reason).trim()); }
		});
		if (saved) MessageToast.show(this.text("saved"));
		return saved;
	}

	/** Vertrag anlegen oder Kopfdaten ändern; liefert die ID */
	protected async editContract(k?: ContractHead, partner?: string, preset: Values = {}): Promise<string | undefined> {
		let id = k?.ID, data: Values = {}, owners: Option[] = [NONE], policies: Option[] = [NONE];
		const draft = !k || k.Status === "draft";
		if (!(await this.run(async () => {
			const [people, sla, name] = await Promise.all([
				this.may("ticket.internal") ? this.pickList("Agents", "DisplayName") : [], this.may("partner.internal") ? request<List>("GET", `${R}/sla-policies`) : { value: [] },
				partner ? read<{ Name: string }>(`${O}/BusinessPartners(${partner})?$select=Name`) : { Name: "" }
			]);
			owners = [NONE, ...people];
			policies = [NONE, ...sla.value.map((p) => ({ key: p.id as string, text: p.name as string }))];
			data = {
				isNew: !k, draft, PartnerID: k?.PartnerID ?? partner ?? "", partnerName: name.Name, Kind: k?.Kind ?? "managed_services", Title: k?.Title ?? "", Description: k?.Description ?? "", InternalNote: k?.InternalNote ?? "", CustomerReference: k?.CustomerReference ?? "",
				StartDate: k?.StartDate ?? berlinDay(), EndDate: k?.EndDate ?? "", BillingFrom: k?.BillingFrom ?? "", MinTermMonths: String(k?.MinTermMonths ?? 12), RenewalMonths: String(k?.RenewalMonths ?? 12), NoticeCount: String(k?.NoticeCount ?? 3), NoticeUnit: k?.NoticeUnit ?? "month",
				NoticeTo: k?.NoticeTo ?? "term_end", SlaPolicyID: k?.SlaPolicyID ?? "", OwnerID: k ? k.OwnerID ?? "" : this.session().id, DevicesOnly: k?.DevicesOnly ?? false, ...preset
			};
		}))) return undefined;
		const saved = await openRecord(this, {
			title: this.text(k ? "con.edit" : "con.create"), saveText: this.text(k ? "save" : "create"), data,
			fields: [
				{ name: "Title", label: "con.title", required: true, group: "ma.g.what" }, { name: "PartnerID", label: "customer", type: "partner", required: true, visible: "!!${r>/isNew}" },
				{ name: "Kind", label: "con.kind", type: "select", options: this.options("con.kind.", KINDS), visible: "!!${r>/draft}" }, { name: "Description", label: "con.description", type: "area", maxLength: 10000 },
				{ name: "StartDate", label: "con.start", type: "date", required: true, visible: "!!${r>/draft}", group: "ma.g.duration" }, { name: "BillingFrom", label: "con.billingFrom", type: "date", visible: "!!${r>/draft}" }, { name: "EndDate", label: "con.fixedEnd", type: "date" },
				{ name: "MinTermMonths", label: "con.minTerm", type: "number" }, { name: "RenewalMonths", label: "con.renewal", type: "number" }, { name: "NoticeCount", label: "con.noticeCount", type: "number" },
				{ name: "NoticeUnit", label: "con.noticeUnit", type: "select", options: this.options("con.noticeUnit.", ["month", "day"]) }, { name: "NoticeTo", label: "con.noticeTo", type: "select", options: this.options("con.noticeTo.", ["term_end", "month_end"]) },
				{ name: "OwnerID", label: "con.owner", type: "select", options: owners, group: "ma.g.more" }, { name: "SlaPolicyID", label: "slaPolicy", type: "select", options: policies }, { name: "CustomerReference", label: "con.reference" },
				{ name: "DevicesOnly", label: "con.devicesOnly", type: "check", hint: "con.devicesOnlyHint" }, { name: "InternalNote", label: "con.internalNote", type: "area", maxLength: 5000 }
			],
			save: async (v) => {
				this.require(v, "Title", ...(k ? [] : ["PartnerID", "StartDate"]));
				const body = {
					Title: v.Title, Description: v.Description, InternalNote: v.InternalNote, CustomerReference: v.CustomerReference, EndDate: v.EndDate || null, MinTermMonths: integer(v.MinTermMonths), RenewalMonths: integer(v.RenewalMonths), NoticeCount: integer(v.NoticeCount),
					NoticeUnit: v.NoticeUnit, NoticeTo: v.NoticeTo, DevicesOnly: v.DevicesOnly, ...(this.may("partner.internal") ? { SlaPolicyID: v.SlaPolicyID || null } : {}), ...(this.may("ticket.internal") ? { OwnerID: v.OwnerID || null } : {}),
					...(draft ? { Kind: v.Kind, StartDate: v.StartDate, ...(v.BillingFrom ? { BillingFrom: v.BillingFrom } : {}) } : {})
				};
				if (k) await request("PATCH", `${O}/Contracts(${k.ID})`, body, etag(k["@odata.etag"]));
				else id = (await request<{ ID: string }>("POST", `${O}/Contracts`, { ...body, PartnerID: v.PartnerID })).ID;
			}
		});
		if (saved) this.toast();
		return saved ? id : undefined;
	}

	/** Position anlegen, im Entwurf ändern oder als Add-on ergänzen */
	protected async editItem(contract: { id: string; etag: string; draft: boolean; start: string; accounts: { id: string; name: string; unit: string }[] }, item?: ContractItem): Promise<boolean> {
		let suppliers: Option[] = [NONE];
		const internal = this.may("contract.internal");
		if (internal && !(await this.run(async () => { suppliers = await this.suppliers(); }))) return false;
		const accounts = contract.accounts.filter((a) => a.unit === "money").map((a) => ({ key: a.id, text: a.name }));
		const agreed = "${r>/priceModel} === 'agreed'";
		const products = this.may("product.read");
		let chosen = item?.productId ?? "", unitCode = item?.unitCode;
		return this.done(await openRecord(this, {
			title: this.text(item ? "con.item.edit" : contract.draft ? "con.item.add" : "con.item.addon"),
			data: {
				name: item?.name ?? "", description: item?.description ?? "", priceModel: item?.priceModel ?? "agreed", quantity: input(item?.quantity ?? "1"), unit: item?.unit ?? "Stück", unitPrice: input(item?.unitPrice), discountPercent: input(item?.discountPercent ?? "0"),
				minQuantity: input(item?.minQuantity ?? "0"), markupPercent: input(item?.markupPercent ?? "0"), intervalMonths: String(item?.intervalMonths ?? 1), timing: item?.timing ?? "advance", proration: item?.proration ?? "", alignment: item?.alignment ?? "calendar",
				taxClass: item?.taxClass ?? "standard", settlement: item?.settlement ?? "invoice", accountId: item?.accountId ?? accounts[0]?.key ?? "", validFrom: item?.validFrom ?? (contract.draft ? contract.start : berlinDay()), validTo: item?.validTo ?? "",
				plannedCost: input(item?.plannedCost), supplierId: item?.supplierId ?? "", reason: "", addon: !contract.draft, productId: item?.productId ?? "", productName: item?.productName ?? ""
			},
			fields: [
				...(products ? [{ name: "productId", label: "sal.product", type: "product" as const, hint: "ma.searchProduct", group: "ma.g.what" }] : []),
				{ name: "name", label: "con.item", required: true, ...(products ? {} : { group: "ma.g.what" }) }, { name: "description", label: "con.description", type: "area", maxLength: 4000 },
				{ name: "priceModel", label: "con.priceModel", type: "select", options: this.options("con.priceModel.", ["agreed", "cost_plus"]), group: "ma.g.price" },
				{ name: "quantity", label: "con.quantity", type: "number", required: true, visible: agreed }, { name: "unit", label: "con.unit", required: true, maxLength: 20 },
				{ name: "unitPrice", label: "con.unitPrice", type: "number", required: true, visible: agreed }, { name: "discountPercent", label: "con.discount", type: "number", visible: agreed }, { name: "minQuantity", label: "con.minQuantity", type: "number", visible: agreed },
				{ name: "markupPercent", label: "con.markup", type: "number", required: true, visible: "${r>/priceModel} === 'cost_plus'" }, { name: "taxClass", label: "con.taxClass", type: "select", options: this.options("con.taxClass.", ["standard", "reduced", "exempt"]) },
				{ name: "validFrom", label: "con.validFrom", type: "date", required: true, group: "ma.g.rhythm" }, { name: "validTo", label: "con.validTo", type: "date" }, { name: "intervalMonths", label: "con.intervalMonths", type: "number", required: true, hint: "ma.months" },
				{ name: "proration", label: "con.proration", type: "select", required: true, options: this.options("con.proration.", ["daily", "thirtieth", "full", "free"]) }, { name: "timing", label: "con.timing", type: "select", options: this.options("con.timing.", ["advance", "arrears"]), visible: agreed },
				{ name: "alignment", label: "con.alignment", type: "select", options: this.options("con.alignment.", ["calendar", "start"]) },
				...(accounts.length ? [
					{ name: "settlement", label: "con.settlement", type: "select" as const, options: this.options("con.settlement.", ["invoice", "account"]) },
					{ name: "accountId", label: "con.account", type: "select" as const, options: accounts, visible: "${r>/settlement} === 'account'" }
				] : []),
				...(internal ? [{ name: "plannedCost", label: "con.plannedCost", type: "number" as const, group: "ma.g.more" }, { name: "supplierId", label: "con.supplier", type: "select" as const, options: suppliers }] : []),
				{ name: "reason", label: "con.reason", type: "area", visible: "!!${r>/addon}" }
			],
			// Der Artikel schlägt Angaben und Preis vor; alles bleibt änderbar
			changed: async (name, model) => {
				if (name !== "productId") return;
				const id = String(model.getProperty("/productId") ?? "");
				if (!id) { chosen = ""; model.setProperty("/productName", ""); return; }
				if (id === chosen) return;
				chosen = id;
				const query = new URLSearchParams({ day: String(model.getProperty("/validFrom") || berlinDay()), ...(/^\d+(\.\d{1,3})?$/.test(decimal(model.getProperty("/quantity"))) ? { quantity: decimal(model.getProperty("/quantity")) } : {}) });
				const x = await request<{ name: string; description: string; unit: string; unitCode: string; taxClass: string; unitPrice: string; discountPercent: string }>("GET", `${R}/contracts/${contract.id}/products/${id}?${query.toString()}`);
				if (chosen !== id) return;
				unitCode = x.unitCode;
				for (const [field, value] of Object.entries({ name: x.name, description: x.description, unit: x.unit, taxClass: x.taxClass, unitPrice: input(x.unitPrice), discountPercent: input(x.discountPercent) })) model.setProperty(`/${field}`, value);
			},
			save: (v) => {
				const fixed = v.priceModel === "agreed";
				this.require(v, "name", "proration", ...(fixed ? ["quantity", "unitPrice"] : ["markupPercent"]));
				const body = {
					name: v.name, description: v.description, priceModel: v.priceModel, unit: v.unit, intervalMonths: integer(v.intervalMonths), timing: v.timing, proration: v.proration, alignment: v.alignment, taxClass: v.taxClass, settlement: v.settlement,
					accountId: v.settlement === "account" ? v.accountId : null, validFrom: v.validFrom, validTo: v.validTo || null, productId: products ? v.productId || null : item?.productId ?? null, ...(item ? { costCenterId: item.costCenterId } : {}), ...(unitCode ? { unitCode } : {}),
					...(fixed ? { quantity: decimal(v.quantity), unitPrice: decimal(v.unitPrice), discountPercent: decimal(v.discountPercent) || "0", minQuantity: decimal(v.minQuantity) || "0" } : { markupPercent: decimal(v.markupPercent) }),
					...(internal ? { plannedCost: decimal(v.plannedCost) || null, supplierId: v.supplierId || null } : {}), ...(contract.draft ? {} : { reason: v.reason })
				};
				return request(item ? "PUT" : "POST", `${R}/contracts/${contract.id}/items${item ? `/${item.id}` : ""}`, body, etag(contract.etag));
			}
		}));
	}
	protected done(saved: boolean) { if (saved) this.toast(); return saved; }

	/** Vorschau eines Abrechnungslaufs anlegen und öffnen */
	protected async previewRun(scope: { contractId?: string; partnerId?: string } = {}): Promise<void> {
		let id = "";
		const saved = await openRecord(this, {
			title: this.text("con.run.create"), saveText: this.text("con.run.preview.create"), data: { asOf: berlinDay(), PartnerID: "", partnerName: "", free: !scope.contractId && !scope.partnerId },
			fields: [{ name: "asOf", label: "con.run.asOf", type: "date", required: true }, { name: "PartnerID", label: "con.run.partner", type: "partner", visible: "!!${r>/free}" }],
			save: async (v, _model: JSONModel) => {
				this.require(v, "asOf");
				id = (await request<{ id: string }>("POST", `${R}/billing-runs`, { asOf: v.asOf, ...scope, ...(v.PartnerID ? { partnerId: v.PartnerID } : {}) })).id;
			}
		});
		if (saved) this.router().navTo("billingRun", { id });
	}
}
