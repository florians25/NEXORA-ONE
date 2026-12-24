import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { decimal, input } from "./ContractBase";
import ProjectBase, { etag, O, read, type List } from "./ProjectBase";
import { openRecord } from "./RecordDialog";

interface Rate { ID: string; "@odata.etag": string; UserID: string | null; QualificationID: string | null; Rate: string; ValidFrom: string }
interface Center { ID: string; "@odata.etag": string; Code: string; Name: string; Active: boolean }

/**
 * Interne Stundensätze und Kostenstellen.
 * @namespace nexora.web.controller
 */
export default class ProjectSettings extends ProjectBase {
	onInit() {
		this.setJson("s", { rates: [], centers: [] });
		this.router().getRoute("projectSettings")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		await this.run(async () => {
			const [rates, centers] = await Promise.all([this.may("controlling.rates") ? read<List>(`${O}/InternalRates?$expand=User($select=DisplayName),Qualification($select=Name)&$top=500`) : { value: [] }, this.may("order.internal") ? read<List>(`${O}/CostCenters?$top=500`) : { value: [] }]);
			this.json("s").setSizeLimit(500);
			this.json("s").setData({ rates: rates.value, centers: centers.value });
		});
	}
	private row<T>(event: ListItemBase$PressEvent) { return event.getSource().getBindingContext("s")!.getObject() as T; }
	onAddRate() { void this.editRate(); }
	onRate(event: ListItemBase$PressEvent) { void this.editRate(this.row<Rate>(event)); }
	private async editRate(rate?: Rate) {
		let people = [{ key: "", text: this.text("prj.rate.all") }], roles = [{ key: "", text: this.text("ctl.none") }];
		if (!(await this.run(async () => { people = [...people, ...await this.people()]; roles = [...roles, ...await this.pickList("Qualifications")]; }))) return;
		const match = rate && etag(rate["@odata.etag"]);
		if (this.done(await openRecord(this, {
			title: this.text(rate ? "prj.rate.edit" : "prj.rate.add"), data: { UserID: rate?.UserID ?? "", QualificationID: rate?.QualificationID ?? "", Rate: input(rate?.Rate), ValidFrom: rate?.ValidFrom ?? berlinDay() },
			fields: [...(rate ? [] : [{ name: "UserID", label: "time.person", type: "select" as const, options: people }, { name: "QualificationID", label: "ctl.role", type: "select" as const, options: roles, visible: "!${r>/UserID}" }]), { name: "Rate", label: "prj.rate.perHour", type: "number", required: true }, { name: "ValidFrom", label: "prj.rate.from", type: "date", required: true }],
			save: (v) => {
				this.require(v, "Rate", "ValidFrom");
				const body = { Rate: decimal(v.Rate), ValidFrom: v.ValidFrom };
				return rate ? request("PATCH", `${O}/InternalRates(${rate.ID})`, body, match) : request("POST", `${O}/InternalRates`, { ...body, UserID: v.UserID || null, QualificationID: v.UserID ? null : v.QualificationID || null });
			},
			...(rate ? { remove: { text: this.text("delete"), action: () => request("DELETE", `${O}/InternalRates(${rate.ID})`, undefined, match) } } : {})
		}))) await this.load();
	}
	onAddCenter() { void this.editCenter(); }
	onCenter(event: ListItemBase$PressEvent) { void this.editCenter(this.row<Center>(event)); }
	private async editCenter(center?: Center) {
		if (this.done(await openRecord(this, {
			title: this.text(center ? "prj.center.edit" : "prj.center.add"), data: { Code: center?.Code ?? "", Name: center?.Name ?? "", Active: center?.Active ?? true },
			fields: [{ name: "Code", label: "prj.center.code", required: true, maxLength: 20 }, { name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Active", label: "status", type: "check", hint: "prj.active" }],
			save: (v) => { this.require(v, "Code", "Name"); return center ? request("PATCH", `${O}/CostCenters(${center.ID})`, centerBody(v), etag(center["@odata.etag"])) : request("POST", `${O}/CostCenters`, centerBody(v)); }
		}))) await this.load();
	}
	onNavBack() { this.router().navTo("projects"); }
}
const centerBody = (v: Record<string, unknown>) => ({ Code: v.Code, Name: v.Name, Active: v.Active });
