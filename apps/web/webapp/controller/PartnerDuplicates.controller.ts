import type { Button$PressEvent } from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import type { Select$ChangeEvent } from "sap/m/Select";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import BaseController from "./BaseController";
import { openRecord } from "./RecordDialog";

interface Side { id: string; number: string; name: string; status: string; vatId: string; createdAt: string; postalCode: string | null; city: string | null; tickets: number; devices: number; documents: boolean; facts: string }
interface Pair { first: Side; second: Side; reasons: { code: string; value: string }[]; reasonText: string; distinctId: string | null; note: string; checkedBy: string }

/**
 * Mögliche Dubletten im Bestand mit den Merkmalen, die übereinstimmen.
 * @namespace nexora.web.controller
 */
export default class PartnerDuplicates extends BaseController {
	onInit() {
		this.setJson("d", { show: "open", rows: [], total: 0, busy: false });
		this.router().getRoute("partnerDuplicates")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const show = ((event.getParameter("arguments") as { "?query"?: { show?: string } })["?query"])?.show;
			this.json("d").setProperty("/show", show === "distinct" ? show : "open");
			void this.load();
		});
	}
	private async load() {
		const model = this.json("d");
		model.setProperty("/busy", true);
		await this.run(async () => {
			const { total, value } = await request<{ total: number; value: Pair[] }>("GET", `/api/v1/partners/duplicate-pairs?dismissed=${model.getProperty("/show") === "distinct"}`);
			const facts = (s: Side) => [
				s.number, [s.postalCode, s.city].filter(Boolean).join(" "), this.text("mrg.fact.tickets", [String(s.tickets)]), this.text("mrg.fact.devices", [String(s.devices)]), s.documents ? this.text("mrg.fact.documents") : ""
			].filter(Boolean).join(" · ");
			this.patch(model, {
				total, rows: value.map((p) => ({
					...p, first: { ...p.first, facts: facts(p.first) }, second: { ...p.second, facts: facts(p.second) },
					reasonText: p.reasons.map((r) => this.text(`mrg.reason.${r.code}`, [r.value])).join("\n")
				}))
			});
		});
		model.setProperty("/busy", false);
	}
	private pair(event: Event) { return (event.getSource() as Control).getBindingContext("d")!.getObject() as Pair; }
	onShow(event: Select$ChangeEvent) { this.router().navTo("partnerDuplicates", { "?query": { show: event.getParameter("selectedItem")!.getKey() } }, true); }
	onPartner(event: Event) { const side = (event.getSource() as Control).data("side") as "first" | "second"; this.router().navTo("partner", { id: this.pair(event)[side].id }); }
	/** Vorschlag: aufgegeben wird der Datensatz ohne Belege, sonst der mit weniger daran, sonst der jüngere. */
	onCompare(event: Button$PressEvent) {
		const { first, second } = this.pair(event);
		const weight = (s: Side) => (s.documents ? 1e9 : 0) + s.tickets + s.devices;
		const keepFirst = weight(first) === weight(second) ? first.createdAt <= second.createdAt : weight(first) > weight(second);
		const [source, target] = keepFirst ? [second, first] : [first, second];
		this.router().navTo("partnerMerge", { source: source.id, target: target.id });
	}
	async onDistinct(event: Button$PressEvent) {
		const { first, second } = this.pair(event);
		if (await openRecord(this, {
			title: this.text("mrg.distinct"), data: { hint: this.text("mrg.distinctHint", [first.name, second.name]), reason: "" },
			fields: [{ name: "hint", label: "pur.note", type: "strip" }, { name: "reason", label: "mrg.distinctReason", maxLength: 500 }],
			save: (v) => request("POST", "/api/v1/partners/distinct", { firstId: first.id, secondId: second.id, reason: String(v.reason) })
		})) { MessageToast.show(this.text("saved")); void this.load(); }
	}
	async onReopen(event: Button$PressEvent) { const { distinctId } = this.pair(event); if (await this.run(() => request("DELETE", `/api/v1/partners/distinct/${distinctId!}`))) void this.load(); }
	onNavBack() { this.router().navTo("partners"); }
}
