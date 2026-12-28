import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import MessageStrip from "sap/m/MessageStrip";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import CameraView from "../control/CameraView";
import type BaseController from "../controller/BaseController";

/** Ausschnitt der Schnittstelle von @zxing/library, der hier gebraucht wird */
interface Reader { decode(image: object, hints: Map<number, unknown>): { getText(): string } }
interface Zxing {
	QRCodeReader: new () => Reader;
	DataMatrixReader: new () => Reader;
	MultiFormatOneDReader: new (hints: Map<number, unknown>) => Reader;
	BinaryBitmap: new (binarizer: object) => object;
	HybridBinarizer: new (source: object) => object;
	HTMLCanvasElementLuminanceSource: new (canvas: HTMLCanvasElement) => object;
	DecodeHintType: Record<"POSSIBLE_FORMATS" | "TRY_HARDER", number>;
	BarcodeFormat: Record<string, number>;
}
const BARS = ["CODE_128", "CODE_39", "EAN_13", "EAN_8", "UPC_A"];
let library: Promise<Zxing> | undefined;
/** Erst beim ersten Scan laden: Die Bibliothek ist groß und wird sonst nicht gebraucht. */
function zxing(): Promise<Zxing> {
	return library ??= new Promise<Zxing>((done, fail) => {
		const script = Object.assign(document.createElement("script"), { src: sap.ui.require.toUrl("nexora/web/thirdparty/zxing.js") });
		script.onload = () => done((window as unknown as { ZXing: Zxing }).ZXing);
		script.onerror = () => { library = undefined; fail(new Error("zxing")); };
		document.head.append(script);
	});
}
async function decoder(): Promise<(canvas: HTMLCanvasElement) => string> {
	const z = await zxing(), hints = new Map<number, unknown>([[z.DecodeHintType.POSSIBLE_FORMATS, BARS.map((f) => z.BarcodeFormat[f])], [z.DecodeHintType.TRY_HARDER, true]]);
	const readers = [new z.QRCodeReader(), new z.MultiFormatOneDReader(hints), new z.DataMatrixReader()];
	return (canvas) => {
		const image = new z.BinaryBitmap(new z.HybridBinarizer(new z.HTMLCanvasElementLuminanceSource(canvas)));
		for (const reader of readers) try { const text = reader.decode(image, hints).getText().trim(); if (text) return text; } catch { /* in diesem Bild kein solcher Code */ }
		return "";
	};
}

export interface Said { text: string; state: "Success" | "Warning" | "Error" }
export interface ScanOptions {
	/** Bekommt jeden gelesenen Code; ein zurückgegebener Satz steht danach im Dialog */
	onCode: (code: string) => Said | void | Promise<Said | void>;
	/** Weiterscannen, bis der Dialog geschlossen wird */
	many?: boolean;
}
/** Kamerascan im Browser. Das Bild bleibt auf dem Gerät. */
export async function scanCodes(owner: BaseController, options: ScanOptions): Promise<void> {
	const view = new CameraView().setProperty("label", owner.text("scan.picture")) as CameraView, strip = new MessageStrip({ showIcon: true, visible: false }), hint = new Text({ text: owner.text("scan.wait") });
	const say = (text: string, type: Said["state"]) => { strip.setText(text); strip.setType(type); strip.setVisible(true); };
	let open = true, stream: MediaStream | undefined, code = "";
	const stop = () => { open = false; stream?.getTracks().forEach((t) => t.stop()); };
	const dialog = new Dialog({
		title: owner.text("scan.title"), contentWidth: "32rem", content: [new VBox({ renderType: "Bare", items: [hint, view, strip] }).addStyleClass("nxStack sapUiSmallMargin")],
		endButton: new Button({ text: owner.text(options.many ? "scan.done" : "cancel"), press: () => dialog.close() }), afterClose: () => { stop(); dialog.destroy(); }
	});
	owner.getView()!.addDependent(dialog);
	dialog.open();
	try {
		const [read, media] = await Promise.all([decoder(), navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } }).then((s) => (stream = s))]);
		if (!open) return stop();
		await view.show(media);
		hint.setText(owner.text(options.many ? "scan.hintMany" : "scan.hint"));
		let last = "", seen = 0, round = 0;
		while (open) {
			await new Promise((done) => setTimeout(done, 120));
			// Manche Codes liest die Bibliothek nur in einer der beiden Größen; rund jeden vierzigsten QR-Code in genau gerader Lage gar nicht, um 45° gedreht schon
			round = (round + 1) % 3;
			const frame = view.frame(round === 1 ? 1280 : 640, round === 2), found = frame && open ? read(frame) : "", now = Date.now();
			// Derselbe Code zählt erst wieder, wenn er kurz aus dem Bild war
			if (!found || (found === last && now - seen < 1500)) { if (found) seen = now; continue; }
			last = found; seen = now;
			if (!options.many) { code = found; dialog.close(); break; }
			const said = await options.onCode(found);
			seen = Date.now();
			if (said && open) say(said.text, said.state);
		}
	} catch (e) {
		if (!open) return;
		stop();
		const name = (e as Error).name;
		hint.setText("");
		say(owner.text(name === "NotAllowedError" ? "scan.denied" : name === "NotFoundError" ? "scan.none" : "scan.failed"), "Error");
	}
	if (code) await options.onCode(code);
}
/** Hängt gescannte Seriennummern zeilenweise an ein Textfeld an */
export async function scanInto(owner: BaseController, get: () => string, set: (value: string) => void): Promise<void> {
	await scanCodes(owner, { many: true, onCode: (code) => {
		const lines = get().split(/[\n;,\t]+/).map((s) => s.trim()).filter(Boolean), known = lines.some((l) => l.toUpperCase() === code.toUpperCase());
		if (!known) set([...lines, code].join("\n"));
		return { text: owner.text(known ? "scan.known" : "scan.added", [code, String(lines.length + (known ? 0 : 1))]), state: known ? "Warning" : "Success" };
	} });
}
