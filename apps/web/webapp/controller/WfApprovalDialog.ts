import Button from "sap/m/Button";
import Label from "sap/m/Label";
import Link from "sap/m/Link";
import ObjectStatus from "sap/m/ObjectStatus";
import TextArea from "sap/m/TextArea";
import VBox from "sap/m/VBox";
import formatter from "../model/formatter";
import wf from "../model/workflowFormatter";
import { request } from "../service/Api";
import { etag, plain } from "../service/itsmTools";
import type BaseController from "./BaseController";
import Dialog from "sap/m/Dialog";

export interface Approval { id: string; version: number; object: string; recordId: string; number: string; title: string; value: string | null; measure: string; requesterId: string | null; requesterName: string; status: string; createdAt: string; runId: string | null; policyName: string; stageName: string | null; stagePosition: number | null; dueAt: string | null; stages: number; canDecide: boolean }
interface StageRow { name: string; status: string; dueAt: string | null; escalatedAt: string | null; deciders: string[]; approved: boolean | null; userName: string | null; onBehalfName: string | null; note: string | null; decidedAt: string | null }
export type ApprovalDetail = Omit<Approval, "stages"> & { stages: StageRow[] };

/** Stufen einer Anfrage als lesbare Zeilen */
export function stageList(owner: BaseController, stages: StageRow[]) {
	const t = (key: string, args?: string[]) => owner.text(key, args);
	return new VBox({ renderType: "Bare", items: stages.map((s, i) => new VBox({ renderType: "Bare", items: [
		new ObjectStatus({ title: `${i + 1}. ${s.name.replace(/[{}\\]/g, "")}`, text: t(`wf.stageStatus.${s.status}`), state: wf.state(s.status === "active" ? "pending" : s.status) }),
		plain([
			s.userName && t(s.onBehalfName ? "wf.decidedFor" : "wf.decidedBy", [s.userName, formatter.dateTime(s.decidedAt), s.onBehalfName ?? ""]), s.status === "active" && `${t("wf.deciders")}: ${s.deciders.join(", ") || "–"}`,
			s.status === "active" && s.dueAt && t("wf.until", [formatter.dateTime(s.dueAt)]), s.escalatedAt && t("wf.escalatedAt", [formatter.dateTime(s.escalatedAt)]), s.note
		].filter(Boolean).join("\n"), "nxMuted")
	] }).addStyleClass("wfStage")) }).addStyleClass("nxStack");
}

/** Anfrage ansehen und entscheiden. Löst mit true auf, wenn sich etwas geändert hat. */
export function approvalDialog(owner: BaseController, id: string): Promise<boolean> {
	return new Promise((resolve) => {
		let changed = false;
		void owner.run(async () => {
			const a = await request<ApprovalDetail>("GET", `/api/v1/approvals/${id}`), t = (key: string) => owner.text(key);
			const note: TextArea = new TextArea({ width: "100%", rows: 3, maxLength: 2000, liveChange: () => { note.setValueState("None"); } }), act = async (path: string, body?: object) => { if (await owner.run(() => request("POST", `/api/v1/approvals/${id}/${path}`, body, etag(a.version)), dialog)) { changed = true; dialog.close(); } };
			const decide = (approved: boolean) => {
				if (!approved && !note.getValue().trim()) { note.setValueState("Error").setValueStateText(t("wf.reasonNeeded")); note.focus(); return; }
				void act("decision", { approved, note: note.getValue().trim() });
			};
			const pending = a.status === "pending", withdraw = pending && (a.requesterId === owner.session().id || owner.session().permissions.includes("workflow.write"));
			const dialog: Dialog = new Dialog({
				title: t("wf.request"), contentWidth: "42rem", afterClose: () => { dialog.destroy(); resolve(changed); },
				content: [new VBox({ renderType: "Bare", items: [
					plain(a.title, "wfRequest"), new Link({ text: `${t("wf.openRecord")} ${a.number}`, press: () => { dialog.close(); owner.router().navTo(wf.route(a.object), { id: a.recordId }); } }),
					plain([a.value && wf.value(a.value, a.measure), `${t("wf.requestedBy")}: ${a.requesterName}, ${formatter.dateTime(a.createdAt)}`, a.policyName].filter(Boolean).join(" · "), "nxMuted"), stageList(owner, a.stages),
					...(a.canDecide ? [new VBox({ renderType: "Bare", items: [new Label({ text: t("wf.reason"), labelFor: note }), note] })] : [])
				] }).addStyleClass("nxStack sapUiSmallMargin")],
				buttons: [
					...(a.canDecide ? [new Button({ text: t("wf.approve"), type: "Accept", press: () => decide(true) }), new Button({ text: t("wf.reject"), type: "Reject", press: () => decide(false) })] : []),
					...(withdraw ? [new Button({ text: t("wf.withdraw"), press: () => void act("cancel") })] : []), new Button({ text: t("close"), press: () => dialog.close() })
				]
			});
			owner.getView()!.addDependent(dialog);
			dialog.open();
		}).then((ok) => { if (!ok && !changed) resolve(false); });
	});
}
