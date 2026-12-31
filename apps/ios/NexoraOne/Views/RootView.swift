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
    @State private var isTyping = false
    private struct StoppedTimer: Identifiable { let id: ObjectID }

    private struct Entry: Identifiable { let id: Tab; let title: String; let icon: String; var count = 0 }
    private func entries(_ hasCounter: Bool) -> [Entry] {
        [Entry(id: .today, title: L("tab.today"), icon: "sun.max")]
            + (hasCounter ? [Entry(id: .counter, title: L("counter.title"), icon: "storefront")] : [])
            + [Entry(id: .orders, title: L("tab.orders"), icon: "calendar"), Entry(id: .scan, title: L("tab.scan"), icon: "qrcode.viewfinder"), Entry(id: .tickets, title: L("tab.tickets"), icon: "tray.full"),
               Entry(id: .more, title: L("tab.more"), icon: "square.grid.2x2", count: model.state.decisions.count)]
    }

    var body: some View {
        let timer = model.workspace?.snapshot.timer, isWide = width == .regular, hasCounter = isWide && model.workspace?.snapshot.may("repair.read") == true
        HStack(spacing: 0) {
            if isWide { rail(entries(hasCounter)) }
            VStack(spacing: 0) {
                pages(hasCounter)
                // „Mein Tag“ zeigt den Timer selbst
                if let timer, tab != .today, !isTyping { TimerBar(timer: timer) { tab = .today } onStop: { stopping = StoppedTimer(id: timer.id) } }
                if !isWide, !isTyping { strip(entries(hasCounter)) }
            }
        }
        .background(Theme.page)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            // Mit Scanner oder echter Tastatur bleibt nur eine schmale Leiste
            isTyping = ((note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.height ?? 0) > 120
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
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

    /// Hält jeden Bereich an seiner Stelle. Die Leiste des Systems bleibt verborgen, gewechselt wird über die eigene.
    private func pages(_ hasCounter: Bool) -> some View {
        TabView(selection: $tab) {
            Stack { TodayView() }.tag(Tab.today)
            if hasCounter { CounterWorkspace().toolbar(.hidden, for: .tabBar).tag(Tab.counter) }
            Stack { AppointmentsView() }.tag(Tab.orders)
            Stack { ScanHubView(opened: $scanned) }.tag(Tab.scan)
            Stack { TicketsView().navigationDestination(item: $ticket) { RouteView(route: $0) } }.id(ticketVisit).tag(Tab.tickets)
            Stack { MoreView() }.tag(Tab.more)
        }
        .toolbar(.hidden, for: .tabBar)
    }

    /// iPhone: Leiste am unteren Rand
    private func strip(_ entries: [Entry]) -> some View {
        HStack(spacing: 0) { ForEach(entries) { entry in key(entry) { label(entry, isOn: tab == entry.id, color: tab == entry.id ? Theme.accent : Theme.muted).frame(maxWidth: .infinity, minHeight: 54).overlay(alignment: .top) { if tab == entry.id { Theme.accent.frame(height: 2) } } } } }
            .background { Theme.panel.ignoresSafeArea(edges: [.bottom, .horizontal]) }.overlay(alignment: .top) { Theme.line.frame(height: 1) }
            .accessibilityElement(children: .contain).accessibilityIdentifier("tabs")
    }
    /// iPad: Leiste am linken Rand
    private func rail(_ entries: [Entry]) -> some View {
        VStack(spacing: 0) {
            LogoView(size: 44).padding(.vertical, 14)
            ForEach(entries) { entry in key(entry) { label(entry, isOn: tab == entry.id, color: tab == entry.id ? Theme.title : Theme.titleMuted).frame(maxWidth: .infinity, minHeight: 70).background(tab == entry.id ? Theme.headMarked : Color.clear) } }
            Spacer(minLength: 0)
        }
        .frame(width: 92)
        .background { Theme.head.ignoresSafeArea() }.overlay(alignment: .trailing) { Color.white.opacity(0.16).frame(width: 1).ignoresSafeArea() }
        .accessibilityElement(children: .contain).accessibilityIdentifier("tabs")
    }
    private func key(_ entry: Entry, @ViewBuilder _ label: () -> some View) -> some View {
        Button { tab = entry.id } label: { label().contentShape(Rectangle()) }.buttonStyle(PressStyle())
            .accessibilityLabel(entry.count > 0 ? "\(entry.title), \(L("sync.decisions", entry.count))" : entry.title)
            .accessibilityAddTraits(tab == entry.id ? .isSelected : []).accessibilityIdentifier("tab.\(entry.title)")
    }
    private func label(_ entry: Entry, isOn: Bool, color: Color) -> some View {
        VStack(spacing: 2) {
            Symbol(entry.icon, size: 22).padding(.horizontal, 15).padding(.vertical, 4).overlay(alignment: .topTrailing) {
                if entry.count > 0 { Text("\(entry.count)").font(.nx(fixed: 11, .bold)).monospacedDigit().foregroundStyle(Color.white).padding(.horizontal, 5).frame(minHeight: 17).background(Tone.bad.fill, in: .rect(cornerRadius: Theme.corner)).offset(x: 2, y: -4) }
            }
            Text(entry.title).font(.nx(.caption2, isOn ? .semibold : .medium)).lineLimit(1).minimumScaleFactor(0.7)
        }
        .foregroundStyle(color).padding(.horizontal, 2)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
}

private struct Stack<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View { NavigationStack { content }.toolbar(.hidden, for: .tabBar) }
}

/// Verweis auf eine Seite. Bewusst ohne `NavigationLink(value:)`: Auf einer Seite, die über `navigationDestination(item:)` geöffnet wurde
/// (nach Scan oder Annahme), öffnet der nichts.
struct RouteLink<Label: View>: View {
    private let route: Route
    private let label: Label
    init(_ route: Route, @ViewBuilder label: () -> Label) { (self.route, self.label) = (route, label()) }
    var body: some View { PushLink { RouteView(route: route) } label: { label } }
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
        PushLink { SyncView() } label: {
            VStack(alignment: .leading, spacing: 4) {
                Label(title, icon: symbol).foregroundStyle(color)
                if let date = model.state.stored?.fetchedAt { Text(L("sync.asOf", Format.dateTime(date))).font(.nx(.caption)).foregroundStyle(Theme.muted) }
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
        default: return pending == 0 ? Theme.good : Theme.muted
        }
    }
}

struct ClockWarning: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        if model.state.stored?.clock?.isUnreliable == true {
            Label(L("clock.warning"), icon: "clock.badge.exclamationmark").font(.nx(.subheadline)).foregroundStyle(Theme.bad)
        }
    }
}
