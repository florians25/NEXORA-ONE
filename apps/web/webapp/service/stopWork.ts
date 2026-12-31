import MessageToast from "sap/m/MessageToast";
import type UIComponent from "sap/ui/core/UIComponent";
import type BaseController from "../controller/BaseController";
import Timer from "./Timer";

/** Beendet die laufende Zeit mit einem Klick und nennt die erfasste Dauer. */
export function stopWork(owner: BaseController): Promise<boolean> {
	const timer = Timer.of(owner.getOwnerComponent() as UIComponent);
	return owner.run(async () => {
		// Ein anderes Gerät kann inzwischen beendet oder gewechselt haben
		await timer.refresh();
		if (!timer.active()) return;
		const worked = timer.model.getProperty("/text") as string;
		await timer.stop();
		MessageToast.show(owner.text("timer.stopped", [worked]));
	});
}
