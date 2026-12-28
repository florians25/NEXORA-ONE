import Control from "sap/ui/core/Control";
import type RenderManager from "sap/ui/core/RenderManager";

/**
 * Laufendes Kamerabild; `frame` liefert das aktuelle Einzelbild zum Auslesen.
 * @namespace nexora.web.control
 */
export default class CameraView extends Control {
	static readonly metadata = { properties: { label: { type: "string", defaultValue: "" } } };
	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, view: CameraView) {
			rm.openStart("video", view).class("nxCamera").attr("playsinline", "").attr("aria-label", view.getProperty("label") as string).openEnd().close("video");
		}
	};
	private readonly canvas = document.createElement("canvas");
	private video() { return this.getDomRef() as HTMLVideoElement | null; }
	async show(stream: MediaStream) {
		const video = this.video()!;
		video.muted = true;
		video.srcObject = stream;
		await video.play();
	}
	frame(edge: number, turned = false): HTMLCanvasElement | undefined {
		const video = this.video();
		if (!video?.videoWidth) return undefined;
		const scale = Math.min(1, edge / Math.max(video.videoWidth, video.videoHeight));
		const width = Math.round(video.videoWidth * scale), height = Math.round(video.videoHeight * scale), side = Math.ceil(Math.hypot(width, height));
		this.canvas.width = turned ? side : width;
		this.canvas.height = turned ? side : height;
		const pen = this.canvas.getContext("2d", { willReadFrequently: true })!;
		if (turned) {
			// Heller Rand, damit die Ecken nicht als dunkle Flächen zählen
			pen.fillStyle = "#fff";
			pen.fillRect(0, 0, side, side);
			pen.translate(side / 2, side / 2);
			pen.rotate(Math.PI / 4);
			pen.translate(-width / 2, -height / 2);
		}
		pen.drawImage(video, 0, 0, width, height);
		return this.canvas;
	}
}
