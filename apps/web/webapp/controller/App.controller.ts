import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class App extends BaseController {
	/** Nach einem Update: die neue Oberfläche laden */
	onReload() { window.location.reload(); }
}
