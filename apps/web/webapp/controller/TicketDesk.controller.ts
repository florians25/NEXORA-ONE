import type FlexibleColumnLayout from "sap/f/FlexibleColumnLayout";
import type { FlexibleColumnLayout$StateChangeEvent } from "sap/f/FlexibleColumnLayout";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import JSONModel from "sap/ui/model/json/JSONModel";
import BaseController from "./BaseController";

const LAYOUT: Record<string, string> = { tickets: "OneColumn", ticket: "MidColumnFullScreen", ticketSplit: "TwoColumnsMidExpanded" };

/**
 * Hülle der Ticketseiten. Merkt sich den letzten Zustand der Liste, damit „Zurück“ sie unverändert zeigt.
 * @namespace nexora.web.controller
 */
export default class TicketDesk extends BaseController {
	onInit() {
		const desk = new JSONModel({ split: false, narrow: false, query: {} });
		this.getOwnerComponent()!.setModel(desk, "desk");
		for (const [route, layout] of Object.entries(LAYOUT))
			this.router().getRoute(route)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
				const columns = this.byId("columns") as FlexibleColumnLayout;
				columns.setLayout(layout as never);
				if (columns.getDomRef()) desk.setProperty("/narrow", columns.getMaxColumnsCount() < 2);
				const query = (event.getParameter("arguments") as Record<string, object | undefined>)["?query"];
				desk.setData({ split: route === "ticketSplit", ...(route === "ticket" ? {} : { query: query ?? {} }) }, true);
			});
	}
	/** Wie viele Spalten passen, hängt von der eigenen Breite ab, nicht vom Gerät. */
	onStateChange(event: FlexibleColumnLayout$StateChangeEvent) {
		(this.getOwnerComponent()!.getModel("desk") as JSONModel).setProperty("/narrow", event.getParameter("maxColumnsCount")! < 2);
		this.describeSeparator();
	}
	onAfterRendering() { this.describeSeparator(); }
	/** OpenUI5 gibt dem Trenner eine Skala von 0 bis 100, aber keinen Wert; ohne ihn bleibt er für Vorleseprogramme unvollständig. */
	private describeSeparator() {
		const id = this.byId("columns")!.getId();
		const separator = document.getElementById(`${id}-separator-begin`);
		const [column, all] = [`${id}-beginColumn`, id].map((x) => document.getElementById(x)?.offsetWidth ?? 0);
		separator?.setAttribute("aria-valuenow", String(all ? Math.round((100 * column) / all) : 0));
	}
}
