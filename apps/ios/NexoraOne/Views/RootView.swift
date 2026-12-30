import NexoraCore
import SwiftUI

enum Route: Hashable {
    case order(ObjectID), ticket(ObjectID), repair(ObjectID), device(ObjectID), serial(ObjectID), product(ObjectID), count(ObjectID), stockCount(ObjectID), picking(ObjectID)
    /// Mit Lagerort: Vorschlag für eine neue Zählung
    case stockCounts(ObjectID?)
    /// Laden: Arbeitsplatz am Tresen, ein Kunde mit seinen Vorgängen, das Ergebnis einer Annahme und eines Verkaufs
    case counter, customer(CounterCustomer), received(ObjectID), sold(SaleResult)
    case repairs, batch, counts, stock, pickings, receipts
    /// Unterwegs: Kundenakte, Wissen, eigene Woche, Bestand im Fahrzeug
    case customerFile(ObjectID), knowledge, week, vanStock
}

struct RootView: View {
    enum Tab: Hashable { case today, counter, orders, scan, tickets, more }
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var width
    @State private var tab = Tab.today
    @State private var ticket: Route?
    @State private var ticketVisit = 0
    @State private var scanned: Route?
    @State private var stopping: StoppedTimer?
    private struct StoppedTimer: Identifiable { let id: ObjectID }

    var body: some View {
        let timer = model.workspace?.snapshot.timer, hasCounter = width == .regular && model.workspace?.snapshot.may("repair.read") == true
        TabView(selection: $tab) {
            Stack { TodayView() }.tabItem { Label(L("tab.today"), systemImage: "sun.max") }.tag(Tab.today)
            if hasCounter { CounterWorkspace().tabItem { Label(L("counter.title"), systemImage: "storefront") }.tag(Tab.counter) }
            Stack { AppointmentsView() }.tabItem { Label(L("tab.orders"), systemImage: "calendar") }.tag(Tab.orders)
            Stack { ScanHubView(opened: $scanned) }.tabItem { Label(L("tab.scan"), systemImage: "qrcode.viewfinder") }.tag(Tab.scan)
            Stack { TicketsView().navigationDestination(item: $ticket) { RouteView(route: $0) } }.id(ticketVisit).tabItem { Label(L("tab.tickets"), systemImage: "tray.full") }.tag(Tab.tickets)
            Stack { MoreView() }.tabItem { Label(L("tab.more"), systemImage: "ellipsis.circle") }.badge(model.state.decisions.count).tag(Tab.more)
        }
        // „Mein Tag“ zeigt den Timer selbst
        .timerAccessory(isShown: timer != nil && tab != .today) {
            if #available(iOS 26, *), let timer { TimerBar(timer: timer) { tab = .today } onStop: { stopping = StoppedTimer(id: timer.id) } }
        }
        .sheet(item: $stopping) { StopTimerView(timerID: $0.id) }
        // Wird das Fenster schmal, geht es im Reiter „Scannen“ einspaltig weiter
        .onChange(of: hasCounter) { _, isShown in if !isShown, tab == .counter { (scanned, tab) = (.counter, .scan) } }
        .onChange(of: model.openTicket, initial: true) { _, id in
            guard let id else { return }
            tab = .tickets
            // Von vorn beginnen, auch wenn schon ein anderes Ticket offen ist
            ticket = nil
            ticketVisit += 1
            Task { ticket = .ticket(id) }
            model.openTicket = nil
        }
    }
}

private struct Stack<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View { NavigationStack { content.noticeBanner() } }
}

/// Verweis auf eine Seite. Bewusst ohne `NavigationLink(value:)`: Auf einer Seite, die über `navigationDestination(item:)` geöffnet wurde
/// (nach Scan oder Annahme), öffnet der nichts.
struct RouteLink<Label: View>: View {
    private let route: Route
    private let label: Label
    init(_ route: Route, @ViewBuilder label: () -> Label) { (self.route, self.label) = (route, label()) }
    var body: some View { NavigationLink { RouteView(route: route) } label: { label } }
}

struct RouteView: View {
    let route: Route
    var body: some View {
        switch route {
        case .order(let id): OrderView(id: id)
        case .ticket(let id): TicketView(id: id)
        case .repair(let id): RepairView(id: id)
        case .device(let id): DeviceView(id: id)
        case .serial(let id): SerialView(id: id)
        case .product(let id): ProductView(id: id)
        case .count(let id): CountView(id: id)
        case .stockCount(let id): StockCountView(id: id)
        case .stockCounts(let location): StockCountsView(location: location)
        case .counter: CounterView()
        case .customer(let customer): CounterCustomerView(customer: customer)
        case .received(let id): ReceivedView(id: id)
        case .sold(let result): SoldView(result: result)
        case .repairs: RepairsView()
        case .batch: BatchView()
        case .counts: CountsView()
        case .stock: StockView()
        case .picking(let id): PickingView(id: id)
        case .pickings: PickingsView()
        case .receipts: ReceiptsView()
        case .customerFile(let id): CustomerFileView(id: id)
        case .knowledge: KnowledgeView()
        case .week: WeekView()
        case .vanStock: VanStockView()
        }
    }
}

/// Verbindungsstand in einem Satz, führt zu den Einzelheiten
struct SyncRow: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        NavigationLink { SyncView() } label: {
            VStack(alignment: .leading, spacing: 4) {
                Label(title, systemImage: symbol).foregroundStyle(color)
                if let date = model.state.stored?.fetchedAt { Text(L("sync.asOf", Format.dateTime(date))).font(.caption).foregroundStyle(.secondary) }
            }
        }
    }
    private var pending: Int { model.state.open.count + model.waitingScans }
    private var title: String {
        if !model.state.decisions.isEmpty { return L("sync.decisions", model.state.decisions.count) }
        switch model.state.phase {
        case .syncing: return L("sync.running")
        case .signedOut: return L("sync.signedOut")
        case .offline: return pending == 0 ? L("sync.offline") : L("sync.offlinePending", pending)
        case .failed: return L("sync.failed")
        case .idle: return pending == 0 ? L("sync.done") : L("sync.pending", pending)
        }
    }
    private var symbol: String {
        if !model.state.decisions.isEmpty { return "exclamationmark.triangle" }
        switch model.state.phase {
        case .syncing: return "arrow.triangle.2.circlepath"
        case .offline: return "wifi.slash"
        case .signedOut, .failed: return "exclamationmark.triangle"
        case .idle: return pending == 0 ? "checkmark.circle" : "clock.arrow.circlepath"
        }
    }
    private var color: Color {
        if !model.state.decisions.isEmpty { return Theme.bad }
        switch model.state.phase {
        case .signedOut, .failed: return Theme.bad
        case .offline: return Theme.wait
        default: return pending == 0 ? Theme.good : .secondary
        }
    }
}

struct ClockWarning: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        if model.state.stored?.clock?.isUnreliable == true {
            Label(L("clock.warning"), systemImage: "clock.badge.exclamationmark").font(.subheadline).foregroundStyle(Theme.bad)
        }
    }
}
