import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type Dialog from "sap/m/Dialog";
import InvisibleMessage from "sap/ui/core/InvisibleMessage";
import { InvisibleMessageMode } from "sap/ui/core/library";
import { ApiError, request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const Q = "/api/v1/portal/quotes";
interface Item { id: string; name: string; optional: boolean; selected: boolean }
interface Totals { subtotal: string; discount: string; net: string; tax: string; gross: string; optionalNet: string; taxes: object[] }
interface Data extends Totals {
	number: string; title: string; status: string; validUntil: string; decidable: boolean; sha256: string; items: Item[];
	decision: { decision: "accept" | "reject"; name: string; at: string } | null;
}

/**
 * Angebot ansehen, optionale Positionen wählen und entscheiden. Jede Summe kommt vom Server: dieselbe Rechnung gilt bei der Annahme.
 * @namespace nexora.portal.controller
 */
export default class Quote extends PortalController {
	/** Auswahl, zu der die angezeigten Summen gehören */
	private counted: string[] = [];
	private asked = 0;

	onInit() {
		this.setJson("decide", {});
		this.page("quote", async () => {
			const q = await request<Data>("GET", `${Q}/${this.id}`);
			const { decision } = q;
			this.counted = [];
			this.asked++;
			return {
				...q, calculating: false, hasOptional: q.items.some((i) => i.optional), hint: this.hint(q),
				validText: q.status === "sent" ? this.text("por.validUntil", [this.fmt.day(q.validUntil)]) : "",
				decisionText: decision ? this.text(decision.decision === "accept" ? "por.acceptedBy" : "por.rejectedBy", [decision.name, this.fmt.dateTime(decision.at)]) : ""
			};
		}, (q) => `${q.number}: ${q.title}`);
	}
	private hint(q: Data) {
		if (q.status === "expired") return { type: "Warning", text: this.text("por.quoteExpired", [this.fmt.day(q.validUntil)]) };
		if (q.status === "superseded") return { type: "Information", text: this.text("por.quoteSuperseded") };
		return q.status === "sent" && !q.decidable ? { type: "Information", text: this.text("por.quoteNoRight") } : null;
	}
	private data() { return this.json("m").getData() as Data; }
	private chosen() { return this.data().items.filter((i) => i.optional && i.selected); }

	onSelect(event: CheckBox$SelectEvent) {
		// Der Haken steht schon im Modell; die Bindung des Ereignisses liefe ihm voraus
		const context = event.getSource().getBindingContext("m")!;
		this.json("m").setProperty(`${context.getPath()}/selected`, event.getParameter("selected"));
		void this.calculate();
	}
	private async calculate() {
		const turn = ++this.asked, model = this.json("m"), ids = this.chosen().map((i) => i.id);
		model.setProperty("/calculating", true);
		try {
			const totals = await request<Totals>("POST", `${Q}/${this.id}/totals`, { selectedItemIds: ids });
			if (turn !== this.asked) return;
			this.counted = ids;
			this.patch(model, totals);
			InvisibleMessage.getInstance().announce(this.text("por.totalNow", [this.erp.money(totals.gross)]), InvisibleMessageMode.Polite);
		} catch (e) {
			if (turn !== this.asked) return;
			// Auswahl und Summe dürfen nie auseinanderlaufen
			model.setProperty("/items", this.data().items.map((i) => ({ ...i, selected: this.counted.includes(i.id) })));
			this.showError(e);
		}
		if (turn === this.asked) model.setProperty("/calculating", false);
	}
	onPdf() { this.open(`${Q}/${this.id}/pdf`); }
	onAsk() { const { number, title } = this.data(); this.askFor(this.text("por.ask.quote", [number, title])); }

	onAccept() { this.decide("accept"); }
	onReject() { this.decide("reject"); }
	private decide(decision: "accept" | "reject") {
		const q = this.data(), accept = decision === "accept", names = this.chosen().map((i) => i.name);
		this.json("decide").setData({
			decision, title: this.text(accept ? "por.do.acceptQuote" : "por.do.rejectQuote"), text: this.text(accept ? "por.acceptMeaning" : "por.rejectMeaning", [q.number]), gross: q.gross, sha256: q.sha256,
			chosen: names.length ? this.text("por.withOptions", [names.join(", ")]) : this.text(q.items.some((i) => i.optional) ? "por.withoutOptions" : "por.asOffered"),
			name: this.session().displayName, note: "", noteLabel: this.text(accept ? "por.note" : "por.rejectWhy"), selectedItemIds: accept ? this.chosen().map((i) => i.id) : []
		});
		void this.openDialog("QuoteDecision");
	}
	async onSendDecision() {
		const { decision, name, note, sha256, selectedItemIds } = this.json("decide").getData() as { decision: "accept" | "reject"; name: string; note: string; sha256: string; selectedItemIds: string[] };
		const dialog = this.byId("decisionDialog") as Dialog;
		if (!name.trim()) { this.markMissing(dialog, ["name"]); return; }
		let conflict = false;
		const done = await this.run(async () => {
			try { await request("POST", `${Q}/${this.id}/decision`, { decision, name, note, sha256, selectedItemIds }); }
			catch (e) { conflict = e instanceof ApiError && e.status === 409; throw e; }
		}, dialog);
		// Inzwischen entschieden, abgelaufen oder ersetzt: den neuen Stand zeigen
		if (!done && !conflict) return;
		dialog.close();
		if (done) this.announce(this.text(decision === "accept" ? "por.done.quoteAccepted" : "por.done.quoteRejected"));
		await this.reload();
	}
}
