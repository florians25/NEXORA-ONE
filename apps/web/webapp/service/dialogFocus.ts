import type Dialog from "sap/m/Dialog";
import Element from "sap/ui/core/Element";
import type ManagedObject from "sap/ui/base/ManagedObject";

/**
 * OpenUI5 setzt den Anfangsfokus nach der Öffnungsbewegung (0,3 s) ein zweites Mal. Wer bis dahin schon in einem anderen Feld steht, etwa mit dem Handscanner, schriebe sonst im ersten weiter.
 * Während des Öffnens gilt deshalb das zuletzt gewählte Feld als Anfangsfeld; danach wieder das ursprüngliche.
 */
export function keepDialogFocus(): void {
	const opening = new WeakSet<Dialog>(), opened = new WeakSet<Dialog>();
	document.addEventListener("focusin", (event) => {
		const target = Element.closestTo(event.target as HTMLElement);
		let parent = target?.getParent() as ManagedObject | null | undefined;
		while (parent && !(parent.isA("sap.m.Dialog") as boolean)) parent = parent.getParent();
		const dialog = parent as Dialog | null | undefined;
		if (!target || !dialog || opened.has(dialog)) return;
		if (!opening.has(dialog)) {
			const initial = dialog.getInitialFocus();
			opening.add(dialog);
			dialog.attachEventOnce("afterOpen", () => { opening.delete(dialog); opened.add(dialog); dialog.setInitialFocus(initial!); });
			dialog.attachEventOnce("afterClose", () => opened.delete(dialog));
		}
		dialog.setInitialFocus(target.getId());
	});
}
