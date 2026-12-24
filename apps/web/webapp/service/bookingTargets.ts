import type { Bookable } from "../model/projectTypes";
import { request } from "./Api";
import type { TimerTarget } from "./Timer";

/** Buchungsziele neben Auftrag und Ticket: laufende Projekte, ihre Aufgaben und Kostenstellen. */
export interface ProjectRef { id: string; number: string; customer: boolean }
export interface BookingTarget { key: string; text: string; customer: boolean }

export async function bookingTargets(text: (key: string) => string): Promise<BookingTarget[]> {
	const { value, costCenters } = await request<Bookable>("GET", "/api/v1/projects/bookable");
	return [
		...value.flatMap((j) => {
			const customer = !!j.partner, name = `${j.number} ${j.title}`;
			return [{ key: `project:${j.id}`, text: j.partner ? `${name} · ${j.partner}` : name, customer }, ...j.tasks.map((t) => ({ key: `project:${j.id}:${t.id}`, text: `${name} › ${t.name}`, customer }))];
		}),
		...costCenters.map((c) => ({ key: `center:${c.id}`, text: `${text("prj.costCenter")} ${c.code} ${c.name}`, customer: false }))
	];
}
/** Übersetzt den Schlüssel einer Auswahlliste in das Ziel; ohne Vorsatz ist es ein Serviceauftrag. */
export function targetOf(key: string): TimerTarget {
	const [kind, id, item] = key.split(":");
	if (!key) return {};
	if (kind === "project") return { projectId: id, ...(item ? { projectItemId: item } : {}) };
	return kind === "center" ? { costCenterId: id } : { orderId: key };
}
