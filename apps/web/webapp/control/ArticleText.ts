import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

/**
 * Text eines Artikels mit Tabellen und Bildern. `sap.m.FormattedText` kennt beides nicht, `sap.ui.core.HTML` verletzt die Sicherheitsrichtlinie der Seite.
 * Nur für HTML aus der Wissensdatenbank: Der Server maskiert dort jede Eingabe und erzeugt ausschließlich eigene Elemente (packages/domain/src/markdown.ts).
 * @namespace nexora.web.control
 */
export default class ArticleText extends Control {
	static readonly metadata: MetadataOptions = { properties: { html: { type: "string", defaultValue: "" } } };
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, control: ArticleText) {
			rm.openStart("div", control).class("nxArticle").openEnd().unsafeHtml(control.getProperty("html") as string).close("div");
		}
	};
}
