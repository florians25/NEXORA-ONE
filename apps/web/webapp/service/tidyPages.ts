import type Button from "sap/m/Button";
import OverflowToolbarLayoutData from "sap/m/OverflowToolbarLayoutData";
import type UIComponent from "sap/ui/core/UIComponent";
import type Event from "sap/ui/base/Event";
import type EventProvider from "sap/ui/base/EventProvider";
import type Control from "sap/ui/core/Control";
import type View from "sap/ui/core/mvc/View";

import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import type ObjectPageSection from "sap/uxap/ObjectPageSection";

/** Welche Abschnitte sich einen Reiter teilen: Überschrift des Reiters → Überschriften der Abschnitte (Textschlüssel) */
const FILES = ["photo.title", "rep.files", "doc.nav", "flow.title", "con.history", "history"];
const TABS: Record<string, Record<string, string[]>> = {
	Repair: { "tab.overview": ["rep.intakeFindings", "rep.checks"], "tab.partsWork": ["rep.parts", "rep.work"], "tab.makerReturn": ["rep.outside", "rep.returnSection"], "tab.files": FILES },
	Partner: { "tab.overview": ["masterData", "contacts", "sites", "internalData"], "tab.service": ["tickets", "orders", "prj.nav", "ts.title"], "tab.salesContracts": ["sal.title", "con.nav"], "tab.files": FILES },
	Asset: { "tab.overview": ["masterData", "internalData"], "tab.history": ["fd.history", "rep.assetSection", "pur.asset.origin"], "tab.dependencies": ["relations", "ci.map", "ciImpact", "itm.processes"], "tab.files": FILES },
	Order: { "tab.overview": ["order.overview", "appointments", "order.checklist"], "tab.timesMaterial": ["order.times", "pur.material"], "tab.billing": ["positions", "con.coverageTitle"], "tab.files": ["reports", ...FILES] },
	Contract: { "tab.services": ["con.accounts", "con.services"], "tab.billing": ["con.billing", "con.costs"], "tab.files": FILES },
	ItsmRecord: { "mc.tab.riskPlan": ["itm.riskAndImpact", "itm.planning"], "itm.links": ["itm.links", "itm.statusPage"] },
	Project: { "tab.milestonesBudget": ["prj.milestoneSection", "prj.budget"], "tab.control": ["prj.control", "prj.reports"], "tab.files": FILES }
};
const keyOf = (section: ObjectPageSection) => (section.getBindingInfo("title") as { parts?: { path: string }[] } | undefined)?.parts?.[0]?.path ?? "";

/** Legt Abschnitte zusammen. Der frühere Abschnitt bleibt leer stehen und ist damit unsichtbar; seine Sichtbarkeit geht auf den Inhalt über. */
function joinSections(view: View, page: ObjectPageLayout) {
	const tabs = TABS[view.getViewName().split(".").pop()!];
	if (!tabs) return;
	for (const [title, keys] of Object.entries(tabs)) {
		const members = page.getSections().filter((s) => s.data("tab") === title || keys.includes(keyOf(s))), host = members.find((s) => s.data("tab") === title) ?? members[0];
		if (!host) continue;
		for (const section of members) {
			if (section.data("tab") === title) continue;
			const key = keyOf(section), shown = section.getBindingInfo("visible") as { parts: { path: string; model?: string }[]; formatter: (...v: unknown[]) => boolean } | undefined;
			for (const part of section.removeAllSubSections() as unknown as ReturnType<ObjectPageSection["getSubSections"]>) {
				part.bindProperty("title", { path: key, model: "i18n" });
				part.data("key", key);
				if (shown) part.bindProperty("visible", { parts: shown.parts.map(({ path, model }) => ({ path, model })), formatter: shown.formatter });
				// Reihenfolge wie in der Liste oben, auch wenn ein Abschnitt später geladen wird
				const at = host.getSubSections().findIndex((s) => keys.indexOf(s.data("key") as string) > keys.indexOf(key));
				host.insertSubSection(part, at < 0 ? host.getSubSections().length : at);
			}
			if (section === host) { section.data("tab", title); section.unbindProperty("visible", true).setVisible(true).bindProperty("title", { path: title, model: "i18n" }); }
		}
	}
}

/** Kopfzeile: der wichtigste Schritt, Bearbeiten und eine weitere Aktion bleiben sichtbar, der Rest steht im Menü „…“ */
const SHOWN = 3;
function calmActions(buttons: Control[]) {
	const visible = buttons.filter((b) => b.getVisible() && b.isA("sap.m.Button")) as Button[];
	const rank = (b: Button) => (b.getType() === "Emphasized" ? 0 : b.getId().endsWith("--edit") ? 1 : b.getType() === "Transparent" ? 3 : 2);
	const first = [...visible].sort((a, b) => rank(a) - rank(b)).slice(0, visible.length === SHOWN + 1 ? SHOWN + 1 : SHOWN);
	for (const b of visible) {
		const priority = first.includes(b) ? "NeverOverflow" : "AlwaysOverflow", now = b.getLayoutData() as OverflowToolbarLayoutData | null;
		if (now?.getPriority() !== priority) b.setLayoutData(new OverflowToolbarLayoutData({ priority: first.includes(b) ? "High" : "AlwaysOverflow" }));
	}
}

/** Angaben ohne Inhalt ausblenden: Beschriftung und Strich lenken nur ab. Felder zum Ausfüllen bleiben stehen. */
const FORMS = ".sapUxAPObjectPageLayout .sapUiForm, .mcFlat .sapUiForm, .nxWorkSide .sapUiForm";
function hideEmpty() {
	for (const label of document.querySelectorAll<HTMLElement>(FORMS.split(", ").map((f) => `${f} .sapUiFormElementLbl`).join(", "))) {
		const cells: Element[] = [];
		for (let next = label.nextElementSibling; next && !next.classList.contains("sapUiFormElementLbl"); next = next.nextElementSibling) cells.push(next);
		const empty = cells.length > 0 && cells.every((c) => /^[–\s]*$/.test(c.textContent) && !c.querySelector("input, textarea, select, button, img, svg, [role=combobox], .sapUiIcon"));
		for (const x of [label, ...cells]) x.classList.toggle("nxEmpty", empty);
	}
	// Steht dieselbe Überschrift gleich noch einmal über der Tabelle, genügt eine
	for (const head of document.querySelectorAll<HTMLElement>(".sapUxAPObjectPageSubSectionHeader")) {
		const title = head.querySelector(".sapUxAPObjectPageSubSectionTitle")?.textContent.trim(), inner = head.nextElementSibling?.querySelector(".sapMTB .sapMTitle, .nxStack > .sapMTitle")?.textContent.trim();
		head.classList.toggle("nxEmpty", !!title && !!inner && inner.replace(/ \([\d/. ]+\)$/, "") === title && !head.querySelector("button:not(.sapMTBHiddenElement)"));
	}
}
function watchEmpty() {
	let due = false;
	new MutationObserver(() => {
		if (due) return;
		due = true;
		requestAnimationFrame(() => { due = false; hideEmpty(); });
	}).observe(document.body, { subtree: true, childList: true, characterData: true });
}

export function tidyPages(component: UIComponent) {
	(component.getRouter().getViews() as unknown as EventProvider).attachEvent("created", (event: Event<{ view: View }>) => {
		const view = event.getParameter("view")!, page = view.byId("page") as ObjectPageLayout | undefined;
		if (page?.isA("sap.uxap.ObjectPageLayout")) page.addEventDelegate({ onBeforeRendering: () => joinSections(view, page) });
		const title = page?.isA("sap.uxap.ObjectPageLayout") ? page.getHeaderTitle() as unknown as Control & { getActions(): Control[] } : undefined;
		title?.addEventDelegate({ onBeforeRendering: () => calmActions(title.getActions()) });
	});
	watchEmpty();
}
