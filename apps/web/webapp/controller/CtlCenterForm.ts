import { request } from "../service/Api";
import { C } from "./CtlBase";
import type { AskOptions } from "./FinanceBase";

export interface Center { id: string; etag: string; code: string; name: string; active: boolean; kind: string; parentId: string | null; responsibleId: string | null; responsible: string | null; validFrom: string | null; validTo: string | null; note: string; level: number }
export interface CenterLists { value: Center[]; people: { id: string; name: string }[] }

/** Stammdaten einer Kostenstelle; als übergeordnet erscheint nur, was keinen Kreis ergibt. Der Server prüft es erneut. */
export function centerForm(text: (key: string) => string, lists: CenterLists, center: Center | undefined, done: (id: string) => void): AskOptions {
	const below = new Set(center ? [center.id] : []);
	for (let size = 0; size !== below.size;) { size = below.size; for (const x of lists.value) if (x.parentId && below.has(x.parentId)) below.add(x.id); }
	const people = [...lists.people, ...(center?.responsibleId && !lists.people.some((p) => p.id === center.responsibleId) ? [{ id: center.responsibleId, name: center.responsible ?? "" }] : [])];
	return {
		title: text(center ? "ctl.center.edit" : "ctl.center.add"),
		data: { code: center?.code ?? "", name: center?.name ?? "", kind: center?.kind ?? "main", parentId: center?.parentId ?? "", responsibleId: center?.responsibleId ?? "", validFrom: center?.validFrom ?? "", validTo: center?.validTo ?? "", active: center?.active ?? true, note: center?.note ?? "" },
		fields: [
			{ name: "code", group: "mc.g.basics", label: "ctl.center.code", required: true, maxLength: 20 }, { name: "name", label: "name", required: true, maxLength: 100 },
			{ name: "kind", label: "ctl.center.kind", type: "select", options: ["main", "auxiliary"].map((key) => ({ key, text: text(`ctl.center.${key}`) })) },
			{ name: "parentId", group: "mc.g.assignment", label: "ctl.center.parent", type: "select", options: [{ key: "", text: text("ctl.none") }, ...lists.value.filter((x) => !below.has(x.id)).map((x) => ({ key: x.id, text: `${x.code} ${x.name}` }))] },
			{ name: "responsibleId", label: "ctl.center.responsible", type: "select", options: [{ key: "", text: text("ctl.nobody") }, ...people.map((p) => ({ key: p.id, text: p.name }))] },
			{ name: "validFrom", group: "mc.g.validity", label: "ctl.validFrom", type: "date" }, { name: "validTo", label: "ctl.validTo", type: "date" }, { name: "active", label: "status", type: "check", hint: "ctl.center.active" }, { name: "note", label: "ctl.note", type: "area", maxLength: 500 }
		],
		save: async (v) => {
			const body = { code: v.code, name: v.name, kind: v.kind, parentId: v.parentId || null, responsibleId: v.responsibleId || null, validFrom: v.validFrom || null, validTo: v.validTo || null, active: v.active, note: v.note ?? "" };
			if (center) await request("PUT", `${C}/cost-centers/${center.id}`, body, { "If-Match": center.etag });
			done(center?.id ?? (await request<{ id: string }>("POST", `${C}/cost-centers`, body)).id);
		}
	};
}
