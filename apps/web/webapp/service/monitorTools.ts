import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import HBox from "sap/m/HBox";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field, type Option, type Values } from "../controller/RecordDialog";
import { request } from "./Api";
import { choices, enumOptions, etag, orNull } from "./itsmTools";

export const MONITORS = "/api/v1/itsm/monitors";
export interface MonitorRow extends Values {
	id: string; version: number; name: string; kind: "http" | "tcp" | "heartbeat" | "tls" | "dns" | "mail" | "system"; target: string; active: boolean; state: string; since: string; intervalSeconds: number; graceSeconds: number;
	partnerId: string | null; componentId: string | null; queueId: string | null; checkedAt: string | null; beatAt: string | null; responseMs: number | null; failure: string; detail: string; certExpiresAt: string | null;
	uptimeDay: number | null; uptimeMonth: number | null; uptimeQuarter: number | null; ticketProblem?: string; url?: string;
}
interface Probe { ok: boolean; responseMs: number | null; failure: string; detail: string }
const lang = () => document.documentElement.lang || "de";
/** 90 → „90 Sekunden“, 7200 → „2 Stunden“ */
export function span(seconds: number): string {
	const [unit, size] = ([["day", 86_400], ["hour", 3600], ["minute", 60], ["second", 1]] as const).find(([, n]) => seconds >= n && seconds % n === 0) ?? ["second", 1];
	return new Intl.NumberFormat(lang(), { style: "unit", unit, unitDisplay: "long" }).format(seconds / size);
}
export const milliseconds = (ms: number | null) => (ms === null ? "–" : `${new Intl.NumberFormat(lang()).format(ms)}\u00a0ms`);
/** „Unerwarteter Statuscode (503)“ */
export const reason = (c: BaseController, code: string, detail: string) => (code ? `${c.text(`itm.mon.failure.${code}`)}${detail ? ` (${detail})` : ""}` : "");

const EVERY = [60, 120, 300, 600, 900, 1800, 3600], BEATS = [300, 900, 1800, 3600, 21_600, 43_200, 86_400, 604_800, 2_678_400], GRACE = [60, 300, 900, 3600, 7200, 21_600, 43_200, 86_400];
const spans = (list: number[], now: unknown): Option[] => [...new Set([...list, Number(now)])].filter((n) => n > 0).sort((a, b) => a - b).map((n) => ({ key: String(n), text: span(n) }));
const number = (value: unknown) => { const text = String(value ?? "").trim(); return text ? Number(text) : null; };

/** Prüft das eingegebene Ziel sofort, ohne zu speichern */
function testButton(owner: BaseController) {
	const result = new Text({ wrapping: true }), web = "{= ${r>/kind} !== 'heartbeat' && ${r>/kind} !== 'system' }" as const;
	const show = (text: string, css: string) => { for (const c of ["nxGood", "nxBad"]) result.removeStyleClass(c); result.setText(text).addStyleClass(css); };
	const button: Button = new Button({
		text: owner.text("itm.mon.test"), press: () => void owner.run(async () => {
			const d = (button.getModel("r") as JSONModel).getData() as Values, http = d.kind === "http", dns = d.kind === "dns";
			const r = await request<Probe>("POST", `${MONITORS}/test`, { kind: d.kind, target: d.target, timeoutSeconds: Number(d.timeoutSeconds) || 10, ...(http ? { method: d.method, expectStatus: d.expectStatus, mustContain: d.mustContain, mustNotContain: d.mustNotContain, jsonPath: d.jsonPath, jsonValue: d.jsonValue } : {}), ...(dns ? { recordType: d.recordType, mustContain: d.mustContain } : {}) });
			show(r.ok ? owner.text("itm.mon.testOk", [milliseconds(r.responseMs)]) : reason(owner, r.failure, r.detail), r.ok ? "nxGood" : "nxBad");
		})
	});
	return new HBox({ renderType: "Bare", alignItems: "Center", wrap: "Wrap", visible: web, items: [button, result] }).addStyleClass("nxRow nxMonitorTest");
}

/** Das Geheimnis steckt in der Adresse und ist nur jetzt zu sehen */
export function showAddress(owner: BaseController, url: string): Promise<void> {
	return new Promise((resolve) => {
		const input = new Input({ editable: false, width: "100%" }).setValue(url);
		const dialog: Dialog = new Dialog({
			title: owner.text("itm.mon.address"), contentWidth: "40rem", draggable: true,
			content: [new VBox({ renderType: "Bare", items: [
				new MessageStrip({ type: "Warning", showIcon: true, text: owner.text("itm.mon.addressOnce") }), new Label({ text: owner.text("itm.mon.address"), labelFor: input }), input, new Text({ text: owner.text("itm.mon.addressHow") }), new Text({ renderWhitespace: true }).setText(`curl -fsS ${url}`).addStyleClass("nxMono")
			] }).addStyleClass("nxStack sapUiSmallMargin")],
			buttons: [new Button({ text: owner.text("itm.pub.copy"), type: "Emphasized", press: () => void owner.run(async () => { await navigator.clipboard.writeText(url); MessageToast.show(owner.text("copied")); }) }), new Button({ text: owner.text("close"), press: () => dialog.close() })],
			afterClose: () => { dialog.destroy(); resolve(); }
		});
		owner.getView()!.addDependent(dialog);
		dialog.open();
	});
}

/** Prüfung anlegen oder ändern; liefert den gespeicherten Stand */
export async function editMonitor(owner: BaseController, partners: () => Promise<Option[]>, row?: MonitorRow): Promise<MonitorRow | undefined> {
	let fields: Field[] = [];
	const http = "${r>/kind} === 'http'", net = "${r>/kind} !== 'heartbeat'", beat = "${r>/kind} === 'heartbeat'", dns = "${r>/kind} === 'dns'", typed = "${r>/kind} !== 'heartbeat' && ${r>/kind} !== 'system'", system = "${r>/kind} === 'system'";
	const kinds = ["http", "tls", "tcp", "mail", "dns", "heartbeat", ...((owner.getOwnerComponent()!.getModel("session") as JSONModel).getProperty("/can/system_read") ? ["system"] : [])];
	const at = row?.intervalSeconds ?? 60;
	if (!(await owner.run(async () => {
		const [customers, services, queues] = await Promise.all([partners(), choices("StatusComponents", true, row?.componentId), choices("TicketQueues", true, row?.queueId)]);
		fields = [
			{ name: "name", group: "itm.mon.g.what", label: "name", required: true, maxLength: 100 },
			...(row ? [] : [{ name: "kind", label: "itm.mon.kind", type: "select" as const, options: enumOptions(owner, "itm.mon.kind.", kinds) }]),
			{ name: "target", label: "itm.mon.target", required: true, maxLength: 1000, hint: "itm.mon.targetHint", visible: typed }, { name: "part", label: "itm.mon.part", type: "select", options: enumOptions(owner, "itm.mon.part.", ["application", "mail", "backup"]), visible: system },
			{ name: "recordType", label: "itm.mon.record", type: "select", options: ["A", "AAAA", "CNAME", "MX", "NS", "TXT"].map((key) => ({ key, text: key })), visible: dns }, { name: "record", label: "itm.mon.recordValue", maxLength: 200, hint: "itm.mon.recordHint", visible: dns },
			{ name: "interval", label: "itm.mon.interval", type: "select", options: spans(EVERY, row?.kind === "heartbeat" ? 60 : at), visible: net },
			{ name: "beat", label: "itm.mon.beat", type: "select", options: spans(BEATS, row?.kind === "heartbeat" ? at : 86_400), visible: beat }, { name: "graceSeconds", label: "itm.mon.grace", type: "select", options: spans(GRACE, row?.graceSeconds ?? 300), visible: beat },
			{ name: "active", label: "status", type: "check", hint: "itm.mon.activeHint" },
			{ name: "attempts", group: "itm.mon.g.when", label: "itm.mon.attempts", type: "number", visible: net }, { name: "timeoutSeconds", label: "itm.mon.timeout", type: "number", visible: net }, { name: "slowMs", label: "itm.mon.slow", type: "number", hint: "itm.mon.slowHint", visible: net },
			{ name: "expectStatus", label: "itm.mon.expect", maxLength: 100, visible: http }, { name: "mustContain", label: "itm.mon.must", maxLength: 200, visible: http }, { name: "mustNotContain", label: "itm.mon.mustNot", maxLength: 200, visible: http },
			{ name: "jsonPath", label: "itm.mon.jsonPath", maxLength: 200, hint: "itm.mon.jsonHint", visible: http }, { name: "jsonValue", label: "itm.mon.jsonValue", maxLength: 200, visible: http },
			{ name: "method", label: "itm.mon.method", type: "select", options: enumOptions(owner, "itm.mon.method.", ["GET", "HEAD"]), visible: http }, { name: "certDays", label: "itm.mon.certDays", type: "number", visible: `${http} || \${r>/kind} === 'tls' || \${r>/kind} === 'mail'` },
			{ name: "partnerId", group: "itm.mon.g.then", label: "customer", type: "select", options: [{ key: "", text: "–" }, ...customers] }, { name: "openTicket", label: "ticket", type: "check", hint: "itm.mon.openTicket", visible: "!!${r>/partnerId}" }, { name: "queueId", label: "itm.queue", type: "select", options: queues, visible: "!!${r>/partnerId} && ${r>/openTicket}" },
			{ name: "componentId", label: "itm.mon.component", type: "select", options: services }, { name: "publish", label: "itm.statusPage", type: "check", hint: "itm.mon.publish", visible: "!!${r>/componentId}" }, { name: "showResponse", label: "itm.mon.response", type: "check", hint: "itm.mon.showResponse", visible: "!!${r>/componentId} && ${r>/kind} !== 'heartbeat'" }
		];
	}))) return undefined;
	let saved: MonitorRow | undefined;
	const start: Values = { name: "", kind: "http", target: "", active: true, attempts: 2, timeoutSeconds: 10, slowMs: null, expectStatus: "200-399", mustContain: "", mustNotContain: "", method: "GET", certDays: 14, partnerId: "", openTicket: false, queueId: "", componentId: "", publish: false, showResponse: false, graceSeconds: 300, recordType: "A", jsonPath: "", jsonValue: "", ...row, record: row?.kind === "dns" ? row.mustContain : "", part: row?.kind === "system" ? row.target : "application" };
	const data = Object.fromEntries(Object.entries(start).map(([k, v]) => [k, v === null ? "" : typeof v === "number" ? String(v) : v]));
	return await openRecord(owner, {
		title: row?.name ?? owner.text("itm.mon.add"), page: true, fields, extra: [testButton(owner)],
		data: { ...data, interval: String(row && row.kind !== "heartbeat" ? at : 60), beat: String(row?.kind === "heartbeat" ? at : 86_400) },
		save: async (d) => {
			const beats = d.kind === "heartbeat", web = d.kind === "http", named = d.kind === "dns", secure = d.kind === "tls" || d.kind === "mail";
			const body = {
				name: d.name, ...(row ? {} : { kind: d.kind }), active: !!d.active, intervalSeconds: Number(beats ? d.beat : d.interval), partnerId: orNull(d.partnerId), componentId: orNull(d.componentId), openTicket: !!d.partnerId && !!d.openTicket, queueId: d.partnerId && d.openTicket ? orNull(d.queueId) : null, publish: !!d.componentId && !!d.publish, showResponse: !beats && !!d.componentId && !!d.showResponse,
				...(beats ? { graceSeconds: Number(d.graceSeconds) } : { target: d.kind === "system" ? d.part : d.target, attempts: number(d.attempts) ?? 2, timeoutSeconds: number(d.timeoutSeconds) ?? 10, slowMs: number(d.slowMs) }),
				...(web ? { expectStatus: d.expectStatus, mustContain: d.mustContain, mustNotContain: d.mustNotContain, method: d.method, certDays: number(d.certDays) ?? 14, jsonPath: d.jsonPath, jsonValue: d.jsonValue } : {}), ...(named ? { recordType: d.recordType, mustContain: d.record } : {}), ...(secure ? { certDays: number(d.certDays) ?? 14 } : {})
			};
			saved = row ? await request<MonitorRow>("PUT", `${MONITORS}/${row.id}`, body, etag(row.version)) : await request<MonitorRow>("POST", MONITORS, body);
		}
	}) ? saved : undefined;
}
