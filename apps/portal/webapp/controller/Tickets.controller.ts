import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import { request } from "nexora/ui/service/Api";
import PortalController, { O } from "./PortalController";

const PAGE = 25;
const DONE = ["resolved", "closed", "rejected", "cancelled"];
interface List { value: object[]; "@odata.count": number }

/**
 * @namespace nexora.portal.controller
 */
export default class Tickets extends PortalController {
	onInit() {
		this.page("tickets", async () => {
			const show = ["open", "done", "all"].includes(this.query.show ?? "") ? this.query.show! : "open";
			return { show, q: this.query.q ?? "", ...(await this.fetch(show, this.query.q ?? "", 0)) };
		});
	}
	private async fetch(show: string, q: string, skip: number) {
		const filter = show === "open" ? DONE.map((s) => `Status ne '${s}'`).join(" and ") : show === "done" ? DONE.map((s) => `Status eq '${s}'`).join(" or ") : "";
		const query = new URLSearchParams({
			$select: "ID,Number,Title,Status,WaitReason,UpdatedAt", $orderby: "UpdatedAt desc", $top: String(PAGE), $skip: String(skip), $count: "true",
			...(filter ? { $filter: filter } : {}), ...(q ? { $search: q } : {})
		});
		const list = await request<List>("GET", `${O}/Tickets?${query.toString()}`);
		return { value: list.value, more: skip + list.value.length < list["@odata.count"] };
	}
	private filter(values: Record<string, string>) {
		const { show, q } = { ...(this.json("m").getData() as { show: string; q: string }), ...values };
		this.router().navTo("tickets", { "?query": { ...(show !== "open" ? { show } : {}), ...(q ? { q } : {}) } }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.filter({ q: (event.getParameter("query") ?? "").trim() }); }
	onShow() { this.filter({}); }
	async onMore() {
		const model = this.json("m");
		const { show, q, value } = model.getData() as { show: string; q: string; value: object[] };
		await this.run(async () => {
			const next = await this.fetch(show, q, value.length);
			this.patch(model, { value: [...value, ...next.value], more: next.more });
		});
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().getBindingContext("m")!.getProperty("ID") as string }); }
	onReport() { this.router().navTo("ticketNew"); }
}
