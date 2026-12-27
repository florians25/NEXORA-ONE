import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class Failed extends BaseController {
	onReload() { window.location.reload(); }
	onHome() { window.location.assign("/"); }
}
