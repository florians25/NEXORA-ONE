import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type VBox from "sap/m/VBox";
import Fragment from "sap/ui/core/Fragment";
import type Control from "sap/ui/core/Control";
import contractFormatter from "../model/contractFormatter";
import { request } from "../service/Api";
import { foldCard } from "../service/foldCard";
import type BaseController from "./BaseController";

interface Activity { state: string; contractId: string | null; contractNumber: string | null; account: { name: string; unit: string; free: string } | null; rate: string | null }
interface Settled { state: string; contractNumber: string | null; consumed: string; unit: string | null; billedAmount: string; blocked: boolean; blockReason: string | null; minutes: number }
interface Coverage { overall: string; activities: Activity[]; settled: Settled[]; reservations: { name: string; unit: string; amount: string }[] }

/** Vertragsdeckung eines Tickets oder Auftrags. Ohne contract.read bleibt der Platz leer und nichts wird angefragt. */
export default class CoverageCard {
	cf = contractFormatter;
	private readonly owner: BaseController;
	private readonly host: string;
	private card: Promise<Control> | undefined;
	private current = "";

	constructor(owner: BaseController, host: string) { this.owner = owner; this.host = host; }
	/** Die Formatierer lesen Texte über den Eigentümer */
	getOwnerComponent() { return this.owner.getOwnerComponent(); }

	async load(kind: "orderId" | "ticketId", id: string) {
		if (!this.owner.session().permissions.includes("contract.read")) return;
		this.current = id;
		try {
			const c = await request<Coverage>("GET", `/api/v1/contracts/coverage?${kind}=${id}`);
			if (this.current !== id) return;
			const rate = (a: Activity) => (a.state === "included" ? "" : a.rate ? `${this.cf.money(a.rate)}/h` : this.owner.text("con.noRate"));
			this.owner.setJson("cov", {
				...c, activities: c.activities.map((a) => ({ ...a, note: [a.contractNumber, a.account && `${a.account.name}: ${this.cf.amount(a.account.free, a.account.unit)} ${this.owner.text("con.freeShort")}`, rate(a)].filter(Boolean).join(" · ") })),
				settled: c.settled.map((s) => ({ ...s, note: [s.contractNumber, s.minutes ? this.cf.hours(String(s.minutes)) : "", Number(s.consumed) ? `${this.owner.text("con.consumed")}: ${this.cf.amount(s.consumed, s.unit)}` : "", Number(s.billedAmount) ? `${this.owner.text("con.billed")}: ${this.cf.money(s.billedAmount)}` : "", s.blocked ? s.blockReason : ""].filter(Boolean).join(" · ") })),
				reservedText: c.reservations.map((r) => `${this.owner.text("con.reserved")}: ${this.cf.amount(r.amount, r.unit)} (${r.name})`).join(" · ")
			});
			await (this.card ??= this.attach());
		} catch (e) { this.owner.showError(e); }
	}
	private async attach() {
		const view = this.owner.getView()!, host = view.byId(this.host) as VBox;
		const content = await Fragment.load({ id: view.createId("coverage"), name: "nexora.web.fragment.ContractCoverage", controller: this as never }) as Control;
		host.addItem(content);
		// In der schmalen Spalte des Tickets steht nur die Überschrift mit dem Ergebnis, die Sätze auf Wunsch
		if (host.hasStyleClass("nxCard") && content.isA("sap.m.VBox")) foldCard(this.owner, "coverage", content as VBox, false);
		host.setVisible(true);
		return content;
	}
	onOpen = (event: ListItemBase$PressEvent) => { const id = event.getSource().getBindingContext("cov")!.getProperty("contractId") as string | null; if (id) this.owner.router().navTo("contract", { id }); };
}
