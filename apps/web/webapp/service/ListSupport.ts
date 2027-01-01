import Button from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import type Column from "sap/m/Column";
import DateRangeSelection from "sap/m/DateRangeSelection";
import type FlexBox from "sap/m/FlexBox";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import MessageToast from "sap/m/MessageToast";
import MultiComboBox from "sap/m/MultiComboBox";
import SearchField from "sap/m/SearchField";
import Select from "sap/m/Select";
import type Table from "sap/m/Table";
import type HBox from "sap/m/HBox";
import type Text from "sap/m/Text";
import type Toolbar from "sap/m/Toolbar";
import VariantItem from "sap/m/VariantItem";
import VariantManagement from "sap/m/VariantManagement";
import VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import Item from "sap/ui/core/Item";
import ListItem from "sap/ui/core/ListItem";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type ManagedObject from "sap/ui/base/ManagedObject";
import type Control from "sap/ui/core/Control";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import Sorter from "sap/ui/model/Sorter";
import type Context from "sap/ui/model/odata/v4/Context";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";
import { addDays, berlinStart } from "./dates";
import { arrange } from "./personalize";

/** Zustand einer Liste: genau die URL-Parameter, alle als Text. Leere Werte stehen nicht in der URL. */
export type State = Record<string, string>;
export interface Option { key: string; text: string }

export interface ListField {
	/** Name in der URL */
	key: string;
	/** i18n-Schlüssel der Beschriftung */
	label: string;
	/** multi: mehrere Werte, durch Komma getrennt · partner: Kundensuche · period: JJJJ-MM-TT..JJJJ-MM-TT */
	kind: "search" | "select" | "multi" | "check" | "partner" | "period";
	options?: Option[] | (() => Promise<Option[]>);
	/** Eigenschaft für den Standardfilter (gleich; period: ab/bis) */
	path?: string;
	/** Ganzzahlige Eigenschaft */
	numeric?: boolean;
	/** Eigener Filter statt `path`; `state` ist der Zustand der ganzen Liste */
	filter?: (values: string[], state: State) => Filter | Filter[] | undefined;
	/** Steht erst nach einer Anfrage fest: Bis dahin und bei nein bleibt das Feld ausgeblendet */
	available?: Promise<boolean>;
	/** Auslieferungswert, z. B. "open" bei select */
	initial?: string;
}
export interface ListSort { key: string; label: string; path?: string; desc?: boolean; filter?: Filter }
export interface ListGroup { key: string; label: string; path: string; text: (row: Context) => string }

export interface ListConfig {
	/** Name der Liste für gespeicherte Ansichten, z. B. "tickets" */
	list: string;
	/** Route der Liste mit ":?query:" */
	route: string;
	/** Route mit {id}, unter der die Liste daneben sichtbar bleibt */
	detailRoute?: string;
	/** IDs in der View: FlexBox für die Filterleiste, Table, Toolbar für Gruppieren, Sortieren, Spalten */
	bar: string;
	table: string;
	toolbar: string;
	fields: ListField[];
	sorts: ListSort[];
	groups?: ListGroup[];
	/** weitere URL-Parameter mit Auslieferungswert */
	extra?: State;
	/** Nach jeder Zustandsänderung, vor dem Laden */
	onState?: (state: State) => void;
	/** false: die Tabelle lädt nicht (andere Darstellung aktiv) */
	tableActive?: (state: State) => boolean;
}
interface SavedView { id: string; name: string; shared: boolean; own: boolean; author: string; version: number; state: State }

/** Alle Bedingungen müssen gelten. Ohne diese Klammer verknüpft OpenUI5 Filter auf demselben Feld mit ODER. */
export const all = (filters: Filter[]) => (filters.length ? [new Filter({ filters, and: true })] : []);

/** Auslieferungszustand einer Liste */
export const defaultsOf = (fields: ListField[], sorts: ListSort[], extra: State = {}): State => ({
	...Object.fromEntries(fields.map((f) => [f.key, f.initial ?? ""])), ...extra, sort: sorts[0].key, dir: "", group: "", cols: "", v: ""
});
/** Volltextsuche des Servers */
export function searchOf(fields: ListField[], state: State): string | undefined {
	const field = fields.find((f) => f.kind === "search" && !f.filter);
	return (field && state[field.key].trim()) || undefined;
}
/** Bedingungen eines Listenzustands. Hängt nur von den Angaben ab, nicht von einer offenen Seite. */
export function filtersOf(fields: ListField[], state: State): Filter[] {
	return fields.flatMap((f) => {
		const value = state[f.key];
		if ((f.kind === "search" && !f.filter) || (!value && !f.initial)) return [];
		const values = f.kind === "multi" ? value.split(",").filter(Boolean) : [value];
		if (f.filter) return f.filter(values, state) ?? [];
		if (!f.path || !values.length || value === "all") return [];
		if (f.kind === "period") {
			const [from, to] = value.split("..");
			return [from && new Filter(f.path, FilterOperator.GE, berlinStart(from)), to && new Filter(f.path, FilterOperator.LT, berlinStart(addDays(to, 1)))].filter((x): x is Filter => !!x);
		}
		const equal = values.map((v) => new Filter(f.path!, FilterOperator.EQ, f.kind === "check" ? true : f.numeric ? Number(v) : v));
		return equal.length === 1 ? equal : new Filter({ filters: equal, and: false });
	});
}

/** So viele Filter stehen immer da, die übrigen hinter „Weitere Filter“ */
const COMMON = 5;
const STANDARD = "std";
const RESERVED = ["v", "newFor"];

/**
 * Baustein für Listen: Filterleiste, Zustand in der URL, gespeicherte Ansichten, Spaltenauswahl, Sortieren und Gruppieren.
 * Verwendung und Beispiel: docs/module/oberflaeche.md
 */
export default class ListSupport {
	state: State = {};
	private readonly defaults: State;
	private readonly writers: Record<string, (value: string) => void> = {};
	private readonly columnDefaults: string[];
	private readonly rare: { key: string; item: Control }[] = [];
	private more: Button;
	private moreOpen = false;
	private variants: VariantManagement;
	private views: SavedView[] = [];
	private defaultId: string | null = null;
	private viewsLoaded: Promise<void>;
	private lastQuery = "";
	private current: { route: string; id?: string };
	private readonly owner: BaseController;
	private readonly config: ListConfig;

	constructor(owner: BaseController, config: ListConfig) {
		this.owner = owner;
		this.config = config;
		this.current = { route: config.route };
		this.defaults = defaultsOf(config.fields, config.sorts, config.extra);
		this.state = { ...this.defaults };
		owner.setJson("filter", { ...this.defaults, count: 0 });
		// Auf breiten Bildschirmen zeigt die Liste ab Werk auch die sonst ausgeblendeten Spalten, auf sehr breiten alle
		let spare = window.innerWidth >= 2800 ? Infinity : window.innerWidth >= 2200 ? 3 : 0;
		this.columnDefaults = this.columns().filter((c) => c.column.getVisible() || spare-- > 0).map((c) => c.key);
		this.buildBar();
		this.buildToolbar();
		this.showBar(true);
		this.viewsLoaded = this.loadViews();
		for (const name of [config.route, config.detailRoute])
			if (name) owner.router().getRoute(name)!.attachPatternMatched((event: Route$PatternMatchedEvent) => void this.matched(name, event));
	}

	// ── Zustand und URL ──
	private async matched(route: string, event: Route$PatternMatchedEvent) {
		const args = event.getParameter("arguments") as { id?: string; "?query"?: State };
		const query = args["?query"] ?? {};
		const browsing = !!args.id && !!this.current.id; // nächster Eintrag neben unveränderter Liste
		this.current = { route, id: args.id };
		// Ohne Angaben gilt die persönliche Standardansicht
		if (!Object.keys(query).length && !args.id) {
			await this.viewsLoaded;
			const standard = this.views.find((v) => v.id === this.defaultId);
			if (standard) { this.openView(standard.id); return; }
		}
		this.state = Object.fromEntries(Object.keys(this.defaults).map((k) => [k, query[k] ?? this.defaults[k]]));
		this.apply(browsing);
	}
	/** Ändert den Zustand und schreibt ihn in die URL; geladen wird über den Routenwechsel. */
	set(change: State) { this.navigate({ ...this.state, ...change }); }
	/** Nur abweichende Werte, so wie sie in URL und Ansicht stehen */
	query(state = this.state): State {
		return Object.fromEntries(Object.keys(this.defaults).filter((k) => state[k] !== this.defaults[k]).map((k) => [k, state[k]]));
	}
	private navigate(state: State) {
		const { route, id } = this.current;
		this.owner.router().navTo(route, { ...(id ? { id } : {}), "?query": this.query(state) }, true);
	}
	reset() { this.openView(STANDARD); }

	private apply(browsing: boolean) {
		const model = this.owner.json("filter");
		model.setData({ ...this.state }, true);
		for (const [key, write] of Object.entries(this.writers)) write(this.state[key]);
		this.showRare();
		this.applyColumns();
		this.showView();
		this.config.onState?.(this.state);
		if (this.config.tableActive?.(this.state) ?? true) this.load(!browsing);
	}

	// ── Laden ──
	search(): string | undefined { return searchOf(this.config.fields, this.state); }
	filters(): Filter[] { return filtersOf(this.config.fields, this.state); }
	/** Sortierung mit Richtung; `extra` sind Filter, die sie voraussetzt (z. B. nur Einträge mit Frist). */
	order(): { sorters: Sorter[]; extra: Filter[] } {
		const sort = this.config.sorts.find((s) => s.key === this.state.sort) ?? this.config.sorts[0];
		const group = this.config.groups?.find((g) => g.key === this.state.group);
		const path = sort.path ?? sort.key;
		const desc = this.state.dir ? this.state.dir === "desc" : !!sort.desc;
		return {
			sorters: [
				...(group ? [new Sorter(group.path, group.path === path && desc, (row: unknown) => { const text = group.text(row as Context); return { key: text, text }; })] : []),
				...(group?.path === path ? [] : [new Sorter(path, desc)])
			],
			extra: sort.filter ? [sort.filter] : []
		};
	}
	load(refresh = true) {
		const binding = this.binding();
		const query = JSON.stringify({ ...this.state, cols: "", v: "" });
		if (!binding.isSuspended() && query === this.lastQuery) { if (refresh) void binding.refresh(); return; }
		this.lastQuery = query;
		if (!binding.isSuspended()) binding.suspend(); // eine Anfrage statt einer je Änderung
		const { sorters, extra } = this.order();
		binding.changeParameters({ $search: this.search() });
		binding.filter(all([...this.filters(), ...extra]));
		binding.sort(sorters);
		binding.resume();
	}
	table() { return this.owner.byId(this.config.table) as Table; }
	binding() { return this.table().getBinding("items") as ODataListBinding; }
	refresh() { if (!this.binding().isSuspended()) void this.binding().refresh(); }
	/** Als `updateFinished` und nach `dataReceived` aufrufen */
	updateCount() { if (!this.binding().isSuspended()) this.owner.json("filter").setProperty("/count", this.binding().getCount() ?? 0); }

	// ── Filterleiste ──
	/** Auf dem Smartphone bleibt die Filterleiste eingeklappt, sonst verdeckt sie die Liste. */
	showBar(show: boolean) {
		let control: ManagedObject | null = this.owner.byId(this.config.bar)!;
		while (control && !(control.isA("sap.f.DynamicPage") as boolean)) control = control.getParent();
		(control as DynamicPage | null)?.setHeaderExpanded(show && !window.matchMedia("(max-width: 700px)").matches);
	}
	private buildBar() {
		const bar = this.owner.byId(this.config.bar) as FlexBox;
		this.buildVariants();
		bar.addItem(this.variants);
		const rare = this.config.fields.length > COMMON + 1 ? this.config.fields.slice(COMMON) : [];
		for (const field of this.config.fields) {
			const id = this.owner.getView()!.createId(`filter-${field.key}`);
			const label = this.owner.text(field.label);
			const control = this.control(field, id, label);
			const item = field.kind === "check" ? control : new VBox({ items: [new Label({ text: label, labelFor: id }), control] });
			// Ein über die Adresse gesetzter Wert bleibt sichtbar, sonst ließe er sich nicht erkennen
			if (field.available) { item.setVisible(false); field.available.then((yes) => item.setVisible(yes || !!this.state[field.key]), () => undefined); }
			bar.addItem(item);
			if (rare.includes(field)) this.rare.push({ key: field.key, item });
		}
		if (rare.length) {
			const label = () => { this.more.setText(this.owner.text(this.moreOpen ? "ls.fewerFilters" : "ls.moreFilters", [String(rare.length)])); };
			this.more = new Button(this.owner.getView()!.createId("moreFilters"), { type: "Transparent", press: () => {
				this.moreOpen = !this.moreOpen;
				try { localStorage.setItem(`nexora.filters.${this.config.list}`, this.moreOpen ? "1" : ""); } catch { /* gesperrter Speicher: gilt nur jetzt */ }
				label(); this.showRare();
			} });
			try { this.moreOpen = !!localStorage.getItem(`nexora.filters.${this.config.list}`); } catch { /* zugeklappt */ }
			label();
			bar.addItem(this.more);
			this.showRare();
		}
		bar.addItem(new Button({ text: this.owner.text("resetFilter"), type: "Transparent", press: () => this.reset() }));
	}
	/** Seltene Filter stehen erst auf Wunsch da; einer mit Wert bleibt sichtbar, sonst wäre die Liste unerklärlich kurz */
	private showRare() { for (const { key, item } of this.rare) item.toggleStyleClass("nxRare", !this.moreOpen && this.state[key] === this.defaults[key]); }
	private control(field: ListField, id: string, label: string): Control {
		const { key } = field;
		const change = (value: string) => this.set({ [key]: value });
		switch (field.kind) {
			case "search": {
				const control = new SearchField(id, { width: "14rem", search: (event) => change(event.getParameter("query") ?? "") });
				this.writers[key] = (v) => control.setValue(v);
				return control;
			}
			case "check": {
				const control = new CheckBox(id, { text: label, select: (event) => change(event.getParameter("selected") ? "1" : "") });
				this.writers[key] = (v) => control.setSelected(v === "1");
				return control;
			}
			case "select": {
				const control = new Select(id, { change: (event) => change(event.getParameter("selectedItem")!.getKey()) });
				this.fill(field, (o) => control.addItem(new Item({ key: o.key, text: o.text })), () => control.setSelectedKey(this.state[key]));
				this.writers[key] = (v) => control.setSelectedKey(v);
				return control;
			}
			case "multi": {
				const control = new MultiComboBox(id, { width: "11rem", showSelectAll: false, selectionFinish: () => { const value = control.getSelectedKeys().join(","); if (value !== this.state[key]) change(value); } });
				const write = (v: string) => control.setSelectedKeys(v ? v.split(",") : []);
				this.fill(field, (o) => control.addItem(new Item({ key: o.key, text: o.text })), () => write(this.state[key]));
				this.writers[key] = write;
				return control;
			}
			case "period": {
				const control = new DateRangeSelection(id, {
					width: "14rem",
					change: (event) => {
						if (!(event.getParameters() as { valid?: boolean }).valid) { control.setValueState("Error"); return; }
						control.setValueState("None");
						const day = (d: Date | null) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "");
						const [from, to] = [day(control.getDateValue() as Date | null), day(control.getSecondDateValue() as Date | null)];
						change(from ? `${from}..${to || from}` : "");
					}
				});
				this.writers[key] = (v) => {
					const [from, to] = v.split("..").map((d) => (/^\d{4}-\d\d-\d\d$/.test(d ?? "") ? new Date(`${d}T00:00:00`) : null));
					control.setValueState("None");
					control.setDateValue(from as never);
					control.setSecondDateValue(to as never);
				};
				return control;
			}
			case "partner": return this.partnerControl(field, id);
		}
	}
	private fill(field: ListField, add: (option: Option) => void, ready: () => void) {
		if (Array.isArray(field.options)) { field.options.forEach(add); return; }
		field.options?.().then((options) => { options.forEach(add); ready(); }, (e) => this.owner.showError(e));
	}
	private partnerControl({ key }: ListField, id: string) {
		let timer: ReturnType<typeof setTimeout>;
		const names: Record<string, string> = {};
		const input = new Input(id, {
			width: "12rem", showSuggestion: true, startSuggestion: 0, filterSuggests: false, showClearIcon: true, placeholder: this.owner.text("searchCustomer"),
			suggest: (event) => {
				const term = (event.getParameter("suggestValue") ?? "").trim();
				clearTimeout(timer);
				timer = setTimeout(async () => {
					const query = new URLSearchParams({ $select: "ID,Name,Number", $top: "20", ...(term ? { $search: term } : {}) }).toString();
					try {
						const { value } = await request<{ value: { ID: string; Name: string; Number: string }[] }>("GET", `/odata/v4/BusinessPartners?${query}`);
						input.destroySuggestionItems();
						for (const p of value) { names[p.ID] = p.Name; input.addSuggestionItem(new ListItem({ key: p.ID, text: p.Name, additionalText: p.Number })); }
					} catch (e) { this.owner.showError(e); }
				}, 250);
			},
			suggestionItemSelected: (event) => { const item = event.getParameter("selectedItem"); if (item) this.set({ [key]: item.getKey() }); },
			change: (event) => {
				const text = (event.getParameter("value") ?? "").trim();
				if (!text) this.set({ [key]: "" });
				else if (text !== names[this.state[key]] && !Object.values(names).includes(text)) input.setValue(names[this.state[key]] ?? "");
			}
		});
		this.writers[key] = (value) => {
			if (!value || names[value]) { input.setValue(names[value] ?? ""); return; }
			if (!/^[0-9a-f-]{36}$/i.test(value)) return;
			request<{ Name: string }>("GET", `/odata/v4/BusinessPartners(${value})?$select=Name`).then(({ Name }) => {
				names[value] = Name;
				if (this.state[key] === value) input.setValue(Name);
			}, () => undefined); // unbekannter Kunde: die Liste ist dann leer
		};
		return input;
	}

	// ── Gruppieren, Sortieren, Spalten ──
	private buildToolbar() {
		const bar = this.owner.byId(this.config.toolbar) as Toolbar;
		const { sorts, groups = [] } = this.config;
		const select = (key: string, label: string, options: Option[]) => {
			const control = new Select(this.owner.getView()!.createId(`list-${key}`), {
				tooltip: this.owner.text(label), items: options.map((o) => new Item({ key: o.key, text: o.text })),
				change: (event) => this.set({ [key]: event.getParameter("selectedItem")!.getKey(), ...(key === "sort" ? { dir: "" } : {}) })
			});
			this.writers[key] = (v) => control.setSelectedKey(v);
			bar.addContent(control);
		};
		if (groups.length) select("group", "ls.group", [{ key: "", text: this.owner.text("ls.noGroup") }, ...groups.map((g) => ({ key: g.key, text: this.owner.text("ls.groupBy", [this.owner.text(g.label)]) }))]);
		select("sort", "sortBy", sorts.map((s) => ({ key: s.key, text: this.owner.text(s.label) })));
		const direction = new Button(this.owner.getView()!.createId("list-direction"), {
			type: "Transparent", press: () => {
				const sort = sorts.find((s) => s.key === this.state.sort) ?? sorts[0];
				const desc = this.state.dir ? this.state.dir === "desc" : !!sort.desc;
				this.set({ dir: desc === !sort.desc ? "" : desc ? "asc" : "desc" });
			}
		});
		this.writers.dir = (v) => {
			const desc = v ? v === "desc" : !!sorts.find((s) => s.key === this.state.sort)?.desc;
			direction.setIcon(desc ? "sap-icon://sort-descending" : "sap-icon://sort-ascending").setTooltip(this.owner.text(desc ? "ls.descending" : "ls.ascending"));
		};
		bar.addContent(direction);
		const columns = new Button(this.owner.getView()!.createId("list-columns"), { icon: "sap-icon://action-settings", type: "Transparent", tooltip: this.owner.text("ls.columns"), press: () => this.arrangeColumns(columns) });
		bar.addContent(columns);
	}
	/** Alle Spalten mit customData "key"; die übrigen bleiben immer sichtbar. */
	private columns() {
		// Köpfe von Aktionsspalten stehen in einer Hülle, damit die Knöpfe darunter ihren eigenen Namen behalten
		const label = (header: Control): string => (header.isA("sap.m.HBox") ? label((header as HBox).getItems()[0]!) : (header as Text).getText());
		return this.table().getColumns().filter((c) => c.data("key")).map((column: Column) => ({ column, key: column.data("key") as string, label: label(column.getHeader()) }));
	}
	private visibleColumns() {
		const known = new Set(this.columns().map((c) => c.key));
		const chosen = this.state.cols.split(",").filter((k) => known.has(k));
		return chosen.length ? chosen : this.columnDefaults;
	}
	private applyColumns() {
		const visible = this.visibleColumns();
		this.columns().forEach(({ column, key }, i) => {
			const at = visible.indexOf(key);
			column.setVisible(at >= 0);
			column.setOrder(at >= 0 ? at : 100 + i);
		});
		this.table().invalidate();
	}
	private arrangeColumns(source: Control) {
		const visible = this.visibleColumns();
		const all = this.columns();
		const sorted = [...visible.map((k) => all.find((c) => c.key === k)!), ...all.filter((c) => !visible.includes(c.key))];
		arrange(this.owner, source, this.owner.text("ls.columns"), sorted.map((c) => ({ name: c.key, label: c.label, visible: visible.includes(c.key) })),
			(items) => { const cols = items.filter((i) => i.visible).map((i) => i.name).join(","); this.set({ cols: cols === this.columnDefaults.join(",") ? "" : cols }); },
			() => this.set({ cols: "" }));
	}

	// ── Ansichten ──
	private buildVariants() {
		this.variants = new VariantManagement(this.owner.getView()!.createId("views"), {
			supportFavorites: false, supportApplyAutomatically: false, supportPublic: true, defaultKey: STANDARD, selectedKey: STANDARD, level: "H2", titleStyle: "H5",
			select: (event) => this.openView(event.getParameter("key")!),
			save: (event) => void this.saveView(event.getParameters()),
			manage: (event) => void this.manageViews(event.getParameters())
		});
	}
	private async loadViews() {
		try {
			const { value, defaultId } = await request<{ value: SavedView[]; defaultId: string | null }>("GET", `/api/v1/views?list=${this.config.list}`);
			this.views = value;
			this.defaultId = value.some((v) => v.id === defaultId) ? defaultId : null;
		} catch (e) { this.owner.showError(e); }
		this.variants.destroyItems();
		const admin = this.owner.session().permissions.includes("tenant.write");
		this.variants.addItem(new VariantItem({ key: STANDARD, title: this.owner.text("ls.standard"), rename: false, sharing: "Public" }));
		for (const v of this.views)
			this.variants.addItem(new VariantItem({ key: v.id, title: v.name, author: v.author, sharing: v.shared ? "Public" : "Private", rename: v.own, changeable: v.own, remove: v.own || admin }));
		this.variants.setDefaultKey(this.defaultId ?? STANDARD);
		this.showView();
	}
	private openView(key: string) {
		const view = this.views.find((v) => v.id === key);
		// "std" steht nur in der URL, wenn sonst die eigene Standardansicht greifen würde
		this.navigate({ ...this.defaults, ...view?.state, v: view ? view.id : this.defaultId ? STANDARD : "" });
	}
	private strip(state: State) { return Object.fromEntries(Object.entries(this.query({ ...this.defaults, ...state })).filter(([k]) => !RESERVED.includes(k)).sort()); }
	private showView() {
		const view = this.views.find((v) => v.id === this.state.v);
		this.variants.setSelectedKey(view?.id ?? STANDARD);
		this.variants.setModified(JSON.stringify(this.strip(this.state)) !== JSON.stringify(this.strip(view?.state ?? {})));
	}
	private async saveView(p: { key?: string; name?: string; overwrite?: boolean; def?: boolean; public?: boolean }) {
		const existing = p.overwrite ? this.views.find((v) => v.id === p.key) : undefined;
		await this.owner.run(async () => {
			const state = this.strip(this.state);
			const saved = existing
				? await request<SavedView>("PUT", `/api/v1/views/${existing.id}`, { name: existing.name, shared: existing.shared, state }, { "If-Match": `W/"${existing.version}"` })
				: await request<SavedView>("POST", "/api/v1/views", { list: this.config.list, name: p.name, shared: !!p.public, state });
			if (!existing && p.def) await this.setDefault(saved.id);
			await this.loadViews();
			this.navigate({ ...this.state, v: saved.id });
			MessageToast.show(this.owner.text("saved"));
		});
		this.showView();
	}
	private setDefault(id: string | null) { return request("PUT", `/api/v1/me/preferences/view:${this.config.list}`, { value: id }); }
	private async manageViews(p: { renamed?: { key: string; name: string }[]; deleted?: string[]; def?: string }) {
		await this.owner.run(async () => {
			const change = (id: string) => this.views.find((v) => v.id === id)!;
			for (const { key, name } of p.renamed ?? []) {
				const v = change(key);
				await request("PUT", `/api/v1/views/${key}`, { name, shared: v.shared, state: v.state }, { "If-Match": `W/"${v.version}"` });
			}
			for (const key of p.deleted ?? []) await request("DELETE", `/api/v1/views/${key}`, undefined, { "If-Match": `W/"${change(key).version}"` });
			if (p.def !== undefined) await this.setDefault(p.def === STANDARD ? null : p.def);
		});
		// Auch nach einem Teilfehler den tatsächlichen Stand zeigen
		await this.loadViews();
		if (p.deleted?.includes(this.state.v)) this.reset();
	}
}
