import type NavigationList from "sap/tnt/NavigationList";
import type NavigationListItem from "sap/tnt/NavigationListItem";
import CustomData from "sap/ui/core/CustomData";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";

const INTERVAL = 60_000;
const short = (n: number) => (n > 999 ? "999+" : String(n));

/** Zahl der offenen Vorgänge an den Einträgen der Seitennavigation; ein zugeklappter Eintrag zeigt die Summe seiner Unterpunkte. */
export default class NavCounts {
	private readonly owner: BaseController;
	private readonly list: NavigationList;
	private running = false;
	constructor(owner: BaseController, list: NavigationList) {
		this.owner = owner;
		this.list = list;
		setInterval(() => { if (!document.hidden) void this.load(); }, INTERVAL);
	}
	/** Fehlt die Antwort, bleibt der letzte Stand stehen; dafür braucht niemand eine Fehlermeldung */
	async load() {
		if (this.running) return;
		this.running = true;
		try {
			const { counts } = await request<{ counts: Record<string, number> }>("GET", "/api/v1/navigation/counts");
			for (const group of this.list.getItems() as NavigationListItem[]) if (group.getKey() in counts && !group.getItems().length) this.show(group, counts); else for (const item of group.getItems()) this.show(item, counts);
		}
		catch { /* nächster Versuch mit dem nächsten Seitenwechsel */ }
		finally { this.running = false; }
	}
	private show(item: NavigationListItem, counts: Record<string, number>): number {
		if (!item.getVisible()) return 0;
		const own = counts[item.getKey()] ?? 0, children = item.getItems(), total = own + children.reduce((sum, x) => sum + this.show(x, counts), 0);
		this.mark(item, "count", own);
		if (children.length) this.mark(item, "total", total);
		const hint = total ? this.owner.text("nav.open", [item.getText(), String(total)]) : "";
		if ((item.getTooltip() ?? "") !== hint) item.setTooltip(hint);
		return total;
	}
	private mark(item: NavigationListItem, key: string, n: number) {
		const known = item.getCustomData().find((x) => x.getKey() === key), value = n ? short(n) : "";
		if ((known?.getValue() ?? "") === value) return;
		if (known) item.removeCustomData(known)?.destroy();
		if (value) item.addCustomData(new CustomData({ key, value, writeToDom: true }));
	}
}
