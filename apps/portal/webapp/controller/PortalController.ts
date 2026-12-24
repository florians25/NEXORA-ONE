import MessageToast from "sap/m/MessageToast";
import type InputBase from "sap/m/InputBase";
import type Control from "sap/ui/core/Control";
import { ValueState } from "sap/ui/core/library";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import BaseController from "nexora/ui/controller/BaseController";
import { ApiError } from "nexora/ui/service/Api";
import erpFormatter from "../model/erpFormatter";
import formatter from "../model/portalFormatter";

export const O = "/odata/v4";
const UUID = /^[0-9a-f-]{36}$/i;

/**
 * Grundlage der Portalseiten: eine Seite lädt bei jedem Aufruf ihrer Route neu und kennt vier Zustände
 * (loading, ready, missing, failed) unter /state des Modells "m".
 * @namespace nexora.portal.controller
 */
export default class PortalController extends BaseController {
	fmt = formatter;
	erp = erpFormatter;
	protected fragments = "nexora.portal.fragment";
	/** Kennung aus der Adresse und Zähler gegen überholte Antworten */
	protected id = "";
	protected query: Record<string, string> = {};
	private turn = 0;
	private retry: () => Promise<void> = () => Promise.resolve();

	may(permission: string) { return this.session().permissions.includes(permission); }

	/**
	 * Verbindet die Seite mit ihrer Route. `load` liefert die Daten; sie ersetzen das Modell, solange der Aufruf der jüngste ist.
	 * Beim Wechsel zu einem anderen Eintrag verschwindet der alte sofort, sonst bleibt er bis zur Antwort stehen.
	 */
	protected page(route: string, load: () => Promise<object>, title?: (data: Record<string, string>) => string) {
		this.setJson("m", { state: "loading" });
		this.retry = async () => {
			const turn = ++this.turn;
			const model = this.json("m");
			try {
				if (this.id && !UUID.test(this.id)) throw new ApiError(404, "NOT_FOUND", "");
				const data = await load();
				if (turn !== this.turn) return;
				model.setData({ ...data, state: "ready" });
				this.getOwnerComponent()!.getEventBus().publish("portal", "ready");
				if (title) this.setTitle(title(data as Record<string, string>));
			} catch (e) {
				if (turn !== this.turn) return;
				if (e instanceof ApiError && e.status === 401) this.showError(e);
				model.setData({ state: e instanceof ApiError && (e.status === 404 || e.status === 403) ? "missing" : "failed", message: e instanceof ApiError ? e.message : this.text("networkError") });
				this.getOwnerComponent()!.getEventBus().publish("portal", "ready");
			}
		};
		this.router().getRoute(route)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const args = event.getParameter("arguments") as { id?: string; "?query"?: Record<string, string> };
			const query = args["?query"] ?? {};
			if ((args.id ?? "") !== this.id) this.json("m").setData({ state: "loading" });
			this.id = args.id ?? "";
			this.query = query;
			void this.retry();
		});
	}
	reload() { return this.retry(); }
	onRetry() { this.json("m").setProperty("/state", "loading"); void this.retry(); }

	/** PDF in neuem Tab */
	protected open(url: string) { window.open(url, "_blank", "noopener"); }
	/** Bitte an das Team als vorbereitetes Anliegen; der Kunde prüft und sendet es selbst. */
	protected askFor(title: string) { this.router().navTo("ticketNew", { "?query": { type: "request", title: title.slice(0, 200) } }); }

	/** Kurze Rückmeldung; bleibt länger stehen als üblich und wird vorgelesen */
	protected announce(text: string) { MessageToast.show(text, { duration: 5000 }); }
	/** Kennzeichnet leere Pflichtfelder (customData "field") und springt zum ersten. */
	protected markMissing(container: Control, names: string[]) {
		const fields = container.findAggregatedObjects(true, (c) => names.includes((c as Control).data("field") as string)) as InputBase[];
		for (const f of fields) if (typeof f.setValueState === "function") f.setValueState(ValueState.Error).setValueStateText(this.text("por.required"));
		fields[0]?.focus();
	}
	setTitle(title: string) { document.title = `${title} – ${this.session().tenant.name}`; }
	/** Zähler der Glocke neu holen, nachdem etwas gelesen wurde */
	protected refreshBell() { this.getOwnerComponent()!.getEventBus().publish("portal", "bell"); }
}
