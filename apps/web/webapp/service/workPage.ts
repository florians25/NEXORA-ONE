import type IconTabBar from "sap/m/IconTabBar";
import type IconTabFilter from "sap/m/IconTabFilter";
import Title from "sap/m/Title";
import type VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import type Control from "sap/ui/core/Control";
import type ObjectPageSection from "sap/uxap/ObjectPageSection";
import type BaseController from "../controller/BaseController";
import { foldCard } from "./foldCard";
import { addRelated, type NextStep } from "./related";
import { calmActions } from "./tidyPages";

/** Zustand eines Schritts in der Leiste „Weg des Belegs“ */
export interface PathStep { name: string; state: "done" | "current" | "open" | "ended" }
/** Alle Schritte vor dem aktuellen sind erledigt. `ended` kennzeichnet einen abgebrochenen Weg. */
export function pathOf(names: string[], at: number, last: "current" | "done" | "ended" = "current"): PathStep[] {
	return names.map((name, i) => ({ name, state: i < at ? "done" : i === at ? last : "open" }));
}

/**
 * Detailseite mit Reitern in der Mitte und einklappbaren Gruppen rechts. Die Ansicht braucht `page`, `tabs`, `side` und je Fragment einen Platz.
 * Beim Neuladen bleibt der gewählte Reiter, ein anderer Datensatz beginnt vorn.
 */
export class WorkPage {
	private readonly owner: BaseController;
	private id = "";

	constructor(owner: BaseController, name: string, cards: string[], steps?: NextStep[]) {
		this.owner = owner;
		owner.setJson("tab", { key: this.first() });
		if (steps) { owner.setJson("flow", { rows: [], related: [], nodes: [], edges: [], empty: true }); addRelated(owner, 0, steps); }
		for (const card of cards) foldCard(owner, `${name}-${card}`, owner.byId(card) as VBox, true);
		const title = this.title();
		title.addEventDelegate({ onBeforeRendering: () => calmActions(title.getActions()) });
	}
	private title() { return (this.owner.byId("page") as DynamicPage).getTitle() as unknown as Control & { getActions(): Control[] }; }
	private first() { return ((this.owner.byId("tabs") as IconTabBar).getItems()[0] as IconTabFilter).getKey(); }
	/** Lädt Fragmente nach Recht in ihren Platz; mehrere Rechte mit `|` bedeuten „eines davon“. */
	async fill(parts: [permission: string, fragment: string, host: string][]) {
		const mine = this.owner.session().permissions;
		for (const [permission, name, host] of parts) {
			if (permission && !permission.split("|").some((p) => mine.includes(p))) continue;
			const part = await this.owner.loadFragment({ name: `nexora.web.fragment.${name}`, addToDependents: false }) as Control, box = this.owner.byId(host) as VBox;
			if (!part.isA("sap.uxap.ObjectPageSection")) { box.addItem(part); continue; }
			// Bereich, den auch Seiten mit Abschnitten nutzen
			const section = part as ObjectPageSection, title = section.getBindingInfo("title") as { parts: { path: string }[] };
			box.addItem(new Title({ text: this.owner.text(title.parts[0].path), level: "H2" }));
			for (const sub of section.getSubSections()) for (const block of sub.removeAllBlocks() as unknown as Control[]) box.addItem(block);
			section.destroy();
		}
	}
	/** Nach dem Laden der Daten */
	show(id: string) {
		if (id !== this.id) this.open(this.first());
		this.id = id;
		calmActions(this.title().getActions());
	}
	open(tab: string) { this.owner.json("tab").setProperty("/key", tab); }
}
