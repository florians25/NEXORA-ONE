import NexoraCore
import SwiftUI

/// Registrierkasse in voller Größe: auf dem iPad die Theke mit Ziffernblock, schmal eine Liste mit Bon
struct RegisterView: View {
    private enum Page: Hashable { case customer, invoices, receipts, receipt(ObjectID) }
    private enum Sheet: Identifiable {
        case pay(CashMethod, due: String, given: String), invoice(CashInvoice), serials(CashProduct), move, close(CashShift), printer, done(CashReceipt), paper(CashPaper)
        var id: String {
            switch self {
            case .pay(let method, _, _): "pay.\(method.rawValue)"
            case .invoice(let x): x.id
            case .serials(let x): x.id
            case .move: "move"
            case .close: "close"
            case .printer: "printer"
            case .done(let x): x.id
            case .paper(let x): "paper.\(x.hashValue)"
            }
        }
    }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var width
    @AppStorage("cash.register") private var registerId = ""
    @State private var registers: [CashRegister]?
    @State private var failure: String?
    @State private var cart = CashCart()
    @State private var path: [Page] = []
    @State private var sheet: Sheet?
    @State private var isLeaving = false
    @State private var isBusy = false

    private var register: CashRegister? { registers?.first { $0.id == registerId } }

    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationTitle(register?.title ?? L("cash.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L("cash.leave")) { if cart.lines.isEmpty { dismiss() } else { isLeaving = true } } }
                    ToolbarItem(placement: .primaryAction) { if let register { menu(register) } }
                }
                .navigationDestination(for: Page.self) { page in
                    switch page {
                    case .customer: PartnerPicker(selection: $cart.partner)
                    case .invoices: CashInvoicesView { sheet = .invoice($0) }
                    case .receipts: CashReceiptsView(register: registerId) { path.append(.receipt($0)) }
                    case .receipt(let id): CashReceiptView(id: id, register: registerId) { sheet = .done($0) }
                    }
                }
        }
        .noticeBanner()
        .task { await load() }
        .sheet(item: $sheet) { present($0) }
        .confirmationDialog(L("cash.abortQuestion"), isPresented: $isLeaving, titleVisibility: .visible) {
            Button(L("cash.abort"), role: .destructive) { Task { await abort(); dismiss() } }
        }
    }

    @ViewBuilder private var content: some View {
        if let failure, registers == nil {
            ContentUnavailableView { Label(L("state.notLoaded"), systemImage: "wifi.exclamationmark") } description: { Text(failure) } actions: { Button(L("action.retry")) { Task { await load() } }.buttonStyle(.bordered) }
        } else if registers == nil { ProgressView().accessibilityLabel(L("state.loading")) }
        else if registers?.isEmpty == true { ContentUnavailableView(L("cash.none"), systemImage: "eurosign.square", description: Text(L("cash.noneHint"))) }
        else if model.hasUnansweredCash {
            ContentUnavailableView { Label(L("cash.unanswered"), systemImage: "exclamationmark.arrow.triangle.2.circlepath") } description: { Text(L("sale.unanswered")) } actions: {
                Button(L("sale.resend")) { Task { if let receipt = await model.repeatCash() { finished(receipt) } } }.buttonStyle(.borderedProminent)
            }
        } else if let register {
            VStack(spacing: 0) {
                if register.isTraining { Label(L("cash.training"), systemImage: "graduationcap").labelStyle(.compact).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal).padding(.vertical, 8).background(Theme.wait.opacity(0.15)) }
                if register.shift == nil { closed(register) } else { desk(register) }
            }
        } else {
            List { Section(L("cash.which")) { ForEach(registers ?? []) { r in Button(r.title) { registerId = r.id } } } }
        }
    }

    private func closed(_ register: CashRegister) -> some View {
        ContentUnavailableView { Label(L("cash.closed"), systemImage: "lock") } description: { Text(L("cash.closedHint")) } actions: {
            Button(L("cash.open")) {
                isBusy = true
                Task { _ = await model.attempt { replace(try await model.api.openCashRegister(register.id)) }; isBusy = false }
            }
            .buttonStyle(.borderedProminent).controlSize(.large).disabled(isBusy)
        }
    }
    @ViewBuilder private func desk(_ register: CashRegister) -> some View {
        if width == .regular {
            RegisterDesk(cart: $cart, actions: .init(customer: { path.append(.customer) }, invoices: { path.append(.invoices) }, receipts: { path.append(.receipts) }, move: { sheet = .move }, close: { startClosing(register) }, abort: { Task { await abort() } }),
                         add: { add($0, quantity: $1) }, pay: { sheet = .pay($0, due: $1, given: $2) })
        } else {
            VStack(spacing: 0) {
                CashGoods { add($0) }
                Divider()
                CashBonPanel(cart: $cart, serials: { sheet = .serials($0) }, customer: { path.append(.customer) }, pay: { sheet = .pay($0, due: $1, given: "") }, abort: { Task { await abort() } }).frame(maxHeight: 340)
            }
        }
    }
    private func startClosing(_ register: CashRegister) {
        guard let shift = register.shift else { return }
        Task { _ = await model.attempt { let now = try await model.api.cashShift(shift.id); sheet = .close(now) } }
    }

    private func menu(_ register: CashRegister) -> some View {
        Menu {
            // Am iPad stehen diese Funktionen unten in der Leiste
            if register.shift != nil, width != .regular {
                Button(L("cash.payInvoice"), systemImage: "doc.text") { path.append(.invoices) }
                Button(L("cash.receipts"), systemImage: "list.bullet.rectangle") { path.append(.receipts) }
                Button(L("cash.move"), systemImage: "arrow.left.arrow.right") { sheet = .move }
                Button(L("cash.close"), systemImage: "lock") { startClosing(register) }.disabled(!cart.lines.isEmpty)
                Divider()
            }
            Button(L("cash.printer"), systemImage: "printer") { sheet = .printer }
            if (registers?.count ?? 0) > 1 { Button(L("cash.other"), systemImage: "arrow.triangle.swap") { registerId = "" }.disabled(!cart.lines.isEmpty) }
        } label: { Label(L("cash.menu"), systemImage: "ellipsis.circle") }
        .disabled(model.hasUnansweredCash)
    }

    @ViewBuilder private func present(_ item: Sheet) -> some View {
        switch item {
        case .pay(let method, let due, let given): CashPayView(method: method, due: due, given: given, hasKeys: width == .regular) { method, given, _ in
            guard let order = CashOrder.sale(cart, at: registerId, by: method, given: given) else { return }
            await book(order)
        }
        case .invoice(let invoice): CashPayView(method: .cash, due: invoice.open, invoice: invoice, hasKeys: width == .regular) { method, given, amount in
            await book(.invoice(invoice.id, amount: amount, at: registerId, by: method, given: given))
        }
        case .serials(let product): CashSerialsView(product: product, chosen: cart.lines.first { $0.id == product.id }?.serials ?? []) { put(product, serials: $0) }
        case .move: CashMoveView { await book(.movement($0, amount: $1, note: $2, at: registerId)) }
        case .close(let shift): CashCloseView(register: registerId, shift: shift) { done in
            sheet = .paper(.shift(done.id))
            await load()
        }
        case .printer: PrinterView()
        case .done(let receipt): CashDoneView(receipt: receipt)
        case .paper(let paper): CashPaperView(paper: paper)
        }
    }

    // Ablauf
    private func load() async {
        do {
            registers = try await model.api.cashRegisters()
            failure = nil
            if register == nil, registers?.count == 1 { registerId = registers![0].id }
        } catch { failure = Notice(error).text }
    }
    private func replace(_ new: CashRegister) { registers = registers?.map { $0.id == new.id ? new : $0 } }
    private func add(_ product: CashProduct, quantity: Int = 1) { if product.serial { sheet = .serials(product) } else { put(product, quantity: quantity) } }
    private func put(_ product: CashProduct, serials: [String] = [], quantity: Int = 1) {
        let isFirst = cart.lines.isEmpty
        cart.add(product, serials: serials, quantity: quantity)
        // Die TSE erfährt den Beginn mit der ersten Position; scheitert das, holt es der Abschluss nach.
        if isFirst, !cart.lines.isEmpty { Task { [cart, registerId] in try? await model.api.startCashReceipt(cart.receipt, at: registerId) } }
    }
    private func abort() async {
        let old = cart.receipt
        cart = CashCart()
        try? await model.api.abortCashReceipt(old, at: registerId)
    }
    private func book(_ order: CashOrder) async {
        guard let receipt = await model.book(order) else {
            // Ohne Antwort zeigt die Kasse nur noch „Noch einmal senden“
            if model.hasUnansweredCash { sheet = nil }
            return
        }
        finished(receipt)
    }
    private func finished(_ receipt: CashReceipt) {
        if receipt.kind == "sale" || receipt.id == cart.receipt { cart = CashCart() }
        path = []
        sheet = .done(receipt)
        Task { await model.sync() }
    }
}

/// Suchen, scannen oder aus den meistverkauften wählen
private struct CashGoods: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashProduct]?
    let add: @MainActor (CashProduct) -> Void

    var body: some View {
        List {
            Section { ScanSearchField(title: L("sale.search"), text: $search, staysReady: true) { code in Task { await take(code) } } }
            Section(L(search.isEmpty ? "cash.often" : "scan.hits")) {
                if let found {
                    ForEach(found) { p in
                        Button { add(p); search = "" } label: {
                            HStack(alignment: .firstTextBaseline) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(p.name).foregroundStyle(Color.primary)
                                    Text([p.number, stock(p)].filter { !$0.isEmpty }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.secondary)
                                }
                                Spacer()
                                Text(Format.euro(p.gross)).monospacedDigit().foregroundStyle(Color.primary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Color.secondary) }
                } else { ProgressView().accessibilityLabel(L("state.loading")) }
            }
        }
        .task(id: search) {
            if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do {
                let new = try await model.api.cashProducts(search.trimmingCharacters(in: .whitespaces))
                if !Task.isCancelled { found = new }
            } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
    private func stock(_ p: CashProduct) -> String {
        guard let amount = p.available else { return "" }
        return Quantity.decimal(amount).map { $0 > 0 } == true ? "\(Quantity.display(amount)) \(p.unit)" : L("cash.outOfStock")
    }
    /// Genau dieser Artikel oder der einzige Treffer; bei mehreren entscheidet die Person.
    private func take(_ code: ScannedCode) async {
        guard case .number(let text) = code else { model.notice = .key("scan.unknown"); return }
        _ = await model.attempt {
            let hits = try await model.api.cashProducts(text)
            if let exact = CashProduct.only(text, in: hits) { add(exact); search = "" }
            else { (search, found) = (text, hits) }
        }
    }
}

private struct CashBonPanel: View {
    private struct PreviewKey: Equatable { var body: JSONValue?; var attempt: Int }
    @Environment(AppModel.self) private var model
    @Binding var cart: CashCart
    let serials: @MainActor (CashProduct) -> Void
    let customer: @MainActor () -> Void
    let pay: @MainActor (CashMethod, String) -> Void
    let abort: @MainActor () -> Void
    @State private var total = CashTotal()
    @State private var attempt = 0
    @State private var isAborting = false

    private var current: CashPreview? { total.current(cart) }

    var body: some View {
        VStack(spacing: 0) {
            List {
                Section {
                    if cart.lines.isEmpty { Text(L("cash.empty")).foregroundStyle(Color.secondary) }
                    ForEach(Array(cart.lines.enumerated()), id: \.element.id) { index, line in row(line, gross: current?.gross(of: index)) }
                } header: {
                    HStack {
                        Text(L("cash.bon"))
                        Spacer()
                        Button(cart.partner?.name ?? L("sale.anonymous"), systemImage: "person.crop.circle") { customer() }.textCase(nil)
                        if cart.partner != nil { Button { cart.partner = nil } label: { Image(systemName: "xmark.circle.fill") }.accessibilityLabel(L("action.clear")) }
                    }
                    .buttonStyle(.borderless)
                }
            }
            Divider()
            VStack(alignment: .leading, spacing: 12) {
                if let problem = total.problem {
                    Label(problem, systemImage: "exclamationmark.circle").labelStyle(.compact).foregroundStyle(Theme.bad)
                    Button(L("action.retry")) { attempt += 1 }
                }
                if needsCustomer { Label(L("sale.needsCustomer"), systemImage: "person.crop.circle.badge.exclamationmark").labelStyle(.compact).foregroundStyle(Theme.wait) }
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 2) { Text(L("cash.sum")).font(.title3); if let current { Text(L("cash.tax", Format.euro(current.tax))).font(.caption).foregroundStyle(Color.secondary) } }
                    Spacer()
                    Text(Format.euro(current?.gross ?? "0")).font(.largeTitle.bold()).monospacedDigit()
                }
                .accessibilityElement(children: .combine)
                HStack(spacing: 12) {
                    ForEach(CashMethod.allCases, id: \.self) { method in
                        let label = Label(L("cash.method.\(method.rawValue)"), systemImage: method == .cash ? "banknote" : "creditcard").font(.title3).frame(maxWidth: .infinity).padding(.vertical, 8)
                        if method == .cash { Button { start(method) } label: { label }.buttonStyle(.borderedProminent) } else { Button { start(method) } label: { label }.buttonStyle(.bordered) }
                    }
                }
                .disabled(current == nil || needsCustomer)
                Button(L("cash.abort"), role: .destructive) { isAborting = true }.disabled(cart.lines.isEmpty).frame(maxWidth: .infinity)
                    .confirmationDialog(L("cash.abortQuestion"), isPresented: $isAborting, titleVisibility: .visible) { Button(L("cash.abort"), role: .destructive) { abort() } }
            }
            .padding()
        }
        .task(id: PreviewKey(body: cart.body, attempt: attempt)) { await total.calculate(cart, with: model) }
    }

    private var needsCustomer: Bool { current?.needsCustomer == true && cart.partner == nil }
    private func start(_ method: CashMethod) { if let current { pay(method, current.gross) } }
    private func row(_ line: CashCart.Line, gross: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(line.product.name).font(.headline)
                Spacer()
                Text(gross.map(Format.euro) ?? "…").monospacedDigit()
            }
            .accessibilityElement(children: .combine)
            HStack(spacing: 16) {
                if line.product.serial {
                    Button(line.serials.joined(separator: ", ")) { serials(line.product) }.font(.subheadline)
                } else {
                    Button { cart.step(line.id, by: -1) } label: { Image(systemName: "minus.circle").font(.title2) }.disabled(line.quantity == 1).accessibilityLabel(L("cash.less", line.product.name))
                    Text("\(line.quantity)").monospacedDigit().frame(minWidth: 24)
                    Button { cart.step(line.id, by: 1) } label: { Image(systemName: "plus.circle").font(.title2) }.accessibilityLabel(L("cash.more", line.product.name))
                    Text(line.product.unit).font(.subheadline).foregroundStyle(Color.secondary)
                }
                Spacer()
                Button(role: .destructive) { cart.lines.removeAll { $0.id == line.id } } label: { Image(systemName: "trash") }.accessibilityLabel(L("sale.remove", line.product.name))
            }
            .buttonStyle(.borderless)
        }
    }
}

/// Bar mit Rückgeld oder Karte am eigenen Gerät; bei Rechnungen auch ein Teilbetrag
private struct CashPayView: View {
    @State private var method: CashMethod
    @State private var amount: String
    @State private var given: String
    @FocusState private var isGiven: Bool
    let due: String
    let invoice: CashInvoice?
    /// Am iPad steht der Ziffernblock im Blatt; eine Bildschirmtastatur ist nicht nötig
    let hasKeys: Bool
    let book: @MainActor (CashMethod, String?, String) async -> Void

    init(method: CashMethod, due: String, given: String = "", invoice: CashInvoice? = nil, hasKeys: Bool = false, book: @escaping @MainActor (CashMethod, String?, String) async -> Void) {
        (self.due, self.invoice, self.hasKeys, self.book) = (due, invoice, hasKeys, book)
        _given = State(initialValue: given)
        _method = State(initialValue: method)
        _amount = State(initialValue: Quantity.display(due))
    }
    /// Zu zahlen; nil bei einem ungültigen oder zu hohen Teilbetrag
    private var owed: String? {
        guard invoice != nil else { return due }
        guard let text = Cash.amount(amount), let value = Quantity.decimal(text), let open = Quantity.decimal(due), value <= open else { return nil }
        return text
    }
    private var change: String? { owed.flatMap { given.isEmpty ? "0" : Cash.change(given: given, due: $0) } }

    var body: some View {
        Form {
            if let invoice {
                Section { LabeledContent(L("cash.invoice"), value: invoice.number); LabeledContent(L("cash.customer"), value: invoice.partnerName); LabeledContent(L("cash.openAmount"), value: Format.euro(invoice.open)) }
                Section { Field(L("cash.amount"), text: $amount).keyboardType(.decimalPad) }
            }
            Section {
                Picker(L("sale.payment"), selection: $method) { ForEach(CashMethod.allCases, id: \.self) { Text(L("cash.method.\($0.rawValue)")).tag($0) } }.pickerStyle(.segmented)
                LabeledContent(L("cash.due"), value: Format.euro(owed ?? due)).font(.title2.bold())
            }
            if method == .cash {
                Section {
                    HStack {
                        TextField(L("cash.given"), text: $given).keyboardType(.decimalPad).font(.title2).focused($isGiven)
                        if !given.isEmpty { Button { given = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Color.secondary) }.buttonStyle(.borderless).accessibilityLabel(L("action.clear")) }
                    }
                    if let owed {
                        HStack { ForEach(Cash.suggestions(for: owed), id: \.self) { note in Button(Format.euro(note)) { given = Quantity.display(note) }.buttonStyle(.bordered) } }
                    }
                    LabeledContent(L("cash.change"), value: change.map(Format.euro) ?? "–").font(.title2.bold())
                    if hasKeys, !isGiven {
                        DeskKeypad(prefix: "pay", height: 48) { key in
                            var pad = CashKeypad(entry: given)
                            pad.press(key)
                            given = pad.entry
                        }
                        .listRowInsets(EdgeInsets())
                    }
                } footer: { Text(L("cash.givenHint")) }
            } else { Section { Text(L("cash.cardHint")) } }
        }
        .sheetActions(L(method == .cash ? "cash.payCash" : "cash.payCard"), confirm: L(method == .cash ? "cash.book" : "cash.cardDone"), isValid: owed != nil && (method == .card || change != nil)) {
            guard let owed else { return }
            await book(method, method == .cash && !given.isEmpty ? Cash.amount(given) : nil, owed)
        }
        .onAppear { isGiven = method == .cash && invoice == nil && !hasKeys }
    }
}

private struct CashSerialsView: View {
    @Environment(\.dismiss) private var dismiss
    @State var chosen: [String]
    let product: CashProduct
    let done: @MainActor ([String]) -> Void
    init(product: CashProduct, chosen: [String], done: @escaping @MainActor ([String]) -> Void) {
        (self.product, self.done) = (product, done)
        _chosen = State(initialValue: chosen)
    }
    @Environment(AppModel.self) private var model
    var body: some View {
        RemoteView(load: { try await model.api.cashSerials(product.id) }) { list, _ in
            List {
                Section(product.name) {
                    if list.isEmpty { Text(L("cash.outOfStock")).foregroundStyle(Color.secondary) }
                    ForEach(list, id: \.self) { serial in
                        Button { if chosen.contains(serial) { chosen.removeAll { $0 == serial } } else { chosen.append(serial) } } label: {
                            HStack { Text(serial).monospaced().foregroundStyle(Color.primary); Spacer(); if chosen.contains(serial) { Image(systemName: "checkmark").foregroundStyle(Theme.accent) } }
                        }
                        .accessibilityAddTraits(chosen.contains(serial) ? .isSelected : [])
                    }
                }
            }
        }
        .sheetActions(L("cash.serials"), confirm: L("cash.take"), isValid: !chosen.isEmpty) { done(chosen); dismiss() }
    }
}

private struct CashInvoicesView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashInvoice]?
    let choose: @MainActor (CashInvoice) -> Void
    var body: some View {
        List {
            if let found {
                ForEach(found) { invoice in
                    Button { choose(invoice) } label: {
                        LabeledContent { Text(Format.euro(invoice.open)).monospacedDigit() } label: { Text(invoice.number); Text(invoice.partnerName) }.foregroundStyle(Color.primary)
                    }
                }
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Color.secondary) }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .searchable(text: $search, prompt: Text(L("cash.searchInvoice")))
        .task(id: search) {
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            do { let new = try await model.api.cashInvoices(search); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
        .navigationTitle(L("cash.payInvoice"))
    }
}

private struct CashReceiptsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashReceiptRow]?
    let register: ObjectID
    let open: @MainActor (ObjectID) -> Void
    var body: some View {
        List {
            if let found {
                ForEach(found) { r in
                    Button { open(r.id) } label: {
                        LabeledContent { Text(Format.euro(r.gross)).monospacedDigit() } label: {
                            Text("\(r.number) · \(L(r.status == "aborted" ? "cash.kind.aborted" : "cash.kind.\(r.kind)"))")
                            Text([Format.dateTime(r.finishedAt), r.partnerName, r.voided ? L("cash.voided") : ""].filter { !$0.isEmpty }.joined(separator: " · "))
                        }
                        .foregroundStyle(Color.primary)
                    }
                    .disabled(r.status == "aborted")
                }
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Color.secondary) }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .searchable(text: $search, prompt: Text(L("cash.searchReceipt")))
        .task(id: search) {
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            do { let new = try await model.api.cashReceipts(register, search: search); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
        .navigationTitle(L("cash.receipts"))
    }
}

private struct CashReceiptView: View {
    @Environment(AppModel.self) private var model
    @State private var isVoiding = false
    @State private var reason = ""
    @State private var isDefective = false
    let id: ObjectID
    let register: ObjectID
    let voided: @MainActor (CashReceipt) -> Void
    var body: some View {
        RemoteView(load: { try await model.api.cashReceipt(id) }) { receipt, _ in
            List {
                Section { BonLines(paper: .receipt(id, copy: true)) }
                Section {
                    PrintButton(paper: .receipt(id, copy: true), title: L("cash.printAgain"))
                    if receipt.voidable { Button(L("cash.void"), systemImage: "arrow.uturn.backward", role: .destructive) { isVoiding = true } }
                }
            }
            .navigationTitle(L("cash.receipt", String(receipt.number)))
        }
        .sheet(isPresented: $isVoiding) {
            Form {
                Section { Field(L("cash.voidReason"), text: $reason, axis: .vertical); Toggle(L("cash.defective"), isOn: $isDefective) } footer: { Text(L("cash.voidHint")) }
            }
            .sheetActions(L("cash.void"), confirm: L("cash.void"), isValid: !reason.trimmingCharacters(in: .whitespaces).isEmpty) {
                let result = await model.book(.void(id, reason: reason.trimmingCharacters(in: .whitespaces), defective: isDefective, at: register))
                guard let result else { if model.hasUnansweredCash { isVoiding = false }; return }
                isVoiding = false
                // Erst das eigene Blatt schließen, dann den Gegenbeleg zeigen
                try? await Task.sleep(for: .milliseconds(600))
                voided(result)
            }
        }
    }
}

private struct CashMoveView: View {
    @State private var type = CashMovement.transitIn
    @State private var amount = ""
    @State private var note = ""
    let book: @MainActor (CashMovement, String, String) async -> Void
    var body: some View {
        Form {
            Picker(L("cash.moveType"), selection: $type) { ForEach(CashMovement.allCases, id: \.self) { Text(L("cash.type.\($0.rawValue)")).tag($0) } }.pickerStyle(.inline)
            Section { Field(L("cash.amount"), text: $amount).keyboardType(.decimalPad); Field(L("cash.note"), text: $note, axis: .vertical) } footer: { if type == .expense { Text(L("cash.expenseHint")) } }
        }
        .sheetActions(L("cash.move"), confirm: L("cash.book"), isValid: Cash.amount(amount) != nil) { if let value = Cash.amount(amount) { await book(type, value, note.trimmingCharacters(in: .whitespaces)) } }
    }
}

private struct CashCloseView: View {
    @Environment(AppModel.self) private var model
    @State private var counted = ""
    @State private var note = ""
    let register: ObjectID
    let shift: CashShift
    let done: @MainActor (CashShift) async -> Void
    var body: some View {
        let difference = Cash.difference(counted: counted, expected: shift.expected), differs = difference.flatMap(Quantity.decimal).map { $0 != 0 } == true
        Form {
            Section {
                LabeledContent(L("cash.revenue"), value: Format.euro(shift.summary.revenue))
                LabeledContent(L("cash.method.card"), value: Format.euro(shift.summary.card))
                LabeledContent(L("cash.expected"), value: Format.euro(shift.expected))
            }
            Section { TextField(L("cash.counted"), text: $counted).keyboardType(.decimalPad).font(.title2) } footer: { Text(L("cash.countHint")) }
            if let difference {
                Section {
                    LabeledContent(L("cash.difference")) { Text(Format.euro(difference)).foregroundStyle(differs ? Theme.bad : Color.primary) }
                    if differs { Field(L("cash.differenceNote"), text: $note, axis: .vertical) }
                } footer: { Text(L("cash.closeHint")) }
            }
        }
        .sheetActions(L("cash.close"), confirm: L("cash.closeNow"), isValid: difference != nil && (!differs || !note.trimmingCharacters(in: .whitespaces).isEmpty)) {
            guard let value = Cash.amount(counted, zero: true) else { return }
            var result: CashShift?
            _ = await model.attempt { result = try await model.api.closeCashRegister(register, counted: value, note: note.trimmingCharacters(in: .whitespaces)) }
            if let result { await done(result) }
        }
    }
}

private struct CashDoneView: View {
    @Environment(\.dismiss) private var dismiss
    let receipt: CashReceipt
    var body: some View {
        List {
            Section {
                if let change = receipt.change, Quantity.decimal(change).map({ $0 > 0 }) == true { LabeledContent(L("cash.change"), value: Format.euro(change)).font(.largeTitle.bold()) }
                else { LabeledContent(L("cash.sum"), value: Format.euro(receipt.gross)).font(.title.bold()) }
                if receipt.training { Label(L("cash.trainingBon"), systemImage: "graduationcap").labelStyle(.compact).foregroundStyle(Theme.wait) }
                if receipt.isUnsigned { Label(L("cash.unsigned"), systemImage: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait) }
                PrintButton(paper: .receipt(receipt.id, copy: false), title: L("cash.print"), opensDrawer: true)
            }
            Section { BonLines(paper: .receipt(receipt.id, copy: false)) }
        }
        .finished(L("cash.receipt", String(receipt.number)), button: L("cash.next")) { dismiss() }
    }
}

private struct CashPaperView: View {
    @Environment(\.dismiss) private var dismiss
    let paper: CashPaper
    var body: some View {
        List { Section { PrintButton(paper: paper, title: L("cash.print")) }; Section { BonLines(paper: paper) } }.finished(L("cash.closedTitle"), button: L("cash.finish")) { dismiss() }
    }
}

extension View {
    /// Blatt nach dem Buchen: Es gibt nichts mehr abzubrechen.
    fileprivate func finished(_ title: String, button: String, action: @escaping @MainActor () -> Void) -> some View {
        NavigationStack {
            navigationTitle(title).navigationBarTitleDisplayMode(.inline).toolbar { ToolbarItem(placement: .confirmationAction) { Button(button, action: action).confirmStyle() } }.noticeBanner()
        }
    }
}

/// Der Bon als Text; das Gedruckte entsteht aus denselben Zeilen.
private struct BonLines: View {
    @Environment(AppModel.self) private var model
    @State private var bon: CashBon?
    let paper: CashPaper
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let bon {
                ForEach(Array(bon.lines.enumerated()), id: \.offset) { _, line in
                    if line.rule == true { Divider() } else if line.space == true { Color.clear.frame(height: 6) } else if line.text != nil || line.right != nil {
                        HStack(alignment: .firstTextBaseline) {
                            if line.center == true { Spacer(minLength: 0) }
                            Text(line.text ?? "").multilineTextAlignment(line.center == true ? .center : .leading)
                            Spacer(minLength: 0)
                            if let right = line.right { Text(right).monospacedDigit() }
                        }
                        .font(line.big == true ? .headline : line.bold == true ? .footnote.bold() : .footnote)
                    }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .frame(maxWidth: 360).frame(maxWidth: .infinity)
        .task { _ = await model.attempt { bon = try await model.api.cashBon(paper) } }
    }
}

private struct PrintButton: View {
    @Environment(AppModel.self) private var model
    @AppStorage("cash.printer") private var printer = ""
    @AppStorage("cash.narrow") private var isNarrow = false
    @State private var isPrinting = false
    let paper: CashPaper
    let title: String
    var opensDrawer = false
    var body: some View {
        Button(title, systemImage: "printer") {
            isPrinting = true
            Task { await print(); isPrinting = false }
        }
        .font(.title3).disabled(isPrinting)
    }
    private func print() async {
        do {
            if printer.isEmpty { BonPrinter.airPrint(try await model.api.cashBonPDF(paper), title: title) }
            else { try await BonPrinter.send(try await model.api.cashBonRaw(paper, narrow: isNarrow, drawer: opensDrawer), to: printer) }
        } catch is BonPrinter.Failure { model.notice = .key("cash.printerFailed") } catch { model.notice = Notice(error) }
    }
}

private struct PrinterView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("cash.printer") private var printer = ""
    @AppStorage("cash.narrow") private var isNarrow = false
    @State private var address = ""
    @State private var narrow = false
    var body: some View {
        Form {
            Section { Field(L("cash.printerAddress"), text: $address).keyboardType(.numbersAndPunctuation).autocorrectionDisabled().textInputAutocapitalization(.never); Toggle(L("cash.narrow"), isOn: $narrow) } footer: { Text(L("cash.printerHint")) }
            Section {
                Button(L("cash.printerTest"), systemImage: "printer") {
                    Task { do { try await BonPrinter.send(Data([0x1B, 0x40]) + Data("Nexora One\n\n\n\n".utf8) + Data([0x1D, 0x56, 0x42, 0x00]), to: address) } catch { model.notice = .key("cash.printerFailed") } }
                }
                .disabled(BonPrinter.endpoint(address) == nil)
            }
        }
        .sheetActions(L("cash.printer"), isValid: address.isEmpty || BonPrinter.endpoint(address) != nil) { (printer, isNarrow) = (address.trimmingCharacters(in: .whitespaces), narrow); dismiss() }
        .onAppear { (address, narrow) = (printer, isNarrow) }
    }
}
