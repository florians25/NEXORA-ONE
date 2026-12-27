import NexoraCore
import SwiftUI

// ── Voranschlag schreiben ──

/// Vorschlag aus erfasster Zeit, geplanten Teilen und Kosten; jede Zeile lässt sich ändern. Mit dem Ausstellen steht die Fassung fest.
struct WriteEstimateView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var items: [EstimateItem]?
    @State private var note = ""
    let repairID: ObjectID
    let version: Int
    let done: @MainActor () async -> Void

    var body: some View {
        Form {
            if items == nil { ProgressView().accessibilityLabel(L("state.loading")) }
            ForEach(Binding(get: { items ?? [] }, set: { items = $0 })) { $item in
                Section {
                    Field(L("estimate.item"), text: $item.name)
                    HStack {
                        number(L("material.quantity"), $item.quantity)
                        Text(item.unit).foregroundStyle(.secondary)
                    }
                    number(L("estimate.unitPrice"), $item.unitPrice)
                    HStack {
                        Text(item.net.map { Format.euro("\($0)") } ?? "–").monospacedDigit()
                        Spacer()
                        Button(L("estimate.remove"), role: .destructive) { items?.removeAll { $0.id == item.id } }.buttonStyle(.borderless)
                    }
                }
            }
            if let items {
                Section { Button(L("estimate.addItem"), systemImage: "plus") { self.items?.append(EstimateItem(unit: L("unit.piece"))) } }
                Section {
                    LabeledContent(L("estimate.net"), value: Format.euro("\(items.compactMap(\.net).reduce(0, +))")).bold()
                    Field(L("estimate.note"), text: $note, axis: .vertical).lineLimit(1...4)
                } footer: { Text(L("estimate.writeHint")) }
            }
        }
        .task { if items == nil { _ = await model.attempt { items = try await model.api.estimateDraft(of: repairID) } } }
        .sheetActions(L("estimate.title"), confirm: L("estimate.issue"), isValid: items?.isEmpty == false && items?.allSatisfy(\.isComplete) == true) {
            guard let items else { return }
            guard await model.attempt({ try await model.api.issueEstimate(of: repairID, version: version, items: items, note: note.trimmingCharacters(in: .whitespacesAndNewlines)) }) else { return }
            dismiss()
            await done()
        }
    }
    private func number(_ title: String, _ value: Binding<String>) -> some View {
        HStack { Text(title); TextField(title, text: value).keyboardType(.decimalPad).multilineTextAlignment(.trailing) }
    }
}

// ── Herstellervorgänge ──

struct RmasView: View {
    private struct Move: Identifiable { let rma: Rma; let to: String; var id: String { rma.id + to } }
    @Environment(AppModel.self) private var model
    @State private var isOpening = false
    @State private var move: Move?
    let repairID: ObjectID
    let isOpen: Bool

    var body: some View {
        RemoteView { try await model.api.desk(of: repairID) } content: { desk, reload in
            let refresh: @MainActor () async -> Void = { await reload(); await model.sync() }
            List {
                if desk.rmas.isEmpty { Section { Text(L("rma.none")).foregroundStyle(.secondary) } }
                ForEach(desk.rmas) { row($0) }
                if isOpen { Section { Button(L("rma.new"), systemImage: "plus") { isOpening = true } } }
            }
            .sheet(isPresented: $isOpening) { NewRmaView(repairID: repairID, done: refresh) }
            .sheet(item: $move) { RmaStepView(rma: $0.rma, to: $0.to, done: refresh) }
        }
        .navigationTitle(L("rma.title"))
        .navigationBarTitleDisplayMode(.inline)
    }
    private func row(_ r: Rma) -> some View {
        Section(r.itemName) {
            StatusLabel(L("rma.status.\(r.status)"), symbol: r.status == "closed" ? "checkmark.seal" : ["rejected", "cancelled"].contains(r.status) ? "xmark.circle" : "shippingbox", color: r.status == "closed" ? Theme.good : ["rejected", "cancelled"].contains(r.status) ? .secondary : Theme.wait)
            LabeledContent(L("rma.supplier"), value: r.supplierName)
            if !r.rmaNumber.isEmpty { LabeledContent(L("rma.number"), value: r.rmaNumber) }
            if !r.trackingNumber.isEmpty { LabeledContent(L("handover.tracking"), value: [r.carrier, r.trackingNumber].filter { !$0.isEmpty }.joined(separator: " ")) }
            if let day = r.shippedOn { LabeledContent(L("rma.shippedOn"), value: Format.day(iso: day)) }
            Text(r.reason).font(.subheadline)
            NavigationLink { DocumentView(title: L("rma.paper")) { try await model.api.rmaPaper(r.id) } } label: { Label(L("rma.paper"), systemImage: "doc.text") }
            if model.workspace?.snapshot.may("repair.write") == true, !r.transitions.isEmpty {
                Menu(L("rma.next")) { ForEach(r.transitions, id: \.self) { to in Button(L("rma.step.\(to)")) { move = Move(rma: r, to: to) } } }
            }
        }
    }
}

private struct NewRmaView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft: RmaDraft?
    @State private var supplier: Partner?
    @State private var reason = ""
    let repairID: ObjectID
    let done: @MainActor () async -> Void

    var body: some View {
        Form {
            if let draft {
                Section { NavigationLink { SupplierPicker(selection: $supplier) } label: { LabeledContent(L("rma.supplier"), value: supplier?.name ?? L("capture.choose")) } }
                Section {
                    Field(L("rma.item"), text: Binding(get: { draft.itemName }, set: { self.draft?.itemName = $0 }))
                    Field(L("asset.serial"), text: Binding(get: { draft.serialNumber }, set: { self.draft?.serialNumber = $0 })).textInputAutocapitalization(.characters).autocorrectionDisabled()
                    Field(L("rma.reason"), text: $reason, axis: .vertical).lineLimit(2...8)
                } footer: { Text(L("rma.newHint")) }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .task { if draft == nil { _ = await model.attempt { draft = try await model.api.rmaDraft(of: repairID) } } }
        .sheetActions(L("rma.new"), isValid: supplier != nil && [reason, draft?.itemName ?? ""].allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
            guard let draft, let supplier, await model.attempt({ try await model.api.openRma(for: repairID, supplier: supplier.id, draft: draft, reason: reason) }) else { return }
            dismiss()
            await done()
        }
    }
}

private struct SupplierPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Binding var selection: Partner?
    @State private var found: [Partner]?
    @State private var search = ""

    var body: some View {
        List {
            if let found {
                if found.isEmpty { Text(L("rma.noSupplier")).foregroundStyle(.secondary) }
                ForEach(found) { p in
                    Button { selection = p; dismiss() } label: { VStack(alignment: .leading) { Text(p.name); Text(p.number).font(.caption).foregroundStyle(.secondary) } }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .searchable(text: $search, prompt: Text(L("partner.search")))
        .onSubmit(of: .search) { Task { await load() } }
        .task { await load() }
        .navigationTitle(L("rma.supplier"))
        .noticeBanner()
    }
    private func load() async {
        let text = search
        _ = await model.attempt { found = try await model.api.suppliers(text) }
        found = found ?? []
    }
}

private struct RmaStepView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var step: RmaStep
    private let rma: Rma
    private let done: @MainActor () async -> Void

    init(rma: Rma, to: String, done: @escaping @MainActor () async -> Void) {
        (self.rma, self.done) = (rma, done)
        _step = State(initialValue: RmaStep(rma, to: to))
    }
    var body: some View {
        Form {
            Section {
                LabeledContent(rma.itemName, value: rma.supplierName)
                if step.needsNumber { Field(L("rma.number"), text: $step.rmaNumber).autocorrectionDisabled() }
                if step.status == "shipped" {
                    Field(L("rma.carrier"), text: $step.carrier)
                    Field(L("handover.tracking"), text: $step.trackingNumber).autocorrectionDisabled()
                }
                if step.closes {
                    Picker(L("rma.reaction"), selection: $step.reaction) { choices(["repaired", "replaced", "rejected", "quoted"], "rma.reaction") }
                    if step.reaction == "replaced" { Field(L("rma.replacementSerial"), text: $step.replacementSerial).textInputAutocapitalization(.characters).autocorrectionDisabled() }
                    Picker(L("rma.costBearer"), selection: $step.costBearer) { choices(["supplier", "own", "customer"], "rma.costBearer") }
                }
                if step.closes || step.status == "rejected" { Field(L("rma.costNote"), text: $step.costNote, axis: .vertical).lineLimit(1...5) }
            } footer: { if step.status == "shipped" { Text(L("rma.shippedHint")) } else if step.closes { Text(L("rma.creditHint")) } }
        }
        .sheetActions(L("rma.step.\(step.status)"), isValid: step.isComplete) {
            guard await model.attempt({ try await model.api.advance(rma, step) }) else { return }
            dismiss()
            await done()
        }
    }
    private func choices(_ values: [String], _ prefix: String) -> some View {
        Group { Text(L("capture.choose")).tag(""); ForEach(values, id: \.self) { Text(L("\(prefix).\($0)")).tag($0) } }
    }
}

// ── Leihgeräte ──

struct LoansView: View {
    @Environment(AppModel.self) private var model
    @State private var isLending = false
    @State private var returning: Loan?
    let repairID: ObjectID
    let isOpen: Bool

    var body: some View {
        let moves = model.workspace?.snapshot.may("repair.write") == true && model.workspace?.snapshot.may("stock.write") == true
        RemoteView { try await model.api.desk(of: repairID) } content: { desk, reload in
            let refresh: @MainActor () async -> Void = { await reload(); await model.sync() }
            List {
                if desk.loans.isEmpty { Section { Text(L("loan.none")).foregroundStyle(.secondary) } }
                ForEach(desk.loans) { l in
                    Section(l.productName) {
                        if let day = l.returnedOn { StatusLabel(L("loan.returned", Format.day(iso: day)), symbol: "checkmark.circle", color: Theme.good) }
                        else { StatusLabel(L(l.overdue ? "loan.overdue" : "loan.due", Format.day(iso: l.dueOn)), symbol: "clock", color: l.overdue ? Theme.bad : Theme.wait) }
                        LabeledContent(L("asset.serial"), value: l.serial)
                        if !l.accessories.isEmpty { LabeledContent(L("repair.accessories"), value: l.accessories) }
                        NavigationLink { DocumentView(title: L("loan.paper")) { try await model.api.loanPaper(l.id) } } label: { Label(L("loan.paper"), systemImage: "doc.text") }
                        if moves, l.returnedOn == nil { Button(L("loan.takeBack"), systemImage: "arrow.uturn.backward") { returning = l } }
                    }
                }
                if moves, isOpen { Section { Button(L("loan.new"), systemImage: "plus") { isLending = true } } }
            }
            .sheet(isPresented: $isLending) { LendView(repairID: repairID, done: refresh) }
            .sheet(item: $returning) { TakeBackView(loan: $0, done: refresh) }
        }
        .navigationTitle(L("loan.title"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct LendView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Einmal je Blatt: Nach einer verlorenen Antwort geht das Gerät nicht ein zweites Mal hinaus
    @State private var operation = UUID().uuidString.lowercased()
    @State private var serial = ""
    @State private var due = Calendar.current.date(byAdding: .day, value: 14, to: Date()) ?? Date()
    @State private var condition = ""
    @State private var accessories = ""
    @State private var isScanning = false
    let repairID: ObjectID
    let done: @MainActor () async -> Void

    var body: some View {
        Form {
            Section {
                Field(L("asset.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Button(L("repair.scanSerial"), systemImage: "barcode.viewfinder") { isScanning = true }
                DatePicker(L("loan.dueOn"), selection: $due, in: Date()..., displayedComponents: .date)
                Field(L("repair.condition"), text: $condition, axis: .vertical).lineLimit(1...4)
                Field(L("repair.accessories"), text: $accessories, axis: .vertical).lineLimit(1...4)
            } footer: { Text(L("loan.newHint")) }
        }
        .onChange(of: [serial, condition, accessories, "\(due)"]) { operation = UUID().uuidString.lowercased() }
        .sheet(isPresented: $isScanning) {
            ScannerView { code in
                if case .number(let text) = code { serial = text } else { Task { _ = await model.attempt { serial = try await model.material(code)?.serial ?? serial } } }
            }
        }
        .sheetActions(L("loan.new"), isValid: !serial.trimmingCharacters(in: .whitespaces).isEmpty) {
            let day = model.workspace?.day(of: due) ?? ""
            guard await model.attempt({ try await model.api.lend(for: repairID, operation: operation, serial: serial, dueOn: day, condition: condition, accessories: accessories) }) else { return }
            dismiss()
            await done()
        }
    }
}

private struct TakeBackView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var operation = UUID().uuidString.lowercased()
    @State private var location = ""
    @State private var state = "available"
    @State private var condition = ""
    let loan: Loan
    let done: @MainActor () async -> Void

    var body: some View {
        Form {
            Section {
                LabeledContent(loan.productName, value: loan.serial)
                Picker(L("material.location"), selection: $location) {
                    Text(L("capture.choose")).tag("")
                    ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) · \($0.name)").tag($0.id) }
                }
                Picker(L("material.condition"), selection: $state) { ForEach(["available", "blocked", "defective"], id: \.self) { Text(L("stock.state.\($0)")).tag($0) } }
                Field(L("loan.conditionIn"), text: $condition, axis: .vertical).lineLimit(1...4)
            }
        }
        .onChange(of: [location, state, condition]) { operation = UUID().uuidString.lowercased() }
        .sheetActions(L("loan.takeBack"), isValid: !location.isEmpty) {
            guard await model.attempt({ try await model.api.takeBack(loan, operation: operation, location: location, state: state, condition: condition) }) else { return }
            dismiss()
            await done()
        }
    }
}
