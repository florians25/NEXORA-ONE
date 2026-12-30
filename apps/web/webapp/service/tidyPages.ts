import type Button from "sap/m/Button";
import OverflowToolbarLayoutData from "sap/m/OverflowToolbarLayoutData";
import type Control from "sap/ui/core/Control";


/** Kopfzeile: der wichtigste Schritt, Bearbeiten und eine weitere Aktion bleiben sichtbar, der Rest steht im Menü „…“ */
const SHOWN = 3;
export function calmActions(buttons: Control[]) {
	const visible = buttons.filter((b) => b.getVisible() && b.isA("sap.m.Button") && !!(b as Button).getText()) as Button[];
	const rank = (b: Button) => (b.getType() === "Emphasized" ? 0 : b.getId().endsWith("--edit") ? 1 : b.getType() === "Transparent" ? 3 : 2);
	const first = [...visible].sort((a, b) => rank(a) - rank(b)).slice(0, visible.length === SHOWN + 1 ? SHOWN + 1 : SHOWN);
	for (const b of visible) {
		const priority = first.includes(b) ? "NeverOverflow" : "AlwaysOverflow", now = b.getLayoutData() as OverflowToolbarLayoutData | null;
		if (now?.getPriority() !== priority) b.setLayoutData(new OverflowToolbarLayoutData({ priority: first.includes(b) ? "High" : "AlwaysOverflow" }));
	}
}

/** Angaben ohne Inhalt ausblenden: Beschriftung und Strich lenken nur ab. Felder zum Ausfüllen bleiben stehen. */
const FORMS = ".nxWorkMain .sapUiForm, .nxWorkSide .sapUiForm";
function hideEmpty() {
	for (const label of document.querySelectorAll<HTMLElement>(FORMS.split(", ").map((f) => `${f} .sapUiFormElementLbl`).join(", "))) {
		const cells: Element[] = [];
		for (let next = label.nextElementSibling; next && !next.classList.contains("sapUiFormElementLbl"); next = next.nextElementSibling) cells.push(next);
		const empty = cells.length > 0 && !label.closest(".nxKeep") && cells.every((c) => /^[–\s]*$/.test(c.textContent) && !c.querySelector("input, textarea, select, button, img, svg, [role=combobox], .sapUiIcon"));
		for (const x of [label, ...cells]) x.classList.toggle("nxEmpty", empty);
	}
}
function watchEmpty() {
	let due = false;
	new MutationObserver(() => {
		if (due) return;
		due = true;
		requestAnimationFrame(() => { due = false; hideEmpty(); });
	}).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
}

export function tidyPages() { watchEmpty(); }
