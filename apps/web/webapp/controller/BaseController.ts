import SharedController from "nexora/ui/controller/BaseController";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import formatter from "../model/formatter";
import orderFormatter from "../model/orderFormatter";
import { openFlowNode } from "../service/documentFlow";

/**
 * @namespace nexora.web.controller
 */
export default class BaseController extends SharedController {
	formatter = formatter;
	protected fragments = "nexora.web.fragment";
	flowFormat = { day: orderFormatter.day, money: orderFormatter.money };
	/** Belegfluss: Auswahl in der Grafik und in der Tabelle */
	onFlowNode(event: Event<{ id: string }>) { openFlowNode(this, event.getParameter("id")!); }
	onFlowRow(event: ListItemBase$PressEvent) { openFlowNode(this, (event.getSource() as Control).getBindingContext("flow")!.getProperty("key") as string); }
}
