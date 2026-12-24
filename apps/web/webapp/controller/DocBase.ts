import docFormatter from "../model/docFormatter";
import { request } from "../service/Api";
import { newDocument, preview, type FileRow } from "../service/documents";
import FinanceBase from "./FinanceBase";
import type { Option } from "./RecordDialog";

export const D = "/api/v1/documents";
export const P = "/api/v1/privacy";

/**
 * Gemeinsames der Seiten für Dokumente und Datenschutz.
 * @namespace nexora.web.controller
 */
export default abstract class DocBase extends FinanceBase {
	df = docFormatter;

	protected preview(file: Pick<FileRow, "title" | "fileName" | "mimeType">, url: string) { preview(this, file, url); }
	protected create(partnerId: string | null, link?: { type: string; id: string }) { return newDocument(this, partnerId, link); }
	protected async classOptions(): Promise<Option[]> {
		return (await request<{ classes: { key: string; name: string; active: boolean }[] }>("GET", `${D}/overview`)).classes.filter((c) => c.active).map((c) => ({ key: c.key, text: c.name }));
	}
	/** Zuständige Personen; leer bedeutet niemand */
	protected async people(): Promise<Option[]> {
		return [{ key: "", text: this.text("doc.nobody") }, ...(await request<{ people: { id: string; name: string }[] }>("GET", `${P}/overview`)).people.map((p) => ({ key: p.id, text: p.name }))];
	}
	onOpenPartner(event: { getSource(): unknown }) { const id = String((event.getSource() as { data(k: string): unknown }).data("id")); this.router().navTo("partner", { id }); }
}
