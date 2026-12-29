import MessageToast from "sap/m/MessageToast";
import type { Button$PressEvent } from "sap/m/Button";
import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type Control from "sap/ui/core/Control";
import JSONModel from "sap/ui/model/json/JSONModel";
import { monthText } from "../model/communicationFormatter";
import formatter from "../model/formatter";
import type { SupplierMail } from "../model/supplyTypes";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { download } from "../service/documents";
import { mailState } from "../service/SupplyMail";
import { newId } from "../service/Timer";
import { sendAnyway } from "../service/undeliverable";
import type BaseController from "./BaseController";
import { fromMinutes, toMinutes } from "./ContractBase";
import { openRecord, type Field } from "./RecordDialog";

const R = "/api/v1";
interface Row { id: string | null; version: number | null; day: string; person: string; from: string | null; to: string | null; reference: string; activity: string; description: string; workMinutes: number; travelMinutes: number; reviewed: boolean }
type Sent = SupplierMail & { number: string };
interface Sheet { value: Row[]; totals: { workMinutes: number; travelMinutes: number }; unreviewed: number; running: number; sent: Sent[]; recipient: string; person: string; reminder: boolean; due: string | null; version: number }

const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** Arbeitszeitblatt der Kundenakte: ein Monat, seine Zeiten, eigene Einträge, PDF und Versand. */
export default class PartnerTimes {
	readonly model = new JSONModel({ month: berlinDay().slice(0, 7), value: [], sent: [], hint: "", total: "", reminder: false, due: null, dueText: "" });
	private readonly host: BaseController;
	private id = "";

	constructor(host: BaseController) {
		this.host = host;
		host.getView()!.setModel(this.model, "ts");
	}
	private get month() { return this.model.getProperty("/month") as string; }
	private get url() { return `${R}/partners/${this.id}/time-sheet`; }

	async load(id: string) {
		this.id = id;
		if (!/^[0-9a-f-]{36}$/i.test(id)) return;
		const month = this.month;
		try {
			const sheet = await request<Sheet>("GET", `${this.url}?month=${month}`);
			if (id !== this.id || month !== this.month) return;
			const t = sheet.totals, hints = [...(sheet.unreviewed ? [this.host.text("ts.unreviewed", [String(sheet.unreviewed)])] : []), ...(sheet.running ? [this.host.text("ts.running", [String(sheet.running)])] : [])];
			this.model.setData({ ...sheet, sent: sheet.sent.map((s) => ({ ...s, ...mailState(this.host, s), line: `${formatter.dateTime(s.createdAt)} · ${s.recipient}` })), month, dueText: sheet.due ? this.host.text("ts.due", [monthText(sheet.due)]) : "", hint: hints.join(" "), total: this.host.text("ts.total", [clock(t.workMinutes), clock(t.travelMinutes)]) });
		} catch (e) { if ((e as { status?: number }).status !== 404) this.host.showError(e); }
	}
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) void this.load(this.id); }); }
	private row<T>(event: { getSource(): unknown }) { return (event.getSource() as Control).getBindingContext("ts")!.getObject() as T; }

	hours = (minutes: number) => (minutes ? clock(minutes) : "–");
	span = (from: string | null, to: string | null) => (from && to ? `${from} – ${to}` : "–");
	titleOf = (reference: string, activity: string, description: string) => [reference, activity].filter(Boolean).join(" · ") || description;
	noteOf = (id: string | null, reference: string, activity: string, description: string) => (id ? this.host.text("ts.manual") : reference || activity ? description : "");

	onMonth = () => { if (/^20\d\d-(0[1-9]|1[0-2])$/.test(this.month)) void this.load(this.id); };
	private step(by: number) {
		const [y, m] = this.month.split("-").map(Number) as [number, number], d = new Date(Date.UTC(y, m - 1 + by, 1));
		this.model.setProperty("/month", d.toISOString().slice(0, 7));
		void this.load(this.id);
	}
	onPrevious = () => this.step(-1);
	onNext = () => this.step(1);
	onDue = () => { this.model.setProperty("/month", this.model.getProperty("/due")); void this.load(this.id); };
	onReminder = async (event: CheckBox$SelectEvent) => {
		const active = event.getParameter("selected")!, box = event.getSource();
		this.model.setProperty("/saving", true); // ein zweiter Klick träfe sonst noch die alte Fassung
		try {
			await request("PUT", `${this.url}/reminder`, { active }, { "If-Match": `W/"${this.model.getProperty("/version")}"` });
			MessageToast.show(this.host.text(active ? "ts.reminderOn" : "ts.reminderOff"));
			// Die Fassung des Geschäftspartners hat sich geändert; die Kopfdaten müssen sie kennen
			this.host.getView()!.getElementBinding()?.refresh();
		} catch (e) { box.setSelected(!active); this.host.showError(e); }
		await this.load(this.id);
		this.model.setProperty("/saving", false);
	};
	onPdf = () => download(`${this.url}/pdf?month=${this.month}`);
	onSentPdf = (event: Button$PressEvent) => download(`${R}/time-sheets/${this.row<Sent>(event).id}/pdf`);

	onAdd = () => this.edit();
	onEdit = (event: Button$PressEvent) => this.edit(this.row<Row>(event));
	private edit(row?: Row) {
		const today = berlinDay(), fields: Field[] = [
			{ name: "day", label: "time.day", type: "date", required: true }, { name: "person", label: "ts.person" }, { name: "description", label: "ts.what", type: "area", required: true },
			{ name: "workMinutes", label: "ts.work", type: "number", required: true, hint: "ma.effort", group: "ma.g.time" }, { name: "travelMinutes", label: "ts.travel", type: "number", hint: "ma.effort" },
			{ name: "from", label: "ts.from", hint: "ts.clockHint", maxLength: 5 }, { name: "to", label: "ts.to", hint: "ts.clockHint", maxLength: 5 }
		];
		const time = (value: unknown, target: string) => {
			const text = String(value ?? "").trim(), hit = /^(\d{1,2})[:.](\d\d)$/.exec(text);
			if (!text) return null;
			if (!hit || Number(hit[1]) > 23 || Number(hit[2]) > 59) throw new ApiError(422, "VALIDATION", this.host.text("pur.checkInput"), [{ code: "FORMAT", target, message: this.host.text("ts.clockHint") }]);
			return `${hit[1]!.padStart(2, "0")}:${hit[2]!}`;
		};
		this.after(openRecord(this.host, {
			title: this.host.text(row ? "ts.edit" : "ts.add"), wide: true, fields,
			data: {
				day: row?.day ?? (today.startsWith(this.month) ? today : `${this.month}-01`), person: row?.person ?? this.model.getProperty("/person"), description: row?.description ?? "",
				workMinutes: row ? fromMinutes(String(row.workMinutes)) : "", travelMinutes: row?.travelMinutes ? fromMinutes(String(row.travelMinutes)) : "", from: row?.from ?? "", to: row?.to ?? ""
			},
			save: (v) => {
				const number = (value: unknown, target: string) => {
					const n = String(value ?? "").trim() ? Number(toMinutes(value)) : 0;
					if (!Number.isInteger(n) || n < 0) throw new ApiError(422, "VALIDATION", this.host.text("pur.checkInput"), [{ code: "FORMAT", target, message: this.host.text("prj.effortHint") }]);
					return n;
				};
				const body = { day: v.day, person: v.person, description: v.description, workMinutes: number(v.workMinutes, "workMinutes"), travelMinutes: number(v.travelMinutes, "travelMinutes"), from: time(v.from, "from"), to: time(v.to, "to") };
				if (!v.day || !String(v.description).trim() || !(body.workMinutes + body.travelMinutes)) throw new ApiError(422, "VALIDATION", this.host.text("pur.checkInput"), [
					...(v.day ? [] : ["day"]), ...(String(v.description).trim() ? [] : ["description"]), ...(body.workMinutes + body.travelMinutes ? [] : ["workMinutes"])].map((target) => ({ code: "REQUIRED", target, message: this.host.text("pur.required") })));
				return row ? request("PUT", `${R}/time-sheet-lines/${row.id}`, body, { "If-Match": `W/"${row.version}"` }) : request("POST", `${this.url}/lines`, body);
			},
			...(row ? { remove: { text: this.host.text("delete"), action: () => request("DELETE", `${R}/time-sheet-lines/${row.id}`, undefined, { "If-Match": `W/"${row.version}"` }) } } : {})
		}));
	}
	onSend = () => {
		const operationId = newId(), hint = this.model.getProperty("/hint") as string;
		let status = "";
		this.after(openRecord(this.host, {
			title: `${this.host.text("ts.title")} ${this.month.split("-").reverse().join(".")}`, saveText: this.host.text("pur.mail.sendNow"), data: { recipient: this.model.getProperty("/recipient"), message: "", hint },
			fields: [...(hint ? [{ name: "hint", label: "fin.important", type: "strip" as const }] : []), { name: "recipient", label: "pur.mail.recipient", required: true, maxLength: 254 }, { name: "message", label: "pur.mail.message", type: "area", maxLength: 2000 }],
			save: async (v) => {
				if (!(v.recipient as string).trim()) throw new ApiError(422, "VALIDATION", this.host.text("pur.checkInput"), [{ code: "REQUIRED", target: "recipient", message: this.host.text("pur.required") }]);
				({ status } = await sendAnyway(this.host, (confirm) => request<{ status: string }>("POST", `${this.url}/mail`, { operationId, month: this.month, recipient: v.recipient, message: v.message, ...confirm })));
			}
		}).then((ok) => {
			if (ok) MessageToast.show(this.host.text(status === "recorded" ? "fin.mailRecorded" : status === "suppressed" ? "pur.mail.suppressed" : "fin.mailQueued"));
			return ok;
		}));
	};
}
