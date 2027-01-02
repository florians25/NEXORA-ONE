import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import { ValueState } from "sap/ui/core/library";
import type UIComponent from "sap/ui/core/UIComponent";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { dateTime, size } from "./format";

interface Owner { getOwnerComponent(): UIComponent | undefined }
const bundle = (o: Owner) => (o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const downloadable = (scanStatus: string | null) => scanStatus === "clean" || scanStatus === "unscanned";
const isImage = (mimeType: string | null, scanStatus: string | null) => IMAGES.includes(mimeType ?? "") && downloadable(scanStatus);

/** Ausgabe für Dateianhänge. */
export default {
	dateTime,
	size,
	isImage,
	downloadable,
	thumbnail: (id: string | null, mimeType: string | null, scanStatus: string | null, bytes: number | null) =>
		(id && isImage(mimeType, scanStatus) && (bytes ?? 0) < 3_000_000 ? `/api/v1/attachments/${id}/content` : ""),
	/** Dateiendung als Art: PDF, JPG, DOCX */
	kind: (name: string | null) => /\.([a-z0-9]{1,5})$/i.exec(name ?? "")?.[1].toUpperCase() ?? "–",
	fileIcon(mimeType: string | null) {
		const type = mimeType ?? "";
		const icon = type.startsWith("image/") ? "attachment-photo" : type.startsWith("video/") ? "attachment-video" : type === "application/pdf" ? "pdf-attachment" : /zip|gzip|7z/.test(type) ? "attachment-zip-file"
			: /word|opendocument\.text/.test(type) ? "doc-attachment" : /excel|spreadsheet|csv/.test(type) ? "excel-attachment" : /presentation|powerpoint/.test(type) ? "ppt-attachment" : type.startsWith("text/") ? "attachment-text-file" : "document";
		return `sap-icon://${icon}`;
	},
	scanText(this: Owner, status: string | null) { return status ? bundle(this).getText(`comm.scan.${status}`)! : ""; },
	scanState: (status: string | null) => (status === "clean" ? ValueState.Success : status === "infected" ? ValueState.Error : status === "pending" ? ValueState.Information : ValueState.None)
};
