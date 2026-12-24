import NexoraCore
import SwiftUI

/// Material entnehmen: aus dem Fahrzeugbestand ohne Verbindung, per Code oder Suche mit Verbindung.
struct MaterialView: View {
    private struct Choice: Equatable { var productId: ObjectID; var name: String; var unit: String; var tracking: Tracking }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var choice: Choice?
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
    let order: Order

    var body: some View {
        Form {
            if let choice { details(choice) } else { selection }
        }
        .sheet(isPresented: $isScanning) { ScannerView { code in Task { await scanned(code) } } }
        .sheetActions(L("material.take"), isValid: choice != nil && !location.isEmpty) { await save() }
    }

    @ViewBuilder private func details(_ choice: Choice) -> some View {
        Section {
            LabeledContent(L("material.product"), value: choice.name)
            Button(L("material.other")) { self.choice = nil }
        }
        Section {
            Picker(L("material.location"), selection: $location) { ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) \($0.name)").tag($0.id) } }
            if choice.tracking != .serial {
                HStack { Text("\(L("material.quantity")) (\(choice.unit))"); TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
            }
            if choice.tracking == .batch { TextField(L("material.batch"), text: $batch) }
        }
        if choice.tracking == .serial {
            Section(L("material.serials")) {
                ForEach(serials.indices, id: \.self) { i in
                    TextField(L("material.serial"), text: Binding(get: { serials.indices.contains(i) ? serials[i] : "" }, set: { if serials.indices.contains(i) { serials[i] = $0 } }))
                        .textInputAutocapitalization(.characters).autocorrectionDisabled()
                }
                Button(L("material.addSerial"), systemImage: "plus") { serials.append("") }
                Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true }
            }
        }
        Section {
            Picker(L("material.kind"), selection: $kind) { ForEach(Withdrawal.Kind.allCases, id: \.self) { Text(L("material.kind.\($0.rawValue)")).tag($0) } }
            TextField(L("material.reason"), text: $reason)
        } footer: { if kind != .service { Text(L("material.reasonHint")) } }
    }

    @ViewBuilder private var selection: some View {
        let stock = (model.workspace?.snapshot.stock ?? []).filter { (Quantity.decimal($0.quantity) ?? 0) > 0 }
        Section { Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true } }
        if !order.reservations.isEmpty {
            Section(L("material.reserved")) { ForEach(order.reservations) { r in Button("\(Quantity.display(r.quantity)) \(r.unit) \(r.productName)") { choose(r) } } }
        }
        Section(L("material.own")) {
            if stock.isEmpty { Text(L("material.noStock")).foregroundStyle(.secondary) }
            ForEach(stock) { s in Button { choose(s) } label: { LabeledContent(s.name, value: "\(Quantity.display(s.quantity)) \(s.unit)") } }
        }
        Section {
            TextField(L("material.search"), text: $search).submitLabel(.search).onSubmit(find)
            if isSearching { ProgressView().accessibilityLabel(L("state.loading")) }
            ForEach(found) { p in Button("\(p.number) \(p.name)") { select(Choice(productId: p.id, name: p.name, unit: p.unit, tracking: p.tracking)) } }
        } header: { Text(L("material.search")) } footer: { Text(L("state.needsConnection")) }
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

    private func select(_ new: Choice, at place: ObjectID? = nil) {
        choice = new
        location = place ?? model.workspace?.snapshot.locations.first?.id ?? ""
    }
    private func choose(_ s: StockLine) { select(Choice(productId: s.productId, name: s.name, unit: s.unit, tracking: s.tracking), at: s.locationId) }
    private func choose(_ r: Reservation) {
        select(Choice(productId: r.productId, name: r.productName, unit: r.unit, tracking: r.tracking), at: r.locationId)
        quantity = r.quantity
        if let serial = r.serial { serials = [serial] }
    }
    private func find() {
        guard search.count >= 2 else { return }
        isSearching = true
        Task {
            do { found = try await model.api.searchProducts(search) } catch { model.notice = Notice(error) }
            isSearching = false
        }
    }

    private func scanned(_ code: ScannedCode) async {
        if case .number(let number) = code, choice?.tracking == .serial { addSerial(number); return }
        do {
            let text: String
            switch code {
            case .number(let value), .serial(let value), .asset(let value): text = value
            }
            guard let hit = try await model.api.find(code: text).first(where: { $0.type == .serial || $0.type == .product }) else { model.notice = .key("scan.unknown"); return }
            if hit.type == .serial, choice != nil { addSerial(hit.number); return }
            // Der Treffer nennt den Artikel; Einheit und Art der Verfolgung stehen am Artikel selbst
            let products = try await model.api.searchProducts(hit.type == .product ? hit.number : hit.name)
            guard let product = products.first(where: { hit.type == .product ? $0.id == hit.id : $0.name == hit.name }) else { model.notice = .key("scan.unknown"); return }
            select(Choice(productId: product.id, name: product.name, unit: product.unit, tracking: product.tracking))
            if hit.type == .serial { addSerial(hit.number) }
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
        Form {
            LabeledContent(L("material.product"), value: movement.productName)
            if let serial = movement.serial { LabeledContent(L("material.serial"), value: serial) } else { TextField(L("material.quantity"), text: $quantity).keyboardType(.decimalPad) }
            Picker(L("material.location"), selection: $location) { ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) \($0.name)").tag($0.id) } }
            Picker(L("material.condition"), selection: $condition) { ForEach(MaterialReturn.Condition.allCases, id: \.self) { Text(L("condition.\($0.rawValue)")).tag($0) } }
            TextField(L("material.reason"), text: $reason)
        }
        .sheetActions(L("material.return"), isValid: !location.isEmpty) {
            let (order, movement, quantity, location, condition, reason) = (order, movement, quantity, location, condition, reason)
            if await model.perform({ w, now in try w.giveBack(order: order, movement: movement, quantity: quantity, location: location, condition: condition, reason: reason, at: now) }) != nil { dismiss() }
        }
    }
}
