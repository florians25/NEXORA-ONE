import OverflowToolbar from "sap/m/OverflowToolbar";
import Panel from "sap/m/Panel";
import ToolbarSpacer from "sap/m/ToolbarSpacer";
import type HBox from "sap/m/HBox";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";

const KEY = "nexora.folds";
const read = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, boolean>; } catch { return {}; } };

/**
 * Auf Seiten mit dem Reiter „Daten“ stehen die Bereiche nebeneinander und immer offen, nur auf Seiten ohne Reiter klappen sie.
 * Macht einen Bereich mit Überschrift (erstes Element, auch als Zeile mit Knöpfen) auf- und zuklappbar; der Stand bleibt auf diesem Gerät.
 */
export function foldCard(owner: BaseController, key: string, card: VBox, open: boolean): Panel {
	const [head, ...content] = card.removeAllItems() as unknown as Control[];
	const parts = head.isA("sap.m.HBox") ? (head as HBox).removeAllItems() as unknown as Control[] : [head];
	const [title, ...buttons] = parts;
	if (head !== title) head.destroy();
	// Die Ticketseite („board“) zeigt Karten mit Rand; dort klappt jede
	const folds = !owner.byId("rail") || !!owner.byId("board");
	const panel = new Panel(owner.createId(`${key}-fold`), {
		expandable: folds, expanded: !folds || (read()[key] ?? open), backgroundDesign: "Transparent", content,
		headerToolbar: new OverflowToolbar({ design: "Transparent", content: [title, new ToolbarSpacer(), ...buttons] }),
		expand: (event) => { if (!event.getParameter("triggeredByInteraction")) return; try { localStorage.setItem(KEY, JSON.stringify({ ...read(), [key]: event.getParameter("expand") })); } catch { /* gesperrter Speicher: gilt nur jetzt */ } }
	});
	card.addItem(panel).addStyleClass("nxFold");
	return panel;
}
/** Öffnet oder schließt nach Inhalt, solange niemand den Bereich selbst auf- oder zugeklappt hat. */
export function foldByContent(panel: Panel, key: string, open: boolean) { if (panel.getExpandable() && read()[key] === undefined) panel.setExpanded(open); }
