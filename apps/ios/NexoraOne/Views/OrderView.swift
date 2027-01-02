import NexoraCore
import SwiftUI

/// Ein Auftrag auf einer Seite: dunkelblauer Kopf, darunter Aufgaben, Material und alles Weitere. Zeit und Abschluss schweben unten.
struct OrderView: View {
    private enum Sheet: Identifiable, Hashable {
        case startTimer, stopTimer(ObjectID), manualTime, material, giveBack(ObjectID), position, photo, receipt, asset, notify, followUp, status(OrderStatus), item(ObjectID)
        var id: Self { self }
    }
    @Environment(AppModel.self) private var model
    @Environment(Shell.self) private var shell: Shell?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.isPresented) private var isPresented
    @Environment(\.tabSpace) private var tabSpace
    @State private var sheet: Sheet?
    @State private var isFinishing = false
    @State private var showsReport = false
    @State private var newItem = ""
    @State private var width: CGFloat = 0
    @State private var isScrolled = false
    @State private var isTyping = false
    let id: ObjectID

    var body: some View {
        if let order = model.workspace?.order(id) { page(order) }
        else { EmptyNote(L("order.unknown"), icon: "wrench.adjustable", text: L("order.unknownText")).screen(L("device.kind.order")) }
    }

    private func page(_ order: Order) -> some View {
        ZStack(alignment: .top) {
            ScrollView {
                VStack(spacing: 0) {
                    title(order)
                    content(order)
                        .frame(maxWidth: .infinity).padding(.horizontal, Theme.gap).padding(.top, 16).padding(.bottom, 20)
                        .background(Theme.page, in: .rect(topLeadingRadius: Theme.barCorner, topTrailingRadius: Theme.barCorner, style: .continuous))
                        .padding(.top, -34)
                }
                .background(Theme.page)
                .kitStyles()
            }
            // Beim Ziehen nach unten setzt sich der Kopf fort
            .background { VStack(spacing: 0) { Theme.head; Theme.page }.ignoresSafeArea() }
            .ignoresSafeArea(edges: .top)
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 190 } action: { _, new in withAnimation(.easeOut(duration: 0.15)) { isScrolled = new } }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { Color.clear.frame(height: isTyping ? 0 : tabSpace + 78).accessibilityHidden(true) }
            .refreshable { await model.sync() }
            VStack(spacing: 6) {
                keys(order)
                if let notice = model.notice { NoticeStrip(notice: notice) }
            }
            .background { if isScrolled { StatusBarShade() } }
            if !isTyping {
                dock(order).frame(maxWidth: 560).padding(.horizontal, Theme.gap).padding(.bottom, tabSpace + 2).frame(maxHeight: .infinity, alignment: .bottom)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .toolbar(.hidden, for: .navigationBar, .tabBar)
        .background(SwipeBack())
        .statusBar(isLight: !isScrolled)
        .onAppear { shell?.order = order.id }
        .onChange(of: order.id) { _, new in shell?.order = new }
        .onDisappear { if shell?.order == order.id { shell?.order = nil } }
        // Beim Schreiben gehört der Platz dem Text
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in isTyping = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isTyping = false }
        .navigationDestination(isPresented: $showsReport) { ReportView(orderID: order.id) }
        .fullScreenCover(isPresented: $isFinishing) { FinishView(order: order).environment(\.tabSpace, 0) }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .startTimer: StartTimerView(order: order.id)
            case .stopTimer(let id): StopTimerView(timerID: id)
            case .manualTime: ManualTimeView(order: order.id)
            case .material: MaterialView(order: order)
            case .giveBack(let id): if let movement = order.material.first(where: { $0.id == id }) { ReturnView(order: order.id, movement: movement) }
            case .position: PositionView(order: order.id)
            case .photo: PhotoCaptureView(asksForPhase: may("order.write")) { title, jpeg, _, phase in await model.addPhoto(.order, id: order.id, title: title, jpeg: jpeg, phase: phase) }
            case .receipt: ReceiptCaptureView(order: order.id)
            case .asset: LinkAssetView(order: order)
            case .notify: NotifyView(order: order)
            case .followUp: FollowUpView(order: order)
            case .status(let status): OrderStatusView(order: order, status: status)
            case .item(let itemID): if let item = order.items.first(where: { $0.id == model.workspace?.resolve(itemID) }) { ItemView(order: order.id, item: item) }
            }
        }
    }

    private func isOpen(_ order: Order) -> Bool { !order.status.isSettled }
    private func may(_ permission: String) -> Bool { model.workspace?.snapshot.may(permission) == true }
    private func timer(_ order: Order) -> RunningTimer? { model.workspace?.snapshot.timer.flatMap { $0.orderId == order.id ? $0 : nil } }

    // Kopf
    private func title(_ order: Order) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text([order.number.isEmpty ? L("order.new") : L("order.numbered", order.number), L("order.type.\(order.type)"), [.onHold, .completed, .closed, .cancelled].contains(order.status) ? L("order.status.\(order.status.rawValue)") : nil].compactMap { $0 }.joined(separator: ", "))
                .font(.nx(.subheadline)).foregroundStyle(Theme.titleMuted)
            Text(order.title).bigTitle(25).foregroundStyle(.white).accessibilityAddTraits(.isHeader).padding(.top, 3).padding(.bottom, 4)
            Text([model.workspace?.partner(order.partnerId)?.name, order.site?.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")).font(.nx(.subheadline)).foregroundStyle(Theme.color(0xE6F0FC, dark: 0xDCE8F8))
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 20).padding(.top, 118).padding(.bottom, 61)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background { Rings(right: 60, top: 70) }
        .accessibilityElement(children: .contain)
    }
    private func keys(_ order: Order) -> some View {
        HStack(spacing: 10) {
            if isPresented { BackButton { dismiss() } }
            Spacer(minLength: 0)
            if let url = Links.phone(model.workspace?.phone(for: order) ?? "") { Link(destination: url) { Symbol("phone") }.buttonStyle(GlassButtonStyle()).accessibilityLabel(L("visit.callCustomer")) }
            ActionMenu(title: L("order.more")) { more(order) } label: { Symbol("ellipsis.circle") }.buttonStyle(GlassButtonStyle()).accessibilityLabel(L("order.more"))
        }
        .environment(\.glassTone, isScrolled ? .light : .dark)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .padding(.horizontal, Theme.gap).padding(.top, 2).padding(.bottom, 6)
        .accessibilityElement(children: .contain).accessibilityIdentifier("header.\(order.number.isEmpty ? L("order.new") : order.number)")
    }
    /// Seltenere Handgriffe und die übrigen Status
    @ViewBuilder private func more(_ order: Order) -> some View {
        Button(L("photo.camera"), icon: "camera") { sheet = .photo }
        if may("receipt.submit") { Button(L("capture.receipt"), icon: "doc.text.viewfinder") { sheet = .receipt } }
        if isOpen(order), may("order.write") { Button(L("visit.notify"), icon: "paperplane") { sheet = .notify } }
        if may("order.write"), !Reference.isPending(order.id) { Button(L("followUp.action"), icon: "plus.square.on.square") { sheet = .followUp } }
        ForEach(order.transitions.filter { $0 != .completed }, id: \.self) { status in
            Button(L("order.action.\(status.rawValue)"), icon: status.symbol, role: status == .cancelled ? .destructive : nil) { sheet = .status(status) }
        }
    }

    /// Zeit und Abschluss. Läuft keine Zeit, steht der Timer an ihrer Stelle.
    @ViewBuilder private func dock(_ order: Order) -> some View {
        if isOpen(order) {
            let timer = timer(order), canFinish = order.transitions.contains(.completed)
            if let timer {
                Dock {
                    RunningClock(timer: timer, caption: timer.paused ? L("timer.paused") : L(timer.kind == .travel ? "timer.travelSince" : "timer.since", Format.time(timer.startedAt))).accessibilityElement(children: .combine)
                    PauseKey(timer: timer)
                    if timer.kind == .travel { Button(L("timer.arrived")) { switchKind(order.id, timer) }.dockAct(.solid(.primary)) }
                    else if canFinish { Button(L("finish.action")) { isFinishing = true }.dockAct(.solid(.primary)) }
                    else { Button(L("timer.stop")) { sheet = .stopTimer(timer.id) }.dockAct(.solid(.bad)) }
                }
            } else if may("time.track") || canFinish {
                Dock(leading: 8) {
                    if may("time.track") { Button(L("timer.start"), icon: "play.fill") { sheet = .startTimer }.dockAct(order.status == .inProgress && canFinish ? .quiet : .solid(.primary), isWide: true) }
                    if canFinish { Button(L("finish.action")) { isFinishing = true }.dockAct(order.status == .inProgress || !may("time.track") ? .solid(.primary) : .quiet, isWide: true) }
                }
            }
        } else if order.status != .cancelled {
            Dock(leading: 8) { Button(L("report.title"), icon: "doc.text") { showsReport = true }.dockAct(.solid(.primary), isWide: true) }
        }
    }

    // Inhalt
    @ViewBuilder private func content(_ order: Order) -> some View {
        if width >= 840 {
            HStack(alignment: .top, spacing: 18) {
                VStack(spacing: 14) { tasks(order); material(order); positions(order); photos(order); OrderNotes(order: order) }.frame(maxWidth: .infinity)
                VStack(spacing: 14) { pending(order); facts(order); place(order); time(order); road(order); assets(order); links(order); finish(order) }.frame(width: 366)
            }
        } else {
            VStack(spacing: 14) {
                tasks(order); material(order); pending(order); facts(order); place(order); time(order)
                photos(order); positions(order); road(order); assets(order); links(order); OrderNotes(order: order); finish(order)
            }
            .frame(maxWidth: 900)
        }
    }

    @ViewBuilder private func tasks(_ order: Order) -> some View {
        Card {
            ForEach(order.items) { item in
                HStack(spacing: 13) {
                    Button { toggle(order.id, item) } label: { TaskBox(state: item.state).contentShape(Rectangle().inset(by: -9)) }
                        .buttonStyle(PressStyle(dims: false)).disabled(!isOpen(order))
                        .accessibilityLabel(item.title).accessibilityValue(L("item.\(item.state.rawValue)")).accessibilityHint(L("item.toggle"))
                    Button { sheet = .item(item.id) } label: {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(item.title).font(.nx(.subheadline, .medium)).strikethrough(item.state == .notApplicable).foregroundStyle(item.state == .open ? Theme.ink : Theme.muted)
                            if item.required, item.state == .open { Text(L("item.required")).font(.nx(.footnote)).foregroundStyle(Theme.wait) }
                            if !item.result.isEmpty { Text(item.result).font(.nx(.footnote)).foregroundStyle(Theme.muted) }
                        }
                        .frame(maxWidth: .infinity, minHeight: 26, alignment: .leading).contentShape(Rectangle().inset(by: -9))
                    }
                    .buttonStyle(.plain).disabled(!isOpen(order)).accessibilityHint(L("item.edit"))
                }
            }
            if isOpen(order) { TextField(L("item.new"), text: $newItem).submitLabel(.done).onSubmit { add(order.id) } }
            else if order.items.isEmpty { Text(L("order.noTasks")).foregroundStyle(Theme.muted) }
        } header: { Text(order.items.isEmpty ? L("order.checklist") : L("order.checklistProgress", order.doneItems, order.items.count)) }
    }
    private func toggle(_ order: ObjectID, _ item: ChecklistItem) {
        let id = item.id, state: ItemState = item.state == .done ? .open : .done, result = item.result
        Task { await model.perform { w, now in try w.setItem(order: order, item: id, state: state, result: result, at: now) } }
    }
    private func add(_ order: ObjectID) {
        let title = newItem
        guard !title.isEmpty else { return }
        Task { if await model.perform({ w, now in try w.addItem(order: order, title: title, at: now) }) != nil { newItem = "" } }
    }


    @ViewBuilder private func material(_ order: Order) -> some View {
        if may("stock.read") {
            let canBook = isOpen(order) && may("stock.write"), back = order.material.filter { $0.returnable > 0 && UUID(uuidString: $0.id) != nil }
            Card(L("order.material")) {
                ForEach(order.reservations) { r in MaterialRow(name: r.productName, detail: [r.productNumber, L("material.reserved"), r.location, r.serial], quantity: "\(Quantity.display(r.quantity)) \(r.unit)") }
                ForEach(order.material) { m in
                    MaterialRow(name: m.productName, detail: [m.productNumber, m.kind == "issue_service" ? nil : L("material.kind.\(m.kind)"), m.serial, isOwn(m.locationId) ? L("material.fromVan") : m.location], quantity: "\(Quantity.display(m.quantity)) \(m.unit)")
                }
                if order.reservations.isEmpty, order.material.isEmpty { Text(L("order.noMaterial")).foregroundStyle(Theme.muted) }
                // Neben „Zurückgeben“ ist auf dem iPhone nur für das kurze Wort Platz
                let isPair = isOpen(order) && !back.isEmpty
                if canBook { Button(L(isPair ? "scanner.mode.take" : "material.take"), icon: "shippingbox") { sheet = .material }.act().accessibilityLabel(L("material.take")) }
                if isOpen(order), !back.isEmpty {
                    ActionMenu(title: L("material.return")) {
                        ForEach(back) { m in Button([m.productName, m.serial].compactMap { $0 }.joined(separator: ", ")) { sheet = .giveBack(m.id) } }
                    } label: { Label(L("material.return"), icon: "shippingbox.and.arrow.backward") }.act()
                }
            }
        }
    }
    private func isOwn(_ location: ObjectID?) -> Bool { model.workspace?.snapshot.locations.contains { $0.id == location && $0.own && $0.kind == "vehicle" } == true }

    /// Stand, Termin und Beschreibung
    @ViewBuilder private func facts(_ order: Order) -> some View {
        let next = model.workspace?.snapshot.appointments.filter { $0.orderId == order.id && $0.endsAt > Date() }.min { $0.startsAt < $1.startsAt }
        Card(L("order.facts")) {
            LabeledContent(L("order.status")) { StatusLabel(order: order.status) }
            if order.priority <= 2 { LabeledContent(L("order.priority")) { PriorityLabel(priority: order.priority) } }
            if let next { LabeledContent(L("order.appointment"), value: Format.dateTime(next.startsAt)) }
            if let due = order.dueOn { LabeledContent(L("ticket.due"), value: Format.day(iso: due)) }
            if order.plannedMinutes > 0 { LabeledContent(L("order.planned"), value: TimeText.clock(TimeInterval(order.plannedMinutes * 60))) }
            if !order.description.isEmpty { Text(order.description).font(.nx(.subheadline)).textSelection(.enabled) }
        }
    }

    @ViewBuilder private func time(_ order: Order) -> some View {
        Card(L("order.times")) {
            if let timer = model.workspace?.snapshot.timer, timer.orderId == order.id {
                Button(L("timer.stop"), icon: "stop.fill") { sheet = .stopTimer(timer.id) }.act(.bad)
                if !timer.paused {
                    Button(L(timer.kind == .travel ? "timer.arrive" : "timer.leave"), icon: timer.kind == .travel ? "mappin.and.ellipse" : "car") { switchKind(order.id, timer) }.act(timer.kind == .travel ? .good : .scan)
                }
            }
            if isOpen(order) { Button(L("time.manual"), icon: "calendar.badge.clock") { sheet = .manualTime }.act() }
            if !order.times.isEmpty { LabeledContent(L("order.booked"), value: TimeText.clock(TimeInterval(order.times.reduce(0) { $0 + $1.workSeconds + $1.travelSeconds }))) }
            ForEach(order.times) { entry in
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("time.summary", TimeText.clock(TimeInterval(entry.workSeconds)), TimeText.clock(TimeInterval(entry.travelSeconds)))).monospacedDigit()
                    Text([Format.day(iso: entry.day), entry.userName, entry.activity].joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                    if !entry.description.isEmpty { Text(entry.description).font(.nx(.subheadline)) }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
    private func switchKind(_ order: ObjectID, _ timer: RunningTimer) {
        let activity = timer.activityTypeId, kind: TimeKind = timer.kind == .travel ? .work : .travel
        Task { await model.perform { w, now in try w.startTimer(order: order, activity: activity, kind: kind, at: now) } }
    }

    @ViewBuilder private func photos(_ order: Order) -> some View {
        Card(L("order.photos")) {
            let waiting = (model.workspace?.operations(for: order.id) ?? []).filter(\.isPhoto)
            if !waiting.isEmpty { Label(L("photo.waiting", waiting.count), icon: "clock.arrow.circlepath").foregroundStyle(Theme.muted) }
            if !Reference.isPending(order.id), ["order.internal", "document.read"].allSatisfy({ model.workspace?.snapshot.may($0) == true }) {
                PushLink { OrderPhotosView(orderID: order.id) } label: { Label(L("photo.show"), icon: "photo.on.rectangle") }
            }
            Button(L("photo.add"), icon: "camera") { sheet = .photo }.act(.scan, .solid)
            if model.workspace?.snapshot.may("receipt.submit") == true { Button(L("capture.receipt"), icon: "doc.text.viewfinder") { sheet = .receipt }.act(.paper) }
        }
    }

    @ViewBuilder private func positions(_ order: Order) -> some View {
        Card(L("order.positions")) {
            if !order.positions.isEmpty { LineHead() }
            ForEach(Array(order.positions.enumerated()), id: \.element.id) { index, p in
                Line(index + 1, p.description, detail: "\(L("position.\(p.kind.rawValue)")) · \(Format.day(iso: p.incurredOn))", quantity: "\(Quantity.display(p.quantity)) \(p.unit)")
            }
            if isOpen(order) { Button(L("position.add"), icon: "plus") { sheet = .position }.act() }
        }
    }

    /// Kunde, Ansprechpartner und Einsatzort
    private func place(_ order: Order) -> some View {
        Card(L("order.place")) {
            CustomerLink(id: order.partnerId)
            if let contact = order.contact { Label([contact.name, contact.phone].filter { !$0.isEmpty }.joined(separator: " · "), icon: "person") }
            if let site = order.site {
                if !site.address.isEmpty { Label(site.address, icon: "mappin.circle").textSelection(.enabled) }
                if !site.accessNote.isEmpty { Label(site.accessNote, icon: "key") }
                if let url = Links.navigation(to: site.address) { Link(destination: url) { Label(L("visit.route"), icon: "map") }.act(.scan, .solid) }
            }
            if let contact = order.contact, let url = Links.phone(contact.phone) { Link(destination: url) { Label(L("visit.call"), icon: "phone") }.act(.good, .solid).accessibilityLabel(L("order.call", contact.name)) }
            else if order.contact == nil, let phone = order.site?.phone, let url = Links.phone(phone) { Link(destination: url) { Label(L("visit.call"), icon: "phone") }.act(.good, .solid).accessibilityLabel(L("order.call", phone)) }
            if let address = order.site?.address, !address.isEmpty { CopyButton(text: address, title: L("order.copyAddress")).act(.neutral) }
        }
    }

    /// Ticket, Ursprung und Folgeaufträge, soweit sie auf dem Gerät sind
    private func links(_ order: Order) -> some View {
        Card(L("document.links")) {
            if let ticket = order.ticketId, model.workspace?.ticket(ticket) != nil {
                RouteLink(.ticket(ticket)) { Label(order.ticketNumber ?? L("ticket.title"), icon: "tray.full") }
            }
            if let origin = order.originId {
                let name = L("followUp.from", order.originNumber ?? "")
                if model.workspace?.order(origin) != nil { RouteLink(.order(origin)) { Label(name, icon: "arrow.turn.left.up") } } else { Label(name, icon: "arrow.turn.left.up") }
            }
            ForEach(model.workspace?.snapshot.orders.filter { $0.originId == order.id } ?? []) { next in
                RouteLink(.order(next.id)) { Label(L("followUp.next", [next.number, next.title].filter { !$0.isEmpty }.joined(separator: " ")), icon: "arrow.turn.down.right") }
            }
        }
    }

    /// Meldungen an den Kunden, neueste zuerst
    @ViewBuilder private func road(_ order: Order) -> some View {
        let notices = (order.notices ?? []).sorted { $0.at > $1.at }, canNotify = isOpen(order) && model.workspace?.snapshot.may("order.write") == true
        if canNotify || !notices.isEmpty {
            Card(L("road.title")) {
                ForEach(notices) { RoadNoticeRow(notice: $0) }
                if canNotify { Button(L("visit.notify"), icon: "paperplane") { sheet = .notify }.act() }
            }
        }
    }

    @ViewBuilder private func pending(_ order: Order) -> some View {
        let open = model.workspace?.operations(for: order.id) ?? []
        if !open.isEmpty {
            Card { PushLink { SyncView() } label: { Label(L("order.pending", open.count), icon: "clock.arrow.circlepath").foregroundStyle(open.contains(where: \.needsDecision) ? Theme.bad : Theme.muted) } }
        }
    }

    @ViewBuilder private func assets(_ order: Order) -> some View {
        let canLink = isOpen(order) && model.workspace?.snapshot.may("order.write") == true
        if canLink || !order.assets.isEmpty {
            Card(L("order.assets")) {
                ForEach(order.assets) { a in LabeledContent(a.name, value: [a.number, a.serialNumber].filter { !$0.isEmpty }.joined(separator: " · ")) }
                if canLink { Button(L("order.addAsset"), icon: "plus") { sheet = .asset }.act() }
            }
        }
    }

    @ViewBuilder private func finish(_ order: Order) -> some View {
        Card(L("order.finish")) {
            if !order.workSummary.isEmpty { VStack(alignment: .leading, spacing: 3) { FieldTitle(L("order.workSummary")).accessibilityHidden(false); Text(order.workSummary).font(.nx(.subheadline)) } }
            PushLink { ReportView(orderID: order.id) } label: { Label(L("report.title"), icon: "doc.text") }
        }
    }
}

/// Kästchen einer Aufgabe
private struct TaskBox: View {
    let state: ItemState
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Theme.chipCorner, style: .continuous)
        ZStack {
            if state == .open { shape.strokeBorder(Theme.edge, lineWidth: 2) }
            else { shape.fill(state == .done ? Theme.fill : Theme.edge); Symbol(state == .done ? "checkmark" : "minus", size: 17).foregroundStyle(.white) }
        }
        .frame(width: 26, height: 26)
    }
}

/// Artikel mit Nummer und Herkunft, rechts die Menge
private struct MaterialRow: View {
    let name: String
    let detail: [String?]
    let quantity: String
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                Text(name).font(.nx(.subheadline, .medium))
                Text(detail.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")).font(.nx(.footnote)).foregroundStyle(Theme.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(quantity).font(.nx(.subheadline, .semibold)).monospacedDigit()
        }
        .accessibilityElement(children: .combine)
    }
}

extension OrderStatus {
    var tone: Tone {
        switch self {
        case .completed, .closed: .good
        case .onHold: .wait
        case .cancelled: .bad
        case .new, .scheduled, .inProgress: .primary
        }
    }
    var symbol: String {
        switch self {
        case .completed, .closed: "checkmark.circle"
        case .onHold: "pause.circle"
        case .cancelled: "xmark.circle"
        case .new, .scheduled: "calendar"
        case .inProgress: "wrench.adjustable"
        }
    }
}

/// Interne Notiz am Auftrag; der Entwurf bleibt nach jedem Tastendruck gesichert.
private struct OrderNotes: View {
    @Environment(AppModel.self) private var model
    let order: Order

    var body: some View {
        let key = "order.\(order.id)"
        Card(L("order.notes")) {
            if !order.internalNote.isEmpty { Text(order.internalNote).font(.nx(.subheadline)).textSelection(.enabled) }
            if !order.status.isSettled {
                TextField(L("order.newNote"), text: Binding(get: { model.draft(key) }, set: { model.setDraft(key, $0) }), axis: .vertical).lineLimit(1...6)
                if !model.draft(key).isEmpty { Button(L("order.addNote")) { add(key) }.act() }
            }
        }
    }
    private func add(_ key: String) {
        let id = order.id, text = model.draft(key)
        Task { if await model.perform({ w, now in try w.addNote(order: id, text, at: now) }) != nil { model.setDraft(key, "") } }
    }
}

private struct ItemView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var state: ItemState
    @State private var result: String
    private let order: ObjectID
    private let item: ChecklistItem

    init(order: ObjectID, item: ChecklistItem) {
        self.order = order
        self.item = item
        _state = State(initialValue: item.state)
        _result = State(initialValue: item.result)
    }

    var body: some View {
        Page {
            Card { Text(item.title) }
            Card {
                Choice(L("item.state"), selection: $state) { ForEach([ItemState.open, .done, .notApplicable], id: \.self) { Text(L("item.\($0.rawValue)")).tag($0) } }
                Field(L("item.result"), text: $result, axis: .vertical).lineLimit(2...6)
            }
            if !item.doneByName.isEmpty { Card { LabeledContent(L("item.doneBy"), value: item.doneByName) } }
        }
        .sheetActions(L("item.title")) {
            let (order, id, state, result) = (order, item.id, state, result)
            if await model.perform({ w, now in try w.setItem(order: order, item: id, state: state, result: result, at: now) }) != nil { dismiss() }
        }
    }
}

private struct PositionView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var kind = PositionKind.mileage
    @State private var description = L("position.mileage")
    @State private var quantity = ""
    @State private var unit = "km"
    let order: ObjectID

    var body: some View {
        Page {
            Card {
            Choice(L("position.kind"), selection: $kind) { ForEach(PositionKind.allCases, id: \.self) { Text(L("position.\($0.rawValue)")).tag($0) } }
                .onChange(of: kind) { old, new in
                    if description.isEmpty || description == L("position.\(old.rawValue)") { description = L("position.\(new.rawValue)") }
                    unit = new == .mileage ? "km" : L("unit.piece")
                }
            Field(L("position.description"), text: $description)
            Field(L("material.quantity"), text: $quantity).keyboardType(.decimalPad)
            Field(L("position.unit"), text: $unit)
            }
        }
        .sheetActions(L("position.add")) {
            let (order, kind, description, quantity, unit) = (order, kind, description, quantity, unit)
            if await model.perform({ w, now in try w.addPosition(order: order, kind: kind, description: description, quantity: quantity, unit: unit, at: now) }) != nil { dismiss() }
        }
    }
}

private struct OrderStatusView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    let order: Order
    let status: OrderStatus

    var body: some View {
        Page {
            if status == .onHold {
                Card(L("hold.title")) {
                    ForEach(["absent", "material", "access", "postponed", "clarify"], id: \.self) { reason in
                        let text = L("hold.\(reason)")
                        Button { note = text } label: {
                            HStack { Text(text).foregroundStyle(Theme.ink); Spacer(); if note.hasPrefix(text) { Symbol("checkmark").foregroundStyle(Theme.accent) } }.contentShape(Rectangle())
                        }.buttonStyle(RowStyle())
                        .accessibilityAddTraits(note.hasPrefix(text) ? .isSelected : [])
                    }
                }
            }
            Card { Field(L("order.statusNote"), text: $note, axis: .vertical).lineLimit(2...6) } footer: { Text(L("order.statusNoteHint")) }
        }
        .sheetActions(L("order.action.\(status.rawValue)")) {
            let (id, status, note) = (order.id, status, note)
            if await model.perform({ w, now in try w.setStatus(order: id, to: status, note: note, at: now) }) != nil { dismiss() }
        }
    }
}
