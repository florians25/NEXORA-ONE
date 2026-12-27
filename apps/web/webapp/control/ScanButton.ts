import Button from "sap/m/Button";

/**
 * Schaltfläche für den Kamerascan. Fehlt der Zugriff auf Kameras (kein HTTPS, alter Browser), bleibt sie weg.
 * @namespace nexora.web.control
 */
export default class ScanButton extends Button {
	// Zeichnet wie die normale Schaltfläche
	static renderer = { apiVersion: 2 };
	init() {
		super.init();
		this.setIcon("sap-icon://bar-code");
		this.bindProperty("tooltip", { path: "i18n>scan.open" });
		this.setVisible(!!navigator.mediaDevices?.getUserMedia);
	}
}
