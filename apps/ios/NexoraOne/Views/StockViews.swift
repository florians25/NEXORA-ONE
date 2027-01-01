import NexoraCore
import SwiftUI

/// Bestand suchen: scannen oder nach Namen und Nummer
struct StockView: View {
    @State private var opened: Route?
    var body: some View {
        Page { ProductPicker { opened = .product($0.id) } }
            .screen(L("stock.search"))
            .navigationDestination(item: $opened) { RouteView(route: $0) }
    }
}

struct ProductView: View {
    @Environment(AppModel.self) private var model
    @State private var moving: StockProduct.Balance?
    @State private var reservations: [StockProduct.Reservation] = []
    let id: ObjectID

    var body: some View {
        LocalView(title: L("hit.product"), local: model.workspace?.product(id)) { try await model.api.stockProduct(id) } content: { p in
            Page {
                Card {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(p.name).font(.nx(.title3, .semibold))
                        if !p.manufacturer.isEmpty { Text([p.manufacturer, p.manufacturerNumber].filter { !$0.isEmpty }.joined(separator: " · ")).foregroundStyle(Theme.muted) }
                    }
                    if let waiting = model.workspace?.operations(for: id).count, waiting > 0 { Label(L("order.pending", waiting), icon: "arrow.triangle.2.circlepath").font(.nx(.subheadline)).foregroundStyle(Theme.wait) }
                    LabeledContent(L("stock.available"), value: amount(p.available, p))
                    if p.reserved != "0" { LabeledContent(L("material.reserved"), value: amount(p.reserved, p)) }
                    if p.onOrder != "0" { LabeledContent(L("stock.onOrder"), value: amount(p.onOrder, p)) }
                    if p.shortage { StatusLabel(L("stock.shortage", Quantity.display(p.minimumStock ?? "0"), p.unit), symbol: "exclamationmark.triangle", color: Theme.wait) }
                }
                Card(L("stock.balances")) {
                    if p.balances.isEmpty { Text(L("stock.none")).foregroundStyle(Theme.muted) }
                    ForEach(p.balances) { b in
                        VStack(alignment: .leading, spacing: 4) {
                            LabeledContent("\(b.code) \(b.name)", value: amount(b.quantity, p))
                            Text([L("stock.state.\(b.state)"), b.batch ?? "", b.ownerName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                            if b.state != "reserved", model.workspace?.snapshot.may("stock.write") == true { Button(L("stock.move")) { moving = b }.act() }
                        }
                    }
                }
                if !reservations.isEmpty {
                    Card(L("material.reserved")) {
                        ForEach(reservations) { r in
                            VStack(alignment: .leading, spacing: 2) { LabeledContent(r.partner, value: amount(r.quantity, p)); Text("\(r.document) · \(r.code)").font(.nx(.caption)).foregroundStyle(Theme.muted) }.accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .screen(p.number)
            .sheet(item: $moving) { TransferView(product: p, from: $0) }
            // Für wen etwas zurückliegt, weiß nur der Server
            .task(id: p.reserved) { if let full = try? await model.api.stockProduct(id) { reservations = full.reservations } }
        }
    }
    private func amount(_ quantity: String, _ p: StockProduct) -> String { "\(Quantity.display(quantity)) \(p.unit)" }
}

private struct TransferView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var target = ""
    @State private var quantity = "1"
    @State private var serials: [String] = []
    @State private var isScanning = false
    @State private var reason = ""
    let product: StockProduct
    let from: StockProduct.Balance

    var body: some View {
        Page {
            Card {
                LabeledContent(L("material.product"), value: product.name)
                LabeledContent(L("stock.from"), value: "\(from.code) \(from.name)")
                Choice(L("stock.to"), selection: $target) { Text(L("capture.choose")).tag(""); ForEach((model.workspace?.snapshot.locations ?? []).filter { $0.id != from.locationId }) { Text("\($0.code) \($0.name)").tag($0.id) } }
            }
            if product.tracking == .serial {
                Card(L("material.serials")) {
                    ForEach(serials.indices, id: \.self) { i in TextField(L("material.serial"), text: $serials[i]).textInputAutocapitalization(.characters).autocorrectionDisabled() }
                    Button(L("material.addSerial"), icon: "plus") { serials.append("") }.act()
                    Button(L("repair.scanSerial"), icon: "barcode.viewfinder") { isScanning = true }.act(.scan)
                }
            }
            Card {
                if product.tracking != .serial { Field("\(L("material.quantity")) (\(product.unit))", text: $quantity).keyboardType(.decimalPad) }
                Field(L("material.reason"), text: $reason)
            }
        }
        .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code) } } }
        .sheetActions(L("stock.move"), isValid: !target.isEmpty && (product.tracking != .serial || !numbers.isEmpty)) {
            let (p, from, to, quantity) = (product, from, target, quantity), (list, reason) = (numbers, reason)
            if await model.submit({ w, now in try w.transfer(p, from: from, to: to, quantity: quantity, serials: list, reason: reason, at: now) }) != nil { dismiss() }
        }
    }
    private var numbers: [String] { serials.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } }
    private func scanned(_ code: ScannedCode) async {
        _ = await model.attempt {
            guard let hit = try await model.material(code), hit.product.id == product.id, let serial = hit.serial else { throw InputError.notFound }
            guard !numbers.contains(serial) else { throw InputError.serialRepeated }
            serials.append(serial)
        }
    }
}

struct SerialView: View {
    @Environment(AppModel.self) private var model
    let id: ObjectID
    var body: some View {
        LocalView(title: L("material.serial"), local: model.workspace?.serial(id), prefersServer: model.state.open.allSatisfy { !$0.movesStock }) { try await model.api.serial(id) } content: { s in
            Page {
                Card {
                    Text(s.productName).font(.nx(.title3, .semibold))
                    LabeledContent(L("material.serial"), value: s.number)
                    LabeledContent(L("field.Status"), value: L("serial.status.\(s.status)"))
                    if let code = s.locationCode { LabeledContent(L("material.location"), value: "\(code) \(s.locationName ?? "")") }
                    if let partner = s.partnerName { LabeledContent(L("capture.choosePartner"), value: partner) }
                    if let day = s.warrantyUntil { LabeledContent(L("device.warranty"), value: Format.day(iso: day)) }
                }
                Card {
                    RouteLink(.product(s.productId)) { Label(L("material.product"), icon: "shippingbox") }
                    if let ci = s.ciId { RouteLink(.device(ci)) { Label(L("hit.asset"), icon: "desktopcomputer") } }
                }
                if !s.movements.isEmpty {
                    Card(L("repair.history")) {
                        ForEach(s.movements.reversed()) { m in
                            VStack(alignment: .leading, spacing: 2) { Text([m.from ?? "", m.to ?? ""].filter { !$0.isEmpty }.joined(separator: " → ")); Text([Format.dateTime(m.createdAt), m.documentNumber ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted) }
                                .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .screen(s.number)
        }
    }
}

// ── Lagerzählung ──

struct StockCountsView: View {
    @Environment(AppModel.self) private var model
    @State private var isStarting = false
    @State private var opened: Route?
    let location: ObjectID?

    var body: some View {
        RemoteView { try await rows() } content: { rows, _ in
            Page {
                if model.workspace?.snapshot.may("stock.write") == true { Card { Button(L("stock.startCount"), icon: "plus") { isStarting = true }.act(.good) } }
                if rows.isEmpty { EmptyNote(L("inventory.none"), icon: "list.number") }
                ForEach([true, false], id: \.self) { isOpen in
                    let some = rows.filter { ($0.status == "open") == isOpen }
                    if !some.isEmpty { Card(L(isOpen ? "inventory.open" : "inventory.done")) { ForEach(some) { row($0) } } }
                }
            }
        }
        .screen(L("stock.counts"))
        .navigationDestination(item: $opened) { RouteView(route: $0) }
        .sheet(isPresented: $isStarting) { StartStockCountView(location: location) { opened = .stockCount($0) } }
    }
    /// Ohne Verbindung die Listen, die schon einmal geöffnet waren
    private func rows() async throws -> [StockCountRow] {
        do { return try await model.api.stockCounts() } catch ClientError.offline where !model.savedStockCounts.isEmpty { return model.savedStockCounts }
    }
    private func row(_ count: StockCountRow) -> some View {
        RouteLink(.stockCount(count.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(count.locationCode) \(count.locationName)").font(.nx(.headline))
                Text("\(count.number) · \(Format.day(iso: count.countDay))").font(.nx(.subheadline)).foregroundStyle(Theme.muted)
                if count.status == "cancelled" { StatusLabel(L("count.cancelled"), symbol: "xmark.circle", color: Theme.muted) } else { Text(L("count.progress", count.counted, count.items)).font(.nx(.caption)) }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct StartStockCountView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var location: String
    @State private var isBlind = true
    private let onDone: @MainActor (ObjectID) -> Void

    init(location: ObjectID?, onDone: @escaping @MainActor (ObjectID) -> Void) {
        self.onDone = onDone
        _location = State(initialValue: location ?? "")
    }
    var body: some View {
        Page {
            Card { Choice(L("material.location"), selection: $location) { Text(L("capture.choose")).tag(""); ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) \($0.name)").tag($0.id) } } }
            Card { Toggle(L("stock.blind"), isOn: $isBlind) } footer: { Text(L("stock.blindHint")) }
        }
        .sheetActions(L("stock.startCount"), confirm: L("inventory.begin"), isValid: !location.isEmpty) {
            var id: ObjectID?
            if await model.attempt({ id = try await model.api.startStockCount(location: location, blind: isBlind) }), let id {
                dismiss()
                onDone(id)
            }
        }
    }
}

struct StockCountView: View {
    @Environment(AppModel.self) private var model
    @State private var counting: StockCountModel?
    let id: ObjectID
    var body: some View {
        ZStack { if let counting { StockCountContent(counting: counting) } else { ProgressView() } }
            .onAppear { if counting == nil { counting = model.stockCountModel(id) } }
    }
}

private struct StockCountContent: View {
    private enum Sheet: Identifiable, Hashable { case scan, item(StockCount.Item); var id: Self { self } }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    @State private var asksForPost = false
    @State private var asksForCancel = false
    @State private var search = ""
    let counting: StockCountModel

    var body: some View {
        let count = counting.count, writes = model.workspace?.snapshot.may("stock.write") == true && count?.isOpen == true
        Page {
            if let count {
                Card {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("\(count.code) \(count.locationName)").font(.nx(.title3, .semibold))
                        ProgressView(value: Double(count.counted), total: Double(max(count.items.count, 1))) { Text(L("count.progress", count.counted, count.items.count)).font(.nx(.caption)) }
                    }
                    if count.status == "posted" { StatusLabel(L("stock.posted"), symbol: "checkmark.seal", color: Theme.good) }
                }
                if counting.isOffline { Card { Label(L("count.offline"), icon: "wifi.slash").foregroundStyle(Theme.wait) } }
                if counting.waiting > 0 { Card { Label(L("order.pending", counting.waiting), icon: "arrow.triangle.2.circlepath").foregroundStyle(Theme.wait) } }
                if writes { Card { Text(L("stock.scanHint")).font(.nx(.footnote)).foregroundStyle(Theme.muted) } }
                Card(L("stock.items")) {
                    ForEach(count.items.filter { search.isEmpty || [$0.productName, $0.productNumber, $0.serial ?? "", $0.batch ?? ""].contains { $0.localizedStandardContains(search) } }) { item in if writes { Button { sheet = .item(item) } label: { StockCountRowView(item: item) }.buttonStyle(RowStyle()) } else { StockCountRowView(item: item) } }
                }
                if writes {
                    Card {
                        Button(L("stock.post"), icon: "checkmark.seal") { asksForPost = true }.act(.good).disabled(count.counted < count.items.count || count.needsReason > 0)
                        Button(L("count.cancel"), icon: "xmark.circle", role: .destructive) { asksForCancel = true }.act(.bad)
                    } header: { Text(L("count.finish")) } footer: { Text(count.needsReason > 0 ? L("stock.reasons", count.needsReason) : L("stock.postHint")) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .floatingAction(L("stock.scan"), icon: "qrcode.viewfinder", isShown: writes) { sheet = .scan }
        .search($search, prompt: L("material.search"))
        .screen(count?.number ?? L("stock.counts"))
        .task { await reload() }
        .refreshable { await reload() }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .scan: StockScanView(counting: counting)
            case .item(let item): StockItemView(counting: counting, item: item)
            }
        }
        .ask(L("stock.postTitle"), isPresented: $asksForPost) {
            Button(L("stock.post")) { Task { _ = await model.attempt { try await counting.post() } } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("stock.postText")) }
        .ask(L("count.cancel"), isPresented: $asksForCancel) {
            Button(L("count.cancelAction"), role: .destructive) { Task { _ = await model.attempt { try await counting.cancel() } } }
            Button(L("action.cancel"), role: .cancel) {}
        }
    }
    private func reload() async { _ = await model.attempt { try await counting.load() } }
}

private struct StockCountRowView: View {
    let item: StockCount.Item
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(item.productName).foregroundStyle(Theme.ink)
            Text([item.productNumber, item.serial ?? "", item.batch ?? "", L("stock.state.\(item.state)"), item.ownerName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
            if let counted = item.counted {
                if item.differs, let expected = item.expected { StatusLabel(L("stock.differs", Quantity.display(counted), Quantity.display(expected), item.unit), symbol: "exclamationmark.triangle", color: Theme.wait) }
                else { StatusLabel(L("stock.counted", Quantity.display(counted), item.unit), symbol: "checkmark.circle", color: Theme.good) }
                if item.differs { Text(item.reason.isEmpty ? L("stock.reasonMissing") : item.reason).font(.nx(.caption)).foregroundStyle(item.reason.isEmpty ? Theme.bad : Theme.muted) }
            } else { StatusLabel(L("count.result.open"), symbol: "circle", color: Theme.muted) }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct StockScanView: View {
    let counting: StockCountModel
    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScannerPanel(isContinuous: true) { text in Task { await counting.scan(text) } }
                Page {
                    if !counting.choice.isEmpty {
                        Card(L("stock.which")) {
                            ForEach(counting.choice) { item in
                                Button { counting.choice = []; counting.add(item) } label: { StockCountRowView(item: item) }.buttonStyle(RowStyle())
                            }
                        }
                    }
                    if counting.isOffline { Card { Label(L("count.offline"), icon: "wifi.slash").foregroundStyle(Theme.wait) } }
                    Card { if counting.lines.isEmpty { Text(L("stock.scanHint")).foregroundStyle(Theme.muted) }; ScanLines(lines: counting.lines) } header: { Text(L("scan.log")) }
                }
            }
            .screen(counting.count.map { L("count.progress", $0.counted, $0.items.count) } ?? L("stock.scan"), leading: .none) { DoneButton() }
            .scanFeedback(counting.lines)
        }
        .environment(\.tabSpace, 0)
    }
}

private struct StockItemView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var quantity: String
    @State private var reason: String
    private let counting: StockCountModel
    private let item: StockCount.Item

    init(counting: StockCountModel, item: StockCount.Item) {
        (self.counting, self.item) = (counting, item)
        _quantity = State(initialValue: item.counted.map { Quantity.display($0) } ?? "")
        _reason = State(initialValue: item.reason)
    }
    var body: some View {
        Page {
            Card { StockCountRowView(item: item) }
            Card {
                Field("\(L("material.quantity")) (\(item.unit))", text: $quantity).keyboardType(.decimalPad)
                Field(L("material.reason"), text: $reason)
            } footer: { Text(L("stock.reasonHint")) }
            if item.counted != nil { Card { Button(L("stock.recount"), role: .destructive) { Task { await save(nil) } }.act(.bad) } }
        }
        .sheetActions(L("stock.count"), isValid: !quantity.isEmpty) { await save(quantity) }
    }
    private func save(_ quantity: String?) async {
        if await model.attempt({ try counting.set(item, quantity, reason: quantity == nil ? "" : reason) }) { dismiss() }
    }
}
