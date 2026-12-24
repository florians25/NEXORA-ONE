import Button from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import SignaturePad from "../control/SignaturePad";
import type BaseController from "../controller/BaseController";
import { openRecord, toInstant, toLocal, type Option } from "../controller/RecordDialog";
import { ApiError, request } from "./Api";
import { etag } from "./SupplyDialogs";

export const INV = "/api/v1/inventory";
const NONE: Option = { key: "", text: "–" };
export const STATUSES = ["planned", "stock", "active", "in_repair", "lost", "retired", "disposed"];
export interface HandoverItem { id: string; version: number; name: string; number: string }
export interface HandoverLicense { id: string; name: string; number: string }

const pick = (owner: BaseController, prefix: string, keys: string[]): Option[] => keys.map((key) => ({ key, text: owner.text(prefix + key) }));
/** Fehler an einem Feld, ohne den Server zu fragen */
export const invalid = (owner: BaseController, target: string, key = "pur.required") => new ApiError(422, "VALIDATION", owner.text("pur.checkInput"), [{ code: "REQUIRED", target, message: owner.text(key) }]);

export async function placesOf(partnerId: string): Promise<{ sites: Option[]; people: Option[] }> {
	const [sites, contacts] = await Promise.all([
		request<{ value: { ID: string; Name: string }[] }>("GET", `/odata/v4/BusinessPartners(${partnerId})/Sites?$select=ID,Name&$orderby=Name&$top=500`),
		request<{ value: { ID: string; FirstName: string; LastName: string }[] }>("GET", `/odata/v4/BusinessPartners(${partnerId})/Contacts?$select=ID,FirstName,LastName&$orderby=LastName&$top=1000`)
	]);
	return { sites: [NONE, ...sites.value.map((s) => ({ key: s.ID, text: s.Name }))], people: [NONE, ...contacts.value.map((c) => ({ key: c.ID, text: `${c.FirstName} ${c.LastName}`.trim() }))] };
}

/** Ausgabe an eine Person oder Rücknahme von ihr; liefert true, wenn das Protokoll entstanden ist. */
export async function openHandover(owner: BaseController, kind: "issue" | "return", at: { partnerId: string; contactId?: string }, items: HandoverItem[], licenses: HandoverLicense[] = []): Promise<boolean> {
	let places = { sites: [NONE], people: [NONE] };
	if (!(await owner.run(async () => { places = await placesOf(at.partnerId); }))) return false;
	const issue = kind === "issue", pad = new SignaturePad(), nameOf = (id: string) => places.people.find((p) => p.key === id && id)?.text ?? "";
	pad.setProperty("label", owner.text("pur.signaturePad"));
	const line = (path: string, title: string, fields: boolean): Control => {
		const field = (name: string, label: string) => { const input = new Input({ value: `{r>/${path}/${name}}`, maxLength: 500, width: "100%" }); return [new Label({ text: owner.text(label), labelFor: input }), input]; };
		return new VBox({ renderType: "Bare", items: [
			...(issue ? [new Title({ text: title, level: "H3", titleStyle: "H6", wrapping: true })] : [new CheckBox({ selected: `{r>/${path}/chosen}`, text: title, wrapping: true })]),
			...(fields ? [...field("condition", "inv.condition"), ...field("accessories", "inv.accessories")] : [])
		] }).addStyleClass("nxCard");
	};
	const title = (x: { name: string; number: string }) => `${x.name} · ${x.number}`;
	return openRecord(owner, {
		title: owner.text(issue ? "inv.issue" : "inv.return"), saveText: owner.text(issue ? "inv.issue" : "inv.return"), wide: true,
		data: {
			contactId: at.contactId ?? "", signedName: nameOf(at.contactId ?? ""), handedOverAt: toLocal(new Date()), siteId: "", room: "", toStatus: "stock", note: "",
			items: items.map(() => ({ chosen: true, condition: "", accessories: "" })), licenses: licenses.map(() => ({ chosen: true }))
		},
		fields: [
			...(issue ? [{ name: "contactId", label: "inv.person", type: "select" as const, required: true, options: places.people }] : []),
			{ name: "signedName", label: issue ? "pur.receivedBy" : "inv.returnedBy", required: true }, { name: "handedOverAt", label: "pur.handedOverAt", type: "datetime", required: true },
			...(issue ? [] : [{ name: "toStatus", label: "inv.afterReturn", type: "select" as const, options: pick(owner, "status.", ["stock", "active"]) }]),
			{ name: "siteId", label: "inv.newSite", type: "select", options: [{ key: "", text: owner.text("inv.unchanged") }, ...places.sites.slice(1)] }, { name: "room", label: "inv.room", maxLength: 100 },
			{ name: "note", label: "pur.remark", type: "area", hint: "inv.unsignedHint" }
		],
		changed: (name, model) => { if (name === "contactId") model.setProperty("/signedName", nameOf(model.getProperty("/contactId") as string)); },
		extra: [
			new Title({ text: owner.text("inv.devicesTitle"), level: "H2", titleStyle: "H5" }).addStyleClass("sapUiSmallMarginTop"), new VBox({ renderType: "Bare", items: items.map((x, i) => line(`items/${i}`, title(x), true)) }).addStyleClass("nxStack"),
			...(licenses.length ? [new Title({ text: owner.text("itm.licenses"), level: "H2", titleStyle: "H5" }).addStyleClass("sapUiSmallMarginTop"), new VBox({ renderType: "Bare", items: licenses.map((x, i) => line(`licenses/${i}`, title(x), false)) }).addStyleClass("nxStack")] : []),
			new Label({ text: owner.text("pur.signature") }).addStyleClass("sapUiSmallMarginTop"), pad, new Button({ text: owner.text("pur.signatureClear"), type: "Transparent", press: () => pad.clear() })
		],
		save: async (v) => {
			const signature = pad.image(), when = toInstant(v.handedOverAt), lines = v.items as { chosen: boolean; condition: string; accessories: string }[], seats = v.licenses as { chosen: boolean }[];
			if (!v.contactId) throw invalid(owner, "contactId");
			if (!(v.signedName as string).trim()) throw invalid(owner, "signedName");
			if (!when) throw invalid(owner, "handedOverAt");
			if (!signature && !(v.note as string).trim()) throw invalid(owner, "note", "inv.signOrReason");
			await request("POST", `${INV}/handovers`, {
				kind, partnerId: at.partnerId, contactId: v.contactId, signedName: v.signedName, handedOverAt: when, note: v.note, siteId: v.siteId || null, room: v.room, ...(signature ? { signature } : {}), ...(issue ? {} : { toStatus: v.toStatus }),
				items: items.flatMap((x, i) => (lines[i].chosen ? [{ ciId: x.id, version: x.version, condition: lines[i].condition, accessories: lines[i].accessories }] : [])),
				...(issue ? {} : { licenseAssignmentIds: licenses.filter((_, i) => seats[i].chosen).map((x) => x.id) })
			});
		}
	});
}

export interface StatusChange { status: string; reason: string; dataCarrier: string | null; dataProof: string }
/** Zustand ändern; `send` führt die Änderung für ein oder mehrere Geräte aus. */
export function openStatus(owner: BaseController, current: string, send: (change: StatusChange) => Promise<unknown>): Promise<boolean> {
	const options = pick(owner, "status.", STATUSES.filter((s) => s !== current)), leaves = "(${r>/status} === 'retired' || ${r>/status} === 'disposed')";
	return openRecord(owner, {
		title: owner.text("inv.changeStatus"), data: { status: options.find((o) => o.key === "active" || o.key === "stock")!.key, reason: "", dataCarrier: "", dataProof: "" },
		fields: [
			{ name: "status", label: "inv.newStatus", type: "select", options }, { name: "reason", label: "inv.reason", type: "area", hint: "inv.reasonHint" },
			{ name: "dataCarrier", label: "inv.dataCarrier", type: "select", options: [{ key: "", text: owner.text("inv.pleaseChoose") }, ...pick(owner, "inv.carrier.", ["erased", "destroyed", "retained", "none"])], visible: leaves },
			{ name: "dataProof", label: "inv.dataProof", maxLength: 500, hint: "inv.dataProofHint", visible: `${leaves} && \${r>/dataCarrier} !== 'none' && \${r>/dataCarrier} !== ''` }
		],
		save: (v) => { const off = v.status === "retired" || v.status === "disposed"; return send({ status: v.status as string, reason: v.reason as string, dataCarrier: off && v.dataCarrier ? v.dataCarrier as string : null, dataProof: off ? v.dataProof as string : "" }); }
	});
}
export const sendStatus = (id: string, version: number, change: StatusChange) => request("POST", `${INV}/items/${id}/status`, change, etag(version));

/** Inventur beginnen; liefert ihre Kennung. */
export async function startCount(owner: BaseController, partnerId = "", partnerName = "", siteId = ""): Promise<string | undefined> {
	let sites = [NONE], id = "";
	const all = { key: "", text: owner.text("inv.allSites") }, load = async (partner: string) => { sites = partner ? (await placesOf(partner)).sites : [NONE]; return [all, ...sites.slice(1)]; };
	let first = [all];
	if (!(await owner.run(async () => { first = await load(partnerId); }))) return undefined;
	const saved = await openRecord(owner, {
		title: owner.text("inv.startCount"), saveText: owner.text("inv.startCount"), data: { partnerId, partnerName, siteId, note: "" },
		fields: [{ name: "partnerId", label: "partner", type: "partner", required: true }, { name: "siteId", label: "site", type: "select", options: first }, { name: "note", label: "pur.remark", type: "area" }],
		changed: async (name, model) => { if (name === "partnerId") { model.setProperty("/siteId", ""); model.setProperty("/options/siteId", await load(model.getProperty("/partnerId") as string)); } },
		save: async (v) => { if (!v.partnerId) throw invalid(owner, "partnerId"); id = (await request<{ id: string }>("POST", `${INV}/counts`, { partnerId: v.partnerId, siteId: v.siteId || null, note: v.note })).id; }
	});
	return saved ? id : undefined;
}
