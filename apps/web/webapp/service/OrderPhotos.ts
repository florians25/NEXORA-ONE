import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { fileUrl, preview } from "./documents";
import { request } from "./Api";

const R = "/api/v1";
interface Photo { documentId: string; fileId: string; title: string; fileName: string; mimeType: string; phase: string | null; caption: string; version: number; choice: string; createdBy: string; createdAt: string }
interface Order { id: string; open: boolean; changed: () => void }
const orders = new WeakMap<BaseController, Order>();
/** Länger braucht kein Foto auf dem Nachweis zu sein */
const EDGE = 1600;

/** Verkleinert, dreht auf und wandelt in JPEG um. Standort und andere Angaben der Kamera bleiben dabei zurück. */
async function toJpeg(owner: BaseController, file: File): Promise<File> {
	let image: ImageBitmap;
	try { image = await createImageBitmap(file); } catch { throw new Error(owner.text("photo.unreadable", [file.name])); }
	const scale = Math.min(1, EDGE / Math.max(image.width, image.height)), canvas = Object.assign(document.createElement("canvas"), { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) });
	const paint = canvas.getContext("2d")!;
	paint.fillStyle = "#fff"; // durchsichtige Bilder werden sonst schwarz
	paint.fillRect(0, 0, canvas.width, canvas.height);
	paint.drawImage(image, 0, 0, canvas.width, canvas.height);
	image.close();
	const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
	if (!blob) throw new Error(owner.text("photo.unreadable", [file.name]));
	return new File([blob], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: "image/jpeg" });
}
const pick = () => new Promise<File[]>((done) => {
	// Ausdrücklich JPEG: iPhones wandeln ihre Fotos dann selbst um
	const field = Object.assign(document.createElement("input"), { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: true });
	field.addEventListener("change", () => done([...(field.files ?? [])]));
	field.addEventListener("cancel", () => done([]));
	field.click();
});

/** Fotos am Auftrag; `mark`: Kennzeichnen erlaubt, `open`: Auftrag nicht abgeschlossen */
export async function loadPhotos(owner: BaseController, id: string, may: { mark: boolean; open: boolean }, changed: () => void) {
	if (!owner.session().permissions.includes("document.read")) return;
	orders.set(owner, { id, open: may.open, changed });
	const model = owner.json("ph"), { value } = await request<{ value: Photo[] }>("GET", `${R}/service-orders/${id}/photos`);
	if (orders.get(owner)?.id !== id) return;
	model.setData({ loading: false, value: value.map((p) => ({ ...p, choice: p.phase ?? "none" })), mayMark: may.mark && may.open, mayAdd: may.mark && may.open && owner.session().permissions.includes("document.write") });
}
const reload = (owner: BaseController) => { orders.get(owner)?.changed(); };
const rowOf = (event: { getSource(): unknown }) => (event.getSource() as Control).getBindingContext("ph")!.getObject() as Photo;

export const thumbnail = (p?: Photo) => (p?.fileId ? `${fileUrl({ source: "document", fileId: p.fileId })}?inline=true` : "");
export function onOpen(owner: BaseController, event: { getSource(): unknown }) { const p = rowOf(event); preview(owner, { title: p.caption || p.title, fileName: p.fileName, mimeType: p.mimeType }, fileUrl({ source: "document", fileId: p.fileId })); }
export function onChange(owner: BaseController, event: { getSource(): unknown }) {
	const p = rowOf(event), order = orders.get(owner)!;
	void owner.run(() => request("PUT", `${R}/service-orders/${order.id}/photos/${p.documentId}`, { phase: p.choice === "none" ? null : p.choice, caption: p.caption }, { "If-Match": `W/"${p.version}"` })).then(() => reload(owner));
}
/** Mehrere Fotos auf einmal gehören zusammen: gleiche Seite, gleiche Beschriftung */
export async function onAdd(owner: BaseController) {
	const order = orders.get(owner)!, files = await pick();
	if (!files.length) return;
	let left = files;
	const saved = await openRecord(owner, {
		title: owner.text(files.length > 1 ? "photo.addMany" : "photo.add", [String(files.length)]), saveText: owner.text("photo.save"), data: { phase: "before", caption: "" },
		fields: [
			{ name: "phase", label: "photo.phase", type: "select", options: ["before", "after", "none"].map((key) => ({ key, text: owner.text(`photo.phase.${key}`) })) },
			{ name: "caption", label: "photo.caption", maxLength: 200 }
		],
		save: async (v) => {
			// Nach einem Fehler geht es mit den noch fehlenden weiter
			while (left.length) {
				const photo = await toJpeg(owner, left[0]), query = new URLSearchParams({ fileName: photo.name, ...(v.caption ? { caption: v.caption as string } : {}), ...(v.phase === "none" ? {} : { phase: v.phase as string }) });
				await request("POST", `${R}/service-orders/${order.id}/photos?${query.toString()}`, photo, { "Content-Type": "application/octet-stream" });
				left = left.slice(1);
			}
		}
	});
	if (saved || left.length < files.length) reload(owner);
}
