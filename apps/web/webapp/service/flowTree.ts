/** Baut aus den Verbindungen des Belegflusses einen Baum: jeder Beleg einmal, Vorgänger oben. Dieselbe Reihenfolge wie im DOS-Programm (apps/terminal/src/modules/flow.ts). */
export interface FlowRow { name: string; relation: string; title: string; quantities: string; status: string; date: string; amount: string; href: string; self: boolean; readable: boolean; /** eine CSS-Klasse je Einrückung */ lead: string[] }
interface Node { key: string; depth: number; number: string }
export function flowTree<N extends Node>(nodes: N[], edges: { from: string; to: string }[]): { node: N; lead: string[] }[] {
	const at = new Map(nodes.map((n) => [n.key, n])), seen = new Set<string>(), out: { node: N; lead: string[] }[] = [];
	const sorted = [...nodes].sort((a, b) => a.depth - b.depth || a.number.localeCompare(b.number)), targets = new Set(edges.filter((e) => e.from !== e.to && at.has(e.from)).map((e) => e.to));
	// Erst zuordnen, dann zeichnen: Ein Beleg mit zwei Vorgängern steht nur unter einem, und beim anderen darf keine Linie ins Leere laufen
	const below = new Map<string, N[]>(), roots: N[] = [];
	const place = (n: N) => {
		const mine: N[] = [];
		seen.add(n.key); below.set(n.key, mine);
		for (const e of edges) { const c = e.from === n.key ? at.get(e.to) : undefined; if (c && !seen.has(c.key)) { mine.push(c); place(c); } }
	};
	for (const n of [...sorted.filter((x) => !targets.has(x.key)), ...sorted]) if (!seen.has(n.key)) { roots.push(n); place(n); }
	const draw = (n: N, before: string[], last: boolean, root: boolean) => {
		out.push({ node: n, lead: root ? [] : [...before, last ? "nxFlowLast" : "nxFlowFork"] });
		below.get(n.key)!.forEach((c, i, all) => { draw(c, root ? [] : [...before, last ? "nxFlowGap" : "nxFlowLine"], i === all.length - 1, false); });
	};
	for (const n of roots) draw(n, [], true, true);
	return out;
}
