import ManagedObject from "sap/ui/base/ManagedObject";
import Button from "sap/m/Button";
import CustomData from "sap/ui/core/CustomData";
import FlexBox from "sap/m/FlexBox";
import HBox from "sap/m/HBox";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import Select from "sap/m/Select";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import Item from "sap/ui/core/Item";
import { request } from "../service/Api";
import { enumOptions, etag, orNull } from "../service/itsmTools";
import type { Catalog } from "../service/workflowTools";
import { openRecord, type Option } from "./RecordDialog";
import type WfBase from "./WfBase";

interface Stage { name: string; approver: string; userId: string | null; roleId: string | null; minValue: string | null; dueHours: number | null; escalateUserId: string | null; who?: string }
export interface Policy { id: string; version: number; name: string; binding: string; object: string | null; measure: string; active: boolean; pending: number; stages: Stage[] }

/** Genehmigungskette mit frei vielen Stufen bearbeiten */
export function editPolicy(owner: WfBase, catalog: Catalog, p?: Policy): Promise<boolean> {
	const t = (key: string) => owner.text(key), box = new VBox({ renderType: "Bare" }).addStyleClass("nxStack");
	const stages: Stage[] = JSON.parse(JSON.stringify(p?.stages ?? [{ name: "", approver: "role", userId: null, roleId: null, minValue: null, dueHours: 48, escalateUserId: null }])) as Stage[];
	const roles = catalog.lists.role.map((r) => ({ key: r.key, text: owner.formatter.roleName.call(owner, r.text) }));
	const draw = () => {
		box.destroyItems();
		stages.forEach((s, i) => {
			const cell = (label: string, field: Control, name: string) => new VBox({ renderType: "Bare", items: [new Label({ text: t(label), labelFor: field }), field.addCustomData(new CustomData({ key: "field", value: `stages/${i}/${name}` }))] }).addStyleClass("purCell");
			const input = (key: "name" | "minValue" | "dueHours", more: object = {}) => {
				const x = new Input({ width: "100%", maxLength: 100, ...more }).setValue(s[key] === null ? "" : key === "minValue" ? s[key]!.replace(".", ",") : String(s[key]));
				x.attachLiveChange(() => { const v = x.getValue().trim(); if (key === "name") s.name = v; else if (key === "minValue") s.minValue = v ? v.replace(/\./g, "").replace(",", ".") : null; else s.dueHours = v ? Number(v) : null; });
				return x;
			};
			const select = (key: "approver" | "userId" | "roleId" | "escalateUserId", options: Option[]) => {
				const x = new Select({ width: "100%", forceSelection: false, selectedKey: s[key] ?? "", items: options.map((o) => new Item({ key: o.key, text: ManagedObject.escapeSettingsValue(o.text) as string })) });
				x.attachChange(() => { (s as unknown as Record<string, unknown>)[key] = orNull(x.getSelectedKey()); if (key === "approver") draw(); });
				return x;
			};
			box.addItem(new VBox({
				renderType: "Bare", items: [
					new HBox({ alignItems: "Center", justifyContent: "SpaceBetween", items: [new Title({ text: owner.text("wf.stageN", [String(i + 1)]), level: "H3" }), new HBox({ items: [
						new Button({ icon: "sap-icon://navigation-up-arrow", type: "Transparent", enabled: i > 0, tooltip: t("wf.moveUp"), press: () => { stages.splice(i - 1, 0, stages.splice(i, 1)[0]); draw(); } }),
						new Button({ icon: "sap-icon://delete", type: "Transparent", enabled: stages.length > 1, tooltip: owner.text("wf.removeStage", [String(i + 1)]), press: () => { stages.splice(i, 1); draw(); } })
					] })] }),
					new FlexBox({ renderType: "Bare", items: [
						cell("name", input("name"), "name"), cell("wf.approver", select("approver", enumOptions(owner, "wf.approver.", ["role", "user", "manager"])), "approver"),
						...(s.approver === "user" ? [cell("wf.person", select("userId", catalog.lists.user), "userId")] : s.approver === "role" ? [cell("wf.role", select("roleId", roles), "roleId")] : []),
						cell("wf.minValue", input("minValue", { placeholder: t("wf.always"), textAlign: "End" }), "minValue"), cell("wf.dueHours", input("dueHours", { type: "Number", textAlign: "End" }), "dueHours"), cell("wf.escalateTo", select("escalateUserId", [{ key: "", text: "–" }, ...catalog.lists.user]), "escalateUserId")
					] }).addStyleClass("purGrid")
				]
			}).addStyleClass("purLine"));
		});
		box.addItem(new Button({ text: t("wf.addStage"), icon: "sap-icon://add", type: "Transparent", press: () => { stages.push({ name: "", approver: "role", userId: null, roleId: null, minValue: null, dueHours: 48, escalateUserId: null }); draw(); } }));
		box.addItem(new Text({ text: t("wf.stagesHint") }).addStyleClass("nxMuted"));
	};
	draw();
	const document = "${r>/binding} === 'document'";
	return openRecord(owner, {
		title: p ? ManagedObject.escapeSettingsValue(p.name) as string : t("wf.addPolicy"), wide: true, extra: [box], data: { name: p?.name ?? "", binding: p?.binding ?? "document", object: p?.object ?? "purchase_order", measure: p?.measure ?? "amount", active: p?.active ?? true },
		fields: [
			{ name: "name", group: "mc.g.basics", label: "name", required: true, maxLength: 100 }, { name: "binding", label: "wf.appliesTo", type: "select", options: enumOptions(owner, "wf.binding.", ["document", "workflow"]) }, { name: "object", label: "wf.document", type: "select", options: enumOptions(owner, "wf.doc.", ["quote", "purchase_order", "supplier_invoice"]), visible: document },
			{ name: "measure", label: "wf.measure", type: "select", options: enumOptions(owner, "wf.measure.", ["amount", "discount"]), visible: `${document} && \${r>/object} === 'quote'` }, { name: "active", label: "status", type: "check", hint: "userActive" }
		],
		save: (d) => {
			const quote = d.binding === "document" && d.object === "quote";
			const body = { name: d.name, binding: d.binding, object: d.binding === "document" ? d.object : null, measure: quote ? d.measure : "amount", active: d.active, stages: stages.map(({ name, approver, userId, roleId, minValue, dueHours, escalateUserId }) => ({ name, approver, userId: approver === "user" ? userId : null, roleId: approver === "role" ? roleId : null, minValue, dueHours, escalateUserId })) };
			return p ? request("PUT", `/api/v1/approval-policies/${p.id}`, body, etag(p.version)) : request("POST", "/api/v1/approval-policies", body);
		}
	});
}
