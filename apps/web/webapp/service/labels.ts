import MessageToast from "sap/m/MessageToast";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field } from "../controller/RecordDialog";
import { invalid } from "./Api";

export type LabelKind = "repairs" | "receipts" | "repair-parts" | "repair-rmas" | "assets" | "serials" | "products" | "prices";
interface Settings { format: string; own: { wide: string; high: string }; auto: boolean }
// Der Etikettendrucker hängt am Arbeitsplatz, darum merkt sich der Browser Größe und Sofortdruck
const STORE = "nexora.labels", LIMIT = 100, OWN = "own";
// Bänder für Brother P-touch zuerst: die Höhe ist die Bandbreite, die Breite die Länge des Streifens
const TAPES = ["70x24", "70x18", "60x12", "90x36"], FORMATS = [...TAPES, "62x29", "62x50", "57x32", "89x36", "100x50"];
/** Bögen mit fertig gestanzten Etiketten; nur für Preisetiketten */
const SHEETS: Record<string, number> = { "a4-24": 24, "a4-40": 40, "a4-65": 65 }, PRICE_STORE = "nexora.labels.prices";
const fits = (value: string, from: number, to: number) => /^\d{1,3}$/.test(value) && Number(value) >= from && Number(value) <= to;

function settings(): Settings {
	let saved: Partial<Settings> = {};
	try { saved = JSON.parse(localStorage.getItem(STORE) ?? "{}") as Partial<Settings>; } catch { /* ohne Speicher gelten die Vorgaben */ }
	const own = { wide: saved.own?.wide ?? "", high: saved.own?.high ?? "" };
	return { format: [...FORMATS, OWN].includes(saved.format ?? "") ? saved.format! : FORMATS[0], own, auto: saved.auto === true };
}
const sizeOf = (s: Pick<Settings, "format" | "own">) => (s.format === OWN ? `${Number(s.own.wide)}x${Number(s.own.high)}` : s.format);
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
	const now = settings(), data = { format: now.format, wide: now.own.wide, high: now.own.high, copies: "1", auto: now.auto, hint: owner.text("lbl.hint") };
	const fields: Field[] = [
		{ name: "format", label: "lbl.format", type: "select", options: [...FORMATS.map((key) => ({ key, text: TAPES.includes(key) ? owner.text("lbl.tape", key.split("x").reverse()) : `${key.replace("x", " × ")} mm` })), { key: OWN, text: owner.text("lbl.own") }] },
		{ name: "wide", label: "lbl.wide", type: "number", required: true, hint: "lbl.wideHint", maxLength: 3, visible: `\${r>/format} === '${OWN}'` },
		{ name: "high", label: "lbl.high", type: "number", required: true, hint: "lbl.highHint", maxLength: 3, visible: `\${r>/format} === '${OWN}'` },
		{ name: "copies", label: "lbl.copies", type: "select", options: Array.from({ length: 10 }, (_, i) => ({ key: String(i + 1), text: String(i + 1) })) },
		...(kind === "repairs" ? [{ name: "auto", label: "lbl.auto", type: "check", hint: "lbl.autoHint" } satisfies Field] : []), { name: "hint", label: "rep.note", type: "strip" }
	];
	let chosen = data;
	const keep = () => { try { localStorage.setItem(STORE, JSON.stringify({ format: chosen.format, own: { wide: chosen.wide, high: chosen.high }, auto: chosen.auto })); } catch { /* dann eben beim nächsten Mal neu wählen */ } };
	/** Merkt sich die Wahl und liefert die Größe; eine unvollständige eigene Größe wird nicht gedruckt. */
	const size = () => {
		const own = { wide: chosen.wide.trim(), high: chosen.high.trim() };
		if (chosen.format === OWN)
			for (const [field, from, to] of [["wide", 25, 200], ["high", 9, 150]] as const) if (!fits(own[field], from, to)) throw invalid(owner, field, `lbl.${field}Invalid`);
		keep();
		return sizeOf({ format: chosen.format, own });
	};
	await openRecord(owner, {
		title: owner.text("lbl.title", [String(ids.length)]), data, fields, saveText: owner.text("lbl.print"),
		changed: (_, model) => { chosen = model.getData() as typeof data; },
		save: (v) => { chosen = v as typeof data; return print(address(kind, ids, size(), chosen.copies)); },
		remove: { text: owner.text("lbl.pdf"), action: async () => { window.open(address(kind, ids, size(), chosen.copies), "_blank", "noopener"); } }
	});
}
/** Druckt nach der Annahme sofort, wenn dieser Arbeitsplatz so eingestellt ist. */
export async function printAfterIntake(owner: BaseController, id: string): Promise<void> {
	const now = settings();
	if (now.auto) await owner.run(() => print(address("repairs", [id], sizeOf(now), "1")));
}

/** Preisetiketten für den Laden: einzeln oder auf A4-Bögen, auf Wunsch ab dem ersten freien Platz */
export async function printPrices(owner: BaseController, ids: string[]): Promise<void> {
	if (!ids.length) return;
	if (ids.length > LIMIT) { MessageToast.show(owner.text("lbl.limit")); return; }
	const saved = localStorage.getItem(PRICE_STORE) ?? "", formats = [...Object.keys(SHEETS), "62x29", "57x32", "62x50", "89x36", ...TAPES];
	const url = (v: Record<string, unknown>) => {
		const format = String(v.format), copies = Number(v.copies), start = Number(v.start), places = SHEETS[format];
		if (!Number.isInteger(copies) || copies < 1 || copies > 100) throw invalid(owner, "copies", "lbl.copiesInvalid");
		if (places && (!Number.isInteger(start) || start < 1 || start > places)) throw invalid(owner, "start", "lbl.startInvalid");
		try { localStorage.setItem(PRICE_STORE, format); } catch { /* dann eben beim nächsten Mal neu wählen */ }
		return `/api/v1/labels/prices?${new URLSearchParams({ ids: ids.join(","), format, copies: String(copies), ...(places ? { start: String(start) } : {}) }).toString()}`;
	};
	const data: Record<string, unknown> = { format: formats.includes(saved) ? saved : "62x29", copies: "1", start: "1", hint: owner.text("lbl.priceHint") };
	let chosen = data;
	await openRecord(owner, {
		title: owner.text("lbl.priceTitle", [String(ids.length)]), data, saveText: owner.text("lbl.print"),
		fields: [
			{ name: "format", label: "lbl.format", type: "select", options: formats.map((key) => ({ key, text: SHEETS[key] ? owner.text("lbl.sheet", [String(SHEETS[key])]) : TAPES.includes(key) ? owner.text("lbl.tape", key.split("x").reverse()) : `${key.replace("x", " × ")} mm` })) },
			{ name: "copies", label: "lbl.copies", type: "number", required: true, maxLength: 3 },
			{ name: "start", label: "lbl.start", type: "number", required: true, hint: "lbl.startHint", maxLength: 2, visible: "${r>/format}.indexOf('a4') === 0" },
			{ name: "hint", label: "rep.note", type: "strip" }
		],
		changed: (_, model) => { chosen = model.getData() as Record<string, unknown>; },
		save: (v) => print(url(v)),
		remove: { text: owner.text("lbl.pdf"), action: async () => { window.open(url(chosen), "_blank", "noopener"); } }
	});
}
