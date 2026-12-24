import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";

export interface GraphStep { id: string; name: string; detail: string; css: string; end?: boolean; then?: GraphStep[]; else?: GraphStep[]; yes?: string; no?: string }
interface Point { x: number; y: number }
interface Node extends Point { step: GraphStep }
interface Edge { from: Point; to: Point; label: string; arrow: boolean }

const W = 200, H = 48, GAP_X = 28, GAP_Y = 40, PAD = 16;
/** Kürzt an der Wortgrenze: Ein halbes Wort käme im vorgelesenen Namen nicht vor */
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "").slice(0, max - 1)}…` : text);
const width = (steps: GraphStep[]): number => Math.max(W, ...steps.map((s) => (s.then ? width(s.then) + GAP_X + width(s.else ?? []) : W)));

/**
 * Grafische Übersicht eines Ablaufs von oben nach unten; Zweige stehen nebeneinander. Jeder Schritt ist eine Schaltfläche.
 * Die gleichwertige Liste der Schritte stellt die aufrufende Ansicht bereit.
 * @namespace nexora.web.control
 */
export default class WorkflowGraph extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			steps: { type: "object", defaultValue: null },
			label: { type: "string", defaultValue: "" },
			endLabel: { type: "string", defaultValue: "" }
		},
		events: { stepPress: { parameters: { id: { type: "string" } } } }
	};

	layout() {
		const steps = (this.getProperty("steps") as GraphStep[] | null) ?? [], nodes: Node[] = [], edges: Edge[] = [], total = width(steps) + 2 * PAD;
		const draw = (list: GraphStep[], x: number, top: number, incoming: { at: Point; label: string }[]): { y: number; out: { at: Point; label: string }[] } => {
			let y = top, open = incoming;
			for (const step of list) {
				nodes.push({ step, x: x - W / 2, y });
				for (const o of open) edges.push({ from: o.at, to: { x, y }, label: o.label, arrow: true });
				const bottom = { x, y: y + H };
				y += H + GAP_Y;
				if (step.end) { open = []; continue; }
				if (!step.then) { open = [{ at: bottom, label: "" }]; continue; }
				const [left, right] = [width(step.then), width(step.else ?? [])], start = x - (left + GAP_X + right) / 2;
				const branch = (inner: GraphStep[], cx: number, label: string) => {
					if (inner.length) return draw(inner, cx, y, [{ at: bottom, label }]);
					// Leerer Zweig: Linie seitlich vorbei
					edges.push({ from: bottom, to: { x: cx, y }, label, arrow: false });
					return { y, out: [{ at: { x: cx, y }, label: "" }] };
				};
				const a = branch(step.then, start + left / 2, step.yes ?? ""), b = branch(step.else ?? [], start + left + GAP_X + right / 2, step.no ?? "");
				y = Math.max(a.y, b.y) + (step.then.length && step.else?.length ? 0 : GAP_Y / 2);
				open = [...a.out, ...b.out];
			}
			return { y, out: open };
		};
		const { y, out } = draw(steps, total / 2, PAD, []);
		const end = out.length ? { x: total / 2, y } : null;
		for (const o of out) edges.push({ from: o.at, to: { x: total / 2, y }, label: o.label, arrow: true });
		return { nodes, edges, end, width: total, height: y + (end ? 28 : -GAP_Y) + PAD };
	}

	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, graph: WorkflowGraph) {
			const { nodes, edges, end, width: w, height: h } = graph.layout(), arrow = `${graph.getId()}-arrow`;
			rm.openStart("div", graph).class("nxMap").class("wfGraph").openEnd();
			rm.openStart("svg").attr("width", w).attr("height", h).attr("role", "group").attr("aria-label", graph.getProperty("label") as string).openEnd();
			rm.openStart("defs").openEnd().openStart("marker").attr("id", arrow).attr("viewBox", "0 0 8 8").attr("refX", 7).attr("refY", 4).attr("markerWidth", 7).attr("markerHeight", 7).attr("orient", "auto").openEnd()
				.openStart("path").class("nxMapArrow").attr("d", "M0 0L8 4L0 8z").openEnd().close("path").close("marker").close("defs");
			for (const { from, to, label, arrow: tip } of edges) {
				const mid = from.y + GAP_Y / 2;
				rm.openStart("path").class("nxMapEdge").attr("d", from.x === to.x ? `M${from.x} ${from.y}V${to.y}` : `M${from.x} ${from.y}V${mid}H${to.x}V${to.y}`);
				if (tip) rm.attr("marker-end", `url(#${arrow})`);
				rm.openEnd().close("path");
				if (label) rm.openStart("text").class("nxMapKind").attr("x", to.x).attr("y", mid + 4).attr("text-anchor", "middle").attr("aria-hidden", "true").openEnd().text(label).close("text");
			}
			for (const { step, x, y } of nodes) {
				rm.openStart("g").class("nxMapNode").attr("transform", `translate(${x} ${y})`).attr("role", "button").attr("tabindex", 0).attr("data-step", step.id).attr("aria-label", [step.name, step.detail].filter(Boolean).join(", "));
				for (const css of step.css.split(" ").filter(Boolean)) rm.class(css);
				rm.openEnd().openStart("title").openEnd().text(`${step.name}\n${step.detail}`).close("title");
				rm.openStart("rect").attr("width", W).attr("height", H).attr("rx", step.then ? 24 : 8).openEnd().close("rect");
				rm.openStart("text").class("nxMapName").attr("x", W / 2).attr("y", 20).attr("text-anchor", "middle").openEnd().text(short(step.name, 24)).close("text")
					.text(" "); // trennt die Zeilen im sichtbaren Text, sonst weicht er vom vorgelesenen Namen ab
				rm.openStart("text").class("nxMapDetail").attr("x", W / 2).attr("y", 37).attr("text-anchor", "middle").openEnd().text(short(step.detail, 31)).close("text");
				rm.close("g");
			}
			if (end) rm.openStart("text").class("nxMapDetail").attr("x", end.x).attr("y", end.y + 16).attr("text-anchor", "middle").openEnd().text(graph.getProperty("endLabel") as string).close("text");
			rm.close("svg").close("div");
		}
	};
	onclick(event: { target: Element }) { this.open(event.target); }
	onsapenter(event: { target: Element }) { this.open(event.target); }
	onsapspace(event: { target: Element; preventDefault(): void }) { event.preventDefault(); this.open(event.target); }
	private open(target: Element) {
		const id = target.closest("[data-step]")?.getAttribute("data-step");
		if (id) this.fireEvent("stepPress", { id });
	}
}
