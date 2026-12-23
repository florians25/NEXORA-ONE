import SharedController from "nexora/ui/controller/BaseController";
import formatter from "../model/formatter";

/**
 * @namespace nexora.web.controller
 */
export default class BaseController extends SharedController {
	formatter = formatter;
	protected fragments = "nexora.web.fragment";
}
