import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import JSONModel from "sap/ui/model/json/JSONModel";
import salesFormatter, { parseDecimal, showDecimal } from "../model/salesFormatter";
import { ApiError, request } from "../service/Api";
import type BaseController from "./BaseController";
import { openRecord, type Option } from "./RecordDialog";

const O = "/odata/v4", EXACT = { Accept: "application/json;IEEE754Compatible=true" };
type Row = Record<string, unknown> & { ID: string; "@odata.etag": string };
interface Entry { source: string; kind: string; ticketId: string | null; documentId: string | null; opportunityId: string | null }
const ICONS: Record<string, string> = { document: "sales-quote", message: "discussion-2", mail: "email" };

/** Vertriebsteil der Kundenakte: Konditionen, Segmente, Chancen, Belege und Verlauf. Texte laufen über `host`, damit Formatter gleich bleiben. */
export default class PartnerSales {
	readonly sf = salesFormatter;
	readonly model = new JSONModel({ tags: [], chances: [], documents: [], timeline: [], profile: null });
	private readonly host: BaseController;
	private id = "";

	constructor(host: BaseController) {
		this.host = host;
		host.getView()!.setModel(this.model, "ps");
	}
	private may(permission: string) { return this.host.session().permissions.includes(permission); }
	private async rows(path: string) { return (await request<{ value: Row[] }>("GET", `${O}/${path}`, undefined, EXACT)).value; }
	async load(id: string) {
		this.id = id;
		if (!/^[0-9a-f-]{36}$/i.test(id)) return;
		const of = `PartnerID eq ${id}`;
		try {
			const [tags, chances, documents, timeline, profile] = await Promise.all([
				this.rows(`PartnerSegments?$filter=${of}&$expand=Segment($select=Name)`), this.rows(`Opportunities?$filter=${of}&$expand=Stage($select=Name,Kind)&$orderby=CreatedAt desc&$top=50`), this.rows(`SalesDocuments?$filter=${of}&$orderby=DocumentDate desc,Number desc&$top=50`),
				request<{ value: Entry[] }>("GET", `/api/v1/partners/${id}/communication`), this.may("sales.internal") ? this.rows(`PartnerSales?$filter=${of}&$expand=PriceList($select=Name),Owner($select=DisplayName)`) : []
			]);
			if (id !== this.id) return;
			this.model.setData({ tags, chances, documents, profile: profile[0] ?? null, internal: this.may("sales.internal"), timeline: timeline.value.map((e) => ({ ...e, icon: e.source === "activity" ? this.sf.activityIcon(e.kind) : `sap-icon://${ICONS[e.source]}` })) });
		} catch (e) { if ((e as { status?: number }).status !== 404) this.host.showError(e); }
	}
	private row<T = Row>(event: { getSource(): unknown }) { return (event.getSource() as Control).getBindingContext("ps")!.getObject() as T; }
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) void this.load(this.id); }); }

	onNewQuote = () => this.host.router().navTo("quotes", { "?query": { newFor: this.id } });
	onNewOrder = () => this.host.router().navTo("salesOrders", { "?query": { newFor: this.id } });
	onNewChance = () => this.host.router().navTo("pipeline", { "?query": { newFor: this.id } });
	onNewActivity = () => this.host.router().navTo("salesActivities", { "?query": { newFor: this.id } });
	onOpenChance = (event: ListItemBase$PressEvent) => this.host.router().navTo("opportunity", { id: this.row(event).ID });
	onOpenDocument = (event: ListItemBase$PressEvent) => { const d = this.row(event); this.host.router().navTo(d.Kind === "order" ? "salesOrder" : "quote", { id: d.ID }); };
	onOpenEntry = (event: ListItemBase$PressEvent) => {
		const e = this.row<Entry>(event), router = this.host.router();
		if (e.ticketId) router.navTo("ticket", { id: e.ticketId });
		else if (e.documentId) router.navTo((this.model.getProperty("/documents") as Row[]).find((d) => d.ID === e.documentId)?.Kind === "order" ? "salesOrder" : "quote", { id: e.documentId });
		else if (e.opportunityId) router.navTo("opportunity", { id: e.opportunityId });
	};
	segmentNames = (tags: { Segment: { Name: string } }[] | null) => (tags ?? []).map((t) => t.Segment.Name).join(", ") || "–";
	entryType = (ticket: string | null, document: string | null, chance: string | null) => (ticket || document || chance ? "Navigation" : "Inactive");
	/** Art, Person und Zeitpunkt eines Eintrags */
	entryText = (source: string | null, kind: string | null, person: string | null, at: string | null) => {
		if (!source) return "";
		const what = source === "activity" ? this.sf.activity.call(this.host, kind) : source === "document" ? this.host.text(kind === "order" ? "sal.order" : "sal.quote") : this.host.text(`sal.entry.${source}`);
		return [what, person, this.host.formatter.dateTime(at)].filter(Boolean).join(" · ");
	};
	onSegments = async () => {
		let options: Option[] = [];
		const current = this.model.getProperty("/tags") as Row[];
		if (!(await this.host.run(async () => { options = (await this.rows("Segments?$filter=Active eq true&$orderby=Name")).map((s) => ({ key: s.ID, text: s.Name as string })); }))) return;
		this.after(openRecord(this.host, {
			title: this.host.text("sal.segments"), data: { segments: current.map((t) => t.SegmentID) }, fields: [{ name: "segments", label: "sal.segments", type: "multi", options }],
			save: async (v) => {
				const wanted = v.segments as string[];
				for (const t of current.filter((x) => !wanted.includes(x.SegmentID as string))) await request("DELETE", `${O}/PartnerSegments(${t.ID})`, undefined, { "If-Match": t["@odata.etag"] ?? "*" });
				for (const SegmentID of wanted.filter((x) => !current.some((t) => t.SegmentID === x))) await request("POST", `${O}/PartnerSegments`, { PartnerID: this.id, SegmentID });
			}
		}));
	};
	/** Preisliste, Rabatt und Betreuung */
	onConditions = async () => {
		const profile = this.model.getProperty("/profile") as Row | null, none: Option = { key: "", text: "–" };
		let lists: Option[] = [], owners: Option[] = [];
		if (!(await this.host.run(async () => {
			const [a, b] = await Promise.all([this.rows("PriceLists?$filter=Active eq true&$orderby=Name"), this.rows("SalesPeople?$filter=Active eq true&$orderby=DisplayName")]);
			[lists, owners] = [[none, ...a.map((x) => ({ key: x.ID, text: x.Name as string }))], [none, ...b.map((x) => ({ key: x.ID, text: x.DisplayName as string }))]];
		}))) return;
		this.after(openRecord(this.host, {
			title: this.host.text("sal.conditions"), data: { PriceListID: profile?.PriceListID ?? "", DiscountPercent: showDecimal(profile?.DiscountPercent as string) || "0", OwnerID: profile?.OwnerID ?? "" },
			fields: [{ name: "PriceListID", label: "sal.priceList", type: "select", options: lists }, { name: "DiscountPercent", label: "sal.customerDiscount", type: "number", hint: "sal.customerDiscountHint" }, { name: "OwnerID", label: "sal.owner", type: "select", options: owners }],
			save: (v) => {
				const discount = parseDecimal(v.DiscountPercent);
				if (discount === null) throw new ApiError(422, "VALIDATION", "", [{ target: "DiscountPercent", code: "INVALID_VALUE", message: this.host.text("sal.invalidNumber") }]);
				const body = { PriceListID: v.PriceListID || null, DiscountPercent: discount || "0", OwnerID: v.OwnerID || null };
				return profile ? request("PATCH", `${O}/PartnerSales(${profile.ID})`, body, { "If-Match": profile["@odata.etag"] }) : request("POST", `${O}/PartnerSales`, { ...body, PartnerID: this.id });
			}
		}));
	};
}
