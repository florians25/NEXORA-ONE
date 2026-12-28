import Button from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type Toolbar from "sap/m/Toolbar";
import { URLHelper } from "sap/m/library";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import type BaseController from "../controller/BaseController";
import { type Field, type Option, openRecord, type Values } from "../controller/RecordDialog";
import { request } from "./Api";
import { type BulkItem, type BulkWords, runBulk } from "./bulk";
import { printLabels } from "./labels";
import type ListSupport from "./ListSupport";
import { Picker, type Row } from "./pick";

const O = "/odata/v4", R = "/api/v1", PDF_LIMIT = 100, NONE: Option = { key: "", text: "–" };
interface Action { id: string; text: string; may: string[]; run: (rows: Row[]) => Promise<unknown> | void }

/**
 * Mehrfachaktionen einer Liste: Auswahl mit „Alle auswählen“ und je Aktion eine Schaltfläche, sobald etwas gewählt ist.
 * Geändert wird immer Eintrag für Eintrag über denselben Weg wie auf der Einzelseite, mit eigener Versionsprüfung.
 */
export class ListBulk {
	private readonly owner: BaseController;
	private readonly list: ListSupport;
	private readonly label: (row: Row) => string;
	private readonly picker: Picker | undefined;

	/** `label` nennt einen Eintrag im Ergebnis; `actions` liefert die möglichen Aktionen, ohne Recht entfallen sie */
	constructor(owner: BaseController, list: ListSupport, label: (row: Row) => string, actions: (bulk: ListBulk) => Action[]) {
		this.owner = owner;
		this.list = list;
		this.label = label;
		const allowed = actions(this).filter((a) => a.may.every((right) => owner.session().permissions.includes(right)));
		(owner.byId("table") as Table).setMode(allowed.length ? "MultiSelect" : "None");
		if (!allowed.length) return;
		// Bei vielen gewählten Zeilen bleiben die Aktionen im Blick
		(owner.byId("table") as Table).setSticky(["HeaderToolbar", "ColumnHeaders"]);
		const buttons = allowed.map((a) => new Button(owner.createId(a.id), { text: owner.text(a.text), visible: false, press: () => void this.start(a) }));
		this.picker = new Picker(owner, list, "toolbar", (count) => buttons.forEach((b) => b.setVisible(count > 0)));
		const toolbar = owner.byId("toolbar") as Toolbar;
		buttons.forEach((b, i) => toolbar.insertContent(b, 2 + i));
	}
	private async start(action: Action) {
		const rows = this.picker!.rows();
		if (rows.length) await action.run(rows);
	}
	/** Führt aus, zeigt das Ergebnis je Eintrag in Worten und lädt die Liste neu */
	async apply(title: string, rows: Row[], action: (item: BulkItem) => Promise<unknown>, words?: BulkWords) {
		await runBulk(this.owner, title, rows.map((r) => ({ id: r.ID, label: this.label(r), etag: r["@odata.etag"] ?? `W/"${String(r.Version)}"` })), action, words);
		this.picker!.clear();
		this.list.refresh();
	}
	/** Ein Wert für alle: erst fragen, dann je Eintrag schreiben */
	set(id: string, text: string, may: string[], field: Field, options: (() => Promise<Option[]> | Option[]) | undefined, first: string, write: (item: BulkItem, value: string) => Promise<unknown>): Action {
		return {
			id, text, may, run: async (rows) => {
				const { owner } = this;
				let choices: Option[] | undefined, value = "";
				if (options && !(await owner.run(async () => { choices = await options(); }))) return;
				const save = (v: Values) => { value = (v.value as string | null) ?? ""; return Promise.resolve(); };
				if (!(await openRecord(owner, {
					title: `${owner.text(text)} (${rows.length})`, data: { value: choices?.some((c) => c.key === first) ? first : choices?.[0]?.key ?? first }, fields: [{ ...field, name: "value", ...(choices ? { options: choices } : {}) }], saveText: owner.text("ls.apply"), save
				}))) return;
				await this.apply(owner.text(text), rows, (item) => write(item, value));
			}
		};
	}
	patch(set: string, field: string) { return (item: BulkItem, value: string) => request("PATCH", `${O}/${set}(${item.id})`, { [field]: field === "Priority" ? Number(value) : value || null }, { "If-Match": item.etag }); }
	ask(question: string, action: string): Promise<boolean> {
		return new Promise((resolve) => MessageBox.confirm(question, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen: string | null) => resolve(chosen === action) }));
	}
	/** Fertige Belege als eine ZIP-Datei; Entwürfe haben noch kein festes PDF */
	pdfs(url: string, may: string, ready: (row: Row) => boolean): Action {
		return {
			id: "bulkPdf", text: "ls.pdfs", may: [may], run: async (rows) => {
				const { owner } = this, final = rows.filter(ready);
				if (!final.length) { MessageBox.information(owner.text("ls.pdfNone")); return; }
				if (final.length > PDF_LIMIT) { MessageToast.show(owner.text("ls.pickLimit", [String(PDF_LIMIT)])); return; }
				if (!(await owner.run(async () => { if (await ensureConfirmed()) URLHelper.redirect(`${url}?ids=${final.map((r) => r.ID).join(",")}`); }))) return;
				if (final.length < rows.length) MessageToast.show(owner.text("ls.pdfSkipped", [String(rows.length - final.length)]));
			}
		};
	}
}

const people = async (set: string): Promise<Option[]> => [NONE, ...(await request<{ value: { ID: string; DisplayName: string }[] }>("GET", `${O}/${set}?$select=ID,DisplayName&$filter=Active%20eq%20true&$orderby=DisplayName`)).value.map((p) => ({ key: p.ID, text: p.DisplayName }))];
const coded = (owner: BaseController, prefix: string, keys: string[]) => () => keys.map((key) => ({ key, text: owner.text(prefix + key) }));
const words = (row: Row, ...names: string[]) => names.map((n) => row[n] as string | null).filter(Boolean).join(" ");
const PRIORITIES = ["1", "2", "3", "4"];

export const partnerActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "Name"), (b) => [
	b.set("bulkStatus", "ls.setStatus", ["partner.write"], { name: "value", label: "status", type: "select" }, coded(owner, "status.", ["active", "blocked", "archived"]), "active", b.patch("BusinessPartners", "Status"))
]);
export const orderActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "Title"), (b) => [
	b.set("bulkLead", "ls.setLead", ["order.write", "order.internal"], { name: "value", label: "order.lead", type: "select" }, () => people("Agents"), owner.session().id, b.patch("ServiceOrders", "LeadID")),
	b.set("bulkPriority", "ls.setPriority", ["order.write", "order.internal"], { name: "value", label: "priority", type: "select" }, coded(owner, "priority.", PRIORITIES), "3", b.patch("ServiceOrders", "Priority"))
]);
export const repairActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "DeviceName"), (b) => {
	const change = (field: string) => (item: BulkItem, value: string) => request("PATCH", `${R}/repairs/${item.id}`, { [field]: field === "priority" ? Number(value) : value || null }, { "If-Match": item.etag });
	return [
		b.set("bulkAssignee", "ls.setAssignee", ["repair.write"], { name: "value", label: "rep.assignee", type: "select" }, () => people("Agents"), owner.session().id, change("assigneeId")),
		b.set("bulkPriority", "ls.setPriority", ["repair.write"], { name: "value", label: "priority", type: "select" }, coded(owner, "priority.", PRIORITIES), "3", change("priority")),
		{ id: "bulkLabels", text: "ls.labels", may: ["repair.read"], run: (rows) => printLabels(owner, "repairs", rows.map((r) => r.ID)) }
	];
});
export const purchaseActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "SupplierName"), (b) => [
	{
		id: "bulkSubmit", text: "pur.po.submit", may: ["purchase.write"], run: async (rows) => {
			if (await b.ask(owner.text("ls.submitAsk", [String(rows.length)]), owner.text("pur.po.submit"))) await b.apply(owner.text("pur.po.submit"), rows, (item) => request("POST", `${R}/purchase/orders/${item.id}/submit`, undefined, { "If-Match": item.etag }));
		}
	},
	b.pdfs(`${R}/purchase/exports/orders`, "purchase.read", (r) => ["ordered", "completed", "cancelled"].includes(r.Status as string))
]);
/** Festschreiben und Storno gibt es hier bewusst nicht: Das bleibt eine Entscheidung je Rechnung. */
export const invoiceActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "Title") || owner.text("fin.noNumber"), (b) => [
	{
		id: "bulkSend", text: "ls.send", may: ["invoice.write"], run: async (rows) => {
			if (await b.ask(owner.text("ls.sendAsk", [String(rows.length)]), owner.text("fin.send")))
				await b.apply(owner.text("ls.send"), rows, (item) => request("POST", `${R}/invoices/${item.id}/send`, { onlyUnsent: true }), { ok: "ls.sent", failed: "ls.notSent", summary: "ls.sentSummary" });
		}
	},
	b.pdfs(`${R}/finance/exports/invoices`, "invoice.internal", (r) => r.Status === "issued")
]);
const ownerAction = (b: ListBulk, set: string, owner: BaseController) => b.set("bulkOwner", "ls.setOwner", ["sales.write"], { name: "value", label: "sal.owner", type: "select" }, () => people("SalesPeople"), owner.session().id, b.patch(set, "OwnerID"));
export const quoteActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "Title"), (b) => [
	ownerAction(b, "SalesDocuments", owner),
	b.set("bulkFollowUp", "ls.setFollowUp", ["sales.write"], { name: "value", label: "sal.followUpOn", type: "date", hint: "ls.followUpHint" }, undefined, "", b.patch("SalesDocuments", "FollowUpOn"))
]);
export const salesOrderActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => words(r, "Number", "Title"), (b) => [ownerAction(b, "SalesDocuments", owner)]);
/** Umwandeln und „verloren“ brauchen Angaben je Lead und bleiben auf der Einzelseite */
export const leadActions = (owner: BaseController, list: ListSupport) => new ListBulk(owner, list, (r) => (r.Company as string) || words(r, "FirstName", "LastName") || String(r.Number), (b) => [
	ownerAction(b, "Leads", owner),
	b.set("bulkStatus", "ls.setStatus", ["sales.write"], { name: "value", label: "status", type: "select" }, coded(owner, "sal.leadStatus.", ["new", "contacted", "qualified"]), "contacted", b.patch("Leads", "Status"))
]);
