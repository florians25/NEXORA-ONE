import CheckBox from "sap/m/CheckBox";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Input from "sap/m/Input";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import type JSONModel from "sap/ui/model/json/JSONModel";
import { ApiError, request } from "../service/Api";
import type BaseController from "./BaseController";
import { C, presetRange } from "./CtlBase";
import type { Center } from "./CtlCenterForm";
import { decimal, input } from "./FinanceBase";
import { openRecord, type Option, type Values } from "./RecordDialog";

export interface Cycle { id: string; etag: string; name: string; position: number; senderId: string; percent: string; basis: string; statisticId: string | null; statistic: string | null; validFrom: string; validTo: string | null; active: boolean; note: string; used: boolean; receivers: { costCenterId: string; percent: string | null }[] }
export interface Statistic { id: string; etag: string; name: string; unit: string; used: boolean; values: { costCenterId: string; validFrom: string; value: string }[] }
export interface Catalog { value: Cycle[]; centers: Center[]; statistics: Statistic[] }
interface Receiver { id: string; text: string; selected: boolean; percent: string }
interface Entry { id: string; text: string; value: string }
export const KEYS = ["percent", "revenue", "hours", "statistic"];

const fail = (owner: BaseController, field: string, key: string) => new ApiError(422, "VALIDATION", owner.text(key), [{ code: "INVALID_VALUE", message: owner.text(key), target: field }]);
function numberOf(owner: BaseController, v: Values, field: string): string {
	const n = decimal(v[field]);
	if (n === undefined) throw fail(owner, field, "fin.number");
	return n;
}
const head = (owner: BaseController, key: string, end = false) => new Column({ hAlign: end ? "End" : "Begin", header: new Text({ text: owner.text(key) }) });

/** Umlagezyklus: Sender, Schlüssel und Empfänger. Bei festen Prozenten ergibt die Summe 100. */
export function cycleForm(owner: BaseController, lists: Catalog, cycle: Cycle | undefined, today: string): Promise<boolean> {
	const centers = lists.centers.filter((x) => x.active || x.id === cycle?.senderId || cycle?.receivers.some((r) => r.costCenterId === x.id)), options: Option[] = centers.map((x) => ({ key: x.id, text: `${x.code} ${x.name}` }));
	const receivers: Receiver[] = options.map((o) => { const r = cycle?.receivers.find((x) => x.costCenterId === o.key); return { id: o.key, text: o.text, selected: !!r, percent: input(r?.percent) }; });
	const table = new Table({ fixedLayout: false, columns: [head(owner, "ctl.receiver"), head(owner, "ctl.sharePercent", true)], items: { path: "r>/receivers", templateShareable: false, template: new ColumnListItem({ visible: "{= ${r>id} !== ${r>/senderId} }", cells: [new CheckBox({ text: "{r>text}", selected: "{r>selected}" }), new Input({ value: "{r>percent}", textAlign: "End", width: "6rem", ariaLabelledBy: [], tooltip: `${owner.text("ctl.sharePercent")}: {r>text}`, enabled: "{= ${r>selected} && ${r>/basis} === 'percent' }" })] }) } });
	return openRecord(owner, {
		title: owner.text(cycle ? "ctl.cycle.edit" : "ctl.cycle.add"), extra: [table],
		data: { name: cycle?.name ?? "", position: String(cycle?.position ?? (Math.max(0, ...lists.value.map((x) => x.position)) + 10)), senderId: cycle?.senderId ?? centers.find((x) => x.kind === "auxiliary")?.id ?? "", percent: input(cycle?.percent ?? "100"), basis: cycle?.basis ?? "percent", statisticId: cycle?.statisticId ?? lists.statistics[0]?.id ?? "", validFrom: cycle?.validFrom ?? presetRange("month", today).from.slice(0, 7), validTo: cycle?.validTo ?? "", active: cycle?.active ?? true, note: cycle?.note ?? "", receivers },
		fields: [
			{ name: "name", group: "mc.g.basics", label: "name", required: true, maxLength: 100 }, { name: "position", label: "ctl.cycle.position", type: "number", required: true }, { name: "senderId", label: "ctl.sender", type: "select", required: true, options }, { name: "percent", label: "ctl.cycle.percent", type: "number", required: true },
			{ name: "basis", group: "mc.g.key", label: "ctl.key", type: "select", options: KEYS.map((key) => ({ key, text: owner.text(`ctl.key.${key}`) })) }, { name: "statisticId", label: "ctl.statistic", type: "select", options: lists.statistics.map((s) => ({ key: s.id, text: s.name })), visible: "${r>/basis} === 'statistic'" },
			{ name: "validFrom", group: "mc.g.validity", label: "ctl.validFrom", type: "month", required: true }, { name: "validTo", label: "ctl.validTo", type: "month" }, { name: "active", label: "status", type: "check", hint: "ctl.cycle.active" }, { name: "note", label: "ctl.note", maxLength: 500 }
		],
		save: async (v) => {
			const chosen = (v.receivers as Receiver[]).filter((r) => r.selected && r.id !== v.senderId), fixed = v.basis === "percent", position = numberOf(owner, v, "position");
			if (!String(v.name).trim()) throw fail(owner, "name", "fin.required");
			if (!/^\d{1,3}$/.test(position)) throw fail(owner, "position", "ctl.cycle.positionHint");
			if (!chosen.length) throw fail(owner, "receivers", "ctl.cycle.noReceiver");
			const body = {
				name: v.name, position: Number(position), senderId: v.senderId, percent: numberOf(owner, v, "percent"), basis: v.basis, statisticId: v.basis === "statistic" ? v.statisticId || null : null, validFrom: v.validFrom, validTo: v.validTo || null, active: v.active, note: v.note ?? "",
				receivers: chosen.map((r) => { const percent = fixed ? decimal(r.percent) : null; if (percent === undefined) throw fail(owner, "receivers", "ctl.cycle.percentMissing"); return { costCenterId: r.id, percent }; })
			};
			await (cycle ? request("PUT", `${C}/allocations/cycles/${cycle.id}`, body, { "If-Match": cycle.etag }) : request("POST", `${C}/allocations/cycles`, body));
		}
	});
}

/** Wert je Kostenstelle ab einem Monat; frühere Werte bleiben für ihre Monate gültig. */
export function statisticForm(owner: BaseController, lists: Catalog, statistic: Statistic | undefined, today: string): Promise<boolean> {
	const month = presetRange("month", today).from.slice(0, 7), centers = lists.centers.filter((x) => x.active || statistic?.values.some((v) => v.costCenterId === x.id)), all = statistic?.values ?? [];
	const valid = (id: string, at: string, before = false) => all.filter((v) => v.costCenterId === id && (before ? v.validFrom < at : v.validFrom <= at)).sort((a, b) => (a.validFrom < b.validFrom ? 1 : -1))[0]?.value;
	const entries = (at: string): Entry[] => centers.map((x) => ({ id: x.id, text: `${x.code} ${x.name}`, value: input(valid(x.id, at)) || (valid(x.id, at) === "0" ? "0" : "") }));
	const table = new Table({ fixedLayout: false, columns: [head(owner, "ctl.f.costCenterId"), head(owner, "ctl.value", true)], items: { path: "r>/entries", templateShareable: false, template: new ColumnListItem({ cells: [new Text({ text: "{r>text}" }), new Input({ value: "{r>value}", textAlign: "End", width: "8rem", tooltip: `${owner.text("ctl.value")}: {r>text}` })] }) } });
	return openRecord(owner, {
		title: owner.text(statistic ? "ctl.statistic.edit" : "ctl.statistic.add"), extra: [table],
		data: { name: statistic?.name ?? "", unit: statistic?.unit ?? "", month, entries: entries(month) },
		fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "unit", label: "ctl.unit", maxLength: 20 }, { name: "month", label: "ctl.statistic.from", type: "month", required: true }],
		changed: (name: string, model: JSONModel) => { if (name === "month") model.setProperty("/entries", entries(model.getProperty("/month") as string)); },
		save: async (v) => {
			if (!String(v.name).trim()) throw fail(owner, "name", "fin.required");
			const at = v.month as string, values = all.filter((x) => x.validFrom !== at);
			for (const e of v.entries as Entry[]) {
				const before = valid(e.id, at, true);
				if (!e.value.trim()) { if (before !== undefined && before !== "0") values.push({ costCenterId: e.id, validFrom: at, value: "0" }); continue; }
				const value = decimal(e.value);
				if (value === undefined || value.startsWith("-")) throw fail(owner, "entries", "fin.number");
				if (value !== before) values.push({ costCenterId: e.id, validFrom: at, value });
			}
			const body = { name: v.name, unit: v.unit ?? "", values };
			await (statistic ? request("PUT", `${C}/statistics/${statistic.id}`, body, { "If-Match": statistic.etag }) : request("POST", `${C}/statistics`, body));
		}
	});
}
