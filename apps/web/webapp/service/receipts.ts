import type BaseController from "../controller/BaseController";
import docFormatter from "../model/docFormatter";
import { request } from "./Api";

export const R = "/api/v1/finance/receipts";
export interface ReceiptFile { id: string; version: number; number: string; fileName: string; mimeType: string }
// Ausdrücklich JPEG: iPhones wandeln ihre Fotos dann selbst um
const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";

function pick(camera: boolean): Promise<File[]> {
	return new Promise((done) => {
		const field = Object.assign(document.createElement("input"), { type: "file", accept: camera ? "image/jpeg" : ACCEPT, multiple: !camera });
		if (camera) field.setAttribute("capture", "environment");
		field.addEventListener("change", () => done([...(field.files ?? [])]));
		field.addEventListener("cancel", () => done([]));
		field.click();
	});
}
/** Lädt gewählte Belege nacheinander hoch. Ein Fehler bei einer Datei hält die übrigen nicht auf. */
export async function uploadReceipts(owner: BaseController, options: { camera?: boolean; entryId?: string } = {}): Promise<{ stored: number; problems: string[] }> {
	const files = await pick(!!options.camera), problems: string[] = [];
	let stored = 0;
	for (const file of files) {
		try {
			const r = await request<ReceiptFile & { duplicate: boolean }>("POST", `${R}?${new URLSearchParams({ fileName: file.name, ...(options.entryId ? { entryId: options.entryId } : {}) }).toString()}`, file, { "Content-Type": "application/octet-stream" });
			if (r.duplicate && !options.entryId) problems.push(owner.text("rc.duplicate", [file.name, r.number])); else stored++;
		} catch (e) { problems.push(`${file.name} (${docFormatter.size(file.size)}): ${(e as Error).message}`); }
	}
	return { stored, problems };
}
export const contentUrl = (id: string) => `${R}/${id}/content`;
