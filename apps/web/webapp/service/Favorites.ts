import type { ToggleButton$PressEvent } from "sap/m/ToggleButton";
import MessageToast from "sap/m/MessageToast";
import ToggleButton from "sap/m/ToggleButton";
import type DynamicPageTitle from "sap/f/DynamicPageTitle";
import type { Router$RouteMatchedEvent } from "sap/ui/core/routing/Router";
import type ManagedObject from "sap/ui/base/ManagedObject";
import type View from "sap/ui/core/mvc/View";
import type ObjectPageDynamicHeaderTitle from "sap/uxap/ObjectPageDynamicHeaderTitle";
import type BaseController from "../controller/BaseController";
import { typeOf } from "../model/searchFormatter";
import { request } from "./Api";

/**
 * Stern im Kopf jeder Detailseite, deren Art auch die Suche kennt. Eine Stelle für alle Seiten: Das Öffnen wird für „Zuletzt geöffnet“ vermerkt,
 * der Stern erscheint erst mit der Antwort. Fehlt der Datensatz oder das Recht, bleibt er weg.
 */
export default class Favorites {
	private readonly owner: BaseController;
	private readonly stars = new Map<string, ToggleButton>();
	private turn = 0;

	constructor(owner: BaseController) {
		this.owner = owner;
		owner.router().attachRouteMatched((event: Router$RouteMatchedEvent) => {
			const type = typeOf(event.getParameter("name")!), { id } = event.getParameter("arguments") as { id?: string };
			const turn = ++this.turn, view = (event.getParameter("views") as View[] | undefined)?.at(-1);
			if (!type || !view || !/^[0-9a-f-]{36}$/i.test(id ?? "")) return;
			const star = this.star(view);
			if (!star) return;
			const url = `/api/v1/me/objects/${type}/${id}`;
			if (star.data("url") !== url) star.setVisible(false).data("url", url);
			request<{ favorite: boolean }>("PUT", url, {}).then(({ favorite }) => { if (turn === this.turn) { this.show(star, favorite); star.setVisible(true); } }, () => { if (turn === this.turn) star.setVisible(false); });
		});
	}
	private star(view: View): ToggleButton | undefined {
		const known = this.stars.get(view.getId());
		if (known) return known;
		const title = view.findAggregatedObjects(true, (c: ManagedObject) => c.isA(["sap.uxap.ObjectPageDynamicHeaderTitle", "sap.f.DynamicPageTitle"]) as boolean)[0] as DynamicPageTitle | ObjectPageDynamicHeaderTitle | undefined;
		if (!title) return undefined;
		const star = new ToggleButton(view.createId("favorite"), { type: "Transparent", visible: false, press: (event) => void this.toggle(event) });
		title.insertAction(star, 0);
		this.stars.set(view.getId(), star);
		return star;
	}
	private show(star: ToggleButton, favorite: boolean) {
		star.setPressed(favorite).setIcon(favorite ? "sap-icon://favorite" : "sap-icon://unfavorite").setTooltip(this.owner.text("favorite"));
	}
	private async toggle(event: ToggleButton$PressEvent) {
		const star = event.getSource(), favorite = event.getParameter("pressed")!;
		if (await this.owner.run(() => request("PUT", star.data("url") as string, { favorite }))) {
			this.show(star, favorite);
			MessageToast.show(this.owner.text(favorite ? "favoriteAdded" : "favoriteRemoved"));
		} else this.show(star, !favorite);
	}
}
