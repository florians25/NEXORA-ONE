import Control from "sap/ui/core/Control";
import type RenderManager from "sap/ui/core/RenderManager";
import IconPool from "sap/ui/core/IconPool";

export interface Card { title: string; text: string; meta: string; icon: string; href: string }

/**
 * Auswahl als Karten mit echten Links (in neuem Tab zu öffnen, mit der Tastatur erreichbar).
 * @namespace nexora.portal.control
 */
export default class CardList extends Control {
	static readonly metadata = { properties: { items: { type: "object[]", defaultValue: [] }, label: { type: "string", defaultValue: "" } } };
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, control: CardList) {
			rm.openStart("ul", control).class("porCards").attr("aria-label", control.getProperty("label") as string).openEnd();
			for (const card of control.getProperty("items") as Card[]) {
				const icon = IconPool.getIconInfo(card.icon, undefined, "sync") as { content: string; fontFamily: string } | undefined;
				rm.openStart("li").openEnd().openStart("a").attr("href", card.href).class("porCard").openEnd();
				rm.openStart("span").class("porIcon").attr("aria-hidden", "true").style("font-family", icon?.fontFamily ?? "SAP-icons").openEnd().text(icon?.content ?? "").close("span");
				rm.openStart("strong").openEnd().text(card.title).close("strong");
				rm.openStart("span").openEnd().text(card.text).close("span");
				if (card.meta) rm.openStart("span").class("porCardMeta").openEnd().text(card.meta).close("span");
				rm.close("a").close("li");
			}
			rm.close("ul");
		}
	};
}
