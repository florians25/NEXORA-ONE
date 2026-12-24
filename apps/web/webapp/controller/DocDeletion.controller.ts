import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import { request } from "../service/Api";
import DocBase, { D } from "./DocBase";
import { match, type Versioned } from "./FinanceBase";

interface Entry { id: string; source: string; sourceId: string; title: string }
interface Run extends Versioned { number: string; status: string; own: boolean; secondPerson: boolean; entries: Entry[]; items: number }

/**
 * Ein Löschlauf: Auswahl prüfen, freigeben oder verwerfen; danach Löschprotokoll.
 * @namespace nexora.web.controller
 */
export default class DocDeletion extends DocBase {
	private id = "";

	onInit() {
		this.setJson("d", { state: "loading" });
		this.onRoute("docDeletion", ({ id }) => { this.json("d").setData({ state: "loading" }); this.id = id; void this.load(); });
	}
	private current() { return this.json("d").getProperty("/x") as Run; }
	private async load() {
		const id = this.id;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("d").setData({ state: "missing" }); return; }
		await this.run(async () => {
			try {
				const x = await request<Run>("GET", `${D}/deletion-runs/${id}`);
				if (id === this.id) this.json("d").setData({ state: "ready", x, open: x.status === "proposed", mayApprove: x.status === "proposed" && (!x.own || !x.secondPerson) });
			} catch (e) {
				if ((e as { status?: number }).status !== 404) throw e;
				this.json("d").setData({ state: "missing" });
			}
		});
		if (id === this.id && this.current()?.status === "approved") setTimeout(() => { if (id === this.id && this.getView()?.getDomRef()?.getClientRects().length) void this.load(); }, 2000);
	}
	onSelect(event: CheckBox$SelectEvent) {
		const entry = this.row<Entry>(event, "d"), x = this.current();
		void this.run(() => request("POST", `${D}/deletion-runs/${x.id}/selection`, { itemIds: [entry.id], selected: event.getParameter("selected")! }, match(x))).then(() => this.load());
	}
	onOpenEntry(event: { getSource(): unknown }) { this.router().navTo("document", { id: this.row<Entry>(event, "d").sourceId }); }
	onApprove() {
		const x = this.current(), sole = x.own;
		void this.ask({
			title: this.text("doc.approve"), saveText: this.text("doc.approve"), data: { hint: this.text("doc.approveHint"), soleReason: "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, ...(sole ? [{ name: "soleReason", label: "doc.soleReason", type: "area" as const, required: true, maxLength: 500 }] : [])],
			save: (v) => request("POST", `${D}/deletion-runs/${x.id}/approve`, sole ? { soleReason: v.soleReason } : {}, match(x))
		}).then((ok) => { if (ok) void this.load(); });
	}
	onDiscard() { const x = this.current(); void this.confirm(this.text("doc.discardConfirm"), this.text("doc.discard")).then((ok) => { if (ok) void this.run(() => request("POST", `${D}/deletion-runs/${x.id}/discard`, undefined, match(x))).then(() => this.load()); }); }
}
