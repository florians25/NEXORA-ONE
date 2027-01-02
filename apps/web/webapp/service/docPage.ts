import type Button from "sap/m/Button";
import type IconTabBar from "sap/m/IconTabBar";
import type IconTabFilter from "sap/m/IconTabFilter";
import type VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import { foldCard } from "./foldCard";
import { startTab } from "./shownTab";
import { calmActions } from "./tidyPages";

/** Gemeinsames der Vorgangsseiten: Bereiche rechts auf- und zuklappbar, gemerkter Reiter, ruhige Kopfzeile. */
export class DocPage {
	private readonly owner: BaseController;
	private shownFor = "";

	/** `cards` sind die Bereiche der rechten Spalte; ihr Zustand bleibt je Seite auf diesem Gerät. */
	constructor(owner: BaseController, page: string, cards: string[]) {
		this.owner = owner;
		for (const id of cards) foldCard(owner, `${page}-${id}`, owner.byId(id) as VBox, true);
	}
	/** Nach dem Laden: Beim Neuladen bleibt der Reiter, ein anderer Datensatz beginnt mit `startTab`; ein ausgeblendeter Reiter wird nie gezeigt. */
	settle(id: string, draft?: string) {
		const tabs = this.owner.byId("tabs") as IconTabBar | undefined;
		if (tabs) this.keepTab(tabs, id, draft);
		calmActions((this.owner.byId("page") as DynamicPage).getTitle().getActions() as Button[]);
	}
	private keepTab(tabs: IconTabBar, id: string, draft?: string) {
		const open = (tabs.getItems() as IconTabFilter[]).filter((t) => t.getVisible());
		if (this.shownFor !== id) {
			tabs.setSelectedKey(startTab(this.owner, draft));
			// Ein anderer Beleg beginnt oben mit offenem Kopf, auch wenn der vorige gescrollt war
			// Erst nach dem Zeichnen: vorher stellt die Seite ihre alte Stelle wieder her
			const page = this.owner.byId("page") as DynamicPage | undefined;
			if (this.shownFor) setTimeout(() => page?.getDomRef("contentWrapper")?.scrollTo(0, 0), 50);
		}
		this.shownFor = id;
		if (!open.some((t) => t.getKey() === tabs.getSelectedKey()) && open.length) tabs.setSelectedKey(open[0].getKey());
	}
	show(tab: string) { (this.owner.byId("tabs") as IconTabBar).setSelectedKey(tab); }
	/** Lädt ein Fragment in einen Reiter oder Bereich der Seite */
	async place(fragment: string, host: string) {
		(this.owner.byId(host) as VBox).addItem(await this.owner.loadFragment({ name: `nexora.web.fragment.${fragment}`, addToDependents: false }) as Control);
	}
}
/** Schritte der Kopfzeile: alles vor `at` ist erledigt; `skipped` nennt Schritte, die es bei diesem Vorgang nicht gab. */
export const path = (names: string[], at: number, skipped: number[] = []) => names.map((name, i) => ({ name, state: skipped.includes(i) ? "skipped" : i < at ? "done" : i === at ? "current" : "open" }));
