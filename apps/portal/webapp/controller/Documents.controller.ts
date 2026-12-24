import type { Button$PressEvent } from "sap/m/Button";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import fileFormatter from "nexora/ui/model/fileFormatter";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const D = "/api/v1/portal/documents";
interface SharedFile { source: string; id: string; number: string; title: string; className: string; documentDate: string; fileName: string; size: number }

/**
 * Freigegebene Dateien des eigenen Unternehmens; die Suche läuft auf dem Server und umfasst den Text der Dateien.
 * @namespace nexora.portal.controller
 */
export default class Documents extends PortalController {
	files = fileFormatter;

	onInit() {
		this.page("documents", async () => {
			const q = this.query.q ?? "", { value } = await request<{ value: SharedFile[] }>("GET", q ? `${D}?q=${encodeURIComponent(q)}` : D);
			return { q, value, empty: value.length || q ? null : { icon: "sap-icon://documents", title: this.text("por.noDocuments"), text: this.text("por.noDocumentsText") } };
		});
	}
	onSearch(event: SearchField$SearchEvent) { const q = (event.getParameter("query") ?? "").trim(); this.router().navTo("documents", q ? { "?query": { q } } : {}); }
	onDownload(event: Button$PressEvent) {
		const file = event.getSource().getBindingContext("m")!.getObject() as SharedFile, link = document.createElement("a");
		link.href = `${D}/${file.source}/${file.id}/content`;
		link.download = "";
		link.click();
	}
}
