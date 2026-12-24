import NexoraCore
import SwiftUI

/// Bestand suchen: scannen oder nach Namen und Nummer
struct StockView: View {
    @State private var opened: Route?
    var body: some View {
        List { ProductPicker { opened = .product($0.id) } }
            .navigationTitle(L("stock.search"))
            .navigationDestination(item: $opened) { RouteView(route: $0) }
    }
}

struct ProductView: View {
    @Environment(AppModel.self) private var model
    @State private var moving: StockProduct.Balance?
    @State private var reservations: [StockProduct.Reservation] = []
    let id: ObjectID

    var body: some View {
        LocalView(local: model.workspace?.product(id)) { try await model.api.stockProduct(id) } content: { p in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(p.name).font(.title3.bold())
                        if !p.manufacturer.isEmpty { Text([p.manufacturer, p.manufacturerNumber].filter { !$0.isEmpty }.joined(separator: " · ")).foregroundStyle(Color.secondary) }
                    }
                    if let waiting = model.workspace?.operations(for: id).count, waiting > 0 { Label(L("order.pending", waiting), systemImage: "arrow.triangle.2.circlepath").font(.subheadline).foregroundStyle(Theme.wait) }
                    LabeledContent(L("stock.available"), value: amount(p.available, p))
                    if p.reserved != "0" { LabeledContent(L("material.reserved"), value: amount(p.reserved, p)) }
                    if p.onOrder != "0" { LabeledContent(L("stock.onOrder"), value: amount(p.onOrder, p)) }
                    if p.shortage { StatusLabel(L("stock.shortage", Quantity.display(p.minimumStock ?? "0"), p.unit), symbol: "exclamationmark.triangle", color: Theme.wait) }
                }
                Section(L("stock.balances")) {
                    if p.balances.isEmpty { Text(L("stock.none")).foregroundStyle(Color.secondary) }
                    ForEach(p.balances) { b in
                        VStack(alignment: .leading, spacing: 4) {
                            LabeledContent("\(b.code) \(b.name)", value: amount(b.quantity, p))
                            Text([L("stock.state.\(b.state)"), b.batch ?? "", b.ownerName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
                            if b.state != "reserved", model.workspace?.snapshot.may("stock.write") == true { Button(L("stock.move")) { moving = b }.buttonStyle(.bordered) }
                        }
                    }
                }
                if !reservations.isEmpty {
                    Section(L("material.reserved")) {
                        ForEach(reservations) { r in
                            VStack(alignment: .leading, spacing: 2) { LabeledContent(r.partner, value: amount(r.quantity, p)); Text("\(r.document) · \(r.code)").font(.caption).foregroundStyle(Color.secondary) }.accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .navigationTitle(p.number)
            .navigationBarTitleDisplayMode(.inline)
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
        Form {
            LabeledContent(L("material.product"), value: product.name)
            LabeledContent(L("stock.from"), value: "\(from.code) \(from.name)")
            Picker(L("stock.to"), selection: $target) { Text(L("capture.choose")).tag(""); ForEach((model.workspace?.snapshot.locations ?? []).filter { $0.id != from.locationId }) { Text("\($0.code) \($0.name)").tag($0.id) } }
            if product.tracking == .serial {
                Section(L("material.serials")) {
                    ForEach(serials.indices, id: \.self) { i in TextField(L("material.serial"), text: $serials[i]).textInputAutocapitalization(.characters).autocorrectionDisabled() }
                    Button(L("material.addSerial"), systemImage: "plus") { serials.append("") }
                    Button(L("repair.scanSerial"), systemImage: "barcode.viewfinder") { isScanning = true }
                }
            } else { HStack { Text("\(L("material.quantity")) (\(product.unit))"); TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad).multilineTextAlignment(.trailing) } }
            Field(L("material.reason"), text: $reason)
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
        LocalView(local: model.workspace?.serial(id), prefersServer: model.state.open.allSatisfy { !$0.movesStock }) { try await model.api.serial(id) } content: { s in
            List {
                Section {
                    Text(s.productName).font(.title3.bold())
                    LabeledContent(L("material.serial"), value: s.number)
                    LabeledContent(L("field.Status"), value: L("serial.status.\(s.status)"))
                    if let code = s.locationCode { LabeledContent(L("material.location"), value: "\(code) \(s.locationName ?? "")") }
                    if let partner = s.partnerName { LabeledContent(L("capture.choosePartner"), value: partner) }
                    if let day = s.warrantyUntil { LabeledContent(L("device.warranty"), value: Format.day(iso: day)) }
                }
                Section {
                    NavigationLink(value: Route.product(s.productId)) { Label(L("material.product"), systemImage: "shippingbox") }
                    if let ci = s.ciId { NavigationLink(value: Route.device(ci)) { Label(L("hit.asset"), systemImage: "desktopcomputer") } }
                }
                if !s.movements.isEmpty {
                    Section(L("repair.history")) {
                        ForEach(s.movements.reversed()) { m in
                            VStack(alignment: .leading, spacing: 2) { Text([m.from ?? "", m.to ?? ""].filter { !$0.isEmpty }.joined(separator: " → ")); Text([Format.dateTime(m.createdAt), m.documentNumber ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary) }
                                .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .navigationTitle(s.number)
            .navigationBarTitleDisplayMode(.inline)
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
            List {
                if model.workspace?.snapshot.may("stock.write") == true { Section { Button(L("stock.startCount"), systemImage: "plus") { isStarting = true } } }
                if rows.isEmpty { ContentUnavailableView(L("inventory.none"), systemImage: "list.number") }
                ForEach([true, false], id: \.self) { isOpen in
                    let some = rows.filter { ($0.status == "open") == isOpen }
                    if !some.isEmpty { Section(L(isOpen ? "inventory.open" : "inventory.done")) { ForEach(some) { row($0) } } }
                }
            }
        }
        .navigationTitle(L("stock.counts"))
        .navigationDestination(item: $opened) { RouteView(route: $0) }
        .sheet(isPresented: $isStarting) { StartStockCountView(location: location) { opened = .stockCount($0) } }
    }
    /// Ohne Verbindung die Listen, die schon einmal geöffnet waren
    private func rows() async throws -> [StockCountRow] {
        do { return try await model.api.stockCounts() } catch ClientError.offline where !model.savedStockCounts.isEmpty { return model.savedStockCounts }
    }
    private func row(_ count: StockCountRow) -> some View {
        NavigationLink(value: Route.stockCount(count.id)) {
            VStack(alignment: .leading, spacing: 4) {
                Text("\(count.locationCode) \(count.locationName)").font(.headline)
                Text("\(count.number) · \(Format.day(iso: count.countDay))").font(.subheadline).foregroundStyle(Color.secondary)
                if count.status == "cancelled" { StatusLabel(L("count.cancelled"), symbol: "xmark.circle", color: .secondary) } else { Text(L("count.progress", count.counted, count.items)).font(.caption) }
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
        Form {
            Picker(L("material.location"), selection: $location) { Text(L("capture.choose")).tag(""); ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) \($0.name)").tag($0.id) } }
            Section { Toggle(L("stock.blind"), isOn: $isBlind) } footer: { Text(L("stock.blindHint")) }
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
        List {
            if let count {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("\(count.code) \(count.locationName)").font(.title3.bold())
                        ProgressView(value: Double(count.counted), total: Double(max(count.items.count, 1))) { Text(L("count.progress", count.counted, count.items.count)).font(.caption) }
                    }
                    if count.status == "posted" { StatusLabel(L("stock.posted"), symbol: "checkmark.seal", color: Theme.good) }
                }
                if counting.isOffline { Section { Label(L("count.offline"), systemImage: "wifi.slash").foregroundStyle(Theme.wait) } }
                if counting.waiting > 0 { Section { Label(L("order.pending", counting.waiting), systemImage: "arrow.triangle.2.circlepath").foregroundStyle(Theme.wait) } }
                if writes { Section { Button { sheet = .scan } label: { Label(L("stock.scan"), systemImage: "qrcode.viewfinder").labelStyle(.compact).frame(maxWidth: .infinity) }.prominent().controlSize(.large) } footer: { Text(L("stock.scanHint")) } }
                Section(L("stock.items")) {
                    ForEach(count.items.filter { search.isEmpty || [$0.productName, $0.productNumber, $0.serial ?? "", $0.batch ?? ""].contains { $0.localizedStandardContains(search) } }) { item in if writes { Button { sheet = .item(item) } label: { StockCountRowView(item: item) } } else { StockCountRowView(item: item) } }
                }
                if writes {
                    Section {
                        Button(L("stock.post"), systemImage: "checkmark.seal") { asksForPost = true }.disabled(count.counted < count.items.count || count.needsReason > 0)
                        Button(L("count.cancel"), systemImage: "xmark.circle", role: .destructive) { asksForCancel = true }
                    } header: { Text(L("count.finish")) } footer: { Text(count.needsReason > 0 ? L("stock.reasons", count.needsReason) : L("stock.postHint")) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .searchable(text: $search, prompt: Text(L("material.search")))
        .navigationTitle(count?.number ?? L("stock.counts"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .refreshable { await reload() }
        .toolbarBackground(.visible, for: .tabBar)
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .scan: StockScanView(counting: counting)
            case .item(let item): StockItemView(counting: counting, item: item)
            }
        }
        .confirmationDialog(L("stock.postTitle"), isPresented: $asksForPost, titleVisibility: .visible) {
            Button(L("stock.post")) { Task { _ = await model.attempt { try await counting.post() } } }
            Button(L("action.cancel"), role: .cancel) {}
        } message: { Text(L("stock.postText")) }
        .confirmationDialog(L("count.cancel"), isPresented: $asksForCancel, titleVisibility: .visible) {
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
            Text(item.productName).foregroundStyle(Color.primary)
            Text([item.productNumber, item.serial ?? "", item.batch ?? "", L("stock.state.\(item.state)"), item.ownerName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
            if let counted = item.counted {
                if item.differs, let expected = item.expected { StatusLabel(L("stock.differs", Quantity.display(counted), Quantity.display(expected), item.unit), symbol: "exclamationmark.triangle", color: Theme.wait) }
                else { StatusLabel(L("stock.counted", Quantity.display(counted), item.unit), symbol: "checkmark.circle", color: Theme.good) }
                if item.differs { Text(item.reason.isEmpty ? L("stock.reasonMissing") : item.reason).font(.caption).foregroundStyle(item.reason.isEmpty ? Theme.bad : .secondary) }
            } else { StatusLabel(L("count.result.open"), symbol: "circle", color: .secondary) }
        }
        .accessibilityElement(children: .combine)
    }
}

private struct StockScanView: View {
    @Environment(\.dismiss) private var dismiss
    let counting: StockCountModel
    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScannerPanel(isContinuous: true) { text in Task { await counting.scan(text) } }
                List {
                    if !counting.choice.isEmpty {
                        Section(L("stock.which")) {
                            ForEach(counting.choice) { item in
                                Button { counting.choice = []; counting.add(item) } label: { StockCountRowView(item: item) }
                            }
                        }
                    }
                    if counting.isOffline { Section { Label(L("count.offline"), systemImage: "wifi.slash").foregroundStyle(Theme.wait) } }
                    Section { if counting.lines.isEmpty { Text(L("stock.scanHint")).foregroundStyle(Color.secondary) }; ScanLines(lines: counting.lines) } header: { Text(L("scan.log")) }
                }
            }
            .navigationTitle(counting.count.map { L("count.progress", $0.counted, $0.items.count) } ?? L("stock.scan"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("action.done")) { dismiss() } } }
            .noticeBanner()
            .scanFeedback(counting.lines)
        }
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
        Form {
            Section { StockCountRowView(item: item) }
            Section {
                HStack { Text("\(L("material.quantity")) (\(item.unit))"); TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
                Field(L("material.reason"), text: $reason)
            } footer: { Text(L("stock.reasonHint")) }
            if item.counted != nil { Section { Button(L("stock.recount"), role: .destructive) { Task { await save(nil) } } } }
        }
        .sheetActions(L("stock.count"), isValid: !quantity.isEmpty) { await save(quantity) }
    }
    private func save(_ quantity: String?) async {
        if await model.attempt({ try counting.set(item, quantity, reason: quantity == nil ? "" : reason) }) { dismiss() }
    }
}
