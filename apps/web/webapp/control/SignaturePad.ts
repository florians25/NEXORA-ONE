import Control from "sap/ui/core/Control";
import type RenderManager from "sap/ui/core/RenderManager";

/**
 * Zeichenfläche für eine freiwillige Unterschrift. Der getippte Name bleibt immer die gleichwertige Alternative.
 * @namespace nexora.web.control
 */
export default class SignaturePad extends Control {
	static readonly metadata = { properties: { label: { type: "string", defaultValue: "" } } };
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, pad: SignaturePad) {
			rm.openStart("canvas", pad).class("nxSignature").attr("width", "600").attr("height", "200").attr("role", "img").attr("aria-label", pad.getProperty("label") as string).openEnd().close("canvas");
		}
	};
	private drawn = false;

	onAfterRendering() {
		const canvas = this.getDomRef() as HTMLCanvasElement;
		const pen = canvas.getContext("2d")!;
		// Immer dunkel auf weiß: das Bild wird unabhängig vom Farbschema gespeichert
		pen.fillStyle = "#ffffff";
		pen.fillRect(0, 0, canvas.width, canvas.height);
		pen.strokeStyle = "#111827";
		pen.lineWidth = 2.5;
		pen.lineCap = "round";
		this.drawn = false;
		const point = (e: PointerEvent) => {
			const box = canvas.getBoundingClientRect();
			return [(e.clientX - box.left) * canvas.width / box.width, (e.clientY - box.top) * canvas.height / box.height] as const;
		};
		canvas.onpointerdown = (e) => { canvas.setPointerCapture(e.pointerId); pen.beginPath(); pen.moveTo(...point(e)); };
		canvas.onpointermove = (e) => { if (canvas.hasPointerCapture(e.pointerId)) { pen.lineTo(...point(e)); pen.stroke(); this.drawn = true; } };
	}
	clear() { this.invalidate(); }
	/** PNG als Base64 oder undefined, solange nichts gezeichnet wurde */
	image(): string | undefined { return this.drawn ? (this.getDomRef() as HTMLCanvasElement).toDataURL("image/png").split(",")[1] : undefined; }
}
