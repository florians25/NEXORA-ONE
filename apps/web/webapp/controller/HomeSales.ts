import type { BarRow } from "../control/BarList";
import salesFormatter from "../model/salesFormatter";
import type BaseController from "./BaseController";

interface Overview {
	pipeline: { open: number; value: string | null; weighted: string | null; overdue: number; stages: { id: string; name: string; kind: string; count: number; value: string | null }[] };
	quotes: { drafts: number; waiting: number; expiring: number; followUp: number }; activities: { overdue: number; today: number; mine: number }; leads: { new: number };
	due: { overdue: boolean; documentId: string | null }[]; waiting: { validUntil: string | null; followUpOn: string | null }[];
}
/** Bereiche der Startseite aus dem Vertrieb */
export const SALES_CARDS = ["salesFigures", "salesDue", "salesWaiting", "salesPipeline"];

export function salesCards(host: BaseController, o: Overview | null) {
	if (!o) return {};
	const { pipeline: p, quotes: q, activities: a } = o, whole = salesFormatter.whole;
	const tile = (key: string, value: number | string, route: string, query: Record<string, string>, state = "None") => ({ label: host.text(`sal.kpi.${key}`), value: String(value), hint: "", state: value ? state : "None", route, query: { ...query, v: "std" } });
	return {
		salesFigures: [
			...(p.value === null ? [tile("openChances", p.open, "pipeline", {})] : [tile("pipelineValue", whole(p.value), "pipeline", {}), tile("weighted", whole(p.weighted), "pipeline", {})]), tile("activityMine", a.mine, "salesActivities", { state: "week", owner: host.session().id }, "Warning"),
			tile("activityOverdue", a.overdue, "salesActivities", { state: "overdue" }, "Error"), tile("waiting", q.waiting, "quotes", { status: "sent" }), tile("followUp", q.followUp, "quotes", { status: "due" }, "Warning"), tile("newLeads", o.leads.new, "leads", { status: "new" }, "Warning")
		],
		salesDue: o.due.slice(0, 6), salesWaiting: o.waiting.slice(0, 6),
		salesPipeline: p.stages.filter((s) => s.kind === "open").map((s): BarRow => ({ key: s.id, label: s.name, end: s.value === null ? String(s.count) : whole(s.value), inside: s.value !== null, segments: [{ css: "nxFill1", label: host.text("sal.opportunities"), value: s.count }] }))
	};
}
