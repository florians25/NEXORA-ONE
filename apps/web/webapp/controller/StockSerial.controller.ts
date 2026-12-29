import { printLabels } from "../service/labels";
import type { Serial } from "../model/supplyTypes";
import { createClaim } from "../service/claims";
import { request } from "../service/Api";
import { etag } from "../service/SupplyDialogs";
import { O, R, type List } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Movement { kind: string; from: string | null; fromState: string | null; to: string | null; toState: string | null; partnerName: string | null; documentType: string; documentId: string; documentNumber: string | null; reason: string; createdBy: string; createdAt: string }

/**
 * Serienakte: Lebenslauf eines Exemplars vom Einkauf bis zum Kunden.
 * @namespace nexora.web.controller
 */
export default class StockSerial extends SupplyBase {
	onInit() {
		this.workPage("stockSerial", ["infoCard"], [
			{ id: "makeAsset", text: this.text("pur.asset.create"), model: "d", path: "/mayAsset", press: () => this.onMakeAsset() },
			{ id: "linkAsset", text: this.text("pur.asset.link"), model: "d", path: "/mayAsset", press: () => void this.onLinkAsset() },
			{ id: "claim", text: this.text("clm.create"), model: "d", path: "/claimSide", press: () => void this.onClaim() }
		]);
		this.page("stockSerial", "stock/serials", (s: Serial) => ({
			mayAsset: this.may("ci.write") && !!s.partnerId && !s.ciId && ["delivered", "installed"].includes(s.status),
			// Beim Kunden: seine Reklamation. Eigener Bestand: beim Lieferanten
			claimSide: s.partnerId && ["delivered", "installed"].includes(s.status) ? this.may("stock.write") && "customer" : s.status === "in_stock" && !s.ownerName && this.may("purchase.write") && "supplier",
			condition: s.state, // "state" trägt auf der Seite den Ladezustand
			// Belege und Bewegungen in einer zeitlichen Folge; Vorgänge ohne Bewegung (Rechnung, Gerät, Ticket) stehen dazwischen
			life: [
				...s.links.filter((l) => !s.movements.some((m) => m.documentId === l.id)).map((l) => ({ at: l.at, icon: "sap-icon://chain-link", title: this.sf.linkType.call(this, l.type), text: l.label, by: "", number: l.number, type: l.type, id: l.id })),
				...(s.movements as unknown as Movement[]).map((m) => ({
					at: m.createdAt, icon: this.sf.kindIcon(m.kind), title: this.sf.kind.call(this, m.kind), text: [this.sf.way.call(this, m.from, m.fromState, m.to, m.toState), m.partnerName, m.reason].filter(Boolean).join(" · "), by: m.createdBy, number: m.documentNumber, type: m.documentType, id: m.documentId
				}))
			].sort((a, b) => a.at.localeCompare(b.at))
		}), "serial");
	}
	onNavBack() { this.router().navTo("stockSerials"); }
	onPartner() { this.go("partner", this.doc<Serial>().partnerId); }
	onProduct() { this.go("product", this.doc<Serial>().productId); }
	onAsset() { this.go("asset", this.doc<Serial>().ciId); }
	onLabel() { void printLabels(this, "serials", [this.key]); }
	onPost() {
		const s = this.doc<Serial & { condition: string | null }>();
		void this.after(this.supply.posting({ id: s.productId, name: s.productName, tracking: "serial", unit: "" }, { fromLocationId: s.locationId ?? "", fromState: s.condition ?? "available", serials: [s.number] }));
	}
	onWarranty() {
		const s = this.doc<Serial>();
		void this.after(openRecord(this, { title: this.text("pur.warranty.edit"), data: { warrantyUntil: s.warrantyUntil ?? "" }, fields: [{ name: "warrantyUntil", label: "warrantyUntil", type: "date" }], save: (v) => request("PATCH", `${R}/stock/serials/${s.id}`, { warrantyUntil: v.warrantyUntil || null }, etag(s.version)) }));
	}
	private async onClaim() { this.go("claim", await createClaim(this, this.doc<{ claimSide: "customer" | "supplier" }>().claimSide, { serialId: this.key })); }
	onMakeAsset() { const s = this.doc<Serial>(); void this.after(this.supply.asset({ id: s.id, name: s.productName })); }
	async onLinkAsset() {
		const s = this.doc<Serial>();
		let assets: { key: string; text: string }[] = [];
		if (!(await this.run(async () => { assets = (await request<List>("GET", `${O}/ConfigurationItems?$select=ID,Number,Name&$top=500&$orderby=Name&$filter=${encodeURIComponent(`PartnerID eq ${s.partnerId} and Present eq true`)}`)).value.map((a) => ({ key: a.ID as string, text: `${a.Name as string} · ${a.Number as string}` })); }))) return;
		await this.after(openRecord(this, { title: this.text("pur.asset.link"), data: { ciId: assets[0]?.key ?? "" }, fields: [{ name: "ciId", label: "pur.asset", type: "select", required: true, options: assets }], save: (v) => { if (!v.ciId) throw this.supply.invalid("ciId"); return request("POST", `${R}/stock/serials/${s.id}/asset`, { ciId: v.ciId }); } }));
	}
}
