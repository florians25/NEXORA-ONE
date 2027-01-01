import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import type Menu from "sap/m/Menu";
import type { SearchField$SearchEvent, SearchField$SuggestEvent } from "sap/m/SearchField";
import Device from "sap/ui/Device";
import InstanceManager from "sap/m/InstanceManager";
import type SearchField from "sap/m/SearchField";
import type NavigationListGroup from "sap/tnt/NavigationListGroup";
import type NavigationListItem from "sap/tnt/NavigationListItem";
import type { SideNavigation$ItemSelectEvent } from "sap/tnt/SideNavigation";
import type SideNavigation from "sap/tnt/SideNavigation";
import type ToolPage from "sap/tnt/ToolPage";
import type { Router$RouteMatchedEvent } from "sap/ui/core/routing/Router";
import searchFormatter, { scanRoute, type Results } from "../model/searchFormatter";
import { request } from "../service/Api";
import { resolveScan } from "nexora/ui/service/scan";
import Favorites from "../service/Favorites";
import NavCounts from "../service/navCounts";
import { scanCodes } from "../service/camera";
import { clearDrafts } from "../service/drafts";
import BaseController from "./BaseController";
import NotificationCenter from "./NotificationCenter";
import PhoneLine from "./PhoneLine";
import { stopWork } from "../service/stopWork";
import TimerPanel from "./TimerPanel";

const CLOSED_GROUPS = "nexora.nav.closed";

/** Eintrag der Seitennavigation, zu dem eine Detailseite gehört. */
const PARENT: Record<string, string> = {
	partner: "partners",
	partnerDuplicates: "partners",
	partnerMerge: "partners",
	search: "",
	ticket: "tickets",
	ticketSplit: "tickets",
	asset: "assets",
	inventoryCounts: "assets",
	inventoryCount: "assets",
	inventoryPerson: "assets",
	article: "knowledge",
	editorial: "knowledge",
	articleEdit: "knowledge",
	catalogService: "catalog",
	catalogOrders: "catalog",
	catalogManage: "catalog",
	catalogEdit: "catalog",
	notifications: "",
	order: "orders",
	product: "products",
	lead: "leads",
	opportunity: "pipeline",
	quote: "quotes",
	salesOrder: "salesOrders",
	priceList: "salesSettings",
	contract: "contracts",
	contractAnalytics: "contracts",
	contractPrices: "contracts",
	billingRun: "billingRuns",
	costAllocation: "costAllocations",
	finInvoice: "finInvoices",
	ctlLines: "controlling",
	ctlDetail: "controlling",
	ctlCenter: "ctlCenters",
	finPartner: "finOpenItems",
	finAccount: "finAccounts",
	finAsset: "finAssets",
	finClosing: "finLedger",
	stockProduct: "stock",
	stockSerial: "stockSerials",
	stockCount: "stockCounts",
	coupon: "coupons",
	promotion: "promotions",
	promotionReport: "promotions",
	goodsReceipt: "receiving",
	inboundDelivery: "receiving",
	fulfilment: "fulfilments",
	delivery: "deliveries",
	claim: "claims",
	purchaseOrder: "purchaseOrders",
	supplierInquiry: "supplierInquiries",
	purchaseAgreement: "purchaseAgreements",
	supplierInvoice: "supplierInvoices",
	repair: "repairs",
	securityRole: "security",
	authorize: "",
	project: "projects",
	projectTasks: "projects",
	projectWorkload: "projects",
	projectSettings: "projects",
	problem: "problems",
	change: "changes",
	changePlanning: "changes",
	major: "majors",
	monitor: "status",
	ratings: "quality",
	license: "licenses",
	expiring: "licenses",
	wfEditor: "wfCenter",
	wfRun: "wfCenter",
	document: "documents",
	docDeletion: "docEvidence",
	privacyRequest: "privacy",
	privacyIncident: "privacy",
	profile: ""
};

/**
 * @namespace nexora.web.controller
 */
export default class Main extends BaseController {
	sf = searchFormatter;
	notifications = new NotificationCenter(this);
	phone = new PhoneLine(this);
	private searchTimer: ReturnType<typeof setTimeout>;
	private timerPanel: TimerPanel | undefined;
	private menu: Promise<Menu> | undefined;

	onInit() {
		this.setJson("search", { value: [] });
		this.notifications.start();
		this.phone.start();
		document.addEventListener("keydown", this.onShortcut);
		if (this.session().permissions.includes("time.track")) this.timerPanel = new TimerPanel(this);
		const page = this.byId("toolPage") as ToolPage;
		const narrow = window.matchMedia("(max-width: 700px)");
		const layout = this.setJson("layout", { narrow: narrow.matches, camera: (Device.system.phone || Device.system.tablet) && !!navigator.mediaDevices });
		narrow.addEventListener("change", () => { layout.setProperty("/narrow", narrow.matches); page.setSideExpanded(!narrow.matches); });
		page.setSideExpanded(!narrow.matches);
		this.restoreGroups();
		new Favorites(this);
		const counts = new NavCounts(this, (this.byId("sideNav") as SideNavigation).getItem());
		this.router().attachRouteMatched((event: Router$RouteMatchedEvent) => {
			const route = event.getParameter("name");
			void counts.load();
			const nav = this.byId("sideNav") as SideNavigation, key = PARENT[route!] ?? route!;
			// Gruppe der aktuellen Seite aufklappen, sonst bliebe die Markierung unsichtbar
			const holds = (item: NavigationListItem): boolean => item.getItems().some((i) => i.getKey() === key || holds(i));
			const reveal = (item: NavigationListItem) => { if (holds(item)) { item.setExpanded(true); item.getItems().forEach(reveal); } };
			(nav.getItem().getItems() as NavigationListItem[]).forEach(reveal);
			nav.setSelectedKey(key);
			// Bei langem Menü den gewählten Eintrag in den sichtbaren Bereich holen
			setTimeout(() => (nav.getItem().getItems() as NavigationListItem[]).flatMap((g) => [g, ...g.getItems()]).flatMap((g) => [g, ...g.getItems()]).find((i) => i.getKey() === key)?.getDomRef()?.scrollIntoView({ block: "nearest" }));
			if (PARENT[route!] === "") (this.byId("sideNav") as SideNavigation).setSelectedItem(null as unknown as string);
			if (narrow.matches) page.setSideExpanded(false);
		});
	}
	private groups() { return ((this.byId("sideNav") as SideNavigation).getItem().getItems() as (NavigationListItem | NavigationListGroup)[]).filter((g) => g.isA<NavigationListGroup>("sap.tnt.NavigationListGroup")); }
	/** Gruppen ohne sichtbaren Eintrag ausblenden; eingeklappte Gruppen bleiben auf diesem Gerät eingeklappt. */
	private restoreGroups() {
		let closed = ["admin"];
		try { closed = JSON.parse(localStorage.getItem(CLOSED_GROUPS) ?? "null") as string[] | null ?? closed; } catch { /* gesperrter oder beschädigter Speicher: Vorgabe */ }
		for (const group of this.groups()) group.setExpanded(!closed.includes(group.getKey()));
		this.router().attachEventOnce("routeMatched", () => { for (const group of this.groups()) group.setVisible(group.getItems().some((i) => i.getVisible())); });
		window.addEventListener("pagehide", () => { try { localStorage.setItem(CLOSED_GROUPS, JSON.stringify(this.groups().filter((g) => !g.getExpanded()).map((g) => g.getKey()))); } catch { /* ohne Speicher gilt die Vorgabe */ } });
	}
	onToggleMenu() { const page = this.byId("toolPage") as ToolPage; page.setSideExpanded(!page.getSideExpanded()); }
	onNavigate(event: SideNavigation$ItemSelectEvent) {
		const item = event.getParameter("item") as NavigationListItem;
		// Die Kasse ist eine eigene Anwendung; der Browser folgt ihrem Link selbst
		if (!item.getHref()) this.router().navTo(item.getKey());
	}

	/** Strg+K (am Mac Befehl+K) führt von überall ins Suchfeld; offene Dialoge behalten den Fokus. */
	private readonly onShortcut = (event: KeyboardEvent) => {
		if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
		event.preventDefault();
		if (!InstanceManager.hasOpenDialog()) (this.byId("globalSearch") as SearchField).focus();
	};
	onExit() { document.removeEventListener("keydown", this.onShortcut); }

	onSuggest(event: SearchField$SuggestEvent) {
		const field = event.getSource(), model = this.json("search");
		const q = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.searchTimer);
		if (q.length < 2) { model.setData({ value: [] }); return; }
		this.searchTimer = setTimeout(async () => {
			try {
				const { value } = await request<Results>("GET", `/api/v1/search?top=3&q=${encodeURIComponent(q)}`);
				if (field.getValue().trim() !== q) return; // inzwischen weitergetippt oder abgeschickt
				model.setData({ value });
				field.suggest();
			} catch (e) { this.showError(e); }
		}, 250);
	}
	onSearch(event: SearchField$SearchEvent) {
		const field = event.getSource() as SearchField, item = event.getParameter("suggestionItem"), q = event.getParameter("query")?.trim();
		clearTimeout(this.searchTimer);
		if (event.getParameter("clearButtonPressed")) return;
		if (item) {
			const [route, id] = item.getKey().split("/");
			this.router().navTo(route, { id });
		}
		else if (q) void this.openCode(q);
		else return;
		field.setValue("");
	}

	/** Eigene Etiketten führen direkt zur Seite, alles andere in die Suche */
	onCamera() {
		void scanCodes(this, { onCode: (code) => {
			const own = `${window.location.origin}/#/`;
			if (code.startsWith(own)) window.location.hash = code.slice(own.length - 1);
			else void this.openCode(code);
		} });
	}
	/** Strichcode eines Belegs, Etiketts oder Bons öffnet den Vorgang sofort; alles andere geht in die Suche */
	private async openCode(q: string) {
		const hit = await resolveScan(q).catch(() => undefined);
		if (hit) this.router().navTo(scanRoute(hit.type), { id: hit.id }); else this.router().navTo("search", { "?query": { q: q.slice(0, 100) } });
	}
	/** Lief die Zeit ungewöhnlich lange, fragt das Bedienfeld erst nach dem wirklichen Ende */
	onStopWork() { if (this.json("timer").getProperty("/active/forgotten")) void this.timerPanel?.open(this.byId("timer") as Button); else void stopWork(this); }
	onTimer(event: Button$PressEvent) { void this.timerPanel?.open(event.getSource()); }
	async onUserMenu(event: Button$PressEvent) {
		const button = event.getSource();
		(await (this.menu ??= this.loadFragment({ name: "nexora.web.fragment.UserMenu" }) as Promise<Menu>)).openBy(button);
	}
	onProfile() { this.router().navTo("profile"); }
	async onAbout() {
		await this.run(async () => {
			this.setJson("about", await request<object>("GET", "/api/v1/version"));
			await this.openDialog("About");
		});
	}
	async onSwitchTenant(event: MenuItem$PressEvent) {
		const id = event.getSource().getBindingContext("session")!.getProperty("id") as string;
		if (id !== this.session().tenant.id && (await this.run(() => request("POST", "/api/v1/auth/switch-tenant", { tenantId: id })))) window.location.assign("/");
	}
	async onLogout() {
		if (await this.run(() => request("POST", "/api/v1/auth/logout"))) {
			clearDrafts();
			window.location.assign("/");
		}
	}
}
