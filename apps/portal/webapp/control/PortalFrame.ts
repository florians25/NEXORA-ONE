import Control from "sap/ui/core/Control";
import type RenderManager from "sap/ui/core/RenderManager";
import IconPool from "sap/ui/core/IconPool";

export interface NavItem { key: string; text: string; icon: string; hash: string }
/** So viele Bereiche passen je Breite; der Rest steht unter „Mehr“ (gleiche Grenzen in css/style.css). */
const PHONE = 4, TABLET = 5, DESKTOP = 8;

/**
 * Rahmen des Portals mit echten Landmarken und echten Links: Kopf, Navigation und Hauptbereich.
 * Am Smartphone liegt die Navigation unten, in Daumenreichweite.
 * @namespace nexora.portal.control
 */
export default class PortalFrame extends Control {
	static readonly metadata = {
		properties: {
			provider: { type: "string", defaultValue: "" }, customer: { type: "string", defaultValue: "" }, user: { type: "string", defaultValue: "" },
			items: { type: "object[]", defaultValue: [] }, current: { type: "string", defaultValue: "" }, unread: { type: "int", defaultValue: 0 },
			texts: { type: "object", defaultValue: {} }
		},
		aggregations: { content: { type: "sap.ui.core.Control", multiple: false } },
		defaultAggregation: "content",
		events: { signOut: {} }
	};

	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, frame: PortalFrame) {
			const id = frame.getId();
			const get = <T>(name: string) => frame.getProperty(name) as T;
			const t = get<Record<string, string>>("texts");
			const items = get<NavItem[]>("items"), current = get<string>("current"), unread = get<number>("unread");
			const icon = (name: string) => {
				const info = IconPool.getIconInfo(name, undefined, "sync") as { content: string; fontFamily: string } | undefined;
				rm.openStart("span").class("porIcon").attr("aria-hidden", "true").style("font-family", info?.fontFamily ?? "SAP-icons").openEnd().text(info?.content ?? "").close("span");
			};
			const link = (item: NavItem, itemClass: string) => {
				rm.openStart("li").class(itemClass).openEnd();
				rm.openStart("a").attr("href", item.hash).class("porNavLink");
				if (item.key === current) rm.attr("aria-current", "page");
				rm.openEnd();
				icon(item.icon);
				rm.openStart("span").openEnd().text(item.text).close("span").close("a").close("li");
			};

			rm.openStart("div", frame).class("porFrame").openEnd();
			rm.openStart("button").attr("type", "button").class("porSkip").attr("data-act", "skip").openEnd().text(t.skip ?? "").close("button");

			rm.openStart("header").class("porHeader").openEnd().openStart("div").class("porHeaderInner").openEnd();
			rm.openStart("a").attr("href", "#/").class("porBrand").openEnd();
			rm.voidStart("img").attr("src", "logo.svg").attr("alt", "").attr("width", "28").attr("height", "28").voidEnd();
			rm.openStart("span").class("porBrandText").openEnd();
			rm.openStart("strong").openEnd().text(get("provider")).close("strong");
			rm.openStart("span").openEnd().text(get("customer")).close("span").close("span").close("a");
			rm.openStart("div").class("porTools").openEnd();
			rm.openStart("a").attr("href", "#/notifications").class("porTool").attr("aria-label", unread ? t.unread ?? "" : t.notifications ?? "").attr("title", t.notifications ?? "");
			if (current === "notifications") rm.attr("aria-current", "page");
			rm.openEnd();
			icon("bell");
			if (unread) rm.openStart("span").class("porBadge").attr("aria-hidden", "true").openEnd().text(unread > 99 ? "99+" : String(unread)).close("span");
			rm.close("a");
			rm.openStart("a").attr("href", "#/account").class("porTool").attr("aria-label", `${t.account ?? ""}: ${get<string>("user")}`).attr("title", t.account ?? "");
			if (current === "profile") rm.attr("aria-current", "page");
			rm.openEnd();
			icon("customer");
			rm.openStart("span").class("porToolText").openEnd().text(get("user")).close("span").close("a");
			rm.openStart("button").attr("type", "button").class("porTool").attr("data-act", "out").attr("aria-label", t.signOut ?? "").attr("title", t.signOut ?? "").openEnd();
			icon("log");
			rm.close("button").close("div").close("div").close("header");

			rm.openStart("nav").class("porNav").attr("aria-label", t.navigation ?? "").openEnd();
			rm.openStart("ul").openEnd();
			// Die Startseite steht immer vorn; was nicht passt, erscheint zusätzlich unter „Mehr“ und CSS zeigt genau eine der beiden Stellen
			const level = (i: number) => (i < PHONE ? "porAll" : i < TABLET ? "porFromTablet" : i < DESKTOP ? "porFromDesktop" : "porNever");
			items.forEach((item, i) => { link(item, level(i)); });
			if (items.length > PHONE) {
				rm.openStart("li").class("porMoreItem").class(items.length > DESKTOP ? "porMoreAlways" : items.length > TABLET ? "porMoreTablet" : "porMorePhone").openEnd();
				rm.openStart("details", `${id}-more`).class("porMore").openEnd();
				rm.openStart("summary").class("porNavLink");
				const at = items.findIndex((i) => i.key === current);
				if (at >= PHONE) rm.class(at >= DESKTOP ? "porHereAlways" : at >= TABLET ? "porHereTablet" : "porHerePhone");
				rm.openEnd();
				icon("overflow");
				rm.openStart("span").openEnd().text(t.more ?? "").close("span").close("summary");
				rm.openStart("ul").openEnd();
				items.forEach((item, i) => { if (i >= PHONE) link(item, `${level(i)}Not`); });
				rm.close("ul").close("details").close("li");
			}
			rm.close("ul").close("nav");

			rm.openStart("main", `${id}-main`).class("porMain").attr("tabindex", "-1").openEnd();
			const content = frame.getAggregation("content") as Control | null;
			if (content) rm.renderControl(content);
			rm.close("main").close("div");
		}
	};

	private more() { return this.getDomRef("more") as HTMLDetailsElement | null; }
	private readonly closeMore = (event: Event) => {
		const more = this.more();
		if (more?.open && !more.contains(event.target as Node)) more.open = false;
	};
	onBeforeRendering() { document.removeEventListener("click", this.closeMore); }
	onAfterRendering() { document.addEventListener("click", this.closeMore); }
	exit() { document.removeEventListener("click", this.closeMore); }

	onclick(event: Event) {
		const act = (event.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
		if (act === "out") this.fireEvent("signOut");
		else if (act === "skip") { if (!this.focusTitle()) (this.getDomRef("main") as HTMLElement).focus(); }
		else if ((event.target as HTMLElement).closest(".porMore a")) this.more()!.open = false;
	}
	onsapescape() {
		const more = this.more();
		if (more?.open) { more.open = false; (more.querySelector("summary") as HTMLElement).focus(); }
	}
	/** Fokus auf die sichtbare Überschrift: Vorleser melden so die neue Seite. False, solange sie noch lädt. */
	focusTitle(): boolean {
		const title = [...(this.getDomRef("main")?.querySelectorAll<HTMLElement>("h1") ?? [])].find((h) => h.offsetParent !== null);
		title?.setAttribute("tabindex", "-1");
		title?.focus();
		return !!title;
	}
}
