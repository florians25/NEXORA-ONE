import MessageToast from "sap/m/MessageToast";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Option } from "../controller/RecordDialog";
import docDay from "../model/orderFormatter";
import { toInput } from "../model/supplyFormatter";
import { ApiError, request } from "./Api";
import quantityTable, { entered, quantityRows } from "./QuantityTable";
import SupplyDialogs from "./SupplyDialogs";
import { newId } from "./Timer";

export const CLAIMS = "/api/v1/claims";
export const REASONS = ["defective", "wrong_item", "damaged_in_transit", "not_as_described", "not_wanted", "surplus"];
export type Side = "customer" | "supplier";
interface Source { itemId: string; documentId: string; documentNumber: string; partnerName: string; productNumber: string; name: string; unit: string; tracking: string; free: string; day: string | null; days: number | null; serials: { id: string; number: string }[]; matched: string[]; wanted: string | null }
export interface Preset { reason: string; description: string; sourceId: string }

export const options = (owner: BaseController, prefix: string, keys: string[]): Option[] => keys.map((key) => ({ key, text: owner.text(prefix + key) }));
/** Vergangene Zeit als reine Angabe; eine rechtliche Bewertung trifft das Programm nicht */
export const age = (owner: BaseController, day: string | null, days: number | null) => (day ? `${docDay.day(day)} (${days === 0 ? owner.text("clm.today") : owner.text(days === 1 ? "clm.dayAgo" : "clm.daysAgo", [String(days)])})` : "–");

/**
 * Reklamation anlegen: Beleg, Ware, Grund, Wunsch. Mit `query` steht die Herkunft fest, sonst sucht die Person danach.
 * `nothing` übernimmt, wenn es keine Ware zu reklamieren gibt.
 * Liefert die Kennung der neuen Reklamation.
 */
export async function createClaim(owner: BaseController, side: Side, query: Record<string, string> = {}, preset?: Preset, nothing?: () => void): Promise<string | undefined> {
	const customer = side === "customer", free = !Object.keys(query).length, operationId = newId(), supply = new SupplyDialogs(owner), columns = ["clm.claimable"];
	let sources: Source[] = [], id = "", timer: ReturnType<typeof setTimeout>, asked = 0;
	const load = async (more: Record<string, string>) => { sources = (await request<{ value: Source[] }>("GET", `${CLAIMS}/sources?${new URLSearchParams({ side, ...query, ...more }).toString()}`)).value; };
	if (!free) {
		if (!(await owner.run(() => load({})))) return undefined;
		if (!sources.length && nothing) { nothing(); return undefined; }
		if (!sources.length) { MessageToast.show(owner.text("clm.nothing"), { duration: 6000 }); return undefined; }
	}
	const documents = (): Option[] => [...new Map(sources.map((s) => [s.documentId, { key: s.documentId, text: [s.documentNumber, ...(free ? [s.partnerName] : customer ? [] : [s.partnerName]), age(owner, s.day, s.days)].join(" · ") }])).values()];
	const rows = (documentId: string) => {
		const own = sources.filter((s) => s.documentId === documentId);
		return quantityRows(owner, columns, own.map((s) => {
			const picked = s.serials.filter((x) => s.matched.includes(x.id)).map((x) => x.number), only = own.length === 1 && Number(s.free) === 1;
			const chosen = s.tracking === "serial" && only && !picked.length ? s.serials.map((x) => x.number) : picked;
			return { itemId: s.itemId, name: s.name, info: s.productNumber, unit: s.unit, maximum: s.free, quantity: s.tracking === "serial" ? String(chosen.length) : toInput(s.wanted ?? (only ? "1" : "0")), values: [`${toInput(s.free)} ${s.unit}`], serials: s.tracking === "serial" ? s.serials.map((x) => x.number) : [], picked: chosen };
		}));
	};
	const show = (model: JSONModel) => {
		const list = documents();
		model.setProperty("/options/documentId", list);
		model.setProperty("/documentId", list[0]?.key ?? "");
		// Erst leeren: Eine neue Zeile kann andere Eingabefelder haben als die alte an ihrer Stelle
		model.setProperty("/items", []);
		model.setProperty("/items", rows(list[0]?.key ?? ""));
	};
	const first = documents()[0]?.key ?? "";
	const saved = await openRecord(owner, {
		title: owner.text(customer ? "clm.new.customer" : "clm.new.supplier"), saveText: owner.text("clm.create"), wide: true, page: false,
		data: { partnerId: "", partnerName: "", q: "", documentId: first, reason: preset?.reason ?? "defective", wish: "replacement", description: preset?.description ?? "", items: rows(first) },
		fields: [
			...(free && customer ? [{ name: "partnerId", label: "customer", type: "partner" as const }] : []),
			...(free ? [{ name: "q", label: "clm.find", hint: customer ? "clm.findHint" : "clm.findHintSupplier" }] : []),
			{ name: "documentId", label: customer ? "clm.fromDelivery" : "clm.fromOrder", type: "select", required: true, options: documents() },
			{ name: "reason", label: "clm.reason", type: "select", required: true, options: options(owner, "clm.reason.", REASONS) },
			{ name: "wish", label: customer ? "clm.wish" : "clm.wishSupplier", type: "select", required: true, options: options(owner, "clm.wish.", ["replacement", "credit", "repair", "none"]) },
			{ name: "description", label: "clm.description", type: "area", hint: "clm.descriptionHint" }
		],
		extra: [quantityTable(owner, { title: "positions", columns, quantity: "clm.quantity" })],
		changed: (name, model) => {
			if (name === "documentId") { model.setProperty("/items", []); model.setProperty("/items", rows(model.getProperty("/documentId") as string)); }
			if (name !== "partnerId" && name !== "q") return;
			clearTimeout(timer);
			timer = setTimeout(() => void (async () => {
				const partnerId = model.getProperty("/partnerId") as string, q = (model.getProperty("/q") as string).trim(), turn = ++asked;
				if (!partnerId && q.length < 2) return;
				await load({ ...(partnerId ? { partnerId } : {}), ...(q.length > 1 ? { q } : {}) });
				if (turn !== asked) return;
				show(model);
				if (!sources.length) MessageToast.show(owner.text("clm.notFound"));
			})().catch((e: unknown) => owner.showError(e)), 50);
		},
		save: async (v) => {
			if (!v.documentId) throw supply.invalid("documentId", "clm.chooseDocument");
			const used = entered<{ itemId: string; picked: string[] }>(v.items);
			if (!used.items.length) throw new ApiError(422, "VALIDATION", owner.text("pur.noQuantity"));
			await supply.mapped(used.rows, async () => {
				id = (await request<{ id: string }>("POST", CLAIMS, {
					operationId, side, reason: v.reason, wish: v.wish, description: v.description, ...(query.ticketId ? { ticketId: query.ticketId } : {}), ...(preset ? { sourceId: preset.sourceId } : {}),
					items: used.items.map((i) => ({ itemId: i.itemId, quantity: i.quantity, ...(i.picked.length ? { serials: i.picked } : {}) }))
				})).id;
			});
		}
	});
	return saved ? id : undefined;
}
