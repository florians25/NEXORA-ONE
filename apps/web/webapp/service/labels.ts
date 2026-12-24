import MessageToast from "sap/m/MessageToast";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field } from "../controller/RecordDialog";

export type LabelKind = "repairs" | "assets" | "serials" | "products";
interface Settings { format: string; auto: boolean }
// Der Etikettendrucker hängt am Arbeitsplatz, darum merkt sich der Browser Größe und Sofortdruck
const STORE = "nexora.labels", FORMATS = ["62x29", "62x50", "57x32", "89x36", "100x50"], LIMIT = 100;

function settings(): Settings {
	let saved: Partial<Settings> = {};
	try { saved = JSON.parse(localStorage.getItem(STORE) ?? "{}") as Partial<Settings>; } catch { /* ohne Speicher gelten die Vorgaben */ }
	return { format: FORMATS.includes(saved.format ?? "") ? saved.format! : FORMATS[0], auto: saved.auto === true };
}
const address = (kind: LabelKind, ids: string[], format: string, copies: string) => `/api/v1/labels/${kind}?${new URLSearchParams({ ids: ids.join(","), format, copies }).toString()}`;

/** Öffnet das Druckfenster des Browsers mit den fertigen Etiketten, ohne die Seite zu verlassen. */
async function print(url: string): Promise<void> {
	const response = await fetch(url, { method: "HEAD", credentials: "same-origin" });
	if (!response.ok) throw new Error(`HTTP ${response.status}`);
	document.getElementById("nxLabelFrame")?.remove();
	const frame = document.createElement("iframe");
	frame.id = "nxLabelFrame";
	frame.setAttribute("aria-hidden", "true");
	frame.tabIndex = -1;
	frame.className = "nxPrintFrame";
	frame.onload = () => {
		// Manche Browser sperren den Zugriff auf ihre PDF-Anzeige; dann bleibt die PDF im eigenen Fenster
		try { frame.contentWindow!.focus(); frame.contentWindow!.print(); } catch { window.open(url, "_blank", "noopener"); }
	};
	frame.src = url;
	document.body.appendChild(frame);
}

/** Fragt Größe und Anzahl ab und druckt. */
export async function printLabels(owner: BaseController, kind: LabelKind, ids: string[]): Promise<void> {
	if (!ids.length) return;
	if (ids.length > LIMIT) { MessageToast.show(owner.text("lbl.limit")); return; }
	const now = settings(), data = { format: now.format, copies: "1", auto: now.auto, hint: owner.text("lbl.hint") };
	const fields: Field[] = [
		{ name: "format", label: "lbl.format", type: "select", options: FORMATS.map((key) => ({ key, text: `${key.replace("x", " × ")} mm` })) },
		{ name: "copies", label: "lbl.copies", type: "select", options: Array.from({ length: 10 }, (_, i) => ({ key: String(i + 1), text: String(i + 1) })) },
		...(kind === "repairs" ? [{ name: "auto", label: "lbl.auto", type: "check", hint: "lbl.autoHint" } satisfies Field] : []), { name: "hint", label: "rep.note", type: "strip" }
	];
	let chosen = data;
	const keep = () => { try { localStorage.setItem(STORE, JSON.stringify({ format: chosen.format, auto: chosen.auto })); } catch { /* dann eben beim nächsten Mal neu wählen */ } };
	await openRecord(owner, {
		title: owner.text("lbl.title", [String(ids.length)]), data, fields, saveText: owner.text("lbl.print"),
		changed: (_, model) => { chosen = model.getData() as typeof data; },
		save: (v) => { chosen = v as typeof data; keep(); return print(address(kind, ids, chosen.format, chosen.copies)); },
		remove: { text: owner.text("lbl.pdf"), action: () => { keep(); window.open(address(kind, ids, chosen.format, chosen.copies), "_blank", "noopener"); return Promise.resolve(); } }
	});
}
/** Druckt nach der Annahme sofort, wenn dieser Arbeitsplatz so eingestellt ist. */
export async function printAfterIntake(owner: BaseController, id: string): Promise<void> {
	const { format, auto } = settings();
	if (auto) await owner.run(() => print(address("repairs", [id], format, "1")));
}
