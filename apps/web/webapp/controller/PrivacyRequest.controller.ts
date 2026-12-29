import SelectDialog from "sap/m/SelectDialog";
import type { SelectDialog$SearchEvent, SelectDialog$ConfirmEvent } from "sap/m/SelectDialog";
import StandardListItem from "sap/m/StandardListItem";
import JSONModel from "sap/ui/model/json/JSONModel";
import { request } from "../service/Api";
import { download } from "../service/documents";
import { D, P } from "./DocBase";
import type { List, Versioned } from "./FinanceBase";
import { pathSteps } from "../service/shownTab";
import PrivacyCase from "./PrivacyCase";

interface Line { key: string; count: number; treatment: string; reason: string; years: number | null; basis: string }
interface Person { type: "contact" | "user" | "partner"; id: string; name: string; email: string; info: string }
interface Request extends Versioned {
	number: string; kind: string; status: string; personName: string; email: string; description: string; assigneeId: string | null; contactId: string | null; userId: string | null; partnerId: string | null;
	identityStatus: string; extendedOn: string | null; daysLeft: number; erasedAt: string | null; erasure: Line[] | null; exports: { id: string; status: string }[]; person: Record<string, string | null>;
}

/**
 * Betroffenenanfrage: Zuordnung, Identität, Auskunft, Löschung mit Vorschau, Abschluss.
 * @namespace nexora.web.controller
 */
export default class PrivacyRequest extends PrivacyCase<Request> {
	protected path = "requests" as const;
	private poll: ReturnType<typeof setTimeout>;

	onInit() { this.start("privacyRequest", ["requestCard", "personCard"]); }
	protected async extend(x: Request) {
		clearTimeout(this.poll);
		if (x.exports.some((e) => e.status === "queued")) this.poll = setTimeout(() => { if (this.getView()?.getDomRef()?.getClientRects().length) void this.load(); }, 2000);
		const known = !!(x.contactId || x.userId || x.partnerId || x.email), open = x.status === "open";
		const lines = x.erasure ?? (open && known ? (await request<List<Line>>("GET", `${P}/requests/${x.id}/preview`)).value : []);
		const checked = x.identityStatus === "verified", worked = x.erasedAt || x.exports.length > 0, ended = !open && x.status !== "answered";
		return {
			steps: ended ? pathSteps(this, "doc.requestStatus.", ["open", x.status], 1, [], "ended")
				: pathSteps(this, "mc.request.", ["received", "identity", "work", "answered"], !open ? 3 : worked ? 2 : checked ? 1 : 0, [...(checked ? [] : ["identity"]), ...(worked ? [] : ["work"])], open ? "current" : "done"),
			lines, known, unassigned: open && !(x.contactId || x.userId || x.partnerId), person: [x.person.contact, x.person.user, x.person.partner].filter(Boolean).join(", "), nothing: open && known && !lines.length,
			mayExtend: open && !x.extendedOn && x.daysLeft >= 0, ready: open && known && x.identityStatus === "verified", mayErase: open && known && x.identityStatus === "verified" && x.kind === "erasure" && !x.erasedAt
		};
	}
	onEdit() {
		const x = this.current();
		void (async () => {
			let people: { key: string; text: string }[] = [];
			if (!(await this.run(async () => { people = await this.people(); }))) return;
			this.step({
				title: this.text("doc.editRequest"), data: { personName: x.personName, email: x.email, assigneeId: x.assigneeId ?? "", description: x.description },
				fields: [{ name: "personName", label: "doc.personName", required: true }, { name: "email", label: "email" }, { name: "assigneeId", label: "assignee", type: "select", options: people }, { name: "description", label: "description", type: "area", maxLength: 5000 }],
				save: (v) => this.change({ personName: v.personName, email: v.email ?? "", assigneeId: (v.assigneeId as string) || null, description: v.description ?? "" })
			});
		})();
	}
	/** Person im Bestand suchen; eine neue Zuordnung verlangt eine neue Identitätsprüfung */
	onAssign() {
		const x = this.current(), model = new JSONModel({ value: [] });
		let latest = 0;
		const search = (q: string) => {
			const turn = ++latest;
			if (q.trim().length > 1) void this.run(async () => { const found = await request<List<Person>>("GET", `${P}/persons?q=${encodeURIComponent(q.trim())}`); if (turn === latest) model.setData(found); });
		};
		const dialog: SelectDialog = new SelectDialog({
			title: this.text("doc.assignPerson"), noDataText: this.text("doc.noPersons"), liveChange: () => {}, search: (event: SelectDialog$SearchEvent) => search(event.getParameter("value") ?? ""),
			items: { path: "/value", templateShareable: false, template: new StandardListItem({ title: "{name}", description: "{email}", info: "{info}" }) },
			confirm: (event: SelectDialog$ConfirmEvent) => {
				const p = event.getParameter("selectedItem")!.getBindingContext()!.getObject() as Person;
				void this.run(() => this.change({ [`${p.type}Id`]: p.id, ...(p.email && !x.email ? { email: p.email } : {}) })).then(() => this.load());
				dialog.destroy();
			},
			cancel: () => dialog.destroy()
		});
		dialog.setModel(model);
		this.getView()!.addDependent(dialog);
		dialog.open(x.personName);
		search(x.personName);
	}
	onUnassign() { void this.run(() => this.change({ contactId: null, userId: null, partnerId: null })).then(() => this.load()); }
	onIdentity() {
		this.step({
			title: this.text("doc.checkIdentity"), data: { hint: this.text("doc.identityHint"), status: "verified", method: "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "status", label: "doc.resultLabel", type: "select", required: true, options: this.options("doc.identity.", ["verified", "doubtful"]) }, { name: "method", label: "doc.method", type: "area", required: true, maxLength: 500 }],
			save: (v) => this.post("identity", { status: v.status, method: v.method })
		});
	}
	onExtend() {
		this.step({
			title: this.text("doc.extend"), data: { hint: this.text("doc.extendHint"), months: "1", reason: "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "months", label: "doc.months", type: "select", required: true, options: [{ key: "1", text: "1" }, { key: "2", text: "2" }] }, { name: "reason", label: "fin.reason", type: "area", required: true, maxLength: 1000 }],
			save: (v) => this.post("extend", { months: Number(v.months), reason: v.reason })
		});
	}
	onExport() { void this.run(() => this.post("export")).then(() => this.load()); }
	onDownloadExport(event: { getSource(): unknown }) { download(`${D}/exports/${this.row<Versioned>(event, "d").id}/content`); }
	onErase() {
		const x = this.current();
		this.step({
			title: this.text("doc.erase"), saveText: this.text("doc.erase"), data: { hint: this.text("doc.eraseHint", [x.number]), confirm: "" }, fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "confirm", label: "doc.confirmNumber", required: true, maxLength: 40 }],
			save: (v) => this.post("erase", { confirm: v.confirm })
		});
	}
	onClose() {
		this.step({
			title: this.text("doc.closeCase"), data: { status: "answered", answer: "" }, saveText: this.text("doc.closeCase"),
			fields: [{ name: "status", label: "doc.resultLabel", type: "select", required: true, options: this.options("doc.requestStatus.", ["answered", "rejected", "withdrawn"]) }, { name: "answer", label: "doc.answer", type: "area", required: true, maxLength: 5000 }],
			save: (v) => this.post("close", { status: v.status, answer: v.answer })
		});
	}
	onExit() { clearTimeout(this.poll); }
}
