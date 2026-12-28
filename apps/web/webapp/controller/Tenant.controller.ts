import MessageToast from "sap/m/MessageToast";
import type CheckBox from "sap/m/CheckBox";
import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type Input from "sap/m/Input";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import ColorPalettePopover from "sap/m/ColorPalettePopover";
import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Button$PressEvent } from "sap/m/Button";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import { request, upload } from "../service/Api";
import BaseController from "./BaseController";
import { openRecord } from "./RecordDialog";

const LETTERHEAD = "/api/v1/letterhead", MAX_LOGO = 1024 * 1024;
interface PaperText { kind: string; intro: string; closing: string; version: number }
interface Letterhead { accent: string; foldMarks: boolean; signatureFields: boolean; fax: string; website: string; logoSha256: string | null; version: number }
// Kräftige Töne, die auch im Schwarzweißdruck eine sichtbare Linie ergeben
const COLORS = ["#1f3a5f", "#0f4c81", "#0369a1", "#0f766e", "#166534", "#4d7c0f", "#b45309", "#c2410c", "#b91c1c", "#9d174d", "#6b21a8", "#3730a3", "#334155", "#16202c", "#78350f"];
const hex = (value: string) => { const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value); return (rgb ? `#${rgb.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}` : value).toLowerCase(); };

/**
 * @namespace nexora.web.controller
 */
export default class Tenant extends BaseController {
	onInit() {
		this.setJson("tenant", {});
		this.setJson("lh", {});
		this.setJson("txt", { value: [] });
		this.setJson("ui", { edit: false });
		this.router().getRoute("tenant")!.attachPatternMatched(() => void this.load());
	}
	private load() {
		this.json("ui").setProperty("/edit", false);
		return this.run(async () => {
			const [tenant, letterhead, texts] = await Promise.all([request<object>("GET", "/api/v1/tenant"), request<Letterhead>("GET", LETTERHEAD), request<object>("GET", `${LETTERHEAD}/texts`)]);
			this.json("tenant").setData(tenant);
			this.show(letterhead);
			this.json("txt").setData(texts);
		});
	}
	// ── Briefpapier: jede Änderung gilt sofort für neue Belege ──
	private show(x: Letterhead) { this.json("lh").setData({ ...x, logoUrl: x.logoSha256 ? `${LETTERHEAD}/logo?v=${x.logoSha256}` : "" }); }
	private match() { return { "If-Match": `W/"${this.json("lh").getProperty("/version") as number}"` }; }
	private async change(work: () => Promise<Letterhead>) {
		if (await this.run(async () => this.show(await work()))) MessageToast.show(this.text("saved"));
		else await this.run(async () => this.show(await request<Letterhead>("GET", LETTERHEAD)));
	}
	onAccent(event: Button$PressEvent) {
		const accent = this.json("lh").getProperty("/accent") as string;
		const palette = new ColorPalettePopover({
			colors: COLORS, defaultColor: COLORS[0], showDefaultColorButton: true, showMoreColorsButton: true, showRecentColorsSection: false,
			colorSelect: (e) => { const next = hex(e.getParameter("value")!); if (next !== accent) void this.change(() => request<Letterhead>("PATCH", LETTERHEAD, { accent: next }, this.match())); },
		});
		this.getView()!.addDependent(palette);
		palette.openBy(event.getSource());
	}
	onOption(event: CheckBox$SelectEvent) {
		const box: CheckBox = event.getSource(), key = box.getId().endsWith("foldMarks") ? "foldMarks" : "signatureFields";
		void this.change(() => request<Letterhead>("PATCH", LETTERHEAD, { [key]: box.getSelected() }, this.match()));
	}
	onContact(event: InputBase$ChangeEvent) {
		const input = event.getSource() as Input, key = input.getId().endsWith("fax") ? "fax" : "website";
		void this.change(() => request<Letterhead>("PATCH", LETTERHEAD, { [key]: input.getValue().trim() }, this.match()));
	}
	onLogo(event: FileUploader$ChangeEvent) {
		const file = event.getParameter("files")?.[0] as File | undefined;
		(event.getSource() as FileUploader).clear();
		if (!file) return;
		if (file.size > MAX_LOGO) { MessageToast.show(this.text("lh.tooLarge")); return; }
		void this.change(async () => { await upload(`${LETTERHEAD}/logo`, file, () => undefined, this.match()); return request<Letterhead>("GET", LETTERHEAD); });
	}
	onLogoType() { MessageToast.show(this.text("lh.wrongType")); }
	onLogoRemove() { void this.change(() => request<Letterhead>("DELETE", `${LETTERHEAD}/logo`, undefined, this.match())); }
	// ── Eigene Texte je Belegart ──
	paper(kind: string) { return this.text(`lh.paper.${kind}`); }
	async onText(event: ListItemBase$PressEvent) {
		const row = event.getSource().getBindingContext("txt")!.getObject() as PaperText, copied = ["quote", "estimate", "order"].includes(row.kind);
		const saved = await openRecord(this, {
			title: this.paper(row.kind), data: { intro: row.intro, closing: row.closing },
			fields: [...(copied ? [{ name: "intro", label: "lh.intro", type: "area" as const, maxLength: 5000 }] : []), { name: "closing", label: "lh.closing", type: "area", maxLength: 5000, hint: copied ? "lh.copied" : "lh.printed" }],
			save: (d) => request("PUT", `${LETTERHEAD}/texts/${row.kind}`, { ...(copied ? { intro: d.intro } : {}), closing: d.closing }, { "If-Match": `W/"${row.version}"` })
		});
		if (saved) { MessageToast.show(this.text("saved")); await this.run(async () => this.json("txt").setData(await request<object>("GET", `${LETTERHEAD}/texts`))); }
	}
	onPreview() { window.open(`${LETTERHEAD}/preview.pdf`, "_blank", "noopener"); }
	onEdit() { if (this.session().permissions.includes("tenant.write")) this.json("ui").setProperty("/edit", true); }
	onCancel() { void this.load(); }
	async onSave() {
		if (!this.json("ui").getProperty("/edit")) return;
		const { currency: _c, timeZone: _t, ...body } = this.json("tenant").getData() as Record<string, unknown>;
		// Die Seite verhält sich für Feldfehler wie ein Dialog
		const page = this.byId("page") as unknown as Dialog;
		if (await this.run(async () => this.json("tenant").setData(await request<object>("PATCH", "/api/v1/tenant", { ...body, fiscalYearStartMonth: Number(body.fiscalYearStartMonth), estimateOverrunPercent: Number(body.estimateOverrunPercent) })), page)) {
			this.json("ui").setProperty("/edit", false);
			MessageToast.show(this.text("saved"));
		}
	}
}
