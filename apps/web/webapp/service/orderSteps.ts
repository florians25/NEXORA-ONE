import type { PathStep } from "./workPage";

// Der Weg eines Kundenauftrags von der Bestätigung bis zur Zahlung und sein jeweils nächster Schritt.

export interface OrderInvoice { id: string; number: string | null; kind: string; status: string; gross: string; open: string; dueOn: string | null; overdue: boolean }
/** Stand nach der Ware, wie ihn `parts-flow?orderId=` liefert */
export interface OrderProgress { drafts: { id: string; number: string; status: string; plannedOn: string | null }[]; unbilled: number; invoiceDrafts: number; invoicesIssued: number; paid: boolean; invoices: OrderInvoice[] }
export interface OrderGoods { ordered: string; open: string; planned: string; reserved: string; available: string; uncovered: string; requestIds: string[]; asked: boolean; purchases: { id: string; status: string; supplierName: string; expectedOn: string | null }[]; stage: string }
export interface OrderFacts { status: string; confirmed: boolean; hasItems: boolean; goods: OrderGoods[]; /** Leistungen, die noch nicht berechnet sind, und alle Leistungen */ openServices: number; services: number; completeOnly?: boolean; progress: OrderProgress }
export type StepKind = "confirm" | "cover" | "order" | "release" | "receive" | "deliver" | "postDelivery" | "billServices" | "invoice" | "issueInvoice" | "complete";
export interface OrderSteps { path: PathStep[]; next: StepKind | undefined; also: StepKind | undefined; /** Satz zum Stand, als Textschlüssel mit Werten */ hint: { key: string; date?: string | null; values?: string[] } | undefined }
export type OrderRights = (permission: "sales.write" | "stock.write" | "purchase.write" | "purchase.read" | "billing.run" | "invoice.write" | "invoice.internal" | "invoice.read") => boolean;

/** Sofort lieferbar: noch nicht eingeplant und durch Reservierung oder freien Bestand gedeckt */
export const deliverable = (g: Pick<OrderGoods, "open" | "planned" | "reserved" | "available">) => {
	const free = Number(g.open) - Number(g.planned), own = Math.max(0, Number(g.reserved) - Number(g.planned));
	return Math.max(0, Math.round(Math.min(free, own + Number(g.available)) * 1000) / 1000);
};

export function orderSteps(x: OrderFacts, may: OrderRights): OrderSteps {
	const p = x.progress, open = x.goods.filter((g) => Number(g.open) > 0), delivered = x.goods.some((g) => Number(g.open) < Number(g.ordered));
	const free = open.filter((g) => Number(g.open) > Number(g.planned)), ready = free.filter((g) => deliverable(g) > 0), all = free.length > 0 && free.every((g) => deliverable(g) >= Math.round((Number(g.open) - Number(g.planned)) * 1000) / 1000);
	const goodsDone = !open.length, workDone = goodsDone && !x.openServices, billed = workDone && !p.unbilled && !p.invoiceDrafts && p.invoicesIssued > 0, paid = billed && p.paid;
	const started = delivered || p.unbilled > 0 || p.invoicesIssued + p.invoiceDrafts > 0;

	// Weg: Ware nur, wenn es welche gibt. Erledigt heißt erledigt; der erste offene Schritt ist der aktuelle.
	const steps: [string, boolean][] = [["ord.step.confirmed", x.confirmed || started], ...(x.goods.length ? [["ord.step.goods", goodsDone || all || (free.length === 0 && open.length > 0)] as [string, boolean]] : []), [x.goods.length ? "ord.step.delivered" : "ord.step.performed", workDone && x.hasItems], ["ord.step.billed", billed], ["ord.step.paid", paid]];
	const at = steps.findIndex(([, done]) => !done);
	const path = steps.map(([name, done], i): PathStep => ({ name, state: done ? "done" : i === at ? "current" : "open" }));

	const live = x.status === "open" && x.hasItems, can: StepKind[] = [];
	if (live && !x.confirmed && !started && may("sales.write")) can.push("confirm");
	if (live) {
		const requested = free.some((g) => g.requestIds.length), missing = free.some((g) => Number(g.uncovered) > 0) && !all;
		if (p.drafts.length && may("stock.write")) can.push("postDelivery");
		if (all && may("stock.write")) can.push("deliver");
		if (missing && may("stock.write")) can.push("cover");
		if (!missing && requested && may("purchase.write")) can.push("order");
		if (free.some((g) => g.purchases.some((o) => o.status !== "ordered")) && may("purchase.read")) can.push("release");
		if (free.some((g) => g.purchases.some((o) => o.status === "ordered")) && !all && may("stock.write")) can.push("receive");
		if (!all && ready.length && !x.completeOnly && may("stock.write")) can.push("deliver");
		if (x.openServices && (may("sales.write") || may("billing.run"))) can.push("billServices");
	}
	const invoice = may("invoice.write") && may("invoice.internal");
	if (p.unbilled && invoice && x.status !== "cancelled") can.push("invoice");
	if (p.invoiceDrafts && may("invoice.read")) can.push("issueInvoice");
	if (live && workDone && !p.unbilled && may("sales.write")) can.push("complete");
	const [next, also] = can;

	const due = open.flatMap((g) => g.purchases).filter((o) => o.status === "ordered");
	const owed = p.invoices.filter((i) => i.status === "issued" && Number(i.open) > 0);
	const hint = x.status === "cancelled" || !x.hasItems ? undefined
		: due.length && !all ? { key: due.some((o) => o.expectedOn) ? "ord.hint.awaited" : "ord.hint.ordered", values: [[...new Set(due.map((o) => o.supplierName))].join(", ")], date: due.map((o) => o.expectedOn).filter((o): o is string => !!o).sort().at(-1) ?? null }
		: open.some((g) => g.asked) ? { key: "ord.hint.asked" }
		: !next && live && open.length ? { key: "ord.hint.stock" }
		: !next && p.unbilled ? { key: "ord.hint.billing" }
		: paid ? { key: "ord.hint.paid" }
		: owed.length ? { key: owed.some((i) => i.overdue) ? "ord.hint.overdue" : "ord.hint.owed", values: [owed.map((i) => i.number).join(", ")], date: owed.map((i) => i.dueOn).filter((o): o is string => !!o).sort()[0] ?? null } : undefined;
	return { path, next, also, hint };
}
