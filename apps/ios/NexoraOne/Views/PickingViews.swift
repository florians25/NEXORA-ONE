import NexoraCore
import SwiftUI

/// Was zusammenzustellen ist, was fertig bereitsteht und welche Aufträge vollständig zurückliegen
struct PickingsView: View {
    private struct Work: Sendable { var deliveries: [DeliveryRow]; var orders: [FulfilmentRow]; var isOffline = false }
    @Environment(AppModel.self) private var model
    @State private var opened: Route?
    @State private var isStarting = false

    var body: some View {
        RemoteView { try await load() } content: { work, reload in
            // Was auf diesem Gerät schon abgeschlossen ist, zählt hier als erledigt, auch vor der Übertragung
            let own = Dictionary(model.savedPickings.map { ($0.id, $0) }) { a, _ in a }
            let rows = work.deliveries.map { own[$0.id] ?? $0 }
            List {
                if work.isOffline { Section { Label(L("pick.offline"), systemImage: "wifi.slash").foregroundStyle(Theme.wait) } }
                section("pick.open", rows.filter { $0.status == "draft" })
                section("pick.done", rows.filter(\.isPicked))
                section("pick.waiting", rows.filter { !["draft", "picked"].contains($0.status) })
                if !work.orders.isEmpty {
                    Section {
                        ForEach(work.orders) { order in
                            Button { start(order, reload) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(order.partnerName).font(.headline).foregroundStyle(Color.primary)
                                    Text("\(order.number) · \(order.title)").font(.subheadline).foregroundStyle(Color.secondary)
                                    Text([L("pick.items", order.openItems), order.deliveryDate.map { L("pick.due", Format.day(iso: $0)) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
                                }
                                .accessibilityElement(children: .combine)
                            }
                            .disabled(isStarting)
                        }
                    } header: { Text(L("pick.ready")) } footer: { Text(L("pick.readyHint")) }
                }
                if rows.isEmpty, work.orders.isEmpty { ContentUnavailableView(L("pick.none"), systemImage: "cart", description: Text(L("pick.noneText"))) }
            }
        }
        .navigationTitle(L("pick.title"))
        .navigationDestination(item: $opened) { RouteView(route: $0) }
    }
    private func load() async throws -> Work {
        do {
            async let deliveries = model.api.openDeliveries()
            async let orders = model.api.readyOrders()
            let open = try await deliveries, busy = Set(open.compactMap(\.salesDocumentId))
            let known = Set(open.map(\.id))
            return Work(deliveries: open + model.savedPickings.filter { !known.contains($0.id) && !["draft", "picked"].contains($0.status) }, orders: try await orders.filter { !busy.contains($0.id) })
        } catch ClientError.offline where !model.savedPickings.isEmpty { return Work(deliveries: model.savedPickings, orders: [], isOffline: true) }
    }
    @ViewBuilder private func section(_ title: String, _ rows: [DeliveryRow]) -> some View {
        if !rows.isEmpty {
            Section(L(title)) {
                ForEach(rows) { row in
                    NavigationLink(value: Route.picking(row.id)) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(row.partnerName).font(.headline)
                            Text([row.number, row.orderNumber ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.secondary)
                            Text(L("pick.items", row.items)).font(.caption).foregroundStyle(Color.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }
    private func start(_ order: FulfilmentRow, _ reload: @escaping @MainActor () async -> Void) {
        isStarting = true
        Task {
            var id: ObjectID?
            _ = await model.attempt { id = try await model.api.startDelivery(order: order.id) }
            isStarting = false
            if let id { opened = .picking(id) } else {
                let notice = model.notice
                await reload() // jemand anders war schneller: Die Liste zeigt es
                model.notice = notice
            }
        }
    }
}

struct PickingView: View {
    @Environment(AppModel.self) private var model
    @State private var picking: PickingModel?
    let id: ObjectID
    var body: some View {
        ZStack { if let picking { PickingContent(picking: picking) } else { ProgressView() } }
            .onAppear { if picking == nil { picking = model.pickingModel(id) } }
    }
}

private struct PickingContent: View {
    private enum Sheet: Identifiable, Hashable { case scan, item(Delivery.Item), handover, post; var id: Self { self } }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var asks: Question?
    private enum Question { case confirm, cancel, discard }
    let picking: PickingModel

    var body: some View {
        let writes = model.workspace?.snapshot.may("stock.write") == true
        List {
            if let d = picking.delivery {
                header(d)
                if let step = picking.refused { refused(step) }
                if picking.wasChanged { Section { Label(L("pick.changed"), systemImage: "exclamationmark.triangle").foregroundStyle(Theme.wait); Button(L("pick.understood")) { picking.dismissChange() } } }
                if picking.isOffline { Section { Label(L("pick.offlineHint"), systemImage: "wifi.slash").foregroundStyle(Theme.wait) } }
                if picking.waiting > 0 { Section { Label(L("order.pending", picking.waiting), systemImage: "arrow.triangle.2.circlepath").foregroundStyle(Theme.wait) } }
                if writes, picking.isPicking { Section { Text(L("pick.scanHint")).font(.footnote).foregroundStyle(.secondary) } }
                Section(L("pick.positions")) {
                    ForEach(picking.route) { item in if writes, picking.isPicking { Button { sheet = .item(item) } label: { PickingRow(picking: picking, item: item) } } else { PickingRow(picking: picking, item: item) } }
                }
                if writes, picking.refused == nil { actions(d) }
                if !d.internalNote.isEmpty { Section(L("pick.internalNote")) { Text(d.internalNote) } }
                Section { NavigationLink { DocumentView(title: L("pick.paper")) { try await model.api.deliveryNote(d.id) } } label: { Label(L("pick.paper"), systemImage: "doc.text") } }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .floatingAction(L("pick.scan"), systemImage: "qrcode.viewfinder", isShown: picking.delivery != nil && writes && picking.isPicking) { sheet = .scan }
        .navigationTitle(picking.delivery?.number ?? L("pick.title"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .refreshable { await reload() }
        .solidTabBar()
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .scan: PickingScanView(picking: picking)
            case .item(let item): PickingItemView(picking: picking, item: item)
            case .handover: DeliveryHandoverView(picking: picking)
            case .post: DeliveryPostView(picking: picking)
            }
        }
        .confirmationDialog(L("pick.confirmTitle"), isPresented: asking(.confirm), titleVisibility: .visible) {
            Button(L("pick.confirm")) { Task { if await model.attempt({ try picking.confirm() }) { await picking.send() } } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("pick.confirmText")) }
        .confirmationDialog(L("pick.cancel"), isPresented: asking(.cancel), titleVisibility: .visible) {
            Button(L("pick.cancelAction"), role: .destructive) { Task { _ = await model.attempt { try await picking.cancel() } } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("pick.cancelText")) }
        .confirmationDialog(L("pick.discardTitle"), isPresented: asking(.discard), titleVisibility: .visible) {
            Button(L("pick.discard"), role: .destructive) { Task { await picking.discard() } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("pick.discardText")) }
    }
    private func asking(_ question: Question) -> Binding<Bool> { Binding { asks == question } set: { if !$0 { asks = nil } } }
    private func reload() async { _ = await model.attempt { try await picking.load() } }

    private func header(_ d: Delivery) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(d.partnerName).font(.title3.bold())
                if let site = d.siteName { Text(site).foregroundStyle(Color.secondary) }
                if let order = d.orderNumber { Text(L("pick.forOrder", order)).font(.subheadline).foregroundStyle(Color.secondary) }
                if picking.isPicking { ProgressView(value: Double(picking.complete), total: Double(max(d.items.count, 1))) { Text(L("pick.progress", picking.complete, d.items.count)).font(.caption) } }
            }
            switch picking.status {
            case "picked" where !picking.isPicking: StatusLabel(L("pick.status.picked"), symbol: "shippingbox", color: Theme.good)
            case "posted": StatusLabel(L("pick.status.posted"), symbol: "checkmark.seal", color: Theme.good)
            case "cancelled": StatusLabel(L("pick.status.cancelled"), symbol: "xmark.circle", color: .secondary)
            default: EmptyView()
            }
            if !d.note.isEmpty { Text(d.note) }
            if let receiver = d.receiver { LabeledContent(L("pick.receiver"), value: [receiver, d.handedOverAt.map(Format.dateTime) ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")) }
        }
    }
    private func refused(_ step: PickingModel.Step) -> some View {
        Section {
            StatusLabel(L("pick.refused.\(step.action == .pick ? "pick" : step.action == .postDelivery ? "post" : "handover")"), symbol: "xmark.circle", color: Theme.bad)
            Text(step.error ?? "")
            if picking.canRetry { Button(L("pick.retry"), systemImage: "arrow.clockwise") { Task { await picking.retry() } } }
            Button(L("pick.discard"), systemImage: "trash", role: .destructive) { asks = .discard }
        } footer: { Text(L(picking.canRetry ? "pick.refusedHint" : "pick.refusedChanged")) }
    }
    @ViewBuilder private func actions(_ d: Delivery) -> some View {
        if picking.isPicking {
            Section {
                Button(L("pick.confirm"), systemImage: "checkmark.circle") { asks = .confirm }.disabled(picking.picks.isEmpty || !picking.needsReason.isEmpty)
                Button(L("pick.cancel"), systemImage: "xmark.circle", role: .destructive) { asks = .cancel }
            } header: { Text(L("count.finish")) } footer: { Text(!picking.picks.isEmpty && !picking.needsReason.isEmpty ? L("pick.reasons", picking.needsReason.count) : L("pick.confirmHint")) }
        } else if picking.status == "picked" {
            Section {
                Button(L("pick.handover"), systemImage: "signature") { sheet = .handover }
                Button(L("pick.post"), systemImage: "paperplane") { sheet = .post }
                if picking.steps.isEmpty { Button(L("pick.again"), systemImage: "arrow.counterclockwise") { picking.reopen() } }
            } header: { Text(L("pick.next")) } footer: { Text(L("pick.nextHint")) }
        } else if picking.status == "posted", d.receiver == nil, !picking.steps.contains(where: { $0.action == .handOverDelivery }) {
            Section { Button(L("pick.handover"), systemImage: "signature") { sheet = .handover } }
        }
    }
}

private struct PickingRow: View {
    @Environment(AppModel.self) private var model
    let picking: PickingModel
    let item: Delivery.Item
    var body: some View {
        let picks = picking.picks(for: item), done = Quantity.display("\(picking.picked(item))"), reason = picking.reasons[item.id] ?? ""
        VStack(alignment: .leading, spacing: 4) {
            Text(item.name).foregroundStyle(Color.primary)
            Text([item.location, item.productNumber, item.batch ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
            if picking.isPicking {
                if picking.isComplete(item) { StatusLabel(L("pick.rowDone", done, item.unit), symbol: "checkmark.circle", color: Theme.good) }
                else { StatusLabel(L("pick.rowOpen", done, Quantity.display(item.quantity), item.unit), symbol: picks.isEmpty ? "circle" : "circle.lefthalf.filled", color: picks.isEmpty ? .secondary : Theme.wait) }
                if picks.isEmpty, !item.serials.isEmpty { Text(L("pick.planned", item.serials.map(\.number).joined(separator: ", "))).font(.caption).foregroundStyle(Color.secondary) }
                ForEach(picks.filter { $0.locationId != item.locationId || !$0.serials.isEmpty }) { p in
                    Text([model.workspace?.snapshot.locations.first { $0.id == p.locationId }?.code ?? "", p.serials.isEmpty ? "\(Quantity.display(p.quantity)) \(item.unit)" : p.serials.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: ": ")).font(.caption).foregroundStyle(Color.secondary)
                }
                if !reason.isEmpty { Text(L("pick.missingReason", reason)).font(.caption).foregroundStyle(Theme.wait) }
            } else {
                Text("\(Quantity.display(item.quantity)) \(item.unit)").font(.subheadline)
                if !item.serials.isEmpty { Text(item.serials.map(\.number).joined(separator: ", ")).font(.caption).foregroundStyle(Color.secondary) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct PickingScanView: View {
    @Environment(\.dismiss) private var dismiss
    let picking: PickingModel
    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScannerPanel(isContinuous: true) { text in Task { await picking.scan(text) } }
                List {
                    if !picking.choice.isEmpty {
                        Section(L("pick.which")) { ForEach(picking.choice) { item in Button { picking.choice = []; picking.collect(chosen: item) } label: { PickingRow(picking: picking, item: item) } } }
                    }
                    if let place = picking.place {
                        Section { HStack { Label(L("pick.atPlace", place.code, place.name), systemImage: "mappin.circle"); Spacer(); Button(L("pick.leavePlace")) { picking.leavePlace() }.buttonStyle(.borderless) } }
                    } else if let next = picking.route.first(where: { !picking.isComplete($0) }) { Section(L("pick.nextItem")) { PickingRow(picking: picking, item: next) } }
                    Section { if picking.lines.isEmpty { Text(L("pick.scanHint")).foregroundStyle(Color.secondary) }; ScanLines(lines: picking.lines) } header: { Text(L("scan.log")) }
                }
            }
            .navigationTitle(L("pick.progress", picking.complete, picking.delivery?.items.count ?? 0))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("action.done")) { dismiss() }.confirmStyle() } }
            .noticeBanner()
            .scanFeedback(picking.lines)
        }
    }
}

/// Menge von Hand, ein anderes Fach oder der Grund für eine Fehlmenge
private struct PickingItemView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var source: PartSource.ID = ""
    @State private var quantity = ""
    @State private var reason: String
    private let picking: PickingModel
    private let item: Delivery.Item

    init(picking: PickingModel, item: Delivery.Item) {
        (self.picking, self.item) = (picking, item)
        _reason = State(initialValue: picking.reasons[item.id] ?? "")
    }
    var body: some View {
        let sources = model.workspace?.sources(of: item) ?? []
        Form {
            Section { PickingRow(picking: picking, item: item) }
            if item.tracking == .serial {
                let serials = picking.picks(for: item).flatMap(\.serials)
                Section {
                    ForEach(serials, id: \.self) { serial in HStack { Text(serial); Spacer(); Button(L("pick.putBack"), role: .destructive) { picking.remove(serial, of: item) }.buttonStyle(.borderless) } }
                    if serials.isEmpty { Text(L("pick.serialHint")).foregroundStyle(Color.secondary) }
                } header: { Text(L("material.serials")) }
            } else {
                Section {
                    Picker(L("pick.from"), selection: $source) { ForEach(sources) { s in Text([s.location, s.batch ?? "", "\(Quantity.display(s.quantity)) \(item.unit)"].filter { !$0.isEmpty }.joined(separator: " · ")).tag(s.id) } }
                    HStack { Text("\(L("material.quantity")) (\(item.unit))"); TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                } footer: { Text(L("pick.quantityHint")) }
            }
            Section { Field(L("pick.reason"), text: $reason, axis: .vertical).lineLimit(1...4) } footer: { Text(L("pick.reasonHint")) }
        }
        .onAppear { if source.isEmpty, let first = sources.first { source = first.id; show(first) } }
        .onChange(of: source) { if let s = sources.first(where: { $0.id == source }) { show(s) } }
        .sheetActions(L("pick.item"), isValid: true) {
            let done = await model.attempt {
                if item.tracking != .serial, let s = sources.first(where: { $0.id == source }), !quantity.trimmingCharacters(in: .whitespaces).isEmpty { try picking.set(item, quantity: quantity, from: s) }
                picking.setReason(item, picking.isComplete(item) ? "" : reason)
            }
            if done { dismiss() }
        }
    }
    private func show(_ s: PartSource) { quantity = picking.picks(for: item).first { $0.locationId == s.locationId && $0.batch == s.batch }.map { Quantity.display($0.quantity) } ?? "" }
}

private struct DeliveryHandoverView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var note = ""
    @State private var signature = Signature()
    let picking: PickingModel
    var body: some View {
        Form {
            Section { Field(L("handover.name"), text: $name).textContentType(.name) } footer: { Text(L("pick.handoverHint")) }
            Section(L("pick.positions")) { ForEach(picking.route) { PickingRow(picking: picking, item: $0) } }
            SignatureSection(signature: $signature, hint: L("pick.signatureHint"))
            Section { Field(L("report.note"), text: $note, axis: .vertical).lineLimit(1...4) }
        }
        .sheetActions(L("pick.handover"), confirm: L("handover.confirm"), isValid: !name.trimmingCharacters(in: .whitespaces).isEmpty) {
            guard await model.attempt({ try picking.handOver(to: name, note: note, signature: signature.png) }) else { return }
            dismiss()
        }
    }
}

private struct DeliveryPostView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var shipping = "carrier"
    @State private var carrier: String
    @State private var tracking: String
    @State private var packages = ""
    private let picking: PickingModel
    init(picking: PickingModel) {
        self.picking = picking
        let d = picking.delivery
        (_carrier, _tracking) = (State(initialValue: d?.carrier ?? ""), State(initialValue: d?.trackingNumber ?? ""))
        _packages = State(initialValue: d?.packages.map(String.init) ?? "")
    }
    var body: some View {
        Form {
            Section {
                Picker(L("pick.shipping"), selection: $shipping) { ForEach(["carrier", "own", "pickup"], id: \.self) { Text(L("pick.shipping.\($0)")).tag($0) } }
                if shipping == "carrier" {
                    Field(L("pick.carrier"), text: $carrier)
                    Field(L("handover.tracking"), text: $tracking).textInputAutocapitalization(.characters).autocorrectionDisabled()
                }
                Field(L("pick.packages"), text: $packages).keyboardType(.numberPad)
            } footer: { Text(L("pick.postHint")) }
        }
        .sheetActions(L("pick.post"), confirm: L("pick.postAction"), isValid: true) {
            if await model.attempt({ try picking.post(shipping: shipping, carrier: carrier, trackingNumber: tracking, packages: packages) }) { dismiss() }
        }
    }
}
