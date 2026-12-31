import type BaseController from "../controller/BaseController";
import { request } from "./Api";

// Termin beim Kunden zu einer Reparatur: Der Serviceauftrag entsteht aus ihr, geplant wird gleich auf seiner Seite.
export interface RepairVisit { id: string; number: string; status: string; startsAt: string | null; endsAt: string | null; people: string | null }

let toPlan = "";
/** Legt den Serviceauftrag an oder nimmt den offenen und führt zur Terminplanung */
export async function planVisit(owner: BaseController, repairId: string): Promise<void> {
	const { id } = await request<{ id: string }>("POST", `/api/v1/repairs/${repairId}/visit`);
	toPlan = id;
	owner.router().navTo("order", { id });
}
/** Einmal nach dem Weg von der Reparatur: Der Termin soll gleich geplant werden */
export function wantsPlan(orderId: string): boolean {
	const wanted = toPlan === orderId;
	if (wanted) toPlan = "";
	return wanted;
}
