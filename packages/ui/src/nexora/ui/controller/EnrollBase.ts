import { request } from "../service/Api";
import AccountBase from "./AccountBase";

/**
 * Nur noch die Einrichtung eines zweiten Faktors ist möglich: die Übergangsfrist ist abgelaufen.
 * @namespace nexora.ui.controller
 */
export default class EnrollBase extends AccountBase {
	onInit() { this.prepare(); void this.loadSecurity(); }
	/** Der Dialog mit den Wiederherstellungscodes ist geschlossen: weiter zur Anwendung */
	override onMfaClosed() { if (this.json("mfa").getProperty("/step") === "done") window.location.reload(); }
	async onLogout() { if (await this.run(() => request("POST", "/api/v1/auth/logout"))) window.location.reload(); }
}
