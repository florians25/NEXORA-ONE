import { uptimePercent } from "nexora/ui/model/uptime";
import type ItsmBase from "../controller/ItsmBase";
import { milliseconds, reason } from "./monitorTools";

interface Problem { kind: "outage" | "late" | "cert"; monitorId: string; name: string; at: string; failure: string; detail: string; customer: string | null; service: string | null; ticketId?: string | null; ticketNumber?: string | null }
export interface Center {
	at: string; overall: string; uptime: { day: number | null; month: number | null; quarter: number | null }; services: { total: number; affected: number; incidents: number; averageMinutes: number | null };
	totals: { checks: number; up: number; slow: number; down: number; maintenance: number; waiting: number; paused: number; late: number; checkedAt: string | null; responseMs: number | null };
	problems: Problem[]; customers: { id: string | null; name: string | null; checks: number; down: number; slow: number; maintenance: number; waiting: number; uptimeMonth: number | null; outagesMonth: number; tickets: number }[];
	log: { at: string; kind: "down" | "up"; monitorId: string; name: string; customer: string | null; failure: string; detail: string; minutes: number | null }[];
	announced: { id: string; kind: string; title: string; state: string; startsAt: string; endsAt: string | null }[]; system: { parts: { key: string; state: string; at?: string | null }[] } | null;
}

/** Anzeigewerte der Zentrale */
export function centerView(c: ItsmBase, d: Center) {
	const percent = (value: number | null) => uptimePercent(value, document.documentElement.lang || "de"), t = d.totals, time = (value: string | null | undefined) => (value ? c.formatter.dateTime(value) : "–");
	const broken = !!d.system?.parts.some((x) => x.state === "major"), certs = d.problems.filter((x) => x.kind === "cert").length;
	// Die Lage im Haus zählt auch, was auf keiner Statusseite steht
	const worst = t.down || broken ? "major" : d.overall !== "operational" && d.overall !== "maintenance" ? d.overall : t.slow || t.late || certs ? "degraded" : d.overall;
	const states = { outage: ["itm.state.down", "Error"], late: ["itm.ce.late", "Warning"], cert: ["itm.ce.cert", "Warning"] } as const;
	return {
		worst, headline: c.text(t.down ? t.down === 1 ? "itm.ce.oneDown" : "itm.ce.manyDown" : broken ? "itm.ce.broken" : worst === "operational" ? t.checks ? "itm.ce.fine" : "itm.ce.nothing" : worst === "maintenance" ? "itm.overall.maintenance" : "itm.ce.look", [String(t.down)]),
		stand: c.text("itm.ce.stand", [time(d.at), time(t.checkedAt)]),
		figures: [
			{ tab: "monitors", label: c.text("itm.ce.f.checks"), value: `${t.up + t.slow + t.maintenance} / ${t.checks}`, hint: c.text("itm.ce.f.checksHint", [String(t.slow), String(t.paused)]), state: t.down ? "Error" : t.slow || t.late ? "Warning" : "Success" },
			{ tab: "overview", label: c.text("itm.ce.f.services"), value: `${d.services.total - d.services.affected} / ${d.services.total}`, hint: c.text("itm.ce.f.servicesHint", [String(d.services.affected)]), state: d.services.affected ? "Warning" : "Success" },
			{ tab: "monitors", label: c.text("itm.ce.f.uptime"), value: percent(d.uptime.month), hint: c.text("itm.ce.f.uptimeHint", [percent(d.uptime.day), percent(d.uptime.quarter)]), state: "None" },
			{ tab: "monitors", label: c.text("itm.ce.f.response"), value: milliseconds(t.responseMs), hint: c.text("itm.ce.f.responseHint"), state: "None" },
			{ tab: "monitors", label: c.text("itm.ce.f.certs"), value: String(certs), hint: c.text("itm.ce.f.certsHint"), state: certs ? "Warning" : "None" },
			{ tab: "overview", label: c.text("itm.ce.f.incidents"), value: String(d.services.incidents), hint: c.text("itm.ce.f.incidentsHint"), state: "None" }
		],
		problems: d.problems.map((x) => ({ ...x, label: c.text(states[x.kind][0]), state: states[x.kind][1], why: [x.service, reason(c, x.failure, x.detail)].filter(Boolean).join(" · "), customerText: x.customer ?? c.text("itm.ce.ours"), time: x.kind === "cert" ? c.text("itm.ce.until", [time(x.at)]) : time(x.at) })),
		customers: d.customers.map((x) => {
			const state = x.down ? ["down", "Error"] : x.slow ? ["slow", "Warning"] : x.maintenance ? ["maintenance", "Information"] : x.waiting === x.checks ? ["first", "None"] : ["up", "Success"];
			return { ...x, title: x.name ?? c.text("itm.ce.ours"), label: c.text(`itm.state.${state[0]}`), state: state[1], uptime: percent(x.uptimeMonth), ticketText: x.id ? String(x.tickets) : "–" };
		}),
		log: d.log.map((x) => ({ ...x, label: c.text(x.kind === "down" ? "itm.state.down" : "itm.ce.back"), state: x.kind === "down" ? "Error" : "Success", text: [time(x.at), x.customer, x.kind === "down" ? reason(c, x.failure, x.detail) : c.text("itm.ce.after", [String(x.minutes ?? 0)])].filter(Boolean).join(" · ") })),
		announced: d.announced.map((x) => ({ ...x, tab: "overview", label: c.text(`itm.state.${x.state}`), state: x.kind === "incident" ? "Error" : "Information", time: c.itm.span(x.startsAt, x.endsAt) })),
		system: d.system?.parts.map((x) => ({ title: c.text(`itm.ce.part.${x.key}`), last: x.at ? c.text("itm.ce.last", [time(x.at)]) : "", label: c.text(x.state === "major" ? "itm.ce.disturbed" : x.state === "unknown" ? "itm.ce.unknown" : "itm.ce.ok"), state: x.state === "major" ? "Error" : x.state === "unknown" ? "None" : "Success" })) ?? null
	};
}
