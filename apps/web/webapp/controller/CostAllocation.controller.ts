import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { ApiError, request } from "../service/Api";
import ContractBase, { decimal, etag, input, R } from "./ContractBase";
import { openRecord, type Option } from "./RecordDialog";

interface Target { id: string; number?: string; title?: string; name?: string; partnerId: string; partner: string; items?: { id: string; name: string; costPlus: boolean }[] }
interface Targets { contracts: Target[]; orders: Target[]; devices: Target[]; costCenters: Target[] }
interface Line { kind: string; target: string; contractItemId: string; weight: string; amount: string; serviceFrom: string; serviceTo: string; rechargeable: boolean; costPlus: boolean; targets: Option[]; items: Option[] }
interface Suggested { partnerId: string | null; contractId: string | null; contractItemId: string | null; orderId: string | null; ciId: string | null; costCenterId: string | null; weight: string; serviceFrom: string; serviceTo: string; rechargeable: boolean }
interface Allocation { id: string; etag: string; status: string; total: string; basis: string; deviationNote: string; createdByName: string; createdAt: string; approvedByName: string | null; approvedAt: string | null; reversedByName: string | null; reversedAt: string | null; reversalReason: string }
interface Item {
	id: string; supplierId: string; invoiceId: string; stocked: boolean; open: string; serviceFrom: string; serviceTo: string; allocations: Allocation[];
	suggestion: { template: { id: string; method: string; invoiceNumber: string; basis: string } | null; lines: Suggested[]; deviationPercent: string | null };
}
/** Betrag in Cent; undefined bei unlesbarer Eingabe */
const cents = (value: unknown) => { const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(decimal(value)); return m ? BigInt(`${m[1]}${m[2]}${(m[3] ?? "").padEnd(2, "0")}`) : undefined; };

/**
 * @namespace nexora.web.controller
 */
export default class CostAllocation extends ContractBase {
	private itemId = "";
	private targets: Targets | undefined;

	onInit() {
		this.setJson("x", { state: "loading" });
		this.setJson("s", { active: false, lines: [] });
		this.json("s").setSizeLimit(1000);
		this.router().getRoute("costAllocation")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.itemId = (event.getParameter("arguments") as { id: string }).id;
			this.json("x").setData({ state: "loading" });
			this.json("s").setData({ active: false, lines: [] });
			this.targets = undefined;
			void this.load();
		});
	}
	private async load() {
		const id = this.itemId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("x").setData({ state: "missing" }); return; }
		try {
			const x = await request<Item>("GET", `${R}/cost-allocations/items/${id}`);
			if (id !== this.itemId) return;
			const { template, deviationPercent } = x.suggestion;
			const at = (key: string, name: string | null, when: string | null) => (when ? [`${this.text(key)}: ${name}, ${this.formatter.dateTime(when)}`] : []);
			this.json("x").setData({
				...x, state: "ready", isOpen: !x.stocked && cents(x.open) !== 0n,
				suggestionText: template ? this.text(deviationPercent === null ? "con.cost.suggestionText" : "con.cost.suggestionDeviation", [template.invoiceNumber, template.basis, this.cf.percent(deviationPercent)]) : "",
				allocations: x.allocations.map((a) => ({
					...a, trace: [...at("con.cost.createdBy", a.createdByName, a.createdAt), ...at("con.approvedBy", a.approvedByName, a.approvedAt), ...at("con.cost.reversedBy", a.reversedByName, a.reversedAt), a.deviationNote, a.reversalReason].filter(Boolean).join(" · ")
				}))
			});
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("x").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	private data() { return this.json("x").getData() as Item; }
	private row<T>(source: Control, model: string) { return source.getBindingContext(model)!.getObject() as T; }

	// ── Aufteilen ──
	private lines() { return this.json("s").getProperty("/lines") as Line[]; }
	private optionsFor(kind: string): Option[] {
		const t = this.targets!;
		if (kind === "costCenter") return t.costCenters.map((x) => ({ key: x.id, text: x.name! }));
		return (kind === "contract" ? t.contracts : kind === "order" ? t.orders : t.devices).map((x) => ({ key: x.id, text: `${x.partner} · ${x.number} ${x.title}` }));
	}
	private complete(l: Partial<Line>): Line {
		const { serviceFrom, serviceTo } = this.data(), kind = l.kind ?? "contract";
		const items = kind === "contract" ? this.targets!.contracts.find((k) => k.id === l.target)?.items ?? [] : [];
		return {
			kind, target: "", contractItemId: "", weight: "1", amount: "", serviceFrom, serviceTo, rechargeable: false, ...l, targets: this.optionsFor(kind), items: [{ key: "", text: "–" }, ...items.map((i) => ({ key: i.id, text: i.name }))],
			costPlus: !!items.find((i) => i.id === l.contractItemId)?.costPlus
		};
	}
	private async begin(values: { method: string; basis: string; templateId: string | null }, lines: Partial<Line>[]) {
		if (!(await this.run(async () => { this.targets ??= await request<Targets>("GET", `${R}/cost-allocations/targets`); }))) return;
		this.json("s").setData({ active: true, monthly: false, amount: input(this.data().open), difference: "", ...values, lines: lines.map((l) => this.complete(l)) });
		this.onRecalculate();
	}
	onSplit() { void this.begin({ method: "count", basis: "", templateId: null }, [{}, {}]); }
	onUseSuggestion() {
		const { template, lines } = this.data().suggestion;
		void this.begin({ method: template!.method, basis: template!.basis, templateId: template!.id }, lines.map((l) => ({
			kind: l.contractId ? "contract" : l.orderId ? "order" : l.ciId ? "device" : "costCenter", target: l.contractId ?? l.orderId ?? l.ciId ?? l.costCenterId ?? "", contractItemId: l.contractItemId ?? "", weight: input(l.weight),
			amount: template!.method === "manual" ? input(l.weight) : "", serviceFrom: l.serviceFrom, serviceTo: l.serviceTo, rechargeable: l.rechargeable
		})));
	}
	onCancelSplit() { this.json("s").setData({ active: false, lines: [] }); }
	private replace(source: Control, change: Partial<Line>) {
		const at = Number(source.getBindingContext("s")!.getPath().split("/").pop());
		this.json("s").setProperty("/lines", this.lines().map((l, i) => (i === at ? this.complete({ ...l, ...change }) : l)));
	}
	onTargetKind(event: { getSource(): Control }) { this.replace(event.getSource(), { target: "", contractItemId: "", rechargeable: false }); }
	onTarget(event: { getSource(): Control }) { if (this.row<Line>(event.getSource(), "s").kind === "contract") this.replace(event.getSource(), { contractItemId: "", rechargeable: false }); }
	onItem(event: { getSource(): Control }) { this.replace(event.getSource(), { rechargeable: false }); }
	onAddLine() { this.json("s").setProperty("/lines", [...this.lines(), this.complete({})]); }
	onRemoveLine(event: Button$PressEvent) {
		const at = Number(event.getSource().getBindingContext("s")!.getPath().split("/").pop());
		this.json("s").setProperty("/lines", this.lines().filter((_, i) => i !== at));
		this.onRecalculate();
	}
	onMethod() { this.onRecalculate(); }
	/** Summenkontrolle bei Verteilung von Hand; sonst rechnet der Server mit größtem Rest */
	onRecalculate() {
		const { method, amount } = this.json("s").getData() as { method: string; amount: string };
		const sum = this.lines().reduce((n, l) => n + (cents(l.amount) ?? 0n), 0n), rest = (cents(amount) ?? 0n) - sum;
		const digits = String(rest < 0n ? -rest : rest).padStart(3, "0");
		this.json("s").setProperty("/difference", method === "manual" && rest !== 0n ? this.text("con.cost.difference", [this.cf.money(`${rest < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}`)]) : "");
	}
	async onSaveSplit() {
		(document.activeElement as HTMLElement | null)?.blur();
		const s = this.json("s").getData() as { method: string; amount: string; basis: string; monthly: boolean; templateId: string | null; difference: string; lines: Line[] };
		if (!s.basis.trim() || s.lines.some((l) => !l.target) || (s.method === "manual" && s.difference)) { MessageBox.error(this.text("con.cost.incomplete")); return; }
		const partner = (l: Line) => (l.kind === "contract" ? this.targets!.contracts : l.kind === "order" ? this.targets!.orders : this.targets!.devices).find((t) => t.id === l.target)?.partnerId ?? null;
		const saved = await this.run(() => request("POST", `${R}/cost-allocations`, {
			itemId: this.itemId, method: s.method, amount: decimal(s.amount), basis: s.basis, templateId: s.templateId, ...(s.method === "duration" && s.monthly ? { monthly: true } : {}),
			lines: s.lines.map((l) => ({
				...(l.kind === "costCenter" ? { costCenterId: l.target } : { partnerId: partner(l), [l.kind === "contract" ? "contractId" : l.kind === "order" ? "orderId" : "ciId"]: l.target }), ...(l.kind === "contract" && l.contractItemId ? { contractItemId: l.contractItemId } : {}),
				...(s.method === "manual" ? { amount: decimal(l.amount) } : { weight: decimal(l.weight) || "1" }), serviceFrom: l.serviceFrom, serviceTo: l.serviceTo, rechargeable: l.rechargeable
			}))
		}));
		if (!saved) return;
		this.toast();
		this.onCancelSplit();
		await this.load();
	}

	// ── Freigeben und zurücknehmen ──
	private post(a: Allocation, action: string, body: object) { return request("POST", `${R}/cost-allocations/${a.id}/${action}`, body, etag(a.etag)); }
	async onApprove(event: Button$PressEvent) {
		const a = this.row<Allocation>(event.getSource(), "x");
		if (!(await this.confirm(this.text("con.cost.approveText", [this.cf.money(a.total)]), this.text("con.approve")))) return;
		let deviates = false;
		const ok = await this.run(async () => {
			try { await this.post(a, "approve", {}); } catch (e) { if (!(e instanceof ApiError && e.code === "ALLOCATION_DEVIATES")) throw e; deviates = true; }
		});
		if (deviates) {
			if (!(await openRecord(this, { title: this.text("con.cost.deviation"), saveText: this.text("con.approve"), data: { deviationNote: "" }, fields: [{ name: "deviationNote", label: "con.reason", type: "area", required: true, hint: "con.cost.deviationHint", maxLength: 1000 }], save: (v) => this.post(a, "approve", v) }))) return;
		}
		if (ok) this.toast();
		await this.load();
	}
	async onDiscard(event: Button$PressEvent) {
		const a = this.row<Allocation>(event.getSource(), "x");
		if (await this.confirm(this.text("con.cost.discardText"), this.text("con.do.discard"))) { if (await this.run(() => request("DELETE", `${R}/cost-allocations/${a.id}`, undefined, etag(a.etag)))) this.toast(); await this.load(); }
	}
	onReverse(event: Button$PressEvent) {
		const a = this.row<Allocation>(event.getSource(), "x");
		void this.withReason("con.cost.reverse", (reason) => this.post(a, "reverse", { reason }), "con.cost.reverse").then((ok) => { if (ok) void this.load(); });
	}
	onOpenLine(event: ListItemBase$PressEvent) {
		const l = this.row<{ contractId: string | null; orderId: string | null; projectId: string | null; ciId: string | null }>(event.getSource(), "x");
		if (l.contractId) { if (this.may("contract.read")) this.router().navTo("contract", { id: l.contractId }); }
		else if (l.orderId) { if (this.may("order.read")) this.router().navTo("order", { id: l.orderId }); }
		else if (l.projectId) { if (this.may("project.read")) this.router().navTo("project", { id: l.projectId }); }
		else if (l.ciId && this.may("ci.read")) this.router().navTo("asset", { id: l.ciId });
	}
	onOpenInvoice() { this.router().navTo("supplierInvoice", { id: this.data().invoiceId }); }
	onOpenSupplier() { this.router().navTo("partner", { id: this.data().supplierId }); }
	onNavBack() { this.router().navTo("costAllocations"); }
}
