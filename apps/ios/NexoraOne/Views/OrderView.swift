import NexoraCore
import SwiftUI

struct OrderView: View {
    private enum Sheet: Identifiable, Hashable {
        case startTimer, manualTime, material, position, photo, receipt, asset, notify, followUp, status(OrderStatus), item(ObjectID)
        var id: Self { self }
    }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var newItem = ""
    @State private var returning: MaterialMovement?
    let id: ObjectID

    var body: some View {
        if let order = model.workspace?.order(id) {
            List {
                header(order)
                road(order)
                pending(order)
                time(order)
                checklist(order)
                material(order)
                OrderNotes(order: order)
                photos(order)
                positions(order)
                assets(order)
                finish(order)
            }
            .navigationTitle(order.number.isEmpty ? L("order.new") : order.number)
            .navigationBarTitleDisplayMode(.inline)
            .refreshable { await model.sync() }
            .sheet(item: $sheet) { sheet in
                switch sheet {
                case .startTimer: StartTimerView(order: order.id)
                case .manualTime: ManualTimeView(order: order.id)
                case .material: MaterialView(order: order)
                case .position: PositionView(order: order.id)
                case .photo: PhotoCaptureView(asksForPhase: model.workspace?.snapshot.may("order.write") == true) { title, jpeg, _, phase in await model.addPhoto(.order, id: order.id, title: title, jpeg: jpeg, phase: phase) }
                case .receipt: ReceiptCaptureView(order: order.id)
                case .asset: LinkAssetView(order: order)
                case .notify: NotifyView(order: order)
                case .followUp: FollowUpView(order: order)
                case .status(let status): OrderStatusView(order: order, status: status)
                case .item(let itemID): if let item = order.items.first(where: { $0.id == model.workspace?.resolve(itemID) }) { ItemView(order: order.id, item: item) }
                }
            }
            .sheet(item: $returning) { ReturnView(order: order.id, movement: $0) }
        } else {
            ContentUnavailableView(L("order.unknown"), systemImage: "wrench.adjustable", description: Text(L("order.unknownText")))
        }
    }

    private func isOpen(_ order: Order) -> Bool { !order.status.isSettled }

    @ViewBuilder private func header(_ order: Order) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(order.title).font(.title3.bold())
                HStack(spacing: 12) { StatusLabel(order: order.status); PriorityLabel(priority: order.priority) }
                if !order.description.isEmpty { Text(order.description).font(.subheadline) }
            }
            CustomerLink(id: order.partnerId)
            if let site = order.site {
                if let url = Links.navigation(to: site.address) {
                    Link(destination: url) { Label { VStack(alignment: .leading) { Text(site.address); Text(L("order.navigate")).font(.caption) } } icon: { Image(systemName: "map") } }
                }
                if !site.address.isEmpty { CopyButton(text: site.address, title: L("order.copyAddress")) }
                if !site.accessNote.isEmpty { LabeledContent(L("order.access"), value: site.accessNote) }
                if order.contact == nil, let url = Links.phone(site.phone) { Link(destination: url) { Label(site.phone, systemImage: "phone") } }
            }
            if let contact = order.contact {
                if let url = Links.phone(contact.phone) {
                    Link(destination: url) { Label("\(contact.name) · \(contact.phone)", systemImage: "phone") }.accessibilityLabel(L("order.call", contact.name))
                } else { Label(contact.name, systemImage: "person") }
            }
            if let ticket = order.ticketId, model.workspace?.ticket(ticket) != nil {
                RouteLink(.ticket(ticket)) { Label(order.ticketNumber ?? L("ticket.title"), systemImage: "tray.full") }
            }
            // Ursprung und Folgeaufträge, soweit sie auf dem Gerät sind
            if let origin = order.originId {
                let name = L("followUp.from", order.originNumber ?? "")
                if model.workspace?.order(origin) != nil { RouteLink(.order(origin)) { Label(name, systemImage: "arrow.turn.left.up") } } else { Label(name, systemImage: "arrow.turn.left.up") }
            }
            ForEach(model.workspace?.snapshot.orders.filter { $0.originId == order.id } ?? []) { next in
                RouteLink(.order(next.id)) { Label(L("followUp.next", [next.number, next.title].filter { !$0.isEmpty }.joined(separator: " ")), systemImage: "arrow.turn.down.right") }
            }
        }
    }

    /// Meldungen an den Kunden, neueste zuerst
    @ViewBuilder private func road(_ order: Order) -> some View {
        let notices = (order.notices ?? []).sorted { $0.at > $1.at }, canNotify = isOpen(order) && model.workspace?.snapshot.may("order.write") == true
        if canNotify || !notices.isEmpty {
            Section(L("road.title")) {
                ForEach(notices) { RoadNoticeRow(notice: $0) }
                if canNotify { Button(L("visit.notify"), systemImage: "paperplane") { sheet = .notify } }
            }
        }
    }

    @ViewBuilder private func pending(_ order: Order) -> some View {
        let open = model.workspace?.operations(for: order.id) ?? []
        if !open.isEmpty {
            Section { NavigationLink { SyncView() } label: { Label(L("order.pending", open.count), systemImage: "clock.arrow.circlepath").foregroundStyle(open.contains(where: \.needsDecision) ? Theme.bad : .secondary) } }
        }
    }

    @ViewBuilder private func time(_ order: Order) -> some View {
        Section(L("order.times")) {
            if let timer = model.workspace?.snapshot.timer, timer.orderId == order.id {
                TimerCard(timer: timer)
                if !timer.paused {
                    Button(L(timer.kind == .travel ? "timer.arrive" : "timer.leave"), systemImage: timer.kind == .travel ? "mappin.and.ellipse" : "car") { switchKind(order.id, timer) }
                }
            } else if isOpen(order) { Button(L("timer.start"), systemImage: "play.fill") { sheet = .startTimer } }
            if isOpen(order) { Button(L("time.manual"), systemImage: "calendar.badge.clock") { sheet = .manualTime } }
            ForEach(order.times) { entry in
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("time.summary", TimeText.clock(TimeInterval(entry.workSeconds)), TimeText.clock(TimeInterval(entry.travelSeconds)))).monospacedDigit()
                    Text([Format.day(iso: entry.day), entry.userName, entry.activity].joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                    if !entry.description.isEmpty { Text(entry.description).font(.subheadline) }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
    private func switchKind(_ order: ObjectID, _ timer: RunningTimer) {
        let activity = timer.activityTypeId, kind: TimeKind = timer.kind == .travel ? .work : .travel
        Task { await model.perform { w, now in try w.startTimer(order: order, activity: activity, kind: kind, at: now) } }
    }

    @ViewBuilder private func checklist(_ order: Order) -> some View {
        Section {
            ForEach(order.items) { item in
                HStack(spacing: 12) {
                    Button { toggle(order.id, item) } label: { Image(systemName: item.state == .done ? "checkmark.circle.fill" : item.state == .notApplicable ? "minus.circle" : "circle").font(.title2) }
                        .buttonStyle(.borderless).disabled(!isOpen(order))
                        .accessibilityLabel(item.title).accessibilityValue(L("item.\(item.state.rawValue)")).accessibilityHint(L("item.toggle"))
                    Button { sheet = .item(item.id) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title).strikethrough(item.state == .notApplicable)
                            if item.required, item.state == .open { Text(L("item.required")).font(.caption).foregroundStyle(Theme.wait) }
                            if !item.result.isEmpty { Text(item.result).font(.caption).foregroundStyle(.secondary) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(!isOpen(order)).accessibilityHint(L("item.edit"))
                }
            }
            if isOpen(order) { TextField(L("item.new"), text: $newItem).submitLabel(.done).onSubmit { add(order.id) } }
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
        if model.workspace?.snapshot.may("stock.read") == true {
            Section(L("order.material")) {
                ForEach(order.reservations) { r in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(Quantity.display(r.quantity)) \(r.unit) \(r.productName)")
                        Text([L("material.reserved"), r.location, r.serial].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                ForEach(order.material) { m in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(Quantity.display(m.quantity)) \(m.unit) \(m.productName)")
                            Text([L("material.kind.\(m.kind)"), m.serial, m.location].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                        Spacer()
                        if isOpen(order), m.returnable > 0, UUID(uuidString: m.id) != nil { Button(L("material.return")) { returning = m }.buttonStyle(.borderless) }
                    }
                }
                if isOpen(order), model.workspace?.snapshot.may("stock.write") == true { Button(L("material.take"), systemImage: "shippingbox") { sheet = .material } }
            }
        }
    }

    @ViewBuilder private func photos(_ order: Order) -> some View {
        Section(L("order.photos")) {
            let waiting = (model.workspace?.operations(for: order.id) ?? []).filter(\.isPhoto)
            if !waiting.isEmpty { Label(L("photo.waiting", waiting.count), systemImage: "clock.arrow.circlepath").foregroundStyle(.secondary) }
            if !Reference.isPending(order.id), ["order.internal", "document.read"].allSatisfy({ model.workspace?.snapshot.may($0) == true }) {
                NavigationLink { OrderPhotosView(orderID: order.id) } label: { Label(L("photo.show"), systemImage: "photo.on.rectangle") }
            }
            Button(L("photo.add"), systemImage: "camera") { sheet = .photo }
            if model.workspace?.snapshot.may("receipt.submit") == true { Button(L("capture.receipt"), systemImage: "doc.text.viewfinder") { sheet = .receipt } }
        }
    }

    @ViewBuilder private func positions(_ order: Order) -> some View {
        Section(L("order.positions")) {
            ForEach(order.positions) { p in
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(Quantity.display(p.quantity)) \(p.unit) \(p.description)")
                    Text("\(L("position.\(p.kind.rawValue)")) · \(Format.day(iso: p.incurredOn))").font(.caption).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
            if isOpen(order) { Button(L("position.add"), systemImage: "plus") { sheet = .position } }
        }
    }

    @ViewBuilder private func assets(_ order: Order) -> some View {
        let canLink = isOpen(order) && model.workspace?.snapshot.may("order.write") == true
        if canLink || !order.assets.isEmpty {
            Section(L("order.assets")) {
                ForEach(order.assets) { a in LabeledContent(a.name, value: [a.number, a.serialNumber].filter { !$0.isEmpty }.joined(separator: " · ")) }
                if canLink { Button(L("order.addAsset"), systemImage: "plus") { sheet = .asset } }
            }
        }
    }

    @ViewBuilder private func finish(_ order: Order) -> some View {
        Section(L("order.finish")) {
            if !order.workSummary.isEmpty { LabeledContent(L("order.workSummary"), value: order.workSummary) }
            ForEach(order.transitions, id: \.self) { status in
                Button(L("order.action.\(status.rawValue)"), role: status == .cancelled ? .destructive : nil) { sheet = .status(status) }
            }
            NavigationLink(L("report.title")) { ReportView(orderID: order.id) }
            if model.workspace?.snapshot.may("order.write") == true, !Reference.isPending(order.id) { Button(L("followUp.action"), systemImage: "plus.square.on.square") { sheet = .followUp } }
        }
    }
}

/// Interne Notiz am Auftrag; der Entwurf bleibt nach jedem Tastendruck gesichert.
private struct OrderNotes: View {
    @Environment(AppModel.self) private var model
    let order: Order

    var body: some View {
        let key = "order.\(order.id)"
        Section(L("order.notes")) {
            if !order.internalNote.isEmpty { Text(order.internalNote).font(.subheadline).textSelection(.enabled) }
            if !order.status.isSettled {
                TextField(L("order.newNote"), text: Binding(get: { model.draft(key) }, set: { model.setDraft(key, $0) }), axis: .vertical).lineLimit(1...6)
                if !model.draft(key).isEmpty { Button(L("order.addNote")) { add(key) } }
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
        Form {
            Section { Text(item.title) }
            Section {
                Picker(L("item.state"), selection: $state) { ForEach([ItemState.open, .done, .notApplicable], id: \.self) { Text(L("item.\($0.rawValue)")).tag($0) } }
                Field(L("item.result"), text: $result, axis: .vertical).lineLimit(2...6)
            }
            if !item.doneByName.isEmpty { Section { LabeledContent(L("item.doneBy"), value: item.doneByName) } }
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
        Form {
            Picker(L("position.kind"), selection: $kind) { ForEach(PositionKind.allCases, id: \.self) { Text(L("position.\($0.rawValue)")).tag($0) } }
                .onChange(of: kind) { old, new in
                    if description.isEmpty || description == L("position.\(old.rawValue)") { description = L("position.\(new.rawValue)") }
                    unit = new == .mileage ? "km" : L("unit.piece")
                }
            Field(L("position.description"), text: $description)
            Field(L("material.quantity"), text: $quantity).keyboardType(.decimalPad)
            Field(L("position.unit"), text: $unit)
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
    @State private var summary: String
    private let order: Order
    private let status: OrderStatus

    init(order: Order, status: OrderStatus) {
        self.order = order
        self.status = status
        _summary = State(initialValue: order.workSummary)
    }

    var body: some View {
        Form {
            if status == .completed {
                Section { Field(L("order.workSummary"), text: $summary, axis: .vertical).lineLimit(4...12) } footer: { Text(L("order.workSummaryHint")) }
                if order.openRequiredItems > 0 { Section { Label(L("error.checklistOpen", order.openRequiredItems), systemImage: "exclamationmark.triangle").foregroundStyle(Theme.wait) } }
                if model.workspace?.snapshot.timer?.orderId == order.id { Section { Label(L("order.timerRunning"), systemImage: "timer").foregroundStyle(Theme.wait) } }
            }
            if status == .onHold {
                Section(L("hold.title")) {
                    ForEach(["absent", "material", "access", "postponed", "clarify"], id: \.self) { reason in
                        let text = L("hold.\(reason)")
                        Button { note = text } label: {
                            HStack { Text(text).foregroundStyle(Color.primary); Spacer(); if note.hasPrefix(text) { Image(systemName: "checkmark").foregroundStyle(Theme.accent) } }.contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(note.hasPrefix(text) ? .isSelected : [])
                    }
                }
            }
            Section { Field(L("order.statusNote"), text: $note, axis: .vertical).lineLimit(2...6) } footer: { Text(L("order.statusNoteHint")) }
        }
        .sheetActions(L("order.action.\(status.rawValue)")) {
            let (id, status, note, summary) = (order.id, status, note, summary)
            if await model.perform({ w, now in try w.setStatus(order: id, to: status, note: note, workSummary: summary, at: now) }) != nil { dismiss() }
        }
    }
}
