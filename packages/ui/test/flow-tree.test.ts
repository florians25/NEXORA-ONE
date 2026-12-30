import { expect, it } from "vitest";
import { tree } from "../../../apps/terminal/src/modules/flow.ts";
import { flowTree } from "../../../apps/web/webapp/service/flowTree.ts";

const node = (key: string, depth: number) => ({ key, depth, number: key, type: "order", variant: null, id: key, title: "", status: "", date: null, amount: null, readable: true });
const nodes = [node("angebot", -1), node("auftrag", 0), node("bestellung", 1), node("eingang", 2), node("lieferung", 1), node("rechnung", 2)];
// Die Rechnung hängt an Auftrag und Lieferung und erscheint trotzdem nur einmal; ein Kreis endet
const edges = [["angebot", "auftrag"], ["auftrag", "bestellung"], ["bestellung", "eingang"], ["auftrag", "lieferung"], ["lieferung", "rechnung"], ["auftrag", "rechnung"], ["rechnung", "auftrag"]].map(([from, to]) => ({ from: from!, to: to! }));

it("ordnet den Belegfluss als Baum, im Browser wie im DOS-Programm", () => {
  const web = flowTree(nodes, edges);
  expect(web.map((r) => r.node.key)).toEqual(["angebot", "auftrag", "bestellung", "eingang", "lieferung", "rechnung"]);
  expect(web.map((r) => r.lead)).toEqual([[], ["nxFlowLast"], ["nxFlowGap", "nxFlowFork"], ["nxFlowGap", "nxFlowLine", "nxFlowLast"], ["nxFlowGap", "nxFlowLast"], ["nxFlowGap", "nxFlowGap", "nxFlowLast"]]);
  const dos = tree({ nodes, edges }), drawn: Record<string, string> = { nxFlowGap: "   ", nxFlowLine: "│  ", nxFlowFork: "├─ ", nxFlowLast: "└─ " };
  expect(dos.map((r) => [r.node.key, r.lead])).toEqual(web.map((r) => [r.node.key, r.lead.map((l) => drawn[l]).join("")]));
});
