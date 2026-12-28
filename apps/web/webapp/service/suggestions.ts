import InvisibleText from "sap/ui/core/InvisibleText";
import Element from "sap/ui/core/Element";
import type List from "sap/m/List";

/** OpenUI5 benennt das Vorschlagsfenster, aber nicht die Auswahlliste darin. Screenreader brauchen den Namen an der Liste. */
export function nameSuggestionLists(): void {
	document.addEventListener("focusin", (event) => {
		const input = Element.closestTo(event.target as HTMLElement);
		const list = input?.isA("sap.m.Input") ? (Element.getElementById(`${input.getId()}-popup-list`) as List | undefined) : undefined;
		if (list?.isA("sap.m.List") && !list.getAriaLabelledBy().length) list.addAriaLabelledBy(InvisibleText.getStaticId("sap.m", "INPUT_AVALIABLE_VALUES"));
	});
}
