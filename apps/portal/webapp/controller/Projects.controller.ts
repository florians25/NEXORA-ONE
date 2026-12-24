import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

export interface ProjectSummary { id: string; number: string; title: string; status: string; start: string; due: string | null; progress: number; lead: string; note: string; openAcceptances: number }

/**
 * Projekte des Kunden, die der Dienstleister ausdrücklich freigegeben hat.
 * @namespace nexora.portal.controller
 */
export default class Projects extends PortalController {
	onInit() {
		this.page("projects", async () => {
			const { value } = await request<{ value: ProjectSummary[] }>("GET", "/api/v1/portal/projects");
			const rows = value.map((p) => ({ ...p, progressText: this.text("por.prj.percent", [String(p.progress)]), openText: p.openAcceptances ? this.text("por.prj.open", [String(p.openAcceptances)]) : "" }));
			return { open: rows.filter((r) => r.status !== "completed"), done: rows.filter((r) => r.status === "completed") };
		});
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("project", { id: event.getSource().getBindingContext("m")!.getProperty("id") as string }); }
}
