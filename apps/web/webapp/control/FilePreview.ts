import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

/**
 * Zeigt PDF oder Bild aus der eigenen Anwendung. Der Server liefert nur diese Typen zur Anzeige und sperrt Skripte per CSP.
 * @namespace nexora.web.control
 */
export default class FilePreview extends Control {
	static readonly metadata: MetadataOptions = {
		properties: { src: { type: "string", defaultValue: "" }, mimeType: { type: "string", defaultValue: "" }, label: { type: "string", defaultValue: "" } }
	};
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, preview: FilePreview) {
			const get = (name: string) => preview.getProperty(name) as string, src = get("src");
			rm.openStart("div", preview).class("docPreview");
			// Große Bilder scrollen im Rahmen, auch mit der Tastatur
			if (get("mimeType").startsWith("image/")) rm.attr("tabindex", "0").attr("role", "group").attr("aria-label", get("label"));
			rm.openEnd();
			// Nur Pfade der eigenen Schnittstelle
			if (src.startsWith("/api/v1/")) {
				if (get("mimeType").startsWith("image/")) rm.voidStart("img").attr("src", src).attr("alt", get("label")).voidEnd();
				else rm.openStart("iframe").attr("src", src).attr("title", get("label")).openEnd().close("iframe");
			}
			rm.close("div");
		}
	};
}
