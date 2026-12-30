import SharedController from "nexora/ui/controller/BaseController";
import type Event from "sap/ui/base/Event";
import formatter from "../model/formatter";
import { openFlowNode } from "../service/documentFlow";

/**
 * @namespace nexora.web.controller
 */
export default class BaseController extends SharedController {
	formatter = formatter;
	/** Belegfluss: Auswahl in der Grafik */
	onFlowNode(event: Event<{ id: string }>) { openFlowNode(this, event.getParameter("id")!); }
	protected fragments = "nexora.web.fragment";
}
