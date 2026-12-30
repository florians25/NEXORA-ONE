import type { Button$PressEvent } from "sap/m/Button";
import type { TextArea$LiveChangeEvent } from "sap/m/TextArea";
import type { ToggleButton$PressEvent } from "sap/m/ToggleButton";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import type { Order, OrderNote } from "../model/orderTypes";
import { request } from "./Api";
import type { NextStep } from "./related";

const R = "/api/v1/service-orders", N = "/odata/v4/ServiceOrderNotes";
const order = (owner: BaseController) => owner.json("o").getData() as Order;

/** Notizen des Teams am Serviceauftrag. Fragment "OrderNotes"; Kunden sehen sie nie. */
export class OrderNotes {
	private readonly owner: BaseController;
	private readonly reload: () => Promise<void>;
	private readonly confirm: (text: string, action: string) => Promise<boolean>;
	constructor(owner: BaseController, reload: () => Promise<void>, confirm: (text: string, action: string) => Promise<boolean>) { this.owner = owner; this.reload = reload; this.confirm = confirm; }

	private row(event: Button$PressEvent | ToggleButton$PressEvent) { return ((event as Button$PressEvent).getSource() as Control).getBindingContext("o")!.getObject() as OrderNote; }
	private async change(action: () => Promise<unknown>) { await this.owner.run(action); await this.reload(); }

	onType = (event: TextArea$LiveChangeEvent) => { this.owner.json("add").setProperty("/noteReady", !!event.getParameter("value")?.trim()); };
	onAdd = () => {
		const model = this.owner.json("add"), body = String(model.getProperty("/note") ?? "").trim();
		if (!body) return;
		void this.owner.run(() => request("POST", N, { OrderID: order(this.owner).ID, Body: body })).then(async (ok) => {
			if (!ok) return;
			model.setProperty("/note", ""); model.setProperty("/noteReady", false);
			await this.reload();
		});
	};
	onPin = (event: ToggleButton$PressEvent) => { const n = this.row(event); void this.change(() => request("PATCH", `${N}(${n.ID})`, { Pinned: !n.Pinned }, { "If-Match": n["@odata.etag"]! })); };
	onDelete = (event: Button$PressEvent) => {
		const n = this.row(event), text = (key: string) => this.owner.text(key);
		void this.confirm(text("order.noteDeleteConfirm"), text("delete")).then((ok) => { if (ok) void this.change(() => request("DELETE", `${N}(${n.ID})`, undefined, { "If-Match": n["@odata.etag"]! })); });
	};
}

/** Was aus dem Auftrag weitergeht, für das Menü „Folgevorgang anlegen“. Das Modell `ui` nennt die Rechte. */
export function orderSteps(owner: BaseController): NextStep[] {
	const text = (key: string) => owner.text(key), can = (permission: string) => owner.session().permissions.includes(permission);
	owner.setJson("next", { write: can("order.write"), sales: can("order.write") && can("sales.write"), repair: can("order.write") && can("repair.write") });
	const open = (name: string, id: string) => { owner.router().navTo(name, { id }); };
	const copy = async (followUp: boolean) => {
		const o = order(owner);
		let id = "";
		if (await openRecord(owner, {
			title: text(followUp ? "order.followUp" : "order.copy"), saveText: text("create"), data: { title: followUp ? owner.text("order.followUpTitle", [o.Title]).slice(0, 200) : o.Title, dueOn: "", assets: true, checklist: true, hint: text(followUp ? "order.followUpHint" : "order.copyHint") },
			fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "title", label: "order.title", required: true, maxLength: 200 }, { name: "dueOn", label: "order.dueOn", type: "date" },
				...(o.Assets?.length ? [{ name: "assets", label: "order.takeAssets", type: "check" as const }] : []), ...(o.Items?.length ? [{ name: "checklist", label: followUp ? "order.takeOpenTasks" : "order.takeTasks", type: "check" as const }] : [])],
			save: async (v) => { ({ id } = await request<{ id: string }>("POST", `${R}/${o.ID}/copy`, { title: v.title, dueOn: v.dueOn || null, assets: v.assets, checklist: v.checklist, followUp })); }
		})) open("order", id);
	};
	const quote = async (estimate: boolean) => {
		let id = "";
		if (await owner.run(async () => { ({ id } = await request<{ id: string }>("POST", `${R}/${order(owner).ID}/quote`, { estimate })); })) open("quote", id);
	};
	const repair = async () => {
		const o = order(owner), devices = (o.Assets ?? []).map((a) => ({ key: a.CiID, text: `${a.Ci.Name} · ${a.Ci.Number}` }));
		let id = "";
		if (await openRecord(owner, {
			title: text("rep.create"), saveText: text("create"), data: { ciId: devices[0]?.key ?? "", deviceName: "", serialNumber: "", symptom: "", accessories: "" },
			fields: [...(devices.length ? [{ name: "ciId", label: "rep.device", type: "select" as const, options: [...devices, { key: "", text: text("order.otherDevice") }] }] : []),
				{ name: "deviceName", label: "rep.deviceName", required: true, maxLength: 200, visible: "!${r>/ciId}" }, { name: "serialNumber", label: "serialNumber", maxLength: 100, visible: "!${r>/ciId}" },
				{ name: "symptom", label: "rep.symptom", type: "area", required: true, maxLength: 5000 }, { name: "accessories", label: "rep.accessories", maxLength: 2000 }],
			save: async (v) => { ({ id } = await request<{ id: string }>("POST", `${R}/${o.ID}/repair`, { ciId: v.ciId || null, ...(v.ciId ? {} : { deviceName: v.deviceName, serialNumber: v.serialNumber }), symptom: v.symptom, accessories: v.accessories })); }
		})) open("repair", id);
	};
	return [
		{ id: "nextFollowUp", text: text("order.followUp"), model: "next", path: "/write", press: () => void copy(true) },
		{ id: "nextCopy", text: text("order.copy"), model: "next", path: "/write", press: () => void copy(false) },
		{ id: "nextQuote", text: text("order.toQuote"), model: "next", path: "/sales", press: () => void quote(false) },
		{ id: "nextEstimate", text: text("order.toEstimate"), model: "next", path: "/sales", press: () => void quote(true) },
		{ id: "nextRepair", text: text("order.toRepair"), model: "next", path: "/repair", press: () => void repair() }
	];
}
