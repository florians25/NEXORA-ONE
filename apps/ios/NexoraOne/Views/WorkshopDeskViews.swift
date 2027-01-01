import NexoraCore
import SwiftUI

// ── Voranschlag schreiben ──

/// Vorschlag aus erfasster Zeit, geplanten Teilen und Kosten; Menge und Preis lassen sich ändern, Bezeichnungen kommen aus dem Artikel. Mit dem Ausstellen steht die Fassung fest.
struct WriteEstimateView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var items: [EstimateItem]?
    @State private var note = ""
    /// Zeile, für die gerade ein Artikel gesucht wird; eine neue steht noch nicht in der Liste
    @State private var choosing: EstimateItem?
    let repairID: ObjectID
    let version: Int
    let done: @MainActor () async -> Void

    var body: some View {
        Page {
            if items == nil { ProgressView().accessibilityLabel(L("state.loading")).padding(24) }
            ForEach(Binding(get: { items ?? [] }, set: { items = $0 })) { $item in
                Card {
                    if item.productId == nil {
                        Text(L("estimate.missing", item.label)).foregroundStyle(Theme.wait)
                        Button(L("material.search"), icon: "magnifyingglass") { choosing = item }.actInline(.scan)
                    } else {
                        HStack(spacing: 10) {
                            Text(item.name).font(.nx(.headline)).frame(maxWidth: .infinity, alignment: .leading)
                            Button(L("material.other"), icon: "magnifyingglass") { choosing = item }.actInline(.scan)
                        }
                    }
                    HStack(spacing: 10) {
                        Field("\(L("material.quantity")) (\(item.unit))", text: $item.quantity).keyboardType(.decimalPad)
                        Field(L("estimate.unitPrice"), text: $item.unitPrice).keyboardType(.decimalPad)
                    }
                    HStack {
                        Text(item.net.map { Format.euro("\($0)") } ?? "–").monospacedDigit()
                        Spacer()
                        Button(L("estimate.remove"), icon: "trash", role: .destructive) { items?.removeAll { $0.id == item.id } }.actInline()
                    }
                }
            }
            if let items {
                Card { Button(L("estimate.addItem"), icon: "plus") { choosing = EstimateItem() }.act() }
                Card {
                    LabeledContent(L("estimate.net"), value: Format.euro("\(items.compactMap(\.net).reduce(0, +))")).bold()
                    Field(L("estimate.note"), text: $note, axis: .vertical).lineLimit(1...4)
                } footer: { Text(L("estimate.writeHint")) }
            }
        }
        .task { if items == nil { _ = await model.attempt { items = try await model.api.estimateDraft(of: repairID) } } }
        .sheet(item: $choosing) { line in
            EstimateProductView { product in
                choosing = nil
                Task { await take(product, for: line) }
            }
        }
        .sheetActions(L("estimate.title"), confirm: L("estimate.issue"), isValid: items?.isEmpty == false && items?.allSatisfy(\.isComplete) == true) {
            guard let items else { return }
            guard await model.attempt({ try await model.api.issueEstimate(of: repairID, version: version, items: items, note: note.trimmingCharacters(in: .whitespacesAndNewlines)) }) else { return }
            dismiss()
            await done()
        }
    }
    private func take(_ product: Product, for line: EstimateItem) async {
        _ = await model.attempt {
            let proposed = try await model.api.estimateItem(of: repairID, product: product.id)
            if let i = items?.firstIndex(where: { $0.id == line.id }) { items?[i].take(proposed) } else { items?.append(proposed) }
        }
    }
}

/// Artikel für eine Position des Voranschlags wählen
private struct EstimateProductView: View {
    @Environment(\.dismiss) private var dismiss
    let onPick: @MainActor (Product) -> Void

    var body: some View {
        NavigationStack {
            Page { ProductPicker(services: true, onPick: onPick) }
                .screen(L("material.search"), leading: .cancel)

        }
        .environment(\.tabSpace, 0)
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
            Page {
                if desk.rmas.isEmpty { Card { Text(L("rma.none")).foregroundStyle(Theme.muted) } }
                ForEach(desk.rmas) { row($0) }
                if isOpen { Card { Button(L("rma.new"), icon: "plus") { isOpening = true }.act() } }
            }
            .sheet(isPresented: $isOpening) { NewRmaView(repairID: repairID, done: refresh) }
            .sheet(item: $move) { RmaStepView(rma: $0.rma, to: $0.to, done: refresh) }
        }
        .screen(L("rma.title"))

    }
    private func row(_ r: Rma) -> some View {
        Card(r.itemName) {
            StatusLabel(L("rma.status.\(r.status)"), symbol: r.status == "closed" ? "checkmark.seal" : ["rejected", "cancelled"].contains(r.status) ? "xmark.circle" : "shippingbox", color: r.status == "closed" ? Theme.good : ["rejected", "cancelled"].contains(r.status) ? Theme.muted : Theme.wait)
            LabeledContent(L("rma.supplier"), value: r.supplierName)
            if !r.rmaNumber.isEmpty { LabeledContent(L("rma.number"), value: r.rmaNumber) }
            if !r.trackingNumber.isEmpty { LabeledContent(L("handover.tracking"), value: [r.carrier, r.trackingNumber].filter { !$0.isEmpty }.joined(separator: " ")) }
            if let day = r.shippedOn { LabeledContent(L("rma.shippedOn"), value: Format.day(iso: day)) }
            if let result = r.reaction { LabeledContent(L("rma.reaction"), value: L("rma.reaction.\(result)")) }
            if let number = r.creditNumber { LabeledContent(L("rma.credit"), value: number) }
            Text(r.reason).font(.nx(.subheadline))
            PushLink { DocumentView(title: L("rma.paper")) { try await model.api.rmaPaper(r.id) } } label: { Label(L("rma.paper"), icon: "doc.text") }
            if model.workspace?.snapshot.may("repair.write") == true, !r.transitions.isEmpty {
                ActionMenu(title: L("rma.next")) { ForEach(r.transitions, id: \.self) { to in Button(L("rma.step.\(to)"), role: ["cancelled", "rejected"].contains(to) ? .destructive : nil) { move = Move(rma: r, to: to) } } } label: { Label(L("rma.next"), icon: "arrow.right") }.act(.good)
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
        Page {
            if let draft {
                Card { PushLink { SupplierPicker(selection: $supplier) } label: { LabeledContent(L("rma.supplier"), value: supplier?.name ?? L("capture.choose")) } }
                Card {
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
        Page {
            if let found {
                Card {
                    if found.isEmpty { Text(L("rma.noSupplier")).foregroundStyle(Theme.muted) }
                    ForEach(found) { p in Button { selection = p; dismiss() } label: { ListLine(number: p.number, title: p.name) { EmptyView() } }.buttonStyle(RowStyle()) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .search($search, prompt: L("partner.searchSupplier"))
        .onSubmit { Task { await load() } }
        .task { await load() }
        .screen(L("rma.supplier"))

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
    @State private var credits: [CreditNote]?
    private let rma: Rma
    private let done: @MainActor () async -> Void

    init(rma: Rma, to: String, done: @escaping @MainActor () async -> Void) {
        (self.rma, self.done) = (rma, done)
        _step = State(initialValue: RmaStep(rma, to: to))
    }
    /// Gutschriften stehen im Einkauf; ohne dieses Recht verknüpft sie das Büro
    private var linksCredits: Bool { model.workspace?.snapshot.may("purchase.read") == true }

    var body: some View {
        Page {
            Card {
                LabeledContent(rma.itemName, value: rma.supplierName)
                if step.needsNumber { Field(L("rma.number"), text: $step.rmaNumber).autocorrectionDisabled() }
                if step.status == "shipped" {
                    Field(L("rma.carrier"), text: $step.carrier)
                    Field(L("handover.tracking"), text: $step.trackingNumber).autocorrectionDisabled()
                }
                if step.closes {
                    Choice(L("rma.reaction"), selection: $step.reaction) { choices(["repaired", "replaced"] + (linksCredits ? ["credited"] : []) + ["rejected", "quoted"], "rma.reaction") }
                    if step.reaction == "replaced" { Field(L("rma.replacementSerial"), text: $step.replacementSerial).textInputAutocapitalization(.characters).autocorrectionDisabled() }
                    if step.reaction == "credited" { creditPicker }
                    Choice(L("rma.costBearer"), selection: $step.costBearer) { choices(["supplier", "own", "customer"], "rma.costBearer") }
                }
                if step.closes || step.status == "rejected" { Field(L("rma.costNote"), text: $step.costNote, axis: .vertical).lineLimit(1...5) }
            } footer: { if step.status == "shipped" { Text(L("rma.shippedHint")) } else if step.closes, !linksCredits { Text(L("rma.creditHint")) } }
        }
        .task { if step.closes, linksCredits, credits == nil { _ = await model.attempt { credits = try await model.api.creditNotes(of: rma.supplierId) } } }
        .sheetActions(L("rma.step.\(step.status)"), isValid: step.isComplete) {
            guard await model.attempt({ try await model.api.advance(rma, step) }) else { return }
            dismiss()
            await done()
        }
    }
    @ViewBuilder private var creditPicker: some View {
        if credits?.isEmpty == true { Text(L("rma.noCredit")).foregroundStyle(Theme.muted) } else {
            Choice(L("rma.credit"), selection: $step.creditInvoiceID) {
                Text(L("capture.choose")).tag("")
                ForEach(credits ?? []) { Text([$0.number, $0.supplierNumber].filter { !$0.isEmpty }.joined(separator: " · ")).tag($0.id) }
            }
        }
    }
    private func choices(_ values: [String], _ prefix: String) -> some View {
        Group { Text(L("capture.choose")).tag(""); ForEach(values, id: \.self) { Text(L("\(prefix).\($0)")).tag($0) } }
    }
}

// ── Altteile ──

struct OldPartsView: View {
    @Environment(AppModel.self) private var model
    @State private var isAdding = false
    @State private var settling: OldPart?
    let repairID: ObjectID
    let isOpen: Bool

    var body: some View {
        RemoteView { try await model.api.desk(of: repairID) } content: { desk, reload in
            let refresh: @MainActor () async -> Void = { await reload(); await model.sync() }
            Page {
                if desk.oldParts.isEmpty { Card { Text(L("oldPart.none")).foregroundStyle(Theme.muted) } }
                ForEach(desk.oldParts) { row($0, settles: desk.settlesOldParts && model.workspace?.snapshot.may("repair.write") == true) }
                if isOpen { Card { Button(L("oldPart.new"), icon: "plus") { isAdding = true }.act() } }
            }
            .sheet(isPresented: $isAdding) { NewOldPartView(repairID: repairID, parts: desk.parts, done: refresh) }
            .sheet(item: $settling) { SettleOldPartView(part: $0, done: refresh) }
        }
        .screen(L("oldPart.title"))

    }
    private func row(_ part: OldPart, settles: Bool) -> some View {
        Card(part.name) {
            if let at = part.settledAt { StatusLabel(L("oldPart.settled", Format.dateTime(at), part.settledBy), symbol: "checkmark.circle", color: Theme.good) }
            else { StatusLabel(L("oldPart.open"), symbol: "clock", color: Theme.wait) }
            LabeledContent(L("oldPart.disposition"), value: L("oldPart.disposition.\(part.disposition)"))
            if !part.serialNumber.isEmpty { LabeledContent(L("asset.serial"), value: part.serialNumber) }
            if let day = part.returnDueOn { LabeledContent(L("oldPart.returnDueOn"), value: Format.day(iso: day)) }
            if let deposit = part.depositAmount { LabeledContent(L("oldPart.deposit"), value: Format.euro(deposit)) }
            if part.hasData { Label(L("oldPart.hasData"), icon: "externaldrive") }
            if !part.condition.isEmpty { Text(part.condition).font(.nx(.subheadline)) }
            if !part.settledNote.isEmpty { Text(part.settledNote).font(.nx(.subheadline)) }
            if settles, part.settledAt == nil { Button(L("oldPart.settle"), icon: "checkmark") { settling = part }.act(.good) }
        }
    }
}

private struct NewOldPartView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft = OldPartDraft()
    @State private var hasDue = false
    @State private var due = Date()
    let repairID: ObjectID
    let parts: [RepairDesk.Part]
    let done: @MainActor () async -> Void

    var body: some View {
        Page {
            Card {
                Field(L("oldPart.name"), text: $draft.name)
                Field(L("asset.serial"), text: $draft.serialNumber).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Field(L("repair.condition"), text: $draft.condition, axis: .vertical).lineLimit(1...4)
                if !parts.isEmpty {
                    Choice(L("oldPart.replacedBy"), selection: $draft.partID) { Text("–").tag(""); ForEach(parts) { Text($0.name).tag($0.id) } }
                }
            }
            Card {
                DispositionPicker(selection: $draft.disposition)
                if draft.goesBack {
                    Toggle(L("oldPart.hasDue"), isOn: $hasDue)
                    if hasDue { DateField(title: L("oldPart.returnDueOn"), selection: $due) }
                    Field(L("oldPart.deposit"), text: $draft.deposit).keyboardType(.decimalPad)
                }
            }
            Card { Toggle(L("oldPart.hasData"), isOn: $draft.hasData) } footer: { Text(L("oldPart.hasDataHint")) }
        }
        .sheetActions(L("oldPart.new"), isValid: draft.isComplete) {
            var draft = draft
            draft.returnDueOn = hasDue ? model.workspace?.day(of: due) : nil
            guard await model.attempt({ [draft] in try await model.api.recordOldPart(for: repairID, draft) }) else { return }
            dismiss()
            await done()
        }
    }
}

private struct SettleOldPartView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var disposition: String
    @State private var note = ""
    private let part: OldPart
    private let done: @MainActor () async -> Void

    init(part: OldPart, done: @escaping @MainActor () async -> Void) {
        (self.part, self.done) = (part, done)
        _disposition = State(initialValue: part.disposition)
    }
    var body: some View {
        Page {
            Card {
                LabeledContent(L("oldPart.name"), value: part.name)
                DispositionPicker(selection: $disposition)
                Field(L("rma.costNote"), text: $note, axis: .vertical).lineLimit(1...5)
            } footer: { if part.hasData { Text(L("oldPart.hasDataHint")) } }
        }
        .sheetActions(L("oldPart.settle")) {
            guard await model.attempt({ try await model.api.settle(part, disposition: disposition, note: note) }) else { return }
            dismiss()
            await done()
        }
    }
}
private struct DispositionPicker: View {
    @Binding var selection: String
    var body: some View { Choice(L("oldPart.disposition"), selection: $selection) { ForEach(OldPart.dispositions, id: \.self) { Text(L("oldPart.disposition.\($0)")).tag($0) } } }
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
            Page {
                if desk.loans.isEmpty { Card { Text(L("loan.none")).foregroundStyle(Theme.muted) } }
                ForEach(desk.loans) { l in
                    Card(l.productName) {
                        if let day = l.returnedOn { StatusLabel(L("loan.returned", Format.day(iso: day)), symbol: "checkmark.circle", color: Theme.good) }
                        else { StatusLabel(L(l.overdue ? "loan.overdue" : "loan.due", Format.day(iso: l.dueOn)), symbol: "clock", color: l.overdue ? Theme.bad : Theme.wait) }
                        LabeledContent(L("asset.serial"), value: l.serial)
                        if !l.accessories.isEmpty { LabeledContent(L("repair.accessories"), value: l.accessories) }
                        PushLink { DocumentView(title: L("loan.paper")) { try await model.api.loanPaper(l.id) } } label: { Label(L("loan.paper"), icon: "doc.text") }
                        if moves, l.returnedOn == nil { Button(L("loan.takeBack"), icon: "arrow.uturn.backward") { returning = l }.act(.good) }
                    }
                }
                if moves, isOpen { Card { Button(L("loan.new"), icon: "plus") { isLending = true }.act() } }
            }
            .sheet(isPresented: $isLending) { LendView(repairID: repairID, done: refresh) }
            .sheet(item: $returning) { TakeBackView(loan: $0, done: refresh) }
        }
        .screen(L("loan.title"))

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
        Page {
            Card {
                Field(L("asset.serial"), text: $serial).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Button(L("repair.scanSerial"), icon: "barcode.viewfinder") { isScanning = true }.act(.scan)
                DateField(title: L("loan.dueOn"), selection: $due, earliest: Date())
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
        Page {
            Card {
                LabeledContent(loan.productName, value: loan.serial)
                Choice(L("material.location"), selection: $location) {
                    Text(L("capture.choose")).tag("")
                    ForEach(model.workspace?.snapshot.locations ?? []) { Text("\($0.code) · \($0.name)").tag($0.id) }
                }
                Choice(L("material.condition"), selection: $state) { ForEach(["available", "blocked", "defective"], id: \.self) { Text(L("stock.state.\($0)")).tag($0) } }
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
