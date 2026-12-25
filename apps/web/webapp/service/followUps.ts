import type BaseController from "../controller/BaseController";
import { openRecord, toInstant, toLocal, type Field, type Option } from "../controller/RecordDialog";
import { request } from "./Api";
import { berlinDay } from "./dates";

const D = "/api/v1/desk/follow-ups";
export interface FollowUp {
	id: string; version: number; kind: "callback" | "reminder"; subject: string; phone: string; person: string; dueAt: string; status: "open" | "done" | "cancelled"; attempts: number; result: string; closedAt: string | null; closedByName: string;
	assigneeId: string | null; assigneeName: string | null; partnerId: string | null; partnerName: string | null; contactId: string | null; taskId: string | null; taskNumber: string | null; taskTitle: string | null; overdue: boolean;
}
export interface FollowUpStart { kind?: "callback" | "reminder"; phone?: string; person?: string; partnerId?: string; contactId?: string | null; taskId?: string }
const match = (f: FollowUp) => ({ "If-Match": `W/"${f.version}"` });
/** Ortszeit für Eingabefelder, in `minutes` Minuten */
export const localIn = (minutes: number) => toLocal(Date.now() + minutes * 60_000);

/** Rückrufe und Wiedervorlagen: dieselben Dialoge in der Telefonannahme und am Ticket. */
export default class FollowUps {
	private readonly owner: BaseController;
	private agents: Option[] | undefined;
	constructor(owner: BaseController) { this.owner = owner; }

	private async team(): Promise<Option[]> {
		return this.agents ??= [{ key: "", text: this.owner.text("dsk.anyone") }, ...(await request<{ value: { ID: string; DisplayName: string }[] }>("GET", "/odata/v4/Agents?$select=ID,DisplayName&$filter=Active eq true&$orderby=DisplayName")).value.map((a) => ({ key: a.ID, text: a.DisplayName }))];
	}

	/** Neu anlegen oder ändern; true, wenn gespeichert wurde */
	async edit(old: FollowUp | undefined, start: FollowUpStart = {}): Promise<boolean> {
		let team: Option[] = [];
		if (!(await this.owner.run(async () => { team = await this.team(); }))) return false;
		const text = (key: string) => this.owner.text(key), callback = "${r>/kind} === 'callback'";
		const fields: Field[] = [
			...(old ? [] : [{ name: "kind", label: "dsk.kind", type: "select", options: ["callback", "reminder"].map((key) => ({ key, text: text(`dsk.kind.${key}`) })) } satisfies Field]),
			{ name: "subject", label: "dsk.subject", required: true, maxLength: 200 }, { name: "dueAt", label: "dsk.due", type: "datetime", required: true },
			{ name: "phone", label: "dsk.number", required: true, maxLength: 50, visible: callback }, { name: "person", label: "dsk.person", maxLength: 200, visible: callback },
			{ name: "assigneeId", label: "assignee", type: "select", options: team }
		];
		return openRecord(this.owner, {
			title: text(old ? "dsk.editFollowUp" : "dsk.addFollowUp"), fields,
			data: { kind: old?.kind ?? start.kind ?? "reminder", subject: old?.subject ?? "", dueAt: old ? toLocal(old.dueAt) : `${berlinDay(1)}T09:00`, phone: old?.phone ?? start.phone ?? "", person: old?.person ?? start.person ?? "", assigneeId: old ? old.assigneeId ?? "" : this.owner.session().id },
			save: (v) => {
				const body = { subject: v.subject, dueAt: toInstant(v.dueAt), assigneeId: v.assigneeId || null, ...(v.kind === "callback" ? { phone: v.phone, person: v.person } : {}) };
				return old ? request("PATCH", `${D}/${old.id}`, body, match(old)) : request("POST", D, { kind: v.kind, ...body, partnerId: start.partnerId ?? null, contactId: start.contactId ?? null, taskId: start.taskId ?? null });
			}
		});
	}
	/** Nicht erreicht: Versuch festhalten und neu terminieren */
	missed(f: FollowUp): Promise<boolean> {
		return openRecord(this.owner, {
			title: this.owner.text("dsk.missed"), fields: [{ name: "dueAt", label: "dsk.nextTry", type: "datetime", required: true }, { name: "note", label: "dsk.note", type: "area" }],
			data: { dueAt: localIn(120), note: "" }, save: (v) => request("POST", `${D}/${f.id}/attempt`, { callId: crypto.randomUUID(), dueAt: toInstant(v.dueAt), note: v.note }, match(f))
		});
	}
	close(f: FollowUp, status: "done" | "cancelled"): Promise<boolean> {
		return openRecord(this.owner, {
			title: this.owner.text(status === "done" ? "dsk.finish" : "dsk.discard"), fields: [{ name: "result", label: "dsk.result", type: "area" }], data: { result: "" },
			saveText: this.owner.text(status === "done" ? "dsk.finish" : "dsk.discard"), save: (v) => request("POST", `${D}/${f.id}/close`, { status, result: v.result }, match(f))
		});
	}
}
