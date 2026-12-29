import MessageToast from "sap/m/MessageToast";
import { request } from "../service/Api";
import { O } from "./OrderBase";
import { openRecord, type Field, type Values } from "./RecordDialog";
import type SalesBase from "./SalesBase";
import type { Row } from "./SalesBase";

export type Change = "saved" | "removed" | false;
/** Einfache Stammdaten des Vertriebs: anlegen, ändern, löschen. */
export async function editMaster(owner: SalesBase, set: string, titles: { create: string; edit: string }, fields: Field[], data: Values, body: (v: Values) => object, existing?: Row, removable = true): Promise<Change> {
	let removed = false;
	const saved = await openRecord(owner, {
		title: owner.text(existing ? titles.edit : titles.create), saveText: owner.text(existing ? "save" : "create"), fields, data,
		save: (v) => (existing ? request("PATCH", `${O}/${set}(${existing.ID})`, body(v), { "If-Match": existing["@odata.etag"] }) : request("POST", `${O}/${set}`, body(v))),
		...(existing && removable ? { remove: { text: owner.text("delete"), action: async () => { await request("DELETE", `${O}/${set}(${existing.ID})`, undefined, { "If-Match": existing["@odata.etag"] }); removed = true; } } } : {})
	});
	if (saved) MessageToast.show(owner.text("saved"));
	return saved && (removed ? "removed" : "saved");
}
export const editPriceList = (owner: SalesBase, existing?: Row) => editMaster(owner, "PriceLists", { create: "sal.priceList.create", edit: "sal.priceList.edit" }, [
	{ name: "Name", label: "name", required: true, group: "ma.g.what" }, { name: "Note", label: "sal.notes", type: "area" }, { name: "IsDefault", label: "sal.defaultList", type: "check", hint: "sal.defaultListHint" }, { name: "ValidFrom", label: "sal.validFrom", type: "date", group: "ma.g.validity" }, { name: "ValidTo", label: "sal.validTo", type: "date" },
	{ name: "Active", label: "sal.active", type: "check" }
], { Name: existing?.Name ?? "", Note: existing?.Note ?? "", IsDefault: existing?.IsDefault ?? false, ValidFrom: existing?.ValidFrom ?? "", ValidTo: existing?.ValidTo ?? "", Active: existing?.Active ?? true },
(v) => ({ Name: v.Name, Note: v.Note, IsDefault: v.IsDefault, ValidFrom: v.ValidFrom || null, ValidTo: v.ValidTo || null, Active: v.Active }), existing);
