import Button from "sap/m/Button";
import List from "sap/m/List";
import MessageToast from "sap/m/MessageToast";
import StandardListItem from "sap/m/StandardListItem";
import FormPage from "../control/FormPage";
import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "./Api";
import { block } from "./formBlocks";
import linesEditor from "./LinesEditor";
import { etag } from "./SupplyDialogs";

const T = "/api/v1/repair-templates";
export interface RepairTemplate { id: string; version: number; name: string; diagnosis: string; workSummary: string; diagnosisChecks: string; qualityChecks: string; flatPrice: string | null; active: boolean; parts: { productId: string; product: string; quantity: string }[] }
export const loadTemplates = async () => (await request<{ value: RepairTemplate[] }>("GET", T)).value;
/** Kurz in Worten, was eine Vorlage mitbringt */
export const describe = (owner: BaseController, t: RepairTemplate) => [
	t.parts.length ? t.parts.map((p) => `${toInput(p.quantity)} × ${p.product}`).join(", ") : owner.text("rep.tpl.noParts"), t.flatPrice ? owner.text("rep.tpl.flat", [toInput(t.flatPrice, 2)]) : ""
].filter(Boolean).join(" · ");

function edit(owner: BaseController, t?: RepairTemplate): Promise<boolean> {
	return openRecord(owner, {
		title: t ? t.name : owner.text("rep.tpl.add"), wide: true,
		data: {
			name: "", diagnosis: "", workSummary: "", diagnosisChecks: "", qualityChecks: "", active: true, ...t, flatPrice: toInput(t?.flatPrice, 2), hint: owner.text("rep.tpl.hint"),
			parts: (t?.parts ?? []).map((p) => ({ ...p, quantity: toInput(p.quantity) }))
		},
		fields: [
			{ name: "hint", label: "rep.note", type: "strip", hint: "info" },
			...block("general", [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "flatPrice", label: "rep.flatPrice", type: "number", hint: "rep.tpl.flatHint" }, { name: "active", label: "status", type: "check", hint: "mb.selectable" }]),
			...block("rep.findings", [{ name: "diagnosis", label: "rep.diagnosis", type: "area", maxLength: 10_000 }, { name: "workSummary", label: "rep.workSummary", type: "area", maxLength: 10_000 }]),
			...block("rep.checks", [{ name: "diagnosisChecks", label: "rep.tpl.diagnosisChecks", type: "area", maxLength: 5000, hint: "rep.tpl.checksHint" }, { name: "qualityChecks", label: "rep.tpl.qualityChecks", type: "area", maxLength: 5000, hint: "rep.tpl.checksHint" }])
		],
		extra: [linesEditor(owner, {
			path: "parts", title: "rep.parts", heading: "{r>product}", removable: true, fields: [{ name: "product", label: "pur.product", type: "product", required: true, wide: true, hint: "pur.productHint" }, { name: "quantity", label: "pur.quantity", type: "number", required: true }],
			add: { text: owner.text("rep.tpl.addPart"), line: () => ({ productId: "", product: "", quantity: "1" }) }
		})],
		save: (v) => {
			const body = {
				...Object.fromEntries(["name", "diagnosis", "workSummary", "diagnosisChecks", "qualityChecks"].map((k) => [k, v[k]])), flatPrice: toDecimal(v.flatPrice) || null, active: !!v.active,
				parts: (v.parts as RepairTemplate["parts"]).filter((p) => p.productId).map((p) => ({ productId: p.productId, quantity: toDecimal(p.quantity) }))
			};
			return t ? request("PUT", `${T}/${t.id}`, body, etag(t.version)) : request("POST", T, body);
		}
	});
}

/** Vorlagen ansehen, anlegen und ändern */
export async function manageTemplates(owner: BaseController): Promise<void> {
	const list = new List({ noDataText: owner.text("rep.tpl.none") });
	const load = () => owner.run(async () => {
		const rows = await loadTemplates();
		list.destroyItems();
		for (const t of rows) {
			// Texte setzen statt binden: Eingaben dürfen nie als Ausdruck gelesen werden
			const item = new StandardListItem({ type: "Navigation", press: () => void change(t), wrapping: true });
			list.addItem(item.setTitle(t.name).setDescription(describe(owner, t)).setInfo(t.active ? "" : owner.text("userInactive")));
		}
	});
	const change = async (t?: RepairTemplate) => { if (await edit(owner, t)) { MessageToast.show(owner.text("saved")); await load(); } };
	if (!(await load())) return;
	const page: FormPage = new FormPage({
		title: owner.text("rep.templates"), content: [list], beginButton: new Button({ text: owner.text("rep.tpl.add"), icon: "sap-icon://add", type: "Emphasized", press: () => void change() }),
		endButton: new Button({ text: owner.text("close"), press: () => page.close() }), afterClose: () => page.destroy()
	} as object);
	owner.getView()!.addDependent(page);
	page.open();
}
