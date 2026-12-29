import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import { documentBody, documentFields, download, newVersion, openObject, type FileRow } from "../service/documents";
import type VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import { foldCard } from "../service/foldCard";
import { calmActions } from "../service/tidyPages";
import DocBase, { D } from "./DocBase";
import { match, type List, type Versioned } from "./FinanceBase";
import type { Option } from "./RecordDialog";

interface Version { id: string; versionNo: number; fileName: string; mimeType: string; scanStatus: string }
interface Link { id: string; type: string; objectId: string; kind?: string }
interface Doc extends Versioned {
	number: string; title: string; classKey: string; partnerId: string | null; partnerName: string | null; documentDate: string; retentionFrom: string | null; visibility: string; keywords: string[]; description: string;
	currentVersion: number; versions: Version[]; links: Link[]; holds: { id: string }[];
}
const TYPES: Record<string, string> = { asset: "ci.read", contract: "contract.read", service_order: "order.read", sales_document: "sales.read", ticket: "ticket.read", invoice: "invoice.internal", project: "project.read", repair: "repair.read", supplier_inquiry: "purchase.read" };

/**
 * Ein abgelegtes Dokument: Angaben, Fassungen, Verknüpfungen, Aufbewahrung.
 * @namespace nexora.web.controller
 */
export default class Document extends DocBase {
	private id = "";

	onInit() {
		this.setJson("d", { state: "loading" });
		for (const id of ["linkCard", "detailCard", "retentionCard"]) foldCard(this, `document-${id}`, this.byId(id) as VBox, true);
		this.onRoute("document", ({ id }) => { if (id !== this.id) this.json("d").setData({ state: "loading" }); this.id = id; void this.load(); });
	}
	private doc() { return this.json("d").getProperty("/x") as Doc; }
	private async load() {
		if (!/^[0-9a-f-]{36}$/i.test(this.id)) { this.json("d").setData({ state: "missing" }); return; }
		const id = this.id;
		await this.run(async () => {
			try {
				const x = await request<Doc>("GET", `${D}/${id}`);
				if (id === this.id) this.json("d").setData({ state: "ready", x, current: x.versions[0] ?? null });
				calmActions((this.byId("page") as DynamicPage).getTitle().getActions() as Control[]);
			} catch (e) {
				if ((e as { status?: number }).status !== 404) throw e;
				this.json("d").setData({ state: "missing" });
			}
		});
		// Solange die Virenprüfung läuft, den Stand nachladen
		if (id === this.id && this.doc()?.versions[0]?.scanStatus === "pending") setTimeout(() => { if (id === this.id && this.router().getHashChanger().getHash() === `documents/${id}`) void this.load(); }, 5000);
	}
	private after(done: Promise<boolean>) { void done.then((ok) => { if (ok) { this.toast(); void this.load(); } }); }
	private url(v: Version) { return `${D}/${this.id}/versions/${v.versionNo}/content`; }
	private version(event: { getSource(): unknown }) { return ((event.getSource() as Control).getBindingContext("d")?.getObject() ?? this.doc().versions[0]) as Version; }

	onEdit() {
		const x = this.doc();
		void (async () => {
			let classes: Option[] = [];
			if (!(await this.run(async () => { classes = await this.classOptions(); }))) return;
			if (!classes.some((c) => c.key === x.classKey)) classes.push({ key: x.classKey, text: x.classKey });
			this.after(this.ask({
				title: this.text("doc.edit"), fields: documentFields(this, classes, true),
				data: { title: x.title, classKey: x.classKey, partnerId: x.partnerId, partnerName: x.partnerName ?? "", documentDate: x.documentDate, retentionFrom: x.retentionFrom ?? "", visibility: x.visibility, keywords: x.keywords.join(", "), description: x.description },
				save: (v) => request("PATCH", `${D}/${x.id}`, documentBody({ ...v, partnerId: v.partnerName ? v.partnerId : null }), match(x))
			}));
		})();
	}
	onVersion() { this.after(newVersion(this, this.id)); }
	onPreview(event: { getSource(): unknown }) { const v = this.version(event); this.preview({ title: this.doc().title, fileName: v.fileName, mimeType: v.mimeType } as FileRow, this.url(v)); }
	onDownload(event: { getSource(): unknown }) { download(this.url(this.version(event))); }

	onOpenLink(event: { getSource(): unknown }) { const l = this.row<Link>(event, "d"); openObject(l.type === "sales_document" ? (l.kind ?? null) : l.type, l.objectId); }
	onLink() {
		const x = this.doc(), types = Object.keys(TYPES).filter((t) => this.may(TYPES[t]));
		if (!x.partnerId) { this.toast("doc.linkNeedsPartner"); return; }
		void this.ask({ title: this.text("doc.link"), saveText: this.text("doc.next"), data: { type: types[0] }, fields: [{ name: "type", label: "doc.linkType", type: "select", required: true, options: this.options("doc.object.", types) }], save: async (v) => { this.linkType = v.type as string; await Promise.resolve(); } })
			.then((ok) => { if (ok) void this.chooseObject(x); });
	}
	private linkType = "";
	private async chooseObject(x: Doc) {
		let found: { id: string; number: string; title: string }[] = [];
		if (!(await this.run(async () => { found = (await request<List<(typeof found)[number]>>("GET", `${D}/objects?type=${this.linkType}&partnerId=${x.partnerId}`)).value; }))) return;
		if (!found.length) { this.toast("doc.noObjects"); return; }
		this.after(this.ask({
			title: this.text("doc.link"), saveText: this.text("doc.link"), data: { id: found[0].id }, fields: [{ name: "id", label: `doc.object.${this.linkType}`, type: "select", required: true, options: found.map((o) => ({ key: o.id, text: [o.number, o.title].filter(Boolean).join(" · ") })) }],
			save: (v) => request("POST", `${D}/${x.id}/links`, { type: this.linkType, id: v.id })
		}));
	}
	onUnlink(event: { getSource(): unknown }) {
		const l = this.row<Link>(event, "d");
		void this.confirm(this.text("doc.unlinkConfirm"), this.text("doc.unlink")).then((ok) => { if (ok) this.after(this.run(() => request("DELETE", `${D}/${this.id}/links/${l.id}`))); });
	}
	onHold() {
		const x = this.doc();
		this.after(this.reason(this.text("doc.setHold"), (reason) => request("POST", `${D}/holds`, { kind: "legal_hold", scope: "document", targetId: x.id, reason })));
	}
	onList() { this.router().navTo("documents", {}); }
	onEvidence() { this.router().navTo("docEvidence", { "?query": { tab: "holds" } }); }
}
