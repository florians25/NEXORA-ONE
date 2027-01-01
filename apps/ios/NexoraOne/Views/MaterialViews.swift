import NexoraCore
import SwiftUI

/// Material entnehmen: aus dem Fahrzeugbestand ohne Verbindung, per Code oder Suche mit Verbindung.
struct MaterialView: View {
    private struct Picked: Equatable { var productId: ObjectID; var name: String; var unit: String; var tracking: Tracking }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var choice: Picked?
    @State private var location = ""
    @State private var quantity = "1"
    @State private var serials: [String] = [""]
    @State private var batch = ""
    @State private var kind = Withdrawal.Kind.service
    @State private var reason = ""
    @State private var search = ""
    @State private var found: [Product] = []
    @State private var isSearching = false
    @State private var isScanning = false
    private let order: Order

    /// `hit`: eben gescannter Artikel, zu dem noch Angaben fehlen
    init(order: Order, hit: MaterialHit? = nil) {
        self.order = order
        guard let hit else { return }
        _choice = State(initialValue: Picked(productId: hit.product.id, name: hit.product.name, unit: hit.product.unit, tracking: hit.product.tracking))
        _location = State(initialValue: hit.locationId ?? "")
        if let serial = hit.serial { _serials = State(initialValue: [serial]) }
    }

    var body: some View {
        Page {
            if let choice { details(choice) } else { selection }
        }
        .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code) } } }
        .onAppear { if choice != nil, location.isEmpty { location = model.workspace?.snapshot.locations.first?.id ?? "" } }
        .sheetActions(L("material.take"), isValid: choice != nil && !location.isEmpty) { await save() }
    }

    @ViewBuilder private func details(_ choice: Picked) -> some View {
        Card {
            LabeledContent(L("material.product"), value: choice.name)
            Button(L("material.other")) { self.choice = nil }.act()
        }
        Card {
            Choice(L("material.location"), selection: $location) { ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) \($0.name)").tag($0.id) } }
            if choice.tracking != .serial {
                Field("\(L("material.quantity")) (\(choice.unit))", text: $quantity).keyboardType(.decimalPad)
            }
            if choice.tracking == .batch { Field(L("material.batch"), text: $batch) }
        }
        if choice.tracking == .serial {
            Card(L("material.serials")) {
                ForEach(serials.indices, id: \.self) { i in
                    TextField(L("material.serial"), text: Binding(get: { serials.indices.contains(i) ? serials[i] : "" }, set: { if serials.indices.contains(i) { serials[i] = $0 } }))
                        .textInputAutocapitalization(.characters).autocorrectionDisabled()
                }
                Button(L("material.addSerial"), icon: "plus") { serials.append("") }.act()
                Button(L("scan.action"), icon: "qrcode.viewfinder") { isScanning = true }.act(.scan)
            }
        }
        Card {
            Choice(L("material.kind"), selection: $kind) { ForEach(Withdrawal.Kind.allCases, id: \.self) { Text(L("material.kind.\($0.rawValue)")).tag($0) } }
            Field(L("material.reason"), text: $reason)
        } footer: { if kind != .service { Text(L("material.reasonHint")) } }
    }

    @ViewBuilder private var selection: some View {
        let stock = (model.workspace?.snapshot.stock ?? []).filter { (Quantity.decimal($0.quantity) ?? 0) > 0 }
        let known = model.workspace?.products(matching: search) ?? [], others = found.filter { hit in !known.contains { $0.id == hit.id } }
        Card { Button(L("scan.action"), icon: "qrcode.viewfinder") { isScanning = true }.act(.scan) }
        if !order.reservations.isEmpty {
            Card(L("material.reserved")) { ForEach(order.reservations) { r in Button("\(Quantity.display(r.quantity)) \(r.unit) \(r.productName)") { choose(r) }.buttonStyle(RowStyle()) } }
        }
        Card(L("material.own")) {
            if stock.isEmpty { Text(L("material.noStock")).foregroundStyle(Theme.muted) }
            ForEach(stock) { s in Button { choose(s) } label: { LabeledContent(s.name, value: "\(Quantity.display(s.quantity)) \(s.unit)") }.buttonStyle(RowStyle()) }
        }
        Card {
            TextField(L("material.search"), text: $search).submitLabel(.search).onSubmit(find)
            if isSearching { ProgressView().accessibilityLabel(L("state.loading")) }
            ForEach(known + others) { p in Button("\(p.number) \(p.name)") { select(Picked(productId: p.id, name: p.name, unit: p.unit, tracking: p.tracking)) }.buttonStyle(RowStyle()) }
        } header: { Text(L("material.search")) } footer: { Text(L("material.searchHint")) }
    }

    private func save() async {
        guard let choice else { return }
        let numbers = serials.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let amount = choice.tracking == .serial ? "\(numbers.count)" : quantity
        let (id, kind, location, batch, reason) = (order.id, kind, location, batch, reason)
        let (product, name, unit, tracking) = (choice.productId, choice.name, choice.unit, choice.tracking)
        let saved = await model.perform { w, now in
            try w.withdraw(order: id, kind: kind, product: product, name: name, unit: unit, tracking: tracking, quantity: amount, location: location, serials: numbers, batch: batch, reason: reason, at: now)
        }
        if saved != nil { dismiss() }
    }

    private func select(_ new: Picked, at place: ObjectID? = nil) {
        choice = new
        location = place ?? model.workspace?.snapshot.locations.first?.id ?? ""
    }
    private func choose(_ s: StockLine) { select(Picked(productId: s.productId, name: s.name, unit: s.unit, tracking: s.tracking), at: s.locationId) }
    private func choose(_ r: Reservation) {
        select(Picked(productId: r.productId, name: r.productName, unit: r.unit, tracking: r.tracking), at: r.locationId)
        quantity = r.quantity
        if let serial = r.serial { serials = [serial] }
    }
    private func find() {
        guard search.count >= 2 else { return }
        isSearching = true
        Task {
            do { found = try await model.api.searchProducts(search) } catch { if model.workspace?.products(matching: search).isEmpty != false { model.notice = Notice(error) } }
            isSearching = false
        }
    }

    private func scanned(_ code: ScannedCode) async {
        if case .number(let number) = code, choice?.tracking == .serial { addSerial(number); return }
        do {
            guard let hit = try await model.material(code) else { model.notice = .key("scan.unknown"); return }
            if choice == nil || hit.serial == nil { select(Picked(productId: hit.product.id, name: hit.product.name, unit: hit.product.unit, tracking: hit.product.tracking)) }
            if let serial = hit.serial { addSerial(serial) }
        } catch { model.notice = Notice(error) }
    }
    private func addSerial(_ number: String) {
        guard !serials.contains(where: { $0.lowercased() == number.lowercased() }) else { model.notice = .key("error.serialRepeated"); return }
        if let i = serials.firstIndex(where: \.isEmpty) { serials[i] = number } else { serials.append(number) }
    }
}

struct ReturnView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var quantity: String
    @State private var location: String
    @State private var condition = MaterialReturn.Condition.available
    @State private var reason = ""
    private let order: ObjectID
    private let movement: MaterialMovement

    init(order: ObjectID, movement: MaterialMovement) {
        self.order = order
        self.movement = movement
        _quantity = State(initialValue: "\(movement.returnable)")
        _location = State(initialValue: movement.locationId ?? "")
    }

    var body: some View {
        Page {
            Card {
            LabeledContent(L("material.product"), value: movement.productName)
            if let serial = movement.serial { LabeledContent(L("material.serial"), value: serial) } else { Field(L("material.quantity"), text: $quantity).keyboardType(.decimalPad) }
            Choice(L("material.location"), selection: $location) { ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) \($0.name)").tag($0.id) } }
            Choice(L("material.condition"), selection: $condition) { ForEach(MaterialReturn.Condition.allCases, id: \.self) { Text(L("condition.\($0.rawValue)")).tag($0) } }
            Field(L("material.reason"), text: $reason)
            }
        }
        .sheetActions(L("material.return"), isValid: !location.isEmpty) {
            let (order, movement, quantity, location, condition, reason) = (order, movement, quantity, location, condition, reason)
            if await model.perform({ w, now in try w.giveBack(order: order, movement: movement, quantity: quantity, location: location, condition: condition, reason: reason, at: now) }) != nil { dismiss() }
        }
    }
}
