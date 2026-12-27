import Control from "sap/ui/core/Control";
import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";

/** Ausschnitt in Anteilen des gezeigten Bildes */
interface Frame { left: number; top: number; right: number; bottom: number }
const CORNERS = ["lt", "rt", "lb", "rb"] as const, MIN = 0.05;

/**
 * Bild mit verschiebbarem Rahmen. Die Ecken lassen sich ziehen oder mit den Pfeiltasten bewegen.
 * @namespace nexora.web.control
 */
export default class CropArea extends Control {
	static readonly metadata: MetadataOptions = { properties: { label: { type: "string", defaultValue: "" }, corners: { type: "string[]", defaultValue: [] } } };
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, area: CropArea) {
			rm.openStart("div", area).class("nxCrop").attr("role", "group").attr("aria-label", area.getProperty("label") as string).openEnd().openStart("div").class("nxCropStage").openEnd();
			rm.openStart("canvas").openEnd().close("canvas");
			rm.openStart("div").class("nxCropFrame").openEnd();
			CORNERS.forEach((c, i) => rm.openStart("button").attr("type", "button").class("nxCropCorner").attr("data-corner", c).attr("aria-label", (area.getProperty("corners") as string[])[i] ?? c).openEnd().close("button"));
			rm.close("div").close("div").close("div");
		}
	};
	private image: ImageBitmap | undefined;
	private turns = 0;
	private box: Frame = { left: 0, top: 0, right: 1, bottom: 1 };

	setImage(image: ImageBitmap) { this.image = image; this.paint(); }
	onAfterRendering() {
		this.paint();
		const root = this.getDomRef()!;
		for (const button of root.querySelectorAll<HTMLElement>(".nxCropCorner")) {
			const corner = button.dataset.corner!;
			button.onpointerdown = (e) => { button.setPointerCapture(e.pointerId); };
			button.onpointermove = (e) => {
				if (!button.hasPointerCapture(e.pointerId)) return;
				const r = root.querySelector("canvas")!.getBoundingClientRect();
				this.move(corner, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
			};
			button.onkeydown = (e) => {
				const step = e.shiftKey ? 0.05 : 0.01, [dx, dy] = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key] ?? [0, 0];
				if (!dx && !dy) return;
				e.preventDefault(); e.stopPropagation();
				const b = this.box;
				this.move(corner, (corner[0] === "l" ? b.left : b.right) + dx, (corner[1] === "t" ? b.top : b.bottom) + dy);
			};
		}
	}
	private move(corner: string, x: number, y: number) {
		const b = this.box, clamp = (v: number, from: number, to: number) => Math.min(to, Math.max(from, v));
		if (corner[0] === "l") b.left = clamp(x, 0, b.right - MIN); else b.right = clamp(x, b.left + MIN, 1);
		if (corner[1] === "t") b.top = clamp(y, 0, b.bottom - MIN); else b.bottom = clamp(y, b.top + MIN, 1);
		this.place();
	}
	/** Viertel im Uhrzeigersinn; der gewählte Ausschnitt dreht mit */
	turn() {
		const { left, top, right, bottom } = this.box;
		this.turns = (this.turns + 1) % 4;
		this.box = { left: 1 - bottom, top: left, right: 1 - top, bottom: right };
		this.paint();
	}
	private place() {
		const s = (this.getDomRef()!.querySelector(".nxCropFrame") as HTMLElement).style, b = this.box, percent = (v: number) => `${v * 100}%`;
		s.left = percent(b.left); s.top = percent(b.top); s.right = percent(1 - b.right); s.bottom = percent(1 - b.bottom);
	}
	private draw(canvas: HTMLCanvasElement, edge: number) {
		const image = this.image!, flat = this.turns % 2 === 1, scale = Math.min(1, edge / Math.max(image.width, image.height)), w = image.width * scale, h = image.height * scale;
		canvas.width = Math.round(flat ? h : w); canvas.height = Math.round(flat ? w : h);
		const pen = canvas.getContext("2d")!;
		// Durchsichtige Stellen würden als JPEG schwarz
		pen.fillStyle = "#ffffff"; pen.fillRect(0, 0, canvas.width, canvas.height);
		pen.translate(canvas.width / 2, canvas.height / 2);
		pen.rotate(this.turns * Math.PI / 2);
		pen.drawImage(image, -w / 2, -h / 2, w, h);
	}
	private paint() {
		const root = this.getDomRef();
		if (!root || !this.image) return;
		this.draw(root.querySelector("canvas")!, 1600);
		this.place();
	}
	/** Der Ausschnitt als JPEG; undefined, wenn nichts verändert wurde */
	async result(): Promise<Blob | undefined> {
		const b = this.box;
		if (!this.turns && !b.left && !b.top && b.right === 1 && b.bottom === 1) return undefined;
		const full = document.createElement("canvas"), cut = document.createElement("canvas");
		this.draw(full, 3500);
		cut.width = Math.max(1, Math.round((b.right - b.left) * full.width)); cut.height = Math.max(1, Math.round((b.bottom - b.top) * full.height));
		cut.getContext("2d")!.drawImage(full, -Math.round(b.left * full.width), -Math.round(b.top * full.height));
		return new Promise((done, fail) => cut.toBlob((blob) => (blob ? done(blob) : fail(new Error("canvas"))), "image/jpeg", 0.92));
	}
}
