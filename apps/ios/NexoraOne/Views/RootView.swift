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

/// Was gerade zu sehen ist, soweit die Leiste der Bereiche es wissen muss
@MainActor @Observable final class Shell {
    /// Auftrag, dessen Seite offen ist; sie zeigt den Timer selbst und steht für den Bereich „Auftrag“
    var order: ObjectID?
    /// Route des Tages; sie bleibt stehen, wenn „Heute“ von vorn beginnt
    let route = DayRoute()
}

struct RootView: View {
    enum Tab: Hashable { case today, counter, orders, parts, tickets, more }
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var width
    @State private var shell = Shell()
    @State private var tab = Tab.today
    /// Seite, die ein Bereich von außen öffnen soll, und wie oft er von vorn begann
    @State private var routes: [Tab: Route] = [:]
    @State private var visits: [Tab: Int] = [:]
    @State private var stopping: StoppedTimer?
    @State private var isScanning = false
    @State private var isTyping = false
    @State private var bottom: CGFloat = 0
    private struct StoppedTimer: Identifiable { let id: ObjectID }

    private struct Entry: Identifiable { let id: Tab; let title: String; let icon: String; var count = 0 }
    private func entries(_ isWide: Bool, _ hasCounter: Bool) -> [Entry] {
        var list = [Entry(id: .today, title: L("tab.today"), icon: "nx.today")]
        if hasCounter { list.append(Entry(id: .counter, title: L("counter.title"), icon: "storefront")) }
        list.append(Entry(id: .orders, title: L("tab.orders"), icon: "nx.order"))
        list.append(Entry(id: .parts, title: L("tab.parts"), icon: "nx.parts"))
        if isWide { list.append(Entry(id: .tickets, title: L("tab.tickets"), icon: "tray.full")) }
        list.append(Entry(id: .more, title: L("tab.more"), icon: "person", count: model.state.decisions.count))
        return list
    }

    var body: some View {
        let isWide = width == .regular, hasCounter = isWide && model.workspace?.snapshot.may("repair.read") == true
        // Die offene Auftragsseite hat ihre eigene Leiste mit der Zeit
        let timer = model.workspace?.snapshot.timer.flatMap { $0.orderId != nil && $0.orderId == shell.order ? nil : $0 }
        HStack(spacing: 0) {
            if isWide { rail(entries(isWide, hasCounter)) }
            ZStack(alignment: .bottom) {
                pages(isWide, hasCounter).environment(\.tabSpace, space(isWide, timer != nil))
                if !isTyping {
                    VStack(spacing: 12) {
                        if let timer { TimerBar(timer: timer) { show(timer) } onStop: { stopping = StoppedTimer(id: timer.id) }.frame(maxWidth: 560) }
                        if !isWide { strip(entries(isWide, hasCounter)) }
                    }
                    // 22 Punkt über dem Rand des Bildschirms, auch wo unten der Strich des Systems liegt
                    .padding(.horizontal, Theme.gap).padding(.bottom, max(0, 22 - bottom)).offset(y: max(0, bottom - 22))
                }
            }
        }
        .background(Theme.page)
        .environment(shell)
        .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { bottom = $0 }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            // Mit Scanner oder echter Tastatur bleibt nur eine schmale Leiste
            isTyping = ((note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.height ?? 0) > 120
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        .sheet(item: $stopping) { StopTimerView(timerID: $0.id) }
        .fullScreenCover(isPresented: $isScanning) { ScanView(order: shell.order ?? model.workspace?.snapshot.timer?.orderId) { route in open(route, in: .parts) }.environment(\.tabSpace, 0) }
        // Wird das Fenster schmal, geht es einspaltig unter „Teile“ und „Heute“ weiter
        .onChange(of: hasCounter) { _, isShown in if !isShown, tab == .counter { open(.counter, in: .parts) } }
        .onChange(of: isWide) { _, isWide in if !isWide, tab == .tickets { tab = .today } }
        .onChange(of: model.openTicket, initial: true) { _, id in
            guard let id else { return }
            open(.ticket(id), in: isWide ? .tickets : .today)
            model.openTicket = nil
        }
    }

    private func space(_ isWide: Bool, _ hasTimer: Bool) -> CGFloat {
        if isTyping { return 0 }
        return max(0, covered(isWide, hasTimer) - bottom)
    }
    /// Höhe der schwebenden Leisten, vom unteren Bildschirmrand gemessen
    private func covered(_ isWide: Bool, _ hasTimer: Bool) -> CGFloat {
        if isWide { return hasTimer ? 96 : 0 }
        return hasTimer ? 170 : 94
    }

    /// Öffnet eine Seite in einem Bereich von vorn, auch wenn dort schon eine andere offen ist
    private func open(_ route: Route, in area: Tab) {
        tab = area
        restart(area)
        Task { routes[area] = route }
    }
    private func restart(_ area: Tab) {
        routes[area] = nil
        visits[area, default: 0] += 1
    }
    private func show(_ timer: RunningTimer) {
        if let order = timer.orderId { open(.order(order), in: .orders) } else if let ticket = timer.taskId { open(.ticket(ticket), in: width == .regular ? .tickets : .today) }
    }
    private func route(_ area: Tab) -> Binding<Route?> { Binding { routes[area] } set: { routes[area] = $0 } }

    /// Hält jeden Bereich an seiner Stelle. Die Leiste des Systems bleibt verborgen, gewechselt wird über die eigene.
    private func pages(_ isWide: Bool, _ hasCounter: Bool) -> some View {
        TabView(selection: $tab) {
            area(.today) { TodayView(opened: route(.today)) }
            if hasCounter { CounterWorkspace().toolbar(.hidden, for: .tabBar).tag(Tab.counter) }
            area(.orders) { AppointmentsView() }
            area(.parts) { PartsView(opened: route(.parts)) }
            if isWide { area(.tickets) { TicketsView() } }
            area(.more) { MoreView() }
        }
        .toolbar(.hidden, for: .tabBar)
    }
    private func area(_ id: Tab, @ViewBuilder _ content: () -> some View) -> some View {
        // „Von vorn“ erneuert nur den Inhalt, der Reiter selbst bleibt derselbe
        ZStack { NavigationStack { content().navigationDestination(item: route(id)) { RouteView(route: $0) } }.toolbar(.hidden, for: .tabBar).id(visits[id] ?? 0) }.toolbar(.hidden, for: .tabBar).tag(id)
    }

    /// iPhone: schwebende Leiste mit vier Bereichen, daneben der Knopf zum Scannen
    private func strip(_ entries: [Entry]) -> some View {
        GlassGroup {
            HStack(spacing: 10) {
                HStack(spacing: 0) { ForEach(entries) { entry in key(entry) { label(entry).frame(maxWidth: .infinity, minHeight: 54) } } }
                    .padding(4).glass(Theme.barCorner)
                scanKey(62)
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("tabs")
    }
    /// iPad: schwebende Leiste am linken Rand
    private func rail(_ entries: [Entry]) -> some View {
        VStack(spacing: 10) {
            VStack(spacing: 2) { ForEach(entries) { entry in key(entry) { label(entry).frame(maxWidth: .infinity, minHeight: 64) } } }.padding(4).glass(Theme.barCorner)
            scanKey(88)
            Spacer(minLength: 0)
            LogoView(size: 44)
        }
        .frame(width: 88).padding(.leading, Theme.gap).padding(.vertical, 14)
        .accessibilityElement(children: .contain).accessibilityIdentifier("tabs")
    }
    private func scanKey(_ width: CGFloat) -> some View {
        Button { isScanning = true } label: { Symbol("nx.scan", size: 27).foregroundStyle(Theme.accent).dynamicTypeSize(...DynamicTypeSize.xLarge).frame(width: width, height: 62).glass(Theme.barCorner).contentShape(Rectangle()) }
            .buttonStyle(PressStyle()).accessibilityLabel(L("tab.scan")).accessibilityIdentifier("tab.\(L("tab.scan"))")
    }
    /// Auch von „Heute“ aus geöffnet, steht eine Auftragsseite für den Bereich „Auftrag“
    private var marked: Tab { shell.order != nil && tab == .today ? .orders : tab }
    private func key(_ entry: Entry, @ViewBuilder _ label: () -> some View) -> some View {
        // Noch einmal auf den offenen Bereich: zurück an dessen Anfang
        Button { if tab == entry.id { restart(tab) } else { tab = entry.id } } label: { label().contentShape(Rectangle()) }.buttonStyle(PressStyle())
            .accessibilityLabel(entry.count > 0 ? "\(entry.title), \(L("sync.decisions", entry.count))" : entry.title)
            .accessibilityAddTraits(marked == entry.id ? .isSelected : []).accessibilityIdentifier("tab.\(entry.title)")
    }
    private func label(_ entry: Entry) -> some View {
        let isOn = marked == entry.id
        return VStack(spacing: 1) {
            Symbol(entry.icon, size: 24).padding(.horizontal, 12).overlay(alignment: .topTrailing) {
                if entry.count > 0 { Text("\(entry.count)").font(.nx(fixed: 11, .bold)).monospacedDigit().foregroundStyle(Color.white).padding(.horizontal, 5).frame(minHeight: 17).background(Tone.bad.fill, in: .rect(cornerRadius: Theme.chipCorner)).offset(x: 2, y: -4) }
            }
            Text(entry.title).font(.nx(.caption2, .semibold)).lineLimit(1).minimumScaleFactor(0.7)
        }
        .foregroundStyle(isOn ? Theme.accent : Theme.ink).padding(.horizontal, 2)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .frame(maxWidth: .infinity, minHeight: 54)
        .background(isOn ? Theme.chosen : Color.clear, in: .rect(cornerRadius: Theme.corner, style: .continuous))
    }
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
