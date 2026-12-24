import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

/** `detail` ist die fertige Unterzeile, `name` der volle Name; Texte kommen übersetzt vom Aufrufer. */
export interface MapNode { id: string; name: string; detail: string; depth: number; css: string; /** nur Anzeige, kein Ziel */ inert?: boolean }
export interface MapEdge { source: string; target: string; label: string; directed: boolean }

const W = 190, H = 48, GAP_X = 110, GAP_Y = 22, PAD = 16;
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * Kleine Service-Map: links, was auf das Gerät angewiesen ist, rechts, wovon es abhängt. Jeder Knoten ist ein Link.
 * Die gleichwertige Liste der Beziehungen stellt die aufrufende Ansicht bereit.
 * @namespace nexora.web.control
 */
export default class ServiceMap extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			nodes: { type: "object", defaultValue: null },
			edges: { type: "object", defaultValue: null },
			label: { type: "string", defaultValue: "" }
		},
		events: { nodePress: { parameters: { id: { type: "string" } } } }
	};

	/** Spalte je Knoten: Abhängigkeiten nach rechts, Abhängige nach links, ausgehend vom Gerät in der Mitte. */
	layout() {
		const nodes = (this.getProperty("nodes") as MapNode[] | null) ?? [];
		const edges = (this.getProperty("edges") as MapEdge[] | null) ?? [];
		const level = new Map<string, number>(nodes[0] ? [[nodes[0].id, 0]] : []);
		const queue = [...level.keys()];
		for (let id = queue.shift(); id; id = queue.shift())
			for (const e of edges) {
				const [next, step] = e.source === id ? [e.target, 1] : e.target === id ? [e.source, -1] : [undefined, 0];
				if (next && !level.has(next)) { level.set(next, level.get(id)! + step); queue.push(next); }
			}
		const columns = [...new Set(level.values())].sort((a, b) => a - b).map((l) => nodes.filter((n) => level.get(n.id) === l));
		const height = Math.max(1, ...columns.map((c) => c.length)) * (H + GAP_Y) - GAP_Y + 2 * PAD;
		const width = Math.max(1, columns.length) * (W + GAP_X) - GAP_X + 2 * PAD;
		const place = new Map(columns.flatMap((column, x) => column.map((n, i) =>
			[n.id, { x: PAD + x * (W + GAP_X), y: (height - (column.length * (H + GAP_Y) - GAP_Y)) / 2 + i * (H + GAP_Y) }] as const)));
		return { nodes: nodes.filter((n) => place.has(n.id)), edges, place, width, height };
	}

	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, map: ServiceMap) {
			const { nodes, edges, place, width, height } = map.layout();
			const arrow = `${map.getId()}-arrow`;
			rm.openStart("div", map).class("nxMap").openEnd();
			rm.openStart("svg").attr("width", width).attr("height", height).attr("role", "group").attr("aria-label", map.getProperty("label") as string).openEnd();
			rm.openStart("defs").openEnd().openStart("marker").attr("id", arrow).attr("viewBox", "0 0 8 8").attr("refX", 7).attr("refY", 4).attr("markerWidth", 7).attr("markerHeight", 7).attr("orient", "auto").openEnd()
				.openStart("path").class("nxMapArrow").attr("d", "M0 0L8 4L0 8z").openEnd().close("path").close("marker").close("defs");
			for (const e of edges) {
				const [a, b] = [place.get(e.source), place.get(e.target)];
				if (!a || !b) continue;
				const forward = b.x >= a.x;
				const [x1, x2] = [a.x + (forward ? W : 0), b.x + (forward ? 0 : W)];
				const [y1, y2] = [a.y + H / 2, b.y + H / 2];
				const mid = (x1 + x2) / 2;
				rm.openStart("path").class("nxMapEdge").attr("d", `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`);
				if (e.directed) rm.attr("marker-end", `url(#${arrow})`); else rm.class("nxMapPeer");
				rm.openEnd().close("path");
				rm.openStart("text").class("nxMapKind").attr("x", mid).attr("y", (y1 + y2) / 2 - 5).attr("text-anchor", "middle").attr("aria-hidden", "true").openEnd().text(e.label).close("text");
			}
			for (const n of nodes) {
				const p = place.get(n.id)!;
				const self = n.depth === 0;
				rm.openStart("g").class("nxMapNode").attr("transform", `translate(${p.x} ${p.y})`).attr("aria-label", `${n.name}, ${n.detail}`);
				if (n.css) rm.class(n.css);
				if (self) rm.class("nxMapSelf");
				if (self || n.inert) rm.attr("role", "img"); else rm.attr("role", "link").attr("tabindex", 0).attr("data-node", n.id);
				rm.openEnd().openStart("title").openEnd().text(`${n.name}\n${n.detail}`).close("title");
				rm.openStart("rect").attr("width", W).attr("height", H).attr("rx", 8).openEnd().close("rect");
				rm.openStart("text").class("nxMapName").attr("x", 12).attr("y", 20).openEnd().text(short(n.name, 23)).close("text")
					.text(" "); // trennt die Zeilen im sichtbaren Text, sonst weicht er vom vorgelesenen Namen ab
				rm.openStart("text").class("nxMapDetail").attr("x", 12).attr("y", 37).openEnd().text(short(n.detail, 28)).close("text");
				rm.close("g");
			}
			rm.close("svg").close("div");
		}
	};
	onclick(event: { target: Element }) { this.open(event.target); }
	onsapenter(event: { target: Element }) { this.open(event.target); }
	private open(target: Element) {
		const id = target.closest("[data-node]")?.getAttribute("data-node");
		if (id) this.fireEvent("nodePress", { id });
	}
}
