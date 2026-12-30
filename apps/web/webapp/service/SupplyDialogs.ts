import MessageToast from "sap/m/MessageToast";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field, type Option, type Values } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { Agreement, Billable, Inbound, Inquiry, PurchaseOrder, Receivable, SupplierInvoice } from "../model/supplyTypes";
import { ApiError, request } from "./Api";
import { printLabels } from "./labels";
import { block } from "./formBlocks";
import { berlinDay } from "./dates";
import linesEditor, { lineOptions, type LineField, type Product } from "./LinesEditor";
import orderFormatter from "../model/orderFormatter";
import quantityTable, { entered, quantityRows } from "./QuantityTable";
import { newId } from "./Timer";

const O = "/odata/v4", R = "/api/v1";
type Rows<T = Record<string, unknown>> = { value: T[] };
export interface ProductRef { id: string; name: string; tracking: string; unit: string }
export interface PostingPreset { kind?: string; fromLocationId?: string; fromState?: string; serials?: string[] }
export interface RequestLine { productId?: string; name: string; unit?: string; quantity: string; salesItemId?: string; source?: string; neededOn?: string }

export const NONE: Option = { key: "", text: "–" };
/** Der Name "version" ist tabu: Der UI5-Build ersetzt diesen Platzhalter durch die Paketversion. */
export const etag = (stand: number) => ({ "If-Match": `W/"${stand}"` });
/** Je Zeile eine Seriennummer: Handscanner schließen jede Eingabe mit der Eingabetaste ab. */
export const splitSerials = (value: unknown) => String(value ?? "").split(/[\n;,\t]+/).map((s) => s.trim()).filter(Boolean);
const INCOMING = ["opening", "custody_in"];

/** Dialoge für Einkauf und Lager, die mehrere Seiten verwenden. */
export default class SupplyDialogs {
	private readonly owner: BaseController;
	constructor(owner: BaseController) { this.owner = owner; }

	may(permission: string) { return this.owner.session().permissions.includes(permission); }
	private text(key: string, args?: string[]) { return this.owner.text(key, args); }
	options(prefix: string, keys: string[]): Option[] { return keys.map((key) => ({ key, text: this.text(prefix + key) })); }
	/** Fehler an einem Feld melden, ohne den Server zu fragen */
	invalid(target: string, key = "pur.required"): ApiError { return new ApiError(422, "VALIDATION", this.text("pur.checkInput"), [{ code: "REQUIRED", target, message: this.text(key) }]); }

	async locations(filter = "Active eq true"): Promise<Option[]> {
		const { value } = await request<Rows>("GET", `${O}/StockLocations?$select=ID,Code,Name&$orderby=Code&$filter=${encodeURIComponent(filter)}`);
		return value.map((l) => ({ key: l.ID as string, text: `${l.Code as string} · ${l.Name as string}` }));
	}
	async suppliers(): Promise<Option[]> {
		const { value } = await request<Rows>("GET", `${O}/BusinessPartners?$select=ID,Name&$orderby=Name&$top=500&$filter=${encodeURIComponent("IsSupplier eq true and Status ne 'archived'")}`);
		return value.map((s) => ({ key: s.ID as string, text: s.Name as string }));
	}
	async costCenters(): Promise<Option[]> {
		const { value } = await request<Rows<{ id: string; code: string; name: string }>>("GET", `${R}/purchase/cost-centers`);
		return [NONE, ...value.map((x) => ({ key: x.id, text: `${x.code} · ${x.name}` }))];
	}
	async serialsAt(productId: string, locationId = "", states = ["available"]): Promise<Option[]> {
		const filter = [`ProductID eq ${productId}`, "Status eq 'in_stock'", ...(locationId ? [`LocationID eq ${locationId}`] : []), `(${states.map((s) => `State eq '${s}'`).join(" or ")})`].join(" and ");
		const { value } = await request<Rows>("GET", `${O}/StockSerials?$select=Number,LocationCode&$top=500&$orderby=Number&$filter=${encodeURIComponent(filter)}`);
		return value.map((s) => ({ key: s.Number as string, text: locationId ? s.Number as string : `${s.Number as string} · ${s.LocationCode as string}` }));
	}

	// ── Lagerbeleg ──
	async posting(product: ProductRef, preset: PostingPreset = {}): Promise<boolean> {
		let places: Option[] = [], serials: Option[] = [];
		const serial = product.tracking === "serial", operationId = newId();
		if (!(await this.owner.run(async () => {
			places = await this.locations();
			if (serial) serials = await this.serialsAt(product.id, preset.fromLocationId, [preset.fromState ?? "available"]);
		}))) return false;
		const states = this.options("pur.state.", ["available", "blocked", "defective"]), incoming = "${r>/kind} === 'opening' || ${r>/kind} === 'custody_in'";
		const fields: Field[] = [...block("mb.movement", [
			{ name: "kind", label: "pur.posting.kind", type: "select", options: this.options("pur.kind.", ["transfer", "state_change", "opening", "loss", "scrap", "custody_in", "custody_out"]) },
			{ name: "fromLocationId", label: "pur.from", type: "select", options: places, required: true, visible: `!(${incoming})` },
			{ name: "fromState", label: "pur.fromState", type: "select", options: states, visible: `!(${incoming})` },
			{ name: "toLocationId", label: "pur.to", type: "select", options: places, required: true, visible: `${incoming} || \${r>/kind} === 'transfer'` },
			{ name: "toState", label: "pur.toState", type: "select", options: states, visible: `${incoming} || \${r>/kind} === 'transfer' || \${r>/kind} === 'state_change'` }
		]), ...block("mb.goods", [
			...(serial ? [
				{ name: "picked", label: "pur.serials", type: "multi", options: serials, required: true, visible: `!(${incoming})` } satisfies Field,
				{ name: "serials", label: "pur.serials", type: "area", scan: true, required: true, hint: "pur.serialsHint", visible: incoming } satisfies Field
			] : [{ name: "quantity", label: "pur.quantity", type: "number", required: true } satisfies Field]),
			...(product.tracking === "batch" ? [{ name: "batch", label: "pur.batch", required: true } satisfies Field, { name: "expiresOn", label: "pur.expiresOn", type: "date", visible: incoming } satisfies Field] : []),
			{ name: "ownerId", label: "pur.owner", type: "partner", required: true, visible: "${r>/kind} === 'custody_in' || ${r>/kind} === 'custody_out'" },
			...(this.may("purchase.read") ? [{ name: "unitCost", label: "pur.unitCost", type: "number", visible: "${r>/kind} === 'opening'" } satisfies Field] : []),
			{ name: "reason", label: "pur.reason", type: "area", hint: "pur.reasonHint" }
		])];
		return this.done(openRecord(this.owner, {
			title: `${this.text("pur.posting")}: ${product.name}`, saveText: this.text("pur.book"), fields,
			data: { kind: preset.kind ?? "transfer", fromLocationId: preset.fromLocationId ?? "", fromState: preset.fromState ?? "available", toLocationId: "", toState: preset.fromState ?? "available", quantity: "", picked: preset.serials ?? [], serials: "", batch: "", expiresOn: "", ownerId: "", partnerName: "", unitCost: "", reason: "" },
			changed: async (name, model) => {
				if (serial && (name === "fromLocationId" || name === "fromState")) {
					const list = await this.serialsAt(product.id, model.getProperty("/fromLocationId") as string, [model.getProperty("/fromState") as string]);
					model.setProperty("/options/picked", list);
					model.setProperty("/picked", (model.getProperty("/picked") as string[]).filter((x) => list.some((o) => o.key === x)));
				}
			},
			save: (v) => {
				const kind = v.kind as string, comes = INCOMING.includes(kind), numbers = comes ? splitSerials(v.serials) : v.picked as string[];
				if (serial && !numbers.length) throw this.invalid(comes ? "serials" : "picked");
				return request("POST", `${R}/stock/postings`, {
					operationId, kind, productId: product.id, quantity: serial ? String(numbers.length) : toDecimal(v.quantity), ...(serial ? { serials: numbers } : {}), reason: v.reason,
					...(comes ? {} : { fromLocationId: v.fromLocationId || null, fromState: v.fromState }), ...(comes || kind === "transfer" ? { toLocationId: v.toLocationId || null, toState: v.toState } : kind === "state_change" ? { toState: v.toState } : {}),
					...(product.tracking === "batch" ? { batch: { number: v.batch, ...(comes && v.expiresOn ? { expiresOn: v.expiresOn } : {}) } } : {}), ...(kind.startsWith("custody") ? { ownerId: v.ownerId || null } : {}),
					...(kind === "opening" && v.unitCost ? { unitCost: toDecimal(v.unitCost) } : {})
				});
			}
		}));
	}
	private async done(saved: Promise<boolean>): Promise<boolean> {
		const ok = await saved;
		if (ok) MessageToast.show(this.text("saved"));
		return ok;
	}
	/** Verlangt eine Begründung und führt damit die Aktion aus. */
	reason(title: string, action: (reason: string) => Promise<unknown>, more: { label?: string; hint?: string; required?: boolean; warning?: string; text?: string } = {}): Promise<boolean> {
		return this.done(openRecord(this.owner, {
			title, saveText: more.text ?? title, data: { reason: "", warning: more.warning ?? "" },
			fields: [...(more.warning ? [{ name: "warning", label: "pur.note", type: "strip" } satisfies Field] : []), { name: "reason", label: more.label ?? "pur.reason", type: "area", required: more.required ?? true, hint: more.hint }],
			save: (v) => { if ((more.required ?? true) && !(v.reason as string).trim()) throw this.invalid("reason"); return action((v.reason as string).trim()); }
		}));
	}

	// ── Bedarf ──
	async demand(lines: RequestLine[], title = this.text("pur.request.create"), serviceOrderId = ""): Promise<boolean> {
		const fields: LineField[] = [
			{ name: "name", label: "pur.product", type: "product", allProducts: true, required: true, wide: true, visible: "!${r>fixed}", hint: "pur.productHint" },
			{ name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "unit", label: "pur.unit", visible: "!${r>nameId}" }, { name: "neededOn", label: "pur.neededOn", type: "date" }, { name: "note", label: "pur.note", wide: true }
		];
		const blank = (l?: RequestLine): Values => ({ ...l, fixed: !!l, name: l?.name ?? "", nameId: l?.productId ?? "", quantity: l ? toInput(l.quantity) : "1", unit: l?.unit ?? "Stück", neededOn: l?.neededOn ?? "", note: "" });
		return this.done(openRecord(this.owner, {
			title, saveText: this.text("pur.request.send"), fields: [], wide: true, data: { items: lines.length ? lines.map(blank) : [blank()] },
			extra: [linesEditor(this.owner, { path: "items", title: "pur.lines", heading: "{= ${r>name} || ${i18n>pur.newLine} }", fields, removable: true, add: { text: this.text("pur.addLine"), line: () => blank() }, changed: this.takeProduct })],
			save: (v) => {
				const items = v.items as Record<string, string>[];
				if (!items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noLines"));
				return request("POST", `${R}/purchase/requests`, { items: items.map((x) => ({
					productId: x.nameId || null, name: x.name, quantity: toDecimal(x.quantity), unit: x.unit, neededOn: x.neededOn || null, note: x.note, ...(x.source ? { source: x.source } : {}), ...(x.salesItemId ? { salesItemId: x.salesItemId } : {}), ...(serviceOrderId ? { serviceOrderId } : {})
				})) });
			}
		}));
	}
	/** Offene Bedarfe bestellen: je Lieferant ein Bestellentwurf */
	async collect(rows: { id: string; supplier: string | null }[]): Promise<{ id: string; number: string }[] | undefined> {
		const operationId = newId();
		let suppliers: Option[] = [], orders: { id: string; number: string }[] = [];
		if (!rows.length || !(await this.owner.run(async () => { suppliers = await this.suppliers(); }))) return undefined;
		const missing = rows.some((r) => !r.supplier);
		const saved = await openRecord(this.owner, {
			title: this.text("pur.request.collect"), saveText: this.text("pur.po.create"), data: { supplierId: "", hint: this.text(missing ? "pur.request.missingSupplier" : "pur.request.perSupplier", [String(rows.length)]) },
			fields: [{ name: "hint", label: "pur.note", type: "strip" }, { name: "supplierId", label: "pur.supplier", type: "select", required: missing, options: [{ key: "", text: this.text(missing ? "pur.request.chooseSupplier" : "pur.request.asPlanned") }, ...suppliers] }],
			save: async (v) => {
				if (missing && !v.supplierId) throw this.invalid("supplierId");
				orders = (await request<{ orders: { id: string; number: string }[] }>("POST", `${R}/purchase/requests/order`, { operationId, ids: rows.map((r) => r.id), supplierId: v.supplierId || null })).orders;
			}
		});
		if (!saved) return undefined;
		MessageToast.show(this.text("pur.request.created", [orders.map((o) => o.number).join(", ")]));
		return orders;
	}
	/** Übernimmt Einheit und Führung des gewählten Artikels in die Zeile. */
	private readonly takeProduct = (name: string, _line: Values, model: JSONModel, path: string) => {
		if (name !== "name") return;
		const id = model.getProperty(`${path}/nameId`) as string, product = (model.getProperty("/products") as Product[] | undefined)?.find((p) => p.ID === id);
		if (product) { model.setProperty(`${path}/unit`, product.Unit); model.setProperty(`${path}/tracking`, product.Tracking); }
	};

	// ── Bestellung ──
	/** Kopf einer Bestellung; die Positionen stehen auf ihrer Seite. */
	async purchaseOrder(order?: PurchaseOrder, preset: { supplierId?: string; purpose?: "order" | "repair"; salesDocumentId?: string; repairId?: string } = {}): Promise<string | undefined> {
		let suppliers: Option[] = [], terms: Option[] = [], sales: Option[] = [], repairs: Option[] = [], contacts: Option[] = [NONE], sites: Option[] = [NONE];
		const partner = (id: string) => (id ? this.partnerLists(id) : Promise.resolve({ contacts: [NONE], sites: [NONE] }));
		const sale = async (id: string) => (id ? await request<{ partnerId: string; siteId: string | null }>("GET", `${R}/fulfilment/${id}`) : undefined);
		if (!(await this.owner.run(async () => {
			const mayRepair = !order && this.owner.session().permissions.includes("repair.read");
			const [a, b, d, own, ship, e] = await Promise.all([
				this.suppliers(), request<Rows>("GET", `${O}/PaymentTerms?$select=ID,Name`),
				request<Rows>("GET", `${O}/Fulfilments?$select=ID,Number,Title,PartnerName&$top=200&$orderby=DocumentDate desc,Number desc&$filter=${encodeURIComponent("Status eq 'open'")}`), partner(order?.supplierId ?? preset.supplierId ?? ""), partner(order?.shipPartnerId ?? ""),
				mayRepair ? request<Rows>("GET", `${O}/Repairs?$select=ID,Number,PartnerName,DeviceName&$top=200&$orderby=Number desc&$filter=${encodeURIComponent("PartsMissing eq true")}`) : Promise.resolve({ value: [] } as Rows)
			]);
			suppliers = a; terms = [NONE, ...b.value.map((t) => ({ key: t.ID as string, text: t.Name as string }))]; contacts = own.contacts; sites = ship.sites;
			sales = [NONE, ...d.value.map((s) => ({ key: s.ID as string, text: `${s.Number as string} · ${s.PartnerName as string} · ${s.Title as string}` }))];
			repairs = [NONE, ...e.value.map((r) => ({ key: r.ID as string, text: `${r.Number as string} · ${r.PartnerName as string} · ${r.DeviceName as string}` }))];
			if (order?.salesDocumentId && !sales.some((s) => s.key === order.salesDocumentId)) sales.push({ key: order.salesDocumentId, text: order.salesNumber! });
		}))) return undefined;
		let id = order?.id;
		// Beim Anlegen zuerst: wofür? Danach fragt der Dialog nur, was dazu gehört
		const direct = "!!${r>/direct}", forOrder = order ? "true" : "${r>/purpose} === 'order'";
		const purposes = [{ key: "stock", text: this.text("pur.purpose.stock") }, { key: "order", text: this.text("pur.salesOrder") }, ...(repairs.length > 1 || preset.repairId ? [{ key: "repair", text: this.text("pur.purpose.repair") }] : [])];
		const start = preset.salesDocumentId ? await sale(preset.salesDocumentId) : undefined;
		const saved = await this.done(openRecord(this.owner, {
			title: order ? `${this.text("pur.po.edit")}: ${order.number}` : this.text("pur.po.create"), saveText: this.text(order ? "save" : "create"),
			data: {
				supplierId: order?.supplierId ?? preset.supplierId ?? "", contactId: order?.contactId ?? "", expectedOn: order?.expectedOn ?? "", paymentTermId: order?.paymentTermId ?? "", note: order?.note ?? "", internalNote: order?.internalNote ?? "",
				purpose: preset.purpose ?? "stock", repairId: preset.repairId ?? "", direct: !!order?.shipPartnerId, salesDocumentId: order?.salesDocumentId ?? preset.salesDocumentId ?? "", shipSiteId: order?.shipSiteId ?? start?.siteId ?? "", shipPartnerId: order?.shipPartnerId ?? start?.partnerId ?? ""
			},
			fields: [...block("mb.order", [
				...(order ? [] : [
					{ name: "purpose", label: "pur.purpose", type: "select", options: purposes, required: true },
					{ name: "salesDocumentId", label: "pur.salesOrder", type: "select", options: sales, required: true, visible: forOrder }, { name: "repairId", label: "pur.purpose.repair", type: "select", options: repairs, required: true, visible: "${r>/purpose} === 'repair'" }
				] satisfies Field[]),
				{ name: "supplierId", label: "pur.supplier", type: "select", options: suppliers, required: true }, { name: "contactId", label: "contact", type: "select", options: contacts }
			]), ...block("mb.terms", [
				{ name: "expectedOn", label: "pur.expectedOn", type: "date" }, { name: "paymentTermId", label: "paymentTerm", type: "select", options: terms },
				{ name: "direct", label: "pur.direct", type: "check", hint: "pur.directHint", visible: forOrder }, ...(order ? [{ name: "salesDocumentId", label: "pur.salesOrder", type: "select", options: sales, required: true, visible: direct } satisfies Field] : []),
				{ name: "shipSiteId", label: "pur.shipSite", type: "select", options: sites, visible: `${forOrder} && ${direct}` }
			]), ...block("mb.notes", [{ name: "note", label: "pur.noteSupplier", type: "area" }, { name: "internalNote", label: "pur.internalNote", type: "area" }])],
			changed: async (name, model) => {
				if (name === "supplierId") { model.setProperty("/contactId", ""); model.setProperty("/options/contactId", (await partner(model.getProperty("/supplierId") as string)).contacts); }
				if (name === "salesDocumentId") {
					const s = await sale(model.getProperty("/salesDocumentId") as string);
					model.setProperty("/shipPartnerId", s?.partnerId ?? "");
					model.setProperty("/options/shipSiteId", (await partner(s?.partnerId ?? "")).sites);
					model.setProperty("/shipSiteId", s?.siteId ?? "");
				}
			},
			save: async (v) => {
				const isDirect = !!v.direct && (!!order || v.purpose === "order"), target = isDirect ? await sale(v.salesDocumentId as string) : undefined;
				if (!v.supplierId) throw this.invalid("supplierId");
				if (isDirect && !target) throw this.invalid("salesDocumentId");
				let items: object[] = [];
				if (!order && v.purpose !== "stock") {
					const field = v.purpose === "order" ? "salesDocumentId" : "repairId";
					if (!v[field]) throw this.invalid(field);
					items = (await request<{ value: object[] }>("GET", `${R}/purchase/needs?kind=${v.purpose as string}&id=${v[field] as string}`)).value;
					if (!items.length) throw new ApiError(409, "", this.text("pur.purpose.nothing"));
				}
				const body = { supplierId: v.supplierId, contactId: v.contactId || null, expectedOn: v.expectedOn || null, paymentTermId: v.paymentTermId || null, note: v.note, internalNote: v.internalNote, shipPartnerId: target?.partnerId ?? null, shipSiteId: isDirect && v.shipSiteId ? v.shipSiteId : null, salesDocumentId: isDirect ? v.salesDocumentId : null };
				if (order) await request("PUT", `${R}/purchase/orders/${order.id}`, body, etag(order.version));
				else id = (await request<{ id: string }>("POST", `${R}/purchase/orders`, items.length ? { ...body, items } : body)).id;
			}
		}));
		return saved ? id : undefined;
	}
	/** Anfrage an mehrere Lieferanten; die Positionen kommen aus dem Auftrag, der Reparatur, gemeldetem Bedarf oder folgen auf der Seite. */
	/** Kopf einer Rahmenvereinbarung; nach dem Abschluss nur noch, was sich ohne neue Vereinbarung ändern darf */
	async agreement(a?: Agreement): Promise<string | undefined> {
		let suppliers: Option[] = [], id = a?.id;
		const draft = !a || a.status === "draft";
		if (draft && !(await this.owner.run(async () => { suppliers = await this.suppliers(); }))) return undefined;
		const saved = await this.done(openRecord(this.owner, {
			title: a ? `${this.text("pur.rv.edit")}: ${a.number}` : this.text("pur.rv.create"), saveText: this.text(a ? "save" : "create"),
			data: { supplierId: a?.supplierId ?? "", validFrom: a?.validFrom ?? berlinDay(), validTo: a?.validTo ?? "", supplierReference: a?.supplierReference ?? "", note: a?.note ?? "", internalNote: a?.internalNote ?? "" },
			fields: [...block("mb.agreement", [
				...(draft ? [{ name: "supplierId", label: "pur.supplier", type: "select", options: a ? suppliers : [NONE, ...suppliers], required: true }, { name: "validFrom", label: "pur.rv.validFrom", type: "date", required: true }] satisfies Field[] : []),
				{ name: "validTo", label: "pur.rv.validTo", type: "date", hint: "pur.rv.unlimitedHint" }, { name: "supplierReference", label: "pur.rv.supplierReference", maxLength: 100 }
			]), ...block("mb.notes", [
				...(draft ? [{ name: "note", label: "pur.noteSupplier", type: "area" } satisfies Field] : []), { name: "internalNote", label: "pur.internalNote", type: "area" }
			])],
			save: async (v) => {
				for (const field of ["supplierId", "validFrom"]) if (!v[field]) throw this.invalid(field);
				const head = { supplierId: v.supplierId, validFrom: v.validFrom, validTo: v.validTo || null, supplierReference: v.supplierReference, note: v.note, internalNote: v.internalNote };
				if (a) await request("PUT", `${R}/purchase/agreements/${a.id}`, head, etag(a.version));
				else id = (await request<{ id: string }>("POST", `${R}/purchase/agreements`, head)).id;
			}
		}));
		return saved ? id : undefined;
	}
	/** Lieferung ohne vorherigen Kundenauftrag; liefert die Kennung des Entwurfs */
	async direct(): Promise<string | undefined> {
		const operationId = newId();
		let id: string | undefined;
		const blank = (): Values => ({ name: "", nameId: "", quantity: "1" });
		await this.done(openRecord(this.owner, {
			title: this.text("pur.direct.create"), saveText: this.text("pur.direct.save"), wide: true, data: { hint: this.text("pur.direct.hint"), partnerId: "", siteId: "", free: false, customerReference: "", items: [blank()] },
			fields: [
				{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "partnerId", label: "customer", type: "partner", required: true }, { name: "siteId", label: "pur.direct.site", type: "select", options: [NONE] },
				{ name: "customerReference", label: "pur.direct.reference", maxLength: 100 }, { name: "free", label: "pur.direct.free", type: "check" }
			],
			extra: [linesEditor(this.owner, {
				path: "items", title: "pur.direct.items", heading: "{= ${r>name} || ${i18n>pur.newLine} }", removable: true, add: { text: this.text("pur.addLine"), line: blank },
				fields: [{ name: "name", label: "pur.product", type: "product", required: true, wide: true }, { name: "quantity", label: "pur.quantity", type: "number", required: true }]
			})],
			changed: async (name, model) => {
				if (name !== "partnerId") return;
				const partner = model.getProperty("/partnerId") as string;
				const sites = partner ? (await this.partnerLists(partner)).sites : [NONE];
				model.setProperty("/options/siteId", sites);
				model.setProperty("/siteId", sites[1]?.key ?? "");
			},
			save: async (v) => {
				const items = v.items as Record<string, string>[];
				if (!v.partnerId) throw this.invalid("partnerId");
				if (!items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noLines"));
				for (const [i, x] of items.entries()) { if (!x.nameId) throw this.invalid(`items/${i}/name`); if (["", "0"].includes(toDecimal(x.quantity))) throw this.invalid(`items/${i}/quantity`); }
				try {
					id = (await request<{ id: string }>("POST", `${R}/deliveries/direct`, { operationId, partnerId: v.partnerId, siteId: v.siteId || null, free: v.free, customerReference: v.customerReference, items: items.map((x) => ({ productId: x.nameId, quantity: toDecimal(x.quantity) })) })).id;
				} catch (e) {
					if (e instanceof ApiError) for (const d of e.details) d.target = d.target.replace(/productId$/, "name");
					throw e;
				}
			}
		}));
		return id;
	}
	/** Teilmengen abrufen; daraus wird ein Bestellentwurf */
	async callOff(a: Agreement): Promise<string | undefined> {
		const columns = ["pur.rv.agreed", "pur.openQuantity"], operationId = newId(), open = a.items.filter((i) => Number(i.open) > 0);
		let id: string | undefined;
		await this.done(openRecord(this.owner, {
			title: `${this.text("pur.rv.callOff")}: ${a.number}, ${a.supplierName}`, saveText: this.text("pur.rv.callOffNow"), wide: true,
			data: { expectedOn: "", note: "", items: quantityRows(this.owner, columns, open.map((i) => ({ itemId: i.id, name: i.name, info: i.productNumber ?? "", unit: i.unit, maximum: i.open, quantity: "", values: [`${toInput(i.quantity)} ${i.unit}`, `${toInput(i.open)} ${i.unit}`] }))) },
			fields: [{ name: "expectedOn", label: "pur.rv.wantedOn", type: "date" }, { name: "note", label: "pur.noteSupplier", maxLength: 2000 }],
			extra: [quantityTable(this.owner, { title: "positions", columns, quantity: "pur.rv.callOffQuantity" })],
			save: async (v) => {
				const { rows, items } = this.quantities<{ itemId: string }>(v.items);
				await this.mapped(rows, async () => { id = (await request<{ id: string }>("POST", `${R}/purchase/agreements/${a.id}/call-offs`, { operationId, expectedOn: v.expectedOn || null, note: v.note, items: items.map((i) => ({ itemId: i.itemId, quantity: i.quantity })) })).id; });
			}
		}));
		return id;
	}
	/** Der Dialog erfasst eine einzelne Zeile, der Server kennt sie als letzte der Liste. */
	async lastLine(action: () => Promise<unknown>) {
		try { await action(); }
		catch (e) { throw e instanceof ApiError ? new ApiError(e.status, e.code, e.message, e.details.map((d) => ({ ...d, target: d.target.replace(/^items\/\d+\//, "") }))) : e; }
	}
	async inquiry(inquiry?: Inquiry, preset: { purpose?: "order" | "repair"; sourceId?: string; requestIds?: string[] } = {}): Promise<string | undefined> {
		let suppliers: Option[] = [], orders: Option[] = [], repairs: Option[] = [], id = inquiry?.id;
		const free = !inquiry && !preset.requestIds;
		if (!(await this.owner.run(async () => {
			const list = (set: string, fields: string, filter: string, allowed: boolean) => (free && allowed ? request<Rows>("GET", `${O}/${set}?$select=ID,Number,PartnerName,${fields}&$top=200&$orderby=${set === "Fulfilments" ? "DocumentDate desc," : ""}Number desc&$filter=${encodeURIComponent(filter)}`) : Promise.resolve({ value: [] } as Rows));
			const [a, b, d] = await Promise.all([inquiry ? [] : this.suppliers(), list("Fulfilments", "Title", "Status eq 'open'", this.may("stock.read")), list("Repairs", "DeviceName", "PartsMissing eq true", this.may("repair.read"))]);
			const option = (r: Record<string, unknown>) => ({ key: r.ID as string, text: [r.Number, r.PartnerName, r.Title ?? r.DeviceName].join(" · ") });
			suppliers = a; orders = b.value.map(option); repairs = d.value.map(option);
		}))) return undefined;
		const purposes = [{ key: "stock", text: this.text("pur.purpose.stock") }, ...(orders.length ? [{ key: "order", text: this.text("pur.salesOrder") }] : []), ...(repairs.length ? [{ key: "repair", text: this.text("pur.purpose.repair") }] : [])];
		const saved = await this.done(openRecord(this.owner, {
			title: inquiry ? `${this.text("pur.inq.edit")}: ${inquiry.number}` : this.text("pur.inq.create"), saveText: this.text(inquiry ? "save" : "create"),
			data: { purpose: preset.purpose ?? "stock", order: preset.purpose === "order" ? preset.sourceId : "", repair: preset.purpose === "repair" ? preset.sourceId : "", supplierIds: [], dueOn: inquiry?.dueOn ?? "", neededOn: inquiry?.neededOn ?? "", note: inquiry?.note ?? "" },
			fields: [...block("mb.inquiry", [
				...(free ? [
					{ name: "purpose", label: "pur.inq.for", type: "select", options: purposes, required: true },
					{ name: "order", label: "pur.salesOrder", type: "select", options: orders, required: true, visible: "${r>/purpose} === 'order'" }, { name: "repair", label: "pur.purpose.repair", type: "select", options: repairs, required: true, visible: "${r>/purpose} === 'repair'" }
				] satisfies Field[] : []),
				...(inquiry ? [] : [{ name: "supplierIds", label: "pur.inq.suppliers", type: "multi", options: suppliers, required: true } satisfies Field])
			]), ...block("mb.terms", [
				{ name: "dueOn", label: "pur.inq.dueOn", type: "date" }, { name: "neededOn", label: "pur.inq.neededOn", type: "date" }, { name: "note", label: "pur.noteSupplier", type: "area" }
			])],
			save: async (v) => {
				const head = { dueOn: v.dueOn || null, neededOn: v.neededOn || null, note: v.note };
				if (inquiry) { await request("PUT", `${R}/purchase/inquiries/${inquiry.id}`, head, etag(inquiry.version)); return; }
				const kind = v.purpose as string;
				if (free && kind !== "stock" && !v[kind]) throw this.invalid(kind);
				if (!(v.supplierIds as string[]).length) throw this.invalid("supplierIds");
				id = (await request<{ id: string }>("POST", `${R}/purchase/inquiries`, { ...head, supplierIds: v.supplierIds, ...(preset.requestIds ? { requestIds: preset.requestIds } : {}), ...(free && kind !== "stock" ? { source: { kind, id: v[kind] } } : {}) })).id;
			}
		}));
		return saved ? id : undefined;
	}
	async partnerLists(id: string): Promise<{ contacts: Option[]; sites: Option[] }> {
		const [contacts, sites] = await Promise.all([request<Rows>("GET", `${O}/BusinessPartners(${id})/Contacts?$select=ID,FirstName,LastName`), request<Rows>("GET", `${O}/BusinessPartners(${id})/Sites?$select=ID,Name,City`)]);
		return {
			contacts: [NONE, ...contacts.value.map((c) => ({ key: c.ID as string, text: [c.FirstName, c.LastName].filter(Boolean).join(" ") }))],
			sites: [NONE, ...sites.value.map((s) => ({ key: s.ID as string, text: [s.Name, s.City].filter(Boolean).join(", ") }))]
		};
	}

	// ── Wareneingang ──
	/** Liefert die Kennung des Wareneingangs */
	async receipt(orderId: string, inboundId?: string): Promise<string | undefined> {
		let order: Receivable | undefined, places: Option[] = [];
		if (!(await this.owner.run(async () => { [order, places] = await Promise.all([request<Receivable>("GET", `${R}/purchase/receivable/${orderId}`), this.locations("Active eq true and Kind ne 'quarantine' and Kind ne 'transit'")]); }))) return undefined;
		const o = order!, first = o.inbound.find((d) => d.id === inboundId) ?? o.inbound[0];
		// Mit Anlieferung steht deren Menge bereit, sonst alles Offene
		const expected = (item: { id: string; open: string }, id: string) => { const d = o.inbound.find((x) => x.id === id), q = d ? d.items.find((x) => x.orderItemId === item.id)?.quantity ?? "0" : item.open; return q.startsWith("-") ? "0" : toInput(q); };
		const operationId = newId(), stocked = "${r>stocked} && !${r>direct}";
		const fields: LineField[] = [
			{ name: "openText", label: "pur.openQuantity", type: "info" }, { name: "quantity", label: "pur.receivedNow", type: "number", required: true },
			{ name: "condition", label: "pur.condition", type: "select", options: this.options("pur.condition.", o.direct ? ["ok"] : ["ok", "damaged", "wrong"]) }, { name: "inspect", label: "pur.inspect", type: "check", visible: `${stocked} && \${r>condition} === 'ok'` },
			{ name: "locationId", label: "pur.putAway", type: "select", options: places, required: true, visible: `${stocked} && \${r>condition} === 'ok' && !\${r>inspect}` },
			{ name: "serials", label: "pur.serials", type: "area", scan: true, wide: true, required: true, hint: "pur.serialsHint", maxLength: 20000, visible: "${r>tracking} === 'serial'" },
			{ name: "batchNumber", label: "pur.batch", required: true, visible: "${r>tracking} === 'batch'" }, { name: "expiresOn", label: "pur.expiresOn", type: "date", visible: "${r>tracking} === 'batch'" },
			{ name: "warrantyUntil", label: "pur.warrantyUntil", type: "date", visible: "${r>tracking} === 'serial'" }, { name: "reason", label: "pur.remark", wide: true, hint: "pur.remarkHint" }
		];
		let id: string | undefined;
		await this.done(openRecord(this.owner, {
			title: `${this.text("pur.receive")}: ${o.number}, ${o.supplierName}`, saveText: this.text("pur.book"), wide: true,
			data: {
				inboundId: first?.id ?? "", deliveredOn: berlinDay(), supplierNote: first?.supplierNote ?? "", note: "", hint: this.text(o.direct ? "pur.receiveDirect" : "pur.receiveHint"), options: lineOptions("items", fields),
				items: o.items.map((i) => ({ ...i, direct: o.direct, openText: this.amount(i.open, i.quantity, i.unit), quantity: expected(i, first?.id ?? ""), condition: "ok", inspect: false, locationId: i.locationId ?? o.defaultLocationId ?? "", serials: "", batchNumber: "", expiresOn: "", warrantyUntil: "", reason: "" }))
			},
			changed: (name, model) => {
				if (name !== "inboundId") return;
				const id = model.getProperty("/inboundId") as string, note = o.inbound.find((d) => d.id === id)?.supplierNote;
				if (note) model.setProperty("/supplierNote", note);
				model.setProperty("/items", (model.getProperty("/items") as { id: string; open: string }[]).map((i) => ({ ...i, quantity: expected(i, id) })));
			},
			fields: [
				{ name: "hint", label: "pur.note", type: "strip" },
				...(o.inbound.length ? [{ name: "inboundId", label: "pur.inbound", type: "select", options: [...o.inbound.map((d) => ({ key: d.id, text: [d.number, d.expectedOn && orderFormatter.day(d.expectedOn), d.supplierNote].filter(Boolean).join(" · ") })), { key: "", text: this.text("pur.inbound.none") }] } satisfies Field] : []),
				{ name: "supplierNote", label: "pur.supplierNote", maxLength: 100 }, { name: "deliveredOn", label: "pur.deliveredOn", type: "date", required: true }, { name: "note", label: "pur.remark", type: "area" }
			],
			extra: [linesEditor(this.owner, { path: "items", title: "pur.lines", heading: "{r>position}. {r>name}{= ${r>salesNumber} ? ' · ' + ${r>salesNumber} : '' }", fields })],
			save: async (v) => {
				// Zeilen ohne Menge gehören nicht zu dieser Lieferung; Feldfehler behalten ihre Zeile
				const all = v.items as Record<string, string | boolean>[], used = all.map((x, index) => ({ x, index })).filter(({ x }) => !["", "0"].includes(toDecimal(x.quantity)));
				if (!used.length) throw new ApiError(422, "VALIDATION", this.text("pur.noQuantity"));
				await this.mapped(used.map((u) => u.index), async () => {
					id = (await request<{ id: string }>("POST", `${R}/purchase/orders/${orderId}/receipts`, {
						operationId, ...(v.inboundId ? { inboundId: v.inboundId } : {}), deliveredOn: v.deliveredOn, supplierNote: v.supplierNote, note: v.note,
						items: used.map(({ x }) => ({
							orderItemId: x.id, quantity: toDecimal(x.quantity), condition: x.condition, inspect: x.condition === "ok" && !!x.inspect, reason: x.reason, ...(x.stocked && !o.direct ? { locationId: x.locationId || null } : {}),
							...(x.tracking === "serial" ? { serials: splitSerials(x.serials), warrantyUntil: x.warrantyUntil || null } : {}), ...(x.tracking === "batch" ? { batch: { number: x.batchNumber, ...(x.expiresOn ? { expiresOn: x.expiresOn } : {}) } } : {})
						}))
					})).id;
				});
			}
		}));
		// Teile für eine Reparatur gleich bekleben, solange sie noch auf dem Tisch liegen
		const received = id;
		let label = false;
		if (received) await this.owner.run(async () => {
			label = (await request<{ items: { usedFor: string[] }[] }>("GET", `${R}/purchase/receipts/${received}`)).items.some((x) => x.usedFor.length);
		});
		// Erst nach run: Solange es läuft, liegt die Warteanzeige über der Seite und dem Dialog
		if (label && received) await printLabels(this.owner, "receipts", [received]);
		return id;
	}
	/** Anlieferung ankündigen oder ändern; bucht keinen Bestand */
	async inbound(orderId: string, inbound?: Inbound): Promise<string | undefined> {
		let order: Receivable | undefined, id = inbound?.id;
		if (!inbound && !(await this.owner.run(async () => { order = await request<Receivable>("GET", `${R}/purchase/receivable/${orderId}`); }))) return undefined;
		const columns = ["pur.ordered", "pur.openQuantity"], show = (q: string, unit: string) => `${toInput(q)} ${unit}`;
		const rows = inbound
			? inbound.items.map((i) => ({ orderItemId: i.orderItemId, name: i.name, info: this.info(i), unit: i.unit, maximum: i.maximum, quantity: toInput(i.quantity), values: [show(i.ordered, i.unit), show(i.maximum, i.unit)] }))
			: order!.items.map((i) => ({ i, rest: String(Math.max(0, Math.round((Number(i.open) - Number(i.announced)) * 1000) / 1000)) })).filter(({ rest }) => rest !== "0")
				.map(({ i, rest }) => ({ orderItemId: i.id, name: i.name, info: this.info(i), unit: i.unit, maximum: rest, quantity: toInput(rest), values: [show(i.quantity, i.unit), show(rest, i.unit)] }));
		if (!rows.length) { this.owner.showError(new ApiError(409, "", this.text("pur.inbound.allAnnounced"))); return undefined; }
		await this.done(openRecord(this.owner, {
			title: inbound ? `${this.text("pur.inbound.edit")}: ${inbound.number}` : `${this.text("pur.inbound.create")}: ${order!.number}, ${order!.supplierName}`, wide: true,
			data: { ...this.shipmentData(inbound), items: quantityRows(this.owner, columns, rows) },
			fields: this.shipmentFields(), extra: [quantityTable(this.owner, { title: "positions", columns, quantity: "pur.inbound.quantity" })],
			save: async (v) => {
				const { rows: at, items } = this.quantities<{ orderItemId: string }>(v.items), body = { ...this.shipment(v), items: items.map((i) => ({ orderItemId: i.orderItemId, quantity: i.quantity })) };
				await this.mapped(at, async () => {
					if (inbound) await request("PUT", `${R}/purchase/inbound/${inbound.id}`, body, etag(inbound.version));
					else id = (await request<{ id: string }>("POST", `${R}/purchase/orders/${orderId}/inbound`, body)).id;
				});
			}
		}).then((ok) => { if (!ok) id = undefined; return ok; }));
		return id;
	}
	/** Ein Teil der Anlieferung kommt später oder getrennt */
	async splitInbound(inbound: Inbound): Promise<string | undefined> {
		let id: string | undefined;
		const columns = ["pur.split.has"];
		await this.done(openRecord(this.owner, {
			title: `${this.text("pur.split")}: ${inbound.number}`, saveText: this.text("pur.split"), wide: true,
			data: { ...this.shipmentData(), hint: this.text("pur.split.inboundHint"), items: quantityRows(this.owner, columns, inbound.items.map((i) => ({ orderItemId: i.orderItemId, name: i.name, info: this.info(i), unit: i.unit, maximum: i.quantity, quantity: "0", values: [`${toInput(i.quantity)} ${i.unit}`] }))) },
			fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, ...this.shipmentFields()], extra: [quantityTable(this.owner, { title: "positions", columns, quantity: "pur.split.move" })],
			save: async (v) => {
				const { rows, items } = this.quantities<{ orderItemId: string }>(v.items);
				await this.mapped(rows, async () => { id = (await request<{ id: string }>("POST", `${R}/purchase/inbound/${inbound.id}/split`, { ...this.shipment(v), items: items.map((i) => ({ orderItemId: i.orderItemId, quantity: i.quantity })) }, etag(inbound.version))).id; });
			}
		}));
		return id;
	}
	private info(i: { productNumber: string | null; salesNumber?: string | null }) { return [i.productNumber, i.salesNumber].filter(Boolean).join(" · "); }
	private shipmentFields(): Field[] {
		return [...block("mb.arrival", [{ name: "expectedOn", label: "pur.expectedOn", type: "date" }, { name: "supplierNote", label: "pur.supplierNote", maxLength: 100 }, { name: "note", label: "pur.remark" }]), ...block("mb.shipping", [{ name: "carrier", label: "pur.carrier", maxLength: 100 }, { name: "trackingNumber", label: "pur.trackingNumber", maxLength: 100 }, { name: "packages", label: "pur.packages", type: "number" }])];
	}
	private shipmentData(d?: Inbound): Values { return { expectedOn: d?.expectedOn ?? "", supplierNote: d?.supplierNote ?? "", carrier: d?.carrier ?? "", trackingNumber: d?.trackingNumber ?? "", packages: d?.packages ? String(d.packages) : "", note: d?.note ?? "" }; }
	private shipment(v: Values) { return { expectedOn: v.expectedOn || null, supplierNote: v.supplierNote, carrier: v.carrier, trackingNumber: v.trackingNumber, packages: Number.parseInt(v.packages as string, 10) || null, note: v.note }; }
	/** Eingegebene Mengen; ohne eine einzige meldet der Dialog das selbst */
	quantities<T extends object>(items: unknown) {
		const found = entered<T>(items);
		if (!found.items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noQuantity"));
		return found;
	}
	private amount(open: string, total: string, unit: string) { return this.text("pur.openOf", [toInput(open), toInput(total), unit]); }
	/** Der Server zählt nur die gesendeten Zeilen; die Meldung soll an der sichtbaren Zeile stehen. */
	async mapped(rows: number[], action: () => Promise<unknown>, list = "items") {
		try { await action(); }
		catch (e) {
			if (!(e instanceof ApiError)) throw e;
			throw new ApiError(e.status, e.code, e.message, e.details.map((d) => ({ ...d, target: d.target.replace(new RegExp(`^${list}/(\\d+)`), (_m, n: string) => `items/${rows[Number(n)] ?? n}`).replace(/\/batch(\/number)?$/, "/batchNumber") })));
		}
	}

	/** Ergebnis der Prüfung in der Quarantäne */
	async inspect(item: { id: string; name: string }, passed: boolean): Promise<boolean> {
		let places: Option[] = [];
		if (passed && !(await this.owner.run(async () => { places = await this.locations("Active eq true and Kind ne 'quarantine' and Kind ne 'transit'"); }))) return false;
		return this.done(openRecord(this.owner, {
			title: `${this.text(passed ? "pur.inspect.pass" : "pur.inspect.fail")}: ${item.name}`, saveText: this.text(passed ? "pur.inspect.pass" : "pur.inspect.fail"), data: { locationId: places[0]?.key ?? "", note: "" },
			fields: [...(passed ? [{ name: "locationId", label: "pur.putAway", type: "select", options: places, required: true } satisfies Field] : []), { name: "note", label: passed ? "pur.remark" : "pur.reason", type: "area", required: !passed }],
			save: (v) => request("POST", `${R}/purchase/receipt-items/${item.id}/inspection`, { passed, note: v.note, ...(passed ? { locationId: v.locationId || null } : {}) })
		}));
	}
	/** Aus einem Exemplar beim Kunden ein Gerät machen */
	async asset(serial: { id: string; name: string }): Promise<boolean> {
		return this.done(openRecord(this.owner, {
			title: this.text("pur.asset.create"), saveText: this.text("create"), page: false, data: { name: serial.name, type: "other" },
			fields: [{ name: "name", label: "name", required: true }, { name: "type", label: "assetType", type: "select", options: this.options("ciType.", ["workstation", "server", "network", "printer", "mobile", "other"]) }],
			save: (v) => request("POST", `${R}/stock/serials/${serial.id}/asset`, { name: v.name, type: v.type })
		}));
	}

	// ── Eingangsrechnung ──
	async invoice(invoice?: SupplierInvoice, preset: { supplierId?: string; correctsId?: string; kind?: string } = {}): Promise<string | undefined> {
		let suppliers: Option[] = [], centers: Option[] = [], billable: Billable[] = [], invoices: Option[] = [NONE];
		const start = invoice?.supplierId ?? preset.supplierId ?? "";
		const load = async (supplier: string) => {
			if (!supplier) { billable = []; invoices = [NONE]; return; }
			const [a, b] = await Promise.all([request<{ value: Billable[] }>("GET", `${R}/purchase/billable-items?supplierId=${supplier}`), request<Rows>("GET", `${O}/SupplierInvoices?$select=ID,Number,SupplierNumber&$orderby=CreatedAt desc&$filter=${encodeURIComponent(`SupplierID eq ${supplier} and Kind eq 'invoice'`)}`)]);
			billable = a.value;
			invoices = [NONE, ...b.value.map((x) => ({ key: x.ID as string, text: `${x.Number as string} · ${x.SupplierNumber as string}` }))];
		};
		// Bereits zugeordnete Positionen bleiben wählbar, auch wenn sie inzwischen vollständig berechnet sind
		const known = (invoice?.items ?? []).filter((i) => i.orderItemId).map((i) => ({ key: i.orderItemId!, text: `${i.orderNumber}/${i.orderPosition} · ${i.name}` }));
		const itemOptions = (): Option[] => [NONE, ...billable.map((b) => ({ key: b.id, text: `${b.orderNumber}/${b.position} · ${b.name} (${toInput(b.open)} ${b.unit})` })), ...known.filter((k) => !billable.some((b) => b.id === k.key))];
		if (!(await this.owner.run(async () => { [suppliers, centers] = await Promise.all([this.suppliers(), this.costCenters()]); await load(start); }))) return undefined;
		const fields: LineField[] = [
			{ name: "category", label: "pur.category", type: "select", options: this.options("pur.category.", ["goods", "service", "freight"]) }, { name: "orderItemId", label: "pur.orderItem", type: "select", wide: true },
			{ name: "name", label: "pur.lineName", required: true, wide: true }, { name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "unit", label: "pur.unit", maxLength: 20 }, { name: "unitPrice", label: "pur.unitPrice", type: "number", required: true },
			{ name: "netAmount", label: "pur.netAmount", type: "number", required: true }, { name: "taxRate", label: "pur.taxRate", type: "number", required: true }, { name: "costCenterId", label: "pur.costCenter", type: "select", options: centers },
			{ name: "serviceFrom", label: "pur.serviceFrom", type: "date", visible: "${r>category} === 'service'" }, { name: "serviceTo", label: "pur.serviceTo", type: "date", visible: "${r>category} === 'service'" }
		];
		const blank = (): Values => ({ category: "goods", orderItemId: "", name: "", quantity: "1", unit: "Stück", unitPrice: "", netAmount: "", taxRate: "19", costCenterId: "", serviceFrom: "", serviceTo: "", productId: "", orderItemIdOptions: itemOptions() });
		const from = (b: Billable): Values => ({ ...blank(), category: b.stocked ? "goods" : "service", orderItemId: b.id, name: b.name, quantity: toInput(b.open), unit: b.unit, unitPrice: toInput(b.netPrice, 2), netAmount: this.product(b.open, b.netPrice), taxRate: b.taxClass === "reduced" ? "7" : b.taxClass === "exempt" ? "0" : "19", costCenterId: b.costCenterId ?? "", productId: b.productId ?? "" });
		const open = () => billable.filter((b) => !/^0(\.0+)?$/.test(b.open));
		let id = invoice?.id;
		const sums = (model: JSONModel) => {
			const items = model.getProperty("/items") as Record<string, string>[], cents = (x: string) => Math.round(Number(toDecimal(x)) * 100) || 0;
			// Vorschlag aus ganzen Cent; maßgeblich bleibt der Beleg, geprüft wird auf dem Server
			const net = items.reduce((s, i) => s + cents(i.netAmount), 0), byRate = new Map<string, number>();
			for (const i of items) byRate.set(toDecimal(i.taxRate), (byRate.get(toDecimal(i.taxRate)) ?? 0) + cents(i.netAmount));
			const tax = [...byRate].reduce((s, [rate, base]) => s + Math.round(base * Math.round(Number(rate) * 100) / 10_000), 0);
			const show = (c: number) => toInput((c / 100).toFixed(2), 2);
			model.setProperty("/netTotal", show(net)); model.setProperty("/taxTotal", show(tax)); model.setProperty("/grossTotal", show(net + tax));
		};
		const saved = await this.done(openRecord(this.owner, {
			title: invoice ? `${this.text("pur.invoice.edit")}: ${invoice.number}` : this.text("pur.invoice.create"), saveText: this.text(invoice ? "save" : "create"), wide: true,
			data: {
				kind: invoice?.kind ?? preset.kind ?? "invoice", supplierId: start, supplierNumber: invoice?.supplierNumber ?? "", invoiceDate: invoice?.invoiceDate ?? "", receivedOn: invoice?.receivedOn ?? berlinDay(), dueOn: invoice?.dueOn ?? "", correctsId: invoice?.correctsId ?? preset.correctsId ?? "",
				netTotal: toInput(invoice?.netTotal, 2), taxTotal: toInput(invoice?.taxTotal, 2), grossTotal: toInput(invoice?.grossTotal, 2), options: lineOptions("items", fields),
				items: invoice?.items.map((i) => ({ ...i, orderItemId: i.orderItemId ?? "", quantity: toInput(i.quantity), unitPrice: toInput(i.unitPrice, 2), netAmount: toInput(i.netAmount, 2), taxRate: toInput(i.taxRate), costCenterId: i.costCenterId ?? "", serviceFrom: i.serviceFrom ?? "", serviceTo: i.serviceTo ?? "", productId: i.productId ?? "", orderItemIdOptions: itemOptions() })) ?? (open().length ? open().map(from) : [blank()])
			},
			fields: [
				...block("mb.invoice", [{ name: "kind", label: "pur.invoiceKind", type: "select", options: this.options("pur.invoiceKind.", ["invoice", "credit_note"]) }, { name: "supplierId", label: "pur.supplier", type: "select", options: suppliers, required: true }, { name: "supplierNumber", label: "pur.supplierInvoiceNumber", required: true, maxLength: 100 },
				{ name: "correctsId", label: "pur.corrects", type: "select", options: invoices, visible: "${r>/kind} === 'credit_note'" }]),
				...block("mb.dates", [{ name: "invoiceDate", label: "pur.invoiceDate", type: "date", required: true }, { name: "receivedOn", label: "pur.receivedOn", type: "date", required: true }, { name: "dueOn", label: "pur.dueOn", type: "date" }]),
				...block("mb.sums", [{ name: "netTotal", label: "pur.netTotal", type: "number", required: true }, { name: "taxTotal", label: "pur.taxTotal", type: "number", required: true }, { name: "grossTotal", label: "pur.grossTotal", type: "number", required: true }])
			],
			changed: async (name, model) => {
				if (name !== "supplierId") return;
				await load(model.getProperty("/supplierId") as string);
				model.setProperty("/options/correctsId", invoices);
				model.setProperty("/items", open().length ? open().map(from) : [blank()]);
				sums(model);
			},
			extra: [linesEditor(this.owner, {
				path: "items", title: "pur.lines", heading: "{= ${r>name} || ${i18n>pur.newLine} }", fields, removable: true, add: { text: this.text("pur.addLine"), line: blank },
				changed: (name, line, model, path) => {
					const b = name === "orderItemId" ? billable.find((x) => x.id === line.orderItemId) : undefined;
					if (b) model.setProperty(path, { ...from(b), orderItemIdOptions: line.orderItemIdOptions });
					if (["quantity", "unitPrice"].includes(name)) model.setProperty(`${path}/netAmount`, this.product(toDecimal(line.quantity), toDecimal(line.unitPrice)));
					if (["quantity", "unitPrice", "netAmount", "taxRate", "orderItemId"].includes(name)) sums(model);
				}
			})],
			save: async (v) => {
				for (const f of ["supplierId", "supplierNumber", "invoiceDate", "receivedOn"]) if (!v[f]) throw this.invalid(f);
				const items = (v.items as Record<string, string>[]).map((x) => ({
					category: x.category, orderItemId: x.orderItemId || null, productId: x.productId || null, costCenterId: x.costCenterId || null, name: x.name, quantity: toDecimal(x.quantity), unit: x.unit, unitPrice: toDecimal(x.unitPrice), netAmount: toDecimal(x.netAmount), taxRate: toDecimal(x.taxRate),
					serviceFrom: x.category === "service" && x.serviceFrom ? x.serviceFrom : null, serviceTo: x.category === "service" && x.serviceTo ? x.serviceTo : null
				}));
				if (!items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noLines"));
				const body = { kind: v.kind, supplierId: v.supplierId, supplierNumber: v.supplierNumber, invoiceDate: v.invoiceDate, receivedOn: v.receivedOn, dueOn: v.dueOn || null, netTotal: toDecimal(v.netTotal), taxTotal: toDecimal(v.taxTotal), grossTotal: toDecimal(v.grossTotal), correctsId: v.kind === "credit_note" && v.correctsId ? v.correctsId : null, items };
				if (invoice) await request("PUT", `${R}/supplier-invoices/${invoice.id}`, body, etag(invoice.version));
				else id = (await request<{ id: string }>("POST", `${R}/supplier-invoices`, body)).id;
			}
		}));
		return saved ? id : undefined;
	}
	/** Vorschlag für den Zeilenbetrag, exakt über ganze Zahlen (3 Nachkommastellen Menge, 4 Preis) */
	private product(quantity: string, price: string): string {
		const whole = (v: string, digits: number) => { const [a, b = ""] = v.split("."); return BigInt(`${a || "0"}${b.slice(0, digits).padEnd(digits, "0")}`); };
		if (!/^\d+(\.\d+)?$/.test(quantity) || !/^\d+(\.\d+)?$/.test(price)) return "";
		const cents = String((whole(quantity, 3) * whole(price, 4) + 50_000n) / 100_000n).padStart(3, "0");
		return `${cents.slice(0, -2)},${cents.slice(-2)}`;
	}
}
