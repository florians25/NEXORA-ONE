import MessageBox from "sap/m/MessageBox";
import { ApiError, request } from "./Api";
import type BaseController from "../controller/BaseController";

export const isUndeliverable = (e: unknown) => e instanceof ApiError && e.code === "MAIL_UNDELIVERABLE";

/** Warnung, wenn den Kunden keine E-Mails zu diesem Vorgang erreichen; sonst leer. Ein Fehler dabei stört die Seite nicht. */
export async function reachText(owner: BaseController, key: "orderId" | "repairId", id: string): Promise<string> {
	if (!owner.session().permissions.includes("partner.read")) return "";
	const { reason, recipient } = await request<{ reason: string; recipient: string }>("GET", `/api/v1/communication/reach?${key}=${id}`).catch(() => ({ reason: "", recipient: "" }));
	return reason ? owner.text(`mbx.reach.${reason}`, [recipient]) : "";
}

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
