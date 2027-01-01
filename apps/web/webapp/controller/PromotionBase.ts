import type Control from "sap/ui/core/Control";
import { price, quantity } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { download, preview } from "../service/documents";
import { R } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";
import { groupOptions, loadGroups } from "../service/productGroups";

export const P = `${R}/cash/promotions`;
export interface Promotion { id: string; title: string; validFrom: string; validTo: string; note: string; status: "draft" | "planned" | "active" | "ended"; count: number; releasedAt: string | null; releasedBy: string; createdBy: string; version: number }
interface ReportRow {
	promotionId: string; promotion: string; number: string; plu: string; name: string; unit: string; gross: string; regular: string; planned: string | null; quantity: string; revenue: string; saved: string; before: string; change: string | null; available: string | null;
	cost?: string | null; margin?: string | null; marginPercent?: string | null;
}
interface Report { title: string; from: string; to: string; until: string; days: number; beforeFrom: string; beforeTo: string; rows: ReportRow[]; totals: Record<string, string | null>; receipts: number; withoutCost?: number }

/**
 * Gemeinsames der Aktionsseiten: Status, Kopfdaten, Angebotsbericht und Scanliste.
 * @namespace nexora.web.controller
 */
export default abstract class PromotionBase extends SupplyBase {
	private reportUrl = "";

	protected statusOf(status: string) { return { statusText: this.text(`promo.status.${status}`), statusState: { active: "Success", planned: "Information", draft: "Warning" }[status] ?? "None" }; }
	protected span(from: string, to: string) { return from === to ? this.of.day(from) : `${this.of.day(from)} – ${this.of.day(to)}`; }
	/** Kopfdaten anlegen oder ändern. Nach der Freigabe stehen Zeitraum und Preise fest. */
	protected async editPromotion(a?: Promotion, copyOf?: Promotion): Promise<string | undefined> {
		let id = a?.id;
		const fixed = !!a && a.status !== "draft";
		const ok = await openRecord(this, {
			title: this.text(a ? "promo.edit" : copyOf ? "promo.copy" : "promo.new"), saveText: this.text(a ? "save" : "create"), wide: true,
			data: { title: a?.title ?? copyOf?.title ?? "", validFrom: a?.validFrom ?? "", validTo: a?.validTo ?? "", note: a?.note ?? copyOf?.note ?? "" },
			fields: [
				{ name: "title", group: "promo.one", label: "promo.title", required: true, maxLength: 100 }, { name: "validFrom", label: "promo.from", type: "date", required: true, visible: String(!fixed) }, { name: "validTo", label: "promo.to", type: "date", required: true, visible: String(!fixed) },
				{ name: "note", label: "promo.note", type: "area", maxLength: 1000, hint: "promo.noteHint" }
			],
			save: async (v) => {
				const body = { title: v.title, note: v.note, ...(fixed ? {} : { validFrom: v.validFrom || undefined, validTo: v.validTo || undefined }), ...(copyOf ? { copyOf: copyOf.id } : {}) };
				if (!fixed) for (const key of ["validFrom", "validTo"]) if (!v[key]) throw this.supply.invalid(key);
				id = (await request<Promotion>(a ? "PATCH" : "POST", a ? `${P}/${a.id}` : P, body, a ? { "If-Match": `W/"${a.version}"` } : {})).id;
			}
		});
		return ok ? id : undefined;
	}
	protected async groups(): Promise<Option[]> { return groupOptions(await loadGroups()); }

	// ── Angebotsbericht ──
	protected async loadReport(url: string) {
		this.reportUrl = url;
		const r = await request<Report>("GET", url), internal = this.may("sales.internal");
		this.json("rep").setData({
			...r, internal, single: url.includes(`${P}/`) && !url.startsWith(`${P}/report`),
			info: this.text("promo.report.info", [this.span(r.from, r.until), this.span(r.beforeFrom, r.beforeTo)]), receiptsText: this.text("promo.report.receipts", [String(r.receipts)]),
			rows: r.rows.map((x) => {
				const change = x.change === null ? null : Number(x.change);
				return {
					...x, numbers: [x.number, x.plu && `PLU ${x.plu}`].filter(Boolean).join(" · "), priceText: `${price(x.gross)}\n${this.text("promo.insteadOf", [price(x.regular)])}`,
					soldText: x.planned ? this.text("promo.soldOf", [quantity(x.quantity), quantity(x.planned)]) : quantity(x.quantity),
					changeText: x.change === null ? "–" : `${change! > 0 ? "+" : ""}${quantity(x.change)} %`, changeState: change === null || change === 0 ? "None" : change > 0 ? "Success" : "Error",
					marginText: x.margin === null || x.margin === undefined ? "–" : `${price(x.margin)}${x.marginPercent ? ` (${quantity(x.marginPercent)} %)` : ""}`
				};
			})
		});
	}
	private reportFile(format: string) { return `${this.reportUrl}${this.reportUrl.includes("?") ? "&" : "?"}format=${format}`; }
	onReportPdf() { const title = this.text("promo.report"); preview(this, { title, fileName: title, mimeType: "application/pdf" }, this.reportFile("pdf")); }
	onReportCsv() { download(this.reportFile("csv")); }
	onPromotion(event: { getSource(): Control }) { this.router().navTo("promotion", { id: this.row<ReportRow>(event.getSource(), "rep").promotionId }); }

	// ── Scanliste ──
	protected showScanList(filter: Record<string, string>) { const title = this.text("promo.scanList"); preview(this, { title, fileName: title, mimeType: "application/pdf" }, `${R}/cash/scan-list?${new URLSearchParams({ ...filter, format: "pdf" }).toString()}`); }
	/** Auswahl vor dem Druck: alle Ladenartikel, eine Warengruppe oder nur Ware ohne Strichcode */
	async onScanList() {
		let groups: Option[] = [];
		if (!(await this.run(async () => { groups = await this.groups(); }))) return;
		let chosen: Record<string, string> | undefined;
		await openRecord(this, {
			title: this.text("promo.scanList"), saveText: this.text("promo.scanList.show"), data: { groupId: "", withoutGtin: false, hint: this.text("promo.scanList.hint") },
			fields: [
				{ name: "hint", label: "promo.note", type: "strip" }, { name: "groupId", label: "sal.group", type: "select", options: [{ key: "", text: this.text("promo.allGroups") }, ...groups, { key: "none", text: this.text("sal.noGroup") }] },
				{ name: "withoutGtin", label: "promo.choice", type: "check", hint: "promo.withoutGtin" }
			],
			save: (v) => { chosen = { ...(v.groupId ? { groupId: v.groupId as string } : {}), ...(v.withoutGtin ? { withoutGtin: "true" } : {}) }; return Promise.resolve(); }
		});
		if (chosen) this.showScanList(chosen);
	}
}
