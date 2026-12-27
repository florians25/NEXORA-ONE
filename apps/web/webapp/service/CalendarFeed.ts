import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import type OrderBase from "../controller/OrderBase";
import { request } from "./Api";
import { showUrl } from "./Signing";

const FEED = "/api/v1/me/calendar-feed";
/** Eigene Termine im Kalenderprogramm: einmal abonnieren oder als Datei laden. Die Adresse zeigt der Server nur beim Erstellen. */
export async function openCalendarFeed(owner: OrderBase) {
	let feed: { createdAt: string; lastUsedAt: string | null } | null = null;
	if (!(await owner.run(async () => { ({ feed } = await request<{ feed: typeof feed }>("GET", FEED)); }))) return;
	const since = feed as { createdAt: string; lastUsedAt: string | null } | null, date = (v: string) => owner.formatter.dateTime(v);
	const state = !since ? owner.text("cal.off") : since.lastUsedAt ? owner.text("cal.used", [date(since.createdAt), date(since.lastUsedAt)]) : owner.text("cal.unused", [date(since.createdAt)]);
	const create = async () => {
		if (since && !(await owner.confirm(owner.text("cal.renewConfirm"), owner.text("cal.renew")))) return;
		let url = "";
		if (!(await owner.run(async () => { ({ url } = await request<{ url: string }>("POST", FEED)); }, dialog))) return;
		dialog.close();
		await showUrl(owner, { title: owner.text("cal.address"), label: owner.text("cal.addressLabel"), url, hint: owner.text("cal.addressHint") });
	};
	const stop = async () => { if (await owner.run(() => request("DELETE", FEED), dialog)) { dialog.close(); MessageToast.show(owner.text("cal.stopped")); } };
	const dialog: Dialog = new Dialog({
		title: owner.text("cal.title"), contentWidth: "32rem",
		content: [new VBox({ renderType: "Bare", items: [new Text({ text: owner.text("cal.intro") }), new Text({ text: state })] }).addStyleClass("nxStack sapUiSmallMargin")],
		buttons: [
			new Button({ text: owner.text(since ? "cal.renew" : "cal.create"), type: "Emphasized", press: () => void create() }),
			...(since ? [new Button({ text: owner.text("cal.stop"), press: () => void stop() })] : []),
			new Button({ text: owner.text("cal.file"), press: () => { window.location.assign("/api/v1/me/calendar"); dialog.close(); } }),
			new Button({ text: owner.text("close"), press: () => dialog.close() })
		],
		afterClose: () => dialog.destroy()
	});
	owner.getView()!.addDependent(dialog);
	dialog.open();
}
