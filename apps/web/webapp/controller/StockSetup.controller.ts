import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { etag, NONE } from "../service/SupplyDialogs";
import { O, R, type List } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Location { ID: string; "@odata.etag": string; Code: string; Name: string; Kind: string; ParentID: string | null; UserID: string | null; Active: boolean }
interface Rules { version: number; approvalLimit: string | null; overDeliveryPercent: string; priceTolerancePercent: string; priceToleranceAmount: string; defaultLocationId: string | null }

/**
 * Lagerorte, Freigabegrenze, Toleranzen und Abgleich von Journal und Saldo.
 * @namespace nexora.web.controller
 */
export default class StockSetup extends SupplyBase {
	private people: Option[] = [];
	onInit() {
		this.setJson("setup", { locations: [], rules: {}, deviations: 0 });
		this.router().getRoute("stockSetup")!.attachPatternMatched((_event: Route$PatternMatchedEvent) => void this.reload());
	}
	protected reload = async () => {
		await this.run(async () => {
			const [locations, rules, check, people] = await Promise.all([request<List>("GET", `${O}/StockLocations?$orderby=Code&$top=500`), request<Rules>("GET", `${R}/supply/settings`), request<List>("GET", `${R}/stock/reconciliation`), this.may("ticket.internal") ? this.pickList("Agents", "DisplayName") : []]);
			const list = locations.value as unknown as Location[];
			this.people = people;
			this.json("setup").setData({
				locations: list.map((l) => ({ ...l, person: people.find((p) => p.key === l.UserID)?.text, parent: list.find((x) => x.ID === l.ParentID)?.Name })), rules, deviations: check.value.length, defaultName: list.find((l) => l.ID === rules.defaultLocationId)?.Name
			});
		});
	};
	onReconcile() { void this.reload().then(() => this.toast()); }
	onAddLocation() { void this.location(); }
	onLocation(event: ListItemBase$PressEvent) { if (this.may("stock.write")) void this.location(this.row<Location>(event.getSource(), "setup")); }
	private async location(l?: Location) {
		const parents = (this.json("setup").getProperty("/locations") as Location[]).filter((x) => x.Kind !== "bin" && x.Active).map((x) => ({ key: x.ID, text: `${x.Code} · ${x.Name}` }));
		await this.after(openRecord(this, {
			title: this.text(l ? "pur.location.edit" : "pur.location.create"), saveText: this.text(l ? "save" : "create"), data: { Code: l?.Code ?? "", Name: l?.Name ?? "", Kind: l?.Kind ?? "warehouse", ParentID: l?.ParentID ?? "", UserID: l?.UserID ?? "", Active: l?.Active ?? true, isNew: !l },
			fields: [
				{ name: "Code", label: "pur.code", required: true, maxLength: 30, hint: "pur.codeHint" }, { name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Kind", label: "pur.locationKind", type: "select", options: this.options("pur.location.", ["warehouse", "bin", "vehicle", "workshop", "transit", "quarantine"]), visible: "!!${r>/isNew}" },
				{ name: "ParentID", label: "pur.parent", type: "select", options: [NONE, ...parents], required: true, visible: "!!${r>/isNew} && ${r>/Kind} === 'bin'" }, { name: "UserID", label: "pur.assignedTo", type: "select", options: [NONE, ...this.people], visible: "${r>/Kind} === 'vehicle'" }, { name: "Active", label: "status", type: "check", hint: "pur.usable", visible: "!${r>/isNew}" }
			],
			save: (v) => {
				const body = { Code: v.Code, Name: v.Name, UserID: v.Kind === "vehicle" && v.UserID ? v.UserID : null };
				return l ? request("PATCH", `${O}/StockLocations(${l.ID})`, { ...body, Active: v.Active }, { "If-Match": l["@odata.etag"] }) : request("POST", `${O}/StockLocations`, { ...body, Kind: v.Kind, ParentID: v.Kind === "bin" && v.ParentID ? v.ParentID : null });
			}
		}));
	}
	onEditRules() {
		const r = this.json("setup").getProperty("/rules") as Rules;
		const places = (this.json("setup").getProperty("/locations") as Location[]).filter((l) => l.Active && !["quarantine", "transit"].includes(l.Kind)).map((l) => ({ key: l.ID, text: `${l.Code} · ${l.Name}` }));
		void this.after(openRecord(this, {
			title: this.text("pur.rules"),
			data: { limited: r.approvalLimit !== null, approvalLimit: toInput(r.approvalLimit, 2), overDeliveryPercent: toInput(r.overDeliveryPercent), priceTolerancePercent: toInput(r.priceTolerancePercent), priceToleranceAmount: toInput(r.priceToleranceAmount, 2), defaultLocationId: r.defaultLocationId ?? "" },
			fields: [
				{ name: "limited", label: "pur.approvalLimit", type: "check", hint: "pur.limited" }, { name: "approvalLimit", label: "pur.limitNet", type: "number", required: true, visible: "!!${r>/limited}" }, { name: "overDeliveryPercent", label: "pur.overDeliveryPercent", type: "number", required: true },
				{ name: "priceTolerancePercent", label: "pur.tolerancePercent", type: "number", required: true }, { name: "priceToleranceAmount", label: "pur.toleranceAmount", type: "number", required: true }, { name: "defaultLocationId", label: "pur.defaultLocation", type: "select", options: [NONE, ...places] }
			],
			save: (v) => request("PUT", `${R}/supply/settings`, {
				approvalLimit: v.limited ? toDecimal(v.approvalLimit) : null, overDeliveryPercent: toDecimal(v.overDeliveryPercent), priceTolerancePercent: toDecimal(v.priceTolerancePercent), priceToleranceAmount: toDecimal(v.priceToleranceAmount), defaultLocationId: v.defaultLocationId || null
			}, etag(r.version))
		}));
	}
}
