import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

interface Invoice { id: string; number: string; title: string; date: string; dueOn: string; state: string }
interface OpenItem { invoiceId: string | null; dueOn: string; state: string }

/**
 * @namespace nexora.portal.controller
 */
export default class Invoices extends PortalController {
	onInit() {
		this.page("invoices", async () => {
			const [{ value }, open] = await Promise.all([
				request<{ value: Invoice[] }>("GET", "/api/v1/portal/invoices"), request<{ total: string; overdue: string; value: OpenItem[] }>("GET", "/api/v1/portal/open-items")
			]);
			const show = ["open", "done"].includes(this.query.show ?? "") ? this.query.show! : "all", q = this.query.q ?? "";
			const shown = value.filter((i) => (show === "all" || (show === "done") === (i.state === "settled")) && [i.number, i.title].join(" ").toLowerCase().includes(q.toLowerCase()));
			return {
				show, q, total: open.total, overdue: open.overdue, next: open.value.find((o) => o.state === "open" || o.state === "partial")?.dueOn ?? null,
				// Guthaben ohne Beleg, etwa aus einer Überzahlung, stünde sonst nur in der Summe
				credits: open.value.filter((o) => !o.invoiceId),
				shown: shown.map((i) => ({ ...i, meta: ["open", "partial", "overdue"].includes(i.state) ? `${this.text("por.dueOn")} ${this.fmt.day(i.dueOn)}` : this.fmt.day(i.date) })),
				none: this.text(q ? "por.noMatch" : show === "open" ? "por.noOpenInvoices" : "por.noInvoices"),
				empty: value.length || open.value.length ? null : { icon: "sap-icon://receipt", title: this.text("por.noInvoices"), text: this.text("por.noInvoicesText") }
			};
		});
	}
	private filter(values: Record<string, string>) {
		const { show, q } = { ...(this.json("m").getData() as { show: string; q: string }), ...values };
		this.router().navTo("invoices", { "?query": { ...(show !== "all" ? { show } : {}), ...(q ? { q } : {}) } }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.filter({ q: (event.getParameter("query") ?? "").trim() }); }
	onShow() { this.filter({}); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("invoice", { id: event.getSource().getBindingContext("m")!.getProperty("id") as string }); }
}
