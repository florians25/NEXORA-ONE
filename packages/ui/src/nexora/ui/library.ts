import Lib from "sap/ui/core/Lib";
import "sap/m/library";
import "sap/ui/core/library";

/**
 * Gemeinsame Bausteine der internen Anwendung und des Kundenportals. Ohne eigene Texte:
 * die Bausteine lesen ihre Schlüssel aus der Textdatei der jeweiligen App (geprüft in packages/domain/test/i18n.test.ts).
 * @namespace nexora.ui
 */
const library = Lib.init({
	apiVersion: 2,
	name: "nexora.ui",
	version: "${version}",
	dependencies: ["sap.ui.core", "sap.m"],
	noLibraryCSS: true,
	controls: ["nexora.ui.control.SignaturePad"]
});

export default library;
