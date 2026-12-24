import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { request } from "../service/Api";
import ItsmBase from "./ItsmBase";

interface Row { source: "item" | "license"; id: string; number: string; name: string; type: string; partnerName: string; expiresOn: string; daysLeft: number; renews: boolean; typeText: string }

/**
 * Ablaufende Zertifikate, Domains, Geräte und Lizenzen in einer Liste.
 * @namespace nexora.web.controller
 */
export default class ItsmExpiring extends ItsmBase {
	private all: Row[] = [];

	onInit() {
		this.setJson("e", { q: "", days: "90", type: "all", types: [], rows: [], busy: false });
		this.router().getRoute("expiring")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { days, type } = ((event.getParameter("arguments") as { "?query"?: { days?: string; type?: string } })["?query"]) ?? {};
			this.patch(this.json("e"), { days: ["0", "30", "90", "365"].includes(days ?? "") ? days : "90", type: type ?? "all" });
			void this.load();
		});
	}
	private async load() {
		const model = this.json("e");
		model.setProperty("/busy", true);
		await this.run(async () => {
			const { value } = await request<{ value: Row[] }>("GET", `/api/v1/itsm/expiring?days=${model.getProperty("/days") as string}`);
			const typeText = (type: string) => this.text(type === "license" ? "itm.license" : `ciType.${type}`);
			this.all = value.map((r) => ({ ...r, typeText: typeText(r.type), daysText: this.itm.days.call(this, r.daysLeft), daysState: this.itm.daysState(r.daysLeft) }));
			model.setProperty("/types", [{ key: "all", text: this.text("view.all") }, ...[...new Set(["certificate", "domain", "license", ...value.map((r) => r.type)])].map((key) => ({ key, text: typeText(key) }))]);
			this.show();
		});
		model.setProperty("/busy", false);
	}
	private show() {
		const { q, type } = this.json("e").getData() as { q: string; type: string };
		const term = q.trim().toLowerCase();
		this.json("e").setProperty("/rows", this.all.filter((r) => (type === "all" || r.type === type) && (!term || `${r.name} ${r.number} ${r.partnerName}`.toLowerCase().includes(term))));
	}
	onFilter() { this.show(); }
	onDays() { this.router().navTo("expiring", { "?query": { days: this.json("e").getProperty("/days") as string, type: this.json("e").getProperty("/type") as string } }, true); }
	onOpen(event: ListItemBase$PressEvent) { const r = event.getSource().getBindingContext("e")!.getObject() as Row; this.router().navTo(r.source === "license" ? "license" : "asset", { id: r.id }); }
	onNavBack() { this.router().navTo("licenses", {}); }
}
