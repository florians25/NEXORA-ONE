import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import ContractBase, { decimal, etag, input, NONE, O, read, type List } from "./ContractBase";
import { openRecord, type Field, type Option, type Values } from "./RecordDialog";

interface Row { ID: string; "@odata.etag": string; Name?: string; Price?: string; Percent?: string; UnitPrice?: string | null; MarkupPercent?: string; Mode?: string; Kind?: string; PartnerID?: string | null; ContractID?: string | null; ActivityTypeID?: string | null; QualificationID?: string | null; FromTime?: string | null; ToTime?: string | null; ValidFrom: string; ValidTo: string | null; Partner?: { Name: string } | null; Contract?: { Number: string } | null }

/**
 * @namespace nexora.web.controller
 */
export default class ContractPrices extends ContractBase {
	private rates: Row[] = [];

	onInit() {
		this.setJson("p", { rates: [], surcharges: [], positions: [], q: "" });
		this.json("p").setSizeLimit(1000);
		this.router().getRoute("contractPrices")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		this.json("p").setProperty("/busy", true);
		try {
			const partner = this.may("partner.read") ? "Partner($select=Name)," : "";
			const [rates, surcharges, positions] = await Promise.all([
				read<List<Row>>(`${O}/HourlyRates?$top=500&$expand=${partner}ActivityType($select=Name),Contract($select=Number),Qualification($select=Name)`), read<List<Row>>(`${O}/SurchargeRules?$top=500`), read<List<Row>>(`${O}/PositionPrices?$top=500&$expand=${partner}Contract($select=Number)`)
			]);
			this.rates = rates.value;
			this.patchModel("p", {
				surcharges: surcharges.value,
				positions: positions.value.map((x) => ({ ...x, shown: x.Mode === "unit" ? this.cf.money(x.UnitPrice) : x.Mode === "cost" ? `+${this.cf.percent(x.MarkupPercent)}` : "–" }))
			});
			this.onFilter();
		} catch (e) { this.showError(e); }
		this.json("p").setProperty("/busy", false);
	}
	onFilter() {
		const term = (this.json("p").getProperty("/q") as string).trim().toLowerCase();
		this.json("p").setProperty("/rates", this.rates.filter((r) => !term || `${r.Name} ${r.Partner?.Name ?? ""} ${r.Contract?.Number ?? ""}`.toLowerCase().includes(term)));
	}
	onNavBack() { this.router().navTo("contracts"); }
	private row(event: ListItemBase$PressEvent) { return event.getSource().getBindingContext("p")!.getObject() as Row; }

	private async edit(set: string, title: string, row: Row | undefined, fields: Field[], data: Values, body: (v: Values) => object, required: string[]) {
		const saved = await openRecord(this, {
			title: this.text(title), fields: [...fields, { name: "ValidFrom", label: "con.validFrom", type: "date", required: true, group: "ma.g.validity" }, { name: "ValidTo", label: "con.validTo", type: "date" }], data: { ...data, ValidFrom: row?.ValidFrom ?? berlinDay(), ValidTo: row?.ValidTo ?? "" },
			save: (v) => {
				this.require(v, ...required, "ValidFrom");
				const values = { ...body(v), ValidFrom: v.ValidFrom, ValidTo: v.ValidTo || null };
				return row ? request("PATCH", `${O}/${set}(${row.ID})`, values, etag(row["@odata.etag"])) : request("POST", `${O}/${set}`, values);
			},
			...(row ? { remove: { text: this.text("delete"), action: () => request("DELETE", `${O}/${set}(${row.ID})`, undefined, etag(row["@odata.etag"])) } } : {})
		});
		if (saved) { this.toast(); await this.load(); }
	}
	private async contracts(): Promise<Option[]> {
		const { value } = await read<List>(`${O}/Contracts?$select=ID,Number,Title&$top=500&$filter=${encodeURIComponent("Status ne 'ended' and Status ne 'cancelled'")}`);
		return [NONE, ...value.map((k) => ({ key: k.ID as string, text: `${k.Number as string} ${k.Title as string}` }))];
	}
	onAddRate() { void this.rate(); }
	onEditRate(event: ListItemBase$PressEvent) { void this.rate(this.row(event)); }
	private async rate(r?: Row) {
		let activities = [NONE], skills = [NONE], contracts = [NONE];
		if (!(await this.run(async () => {
			const [a, q, k] = await Promise.all([this.pickList("ActivityTypes"), this.may("order.internal") ? this.pickList("Qualifications") : [], this.contracts()]);
			[activities, skills, contracts] = [[{ key: "", text: this.text("con.allActivities") }, ...a], [NONE, ...q], k];
		}))) return;
		await this.edit("HourlyRates", r ? "con.rate.edit" : "con.rate.add", r, [
			{ name: "Name", label: "name", required: true, maxLength: 100, group: "ma.g.price" }, { name: "Price", label: "con.perHour", type: "number", required: true }, { name: "ActivityTypeID", label: "con.activity", type: "select", options: activities },
			{ name: "ContractID", label: "con.contract", type: "select", options: contracts, group: "ma.g.applies" }, { name: "PartnerID", label: "customer", type: "partner" }, { name: "QualificationID", label: "con.qualification", type: "select", options: skills }
		], { Name: r?.Name ?? "", Price: input(r?.Price), ActivityTypeID: r?.ActivityTypeID ?? "", ContractID: r?.ContractID ?? "", PartnerID: r?.PartnerID ?? "", partnerName: r?.Partner?.Name ?? "", QualificationID: r?.QualificationID ?? "" },
		(v) => ({ Name: v.Name, Price: decimal(v.Price), ActivityTypeID: v.ActivityTypeID || null, ContractID: v.ContractID || null, PartnerID: v.partnerName ? v.PartnerID || null : null, QualificationID: v.QualificationID || null }), ["Name", "Price"]);
	}
	onAddSurcharge() { void this.surcharge(); }
	onEditSurcharge(event: ListItemBase$PressEvent) { void this.surcharge(this.row(event)); }
	private surcharge(r?: Row) {
		return this.edit("SurchargeRules", r ? "con.surcharge.edit" : "con.surcharge.add", r, [
			{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Kind", label: "con.surcharge.kind", type: "select", options: this.options("con.surcharge.", ["time", "saturday", "sunday", "holiday"]) }, { name: "Percent", label: "con.surcharge.percent", type: "number", required: true },
			{ name: "FromTime", label: "con.surcharge.from", hint: "con.timeHint", maxLength: 5 }, { name: "ToTime", label: "con.surcharge.to", hint: "con.timeHint", maxLength: 5 }
		], { Name: r?.Name ?? "", Kind: r?.Kind ?? "time", Percent: input(r?.Percent), FromTime: r?.FromTime ?? "", ToTime: r?.ToTime ?? "" }, (v) => ({ Name: v.Name, Kind: v.Kind, Percent: decimal(v.Percent), FromTime: v.FromTime || null, ToTime: v.ToTime || null }), ["Name", "Percent"]);
	}
	onAddPrice() { void this.price(); }
	onEditPrice(event: ListItemBase$PressEvent) { void this.price(this.row(event)); }
	private async price(r?: Row) {
		let contracts = [NONE];
		if (!(await this.run(async () => { contracts = await this.contracts(); }))) return;
		await this.edit("PositionPrices", r ? "con.price.edit" : "con.price.add", r, [
			{ name: "Kind", label: "con.priceKind", type: "select", options: this.options("con.priceKind.", ["mileage", "expense", "external"]) }, { name: "Mode", label: "con.priceMode", type: "select", options: this.options("con.priceMode.", ["unit", "cost", "included"]) },
			{ name: "UnitPrice", label: "con.unitPrice", type: "number", required: true, visible: "${r>/Mode} === 'unit'" }, { name: "MarkupPercent", label: "con.markup", type: "number", visible: "${r>/Mode} === 'cost'" },
			{ name: "ContractID", label: "con.contract", type: "select", options: contracts }, { name: "PartnerID", label: "customer", type: "partner" }
		], { Kind: r?.Kind ?? "mileage", Mode: r?.Mode ?? "unit", UnitPrice: input(r?.UnitPrice), MarkupPercent: input(r?.MarkupPercent ?? "0"), ContractID: r?.ContractID ?? "", PartnerID: r?.PartnerID ?? "", partnerName: r?.Partner?.Name ?? "" },
		(v) => ({ Kind: v.Kind, Mode: v.Mode, UnitPrice: v.Mode === "unit" ? decimal(v.UnitPrice) || null : null, MarkupPercent: decimal(v.MarkupPercent) || "0", ContractID: v.ContractID || null, PartnerID: v.partnerName ? v.PartnerID || null : null }), []);
	}
}
