import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import HashChanger from "sap/ui/core/routing/HashChanger";
import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import type ObjectPageSection from "sap/uxap/ObjectPageSection";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import type BaseController from "../controller/BaseController";
import FilePreview from "../control/FilePreview";
import { openRecord, type Field, type Values } from "../controller/RecordDialog";
import docFormatter from "../model/docFormatter";
import { request } from "./Api";
import { berlinDay } from "./dates";

const D = "/api/v1/documents";
export interface FileRow { source: string; id: string; fileId: string; title: string; number: string; fileName: string; mimeType: string; refType: string | null; refId: string | null }
export interface DocumentPage { count: number; skip: number; value: FileRow[] }

/** Seite zum Vorgang einer Datei; `#` steht für die Kennung. Ohne Kennung führt der Weg zur Liste. */
const ROUTES: Record<string, string> = {
	asset: "assets/#", contract: "contracts/#", project: "projects/#", repair: "workshop/repairs/#", service_order: "orders/#", ticket: "tickets/#", invoice: "finance/invoices/#", delivery: "stock/deliveries/#", purchase_order: "purchase/orders/#", supplier_invoice: "purchase/invoices/#",
	quote: "quotes/#", order: "sales-orders/#", einvoice_inbound: "finance/e-invoices?id=#", dunning: "finance/dunning", bank_statement: "finance/bank", payment_run: "finance/payment-runs", supplier_inquiry: "purchase/inquiries/#", receipt: "finance/quick?tab=receipts&id=#"
};
export function openObject(type: string | null, id: string | null) { if (type && id && ROUTES[type]) HashChanger.getInstance().setHash(ROUTES[type].replace("#", id)); }
export const fileUrl = (f: Pick<FileRow, "source" | "fileId">) => `${D}/files/${f.source}/${f.fileId}/content`;

/** PDF und Bilder in der eigenen Oberfläche ansehen */
export function preview(owner: BaseController, file: Pick<FileRow, "title" | "fileName" | "mimeType">, url: string) {
	const title = file.title || file.fileName;
	const dialog: Dialog = new Dialog({
		title, contentWidth: "64rem", contentHeight: "80%", resizable: true, draggable: true,
		content: [new FilePreview({ src: `${url}?inline=true`, mimeType: file.mimeType, label: title } as object)],
		buttons: [
			new Button({ text: owner.text("doc.download"), icon: "sap-icon://download", press: () => download(url) }),
			new Button({ text: owner.text("close"), press: () => dialog.close() })
		],
		afterClose: () => dialog.destroy()
	});
	owner.getView()!.addDependent(dialog);
	dialog.open();
}
/** Exporte und Zahlungsdateien verlangen eine frische Bestätigung; der Browser könnte sie bei einem Download nicht nachholen. */
const GUARDED = /\/files\/payment_run\/|\/exports\//;
/** Der Server liefert die Datei als Anhang; die Seite bleibt stehen. */
export function download(url: string) {
	const start = () => { const a = document.createElement("a"); a.href = url; a.download = ""; a.click(); };
	if (GUARDED.test(url)) ensureConfirmed().then((ok) => { if (ok) start(); }, (e: Error) => MessageBox.error(e.message)); else start();
}

function pickFile(): Promise<File | undefined> {
	return new Promise((done) => {
		const field = Object.assign(document.createElement("input"), { type: "file" });
		field.addEventListener("change", () => done(field.files?.[0]));
		field.addEventListener("cancel", () => done(undefined));
		field.click();
	});
}
/** Prüft die Größe vor der Übertragung; die Grenze setzt der Server. */
async function chooseFile(owner: BaseController): Promise<File | undefined> {
	const file = await pickFile();
	if (!file) return undefined;
	const { maxBytes } = await request<{ maxBytes: number }>("GET", `${D}/overview`);
	if (file.size <= maxBytes) return file;
	MessageBox.error(owner.text("doc.tooLarge", [docFormatter.size(maxBytes)]));
	return undefined;
}
const send = (id: string, file: File, note = "") => request("POST", `${D}/${id}/versions?${new URLSearchParams({ fileName: file.name, ...(note ? { note } : {}) }).toString()}`, file, { "Content-Type": "application/octet-stream" });

export const keywords = (value: unknown) => String(value ?? "").split(",").map((k) => k.trim()).filter(Boolean);
export function documentFields(owner: BaseController, classes: { key: string; text: string }[], partner: boolean): Field[] {
	return [
		{ name: "title", group: "mc.g.file", label: "doc.title", required: true }, { name: "classKey", label: "doc.class", type: "select", required: true, options: classes },
		...(partner ? [{ name: "partnerId", label: "customer", type: "partner" as const }] : []),
		{ name: "documentDate", group: "mc.g.dates", label: "doc.date", type: "date", required: true }, { name: "retentionFrom", label: "doc.retentionFrom", type: "date" },
		{ name: "visibility", label: "doc.visibility", type: "select", options: ["internal", "customer"].map((key) => ({ key, text: owner.text(`doc.visibility.${key}`) })) },
		{ name: "keywords", group: "mc.g.more", label: "doc.keywords", hint: "doc.keywordsHint", maxLength: 500 }, { name: "description", label: "description", type: "area", maxLength: 5000 }
	];
}
export const documentBody = (v: Values) => ({
	title: v.title, classKey: v.classKey, partnerId: (v.partnerId as string) || null, documentDate: v.documentDate, retentionFrom: (v.retentionFrom as string) || null, visibility: v.visibility, description: v.description ?? "", keywords: keywords(v.keywords)
});

/** Datei wählen, Angaben erfassen, ablegen. Schlägt die Übertragung fehl, bleibt kein leerer Eintrag zurück. */
export async function newDocument(owner: BaseController, partnerId: string | null, link?: { type: string; id: string }): Promise<string | undefined> {
	let file: File | undefined, classes: { key: string; text: string }[] = [], id: string | undefined;
	const ready = await owner.run(async () => {
		file = await chooseFile(owner);
		if (file) classes = (await request<{ classes: { key: string; name: string; active: boolean }[] }>("GET", `${D}/overview`)).classes.filter((c) => c.active).map((c) => ({ key: c.key, text: c.name }));
	});
	if (!ready || !file) return undefined;
	const chosen = file;
	const saved = await openRecord(owner, {
		title: owner.text("doc.new"), saveText: owner.text("doc.store"), fields: documentFields(owner, classes, !partnerId),
		data: { title: chosen.name.replace(/\.[^.]+$/, ""), classKey: link?.type === "asset" ? "technical" : link?.type === "contract" ? "contract" : "general", documentDate: berlinDay(), retentionFrom: "", visibility: "internal", keywords: "", description: "", partnerId },
		save: async (v) => {
			const record = await request<{ id: string }>("POST", D, { ...documentBody(v), partnerId: partnerId ?? ((v.partnerId as string) || null), ...(link ? { link } : {}) });
			try { await send(record.id, chosen); } catch (e) { await request("DELETE", `${D}/${record.id}`).catch(() => {}); throw e; }
			id = record.id;
		}
	});
	if (saved) MessageToast.show(owner.text("doc.stored"));
	return saved ? id : undefined;
}
/** Datei ohne weitere Angaben ablegen, wenn Art, Titel und Geschäftspartner schon feststehen */
export async function quickDocument(owner: BaseController, x: { title: string; classKey: string; partnerId: string; link: { type: string; id: string } }): Promise<boolean> {
	let stored = false;
	await owner.run(async () => {
		const file = await chooseFile(owner);
		if (!file) return;
		const { id } = await request<{ id: string }>("POST", D, { ...x, visibility: "internal" });
		try { await send(id, file); } catch (e) { await request("DELETE", `${D}/${id}`).catch(() => {}); throw e; }
		stored = true;
	});
	if (stored) MessageToast.show(owner.text("doc.stored"));
	return stored;
}
export async function newVersion(owner: BaseController, id: string): Promise<boolean> {
	let file: File | undefined;
	if (!(await owner.run(async () => { file = await chooseFile(owner); })) || !file) return false;
	const chosen = file;
	return openRecord(owner, { title: owner.text("doc.newVersion"), saveText: owner.text("doc.store"), data: { hint: owner.text("doc.versionHint", [chosen.name]), note: "" }, fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "note", label: "doc.versionNote", maxLength: 500 }], save: (v) => send(id, chosen, v.note as string) });
}

// ── Abschnitt „Dokumente“ auf Objektseiten ──

interface Section { type: string; id: string; partnerId: () => string | null }
const sections = new WeakMap<BaseController, Section>();
const allowed = (owner: BaseController) => owner.session().permissions.includes("document.read");

/** Seiten mit Reitern statt Abschnitten haben einen Platz `filesHost`; dorthin kommt nur der Inhalt des Abschnitts. */
export function addToFiles(owner: BaseController, section: ObjectPageSection): boolean {
	const host = owner.byId("filesHost") as VBox | undefined;
	if (!host) return false;
	for (const part of section.getSubSections()) for (const block of part.removeAllBlocks() as unknown as Control[]) host.addItem(block);
	section.destroy();
	return true;
}
/** Hängt den Abschnitt an eine Objektseite, `back` Abschnitte vor das Ende; geladen wird er danach mit `loadDocumentSection`. */
export async function addDocumentSection(owner: BaseController, back = 0) {
	if (!allowed(owner)) return;
	owner.setJson("docs", { value: [], count: 0, loading: true });
	const section = await owner.loadFragment({ name: "nexora.web.fragment.DocSection", addToDependents: false }) as ObjectPageSection;
	if (addToFiles(owner, section)) return;
	const page = owner.byId("page") as ObjectPageLayout;
	page.insertSection(section, page.getSections().length - back);
}
/** `type` ist ein verknüpfbarer Typ oder "partner" für alle Dateien eines Kunden. */
export async function loadDocumentSection(owner: BaseController, type: string, id: string, partnerId: () => string | null) {
	if (!allowed(owner) || !/^[0-9a-f-]{36}$/i.test(id)) return;
	sections.set(owner, { type, id, partnerId });
	const model = owner.json("docs");
	model.setProperty("/loading", true);
	await owner.run(async () => {
		const page = await request<DocumentPage>("GET", `${D}?${type === "partner" ? "partnerId" : "objectId"}=${id}`);
		if (sections.get(owner)?.id === id) owner.patch(model, { value: page.value.slice(0, 10), count: page.count });
	});
	model.setProperty("/loading", false);
}
const rowOf = (event: { getSource(): unknown }) => (event.getSource() as Control).getBindingContext("docs")!.getObject() as FileRow;
export function onSectionAdd(owner: BaseController) {
	const s = sections.get(owner);
	if (s) void newDocument(owner, s.partnerId(), s.type === "partner" ? undefined : { type: s.type, id: s.id }).then((id) => { if (id) void loadDocumentSection(owner, s.type, s.id, s.partnerId); });
}
export function onSectionAll(owner: BaseController) { const s = sections.get(owner); if (s) HashChanger.getInstance().setHash(`documents?${s.type === "partner" ? "partnerId" : "objectId"}=${s.id}`); }
export function onSectionPreview(owner: BaseController, event: { getSource(): unknown }) { const f = rowOf(event); preview(owner, f, fileUrl(f)); }
export function onSectionDownload(event: { getSource(): unknown }) { download(fileUrl(rowOf(event))); }
export function onSectionOpen(event: ListItemBase$PressEvent) { openFile(rowOf(event)); }
/** Eigene Dokumente öffnen ihre Seite, Belegdateien den Vorgang */
export function openFile(f: FileRow) { if (f.source === "document") HashChanger.getInstance().setHash(`documents/${f.id}`); else openObject(f.refType, f.refId); }
