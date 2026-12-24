import MessageBox from "sap/m/MessageBox";
import { ApiError } from "./Api";
import type BaseController from "../controller/BaseController";

export const isUndeliverable = (e: unknown) => e instanceof ApiError && e.code === "MAIL_UNDELIVERABLE";

/** Versendet; meldet der Server eine zuletzt unzustellbare Adresse, entscheidet die Person. Lehnt sie ab, bleibt es beim Fehler. */
export async function sendAnyway<T>(owner: BaseController, send: (confirm: { confirmUndeliverable?: true }) => Promise<T>): Promise<T> {
	try { return await send({}); } catch (e) {
		if (!isUndeliverable(e)) throw e;
		const go = owner.text("mbx.sendAnyway");
		const yes = await new Promise<boolean>((resolve) => {
			MessageBox.warning(owner.text("mbx.undeliverableConfirm"), { actions: [go, MessageBox.Action.CANCEL], emphasizedAction: MessageBox.Action.CANCEL, onClose: (a: string | null) => resolve(a === go) });
		});
		if (!yes) throw e;
		return send({ confirmUndeliverable: true });
	}
}
