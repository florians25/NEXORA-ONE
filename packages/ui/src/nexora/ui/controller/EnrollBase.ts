import { request } from "../service/Api";
import AccountBase from "./AccountBase";

/**
 * Nur noch die Einrichtung eines zweiten Faktors ist möglich: die Übergangsfrist ist abgelaufen.
 * @namespace nexora.ui.controller
 */
export default class EnrollBase extends AccountBase {
	onInit() { this.prepare(); void this.loadSecurity(); }
	/** Sitzungen und Geräte sind bis zur Einrichtung gesperrt; ihre Abfrage würde die Seite endlos neu laden */
	protected override async loadSecurity() {
		await this.run(async () => this.patch(this.json("sec"), await request<object>("GET", "/api/v1/me/security")));
		this.json("sec").setProperty("/loading", false);
	}
	/** Der Dialog mit den Wiederherstellungscodes ist geschlossen: weiter zur Anwendung */
	override onMfaClosed() { if (this.json("mfa").getProperty("/step") === "done") window.location.reload(); }
	async onLogout() { if (await this.run(() => request("POST", "/api/v1/auth/logout"))) window.location.reload(); }
}
