import NexoraCore
import SwiftUI

/// Registrierkasse in voller Größe: auf dem iPad die Theke mit Ziffernblock, schmal eine Liste mit Bon
struct RegisterView: View {
    private enum Page: Hashable { case customer, invoices, receipts, receipt(ObjectID), parked, report }
    private enum Sheet: Identifiable {
        case serials(CashProduct), line(CashLineForm), discount(CashDiscountTarget), move, close(CashShift), printer, lock, paper(CashPaper)
        var id: String {
            switch self {
            case .serials(let x): x.id
            case .line(let x): "line.\(x.line?.id ?? "new")"
            case .discount: "discount"
            case .move: "move"
            case .close: "close"
            case .printer: "printer"
            case .lock: "lock"
            case .paper(let x): "paper.\(x.hashValue)"
            }
        }
    }
    /// Bezahlen und Ergebnis füllen den ganzen Bildschirm
    private enum Stage { case pay(CashTender.Way, due: String, given: String), invoice(CashInvoice), done(CashReceipt) }
    /// Immer dieselbe Kennung: Nach dem Bezahlen wechselt nur der Inhalt, das Fenster bleibt offen
    private struct Shown: Identifiable { let id = 0; let stage: Stage }
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var width
    @Environment(RegisterLock.self) private var lock
    @AppStorage("cash.register") private var registerId = ""
    @State private var registers: [CashRegister]?
    @State private var failure: String?
    @State private var cart = CashCart()
    @State private var path: [Page] = []
    @State private var sheet: Sheet?
    @State private var window: Shown?
    @State private var isLeaving = false
    @State private var isBusy = false

    private var register: CashRegister? { registers?.first { $0.id == registerId } }

    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationTitle(register?.title ?? L("cash.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L("cash.leave")) { if cart.lines.isEmpty { leave() } else { isLeaving = true } } }
                    ToolbarItemGroup(placement: .primaryAction) {
                        // Am iPad liegt die Taste groß in der Leiste unten
                        if width != .regular, register?.shift != nil { Button(L("cash.lock"), systemImage: "lock.fill") { lockNow() } }
                        if let register { menu(register) }
                    }
                }
                .navigationDestination(for: Page.self) { page in
                    switch page {
                    case .customer: PartnerPicker(selection: $cart.partner)
                    case .invoices: CashInvoicesView { show(.invoice($0)) }
                    case .receipts: CashReceiptsView(register: registerId, code: register?.code ?? "") { path.append(.receipt($0)) }
                    case .receipt(let id): CashReceiptView(id: id, register: registerId) { show(.done($0)) }
                    case .parked: CashParkedView(register: registerId, resume: { p in Task { await resume(p) } }, discard: { p in Task { await discard(p) } })
                    case .report: CashReportView(register: registerId)
                    }
                }
        }
        .noticeBanner()
        .background(UseWatcher(lock: lock))
        .background(CustomerSceneRequest().accessibilityHidden(true))
        .onAppear { CustomerDisplay.shared.open() }
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidChangeNotification)) { _ in lock.used() }
        .onChange(of: cart) { lock.used() }
        .task { await load(); await lock.refresh() }
        .sheet(item: $sheet) { present($0) }
        .fullScreenCover(item: $window) { fill($0.stage) }
        .confirmationDialog(L("cash.abortQuestion"), isPresented: $isLeaving, titleVisibility: .visible) {
            Button(L("cash.parkAndLeave")) { Task { await park(nil); leave() } }
            Button(L("cash.abort"), role: .destructive) { Task { await abort(); leave() } }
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
            RegisterDesk(cart: $cart, actions: RegisterDesk.Actions(
                customer: { path.append(.customer) }, invoices: { path.append(.invoices) }, receipts: { path.append(.receipts) },
                move: { sheet = .move }, close: { startClosing(register) }, abort: { Task { await abort() } },
                free: { sheet = .line(CashLineForm(unit: L("cash.line.piece"))) }, edit: { sheet = .line(CashLineForm($0)) },
                park: { gross in parkOrOpen(gross) }, discount: { sheet = .discount($0) }, lock: { lockNow() }, receipt: { try await openReceipt($0) }
            ), parked: model.parkedCash(at: registerId).count, add: { add($0, quantity: $1) }, pay: { show(.pay($0 == .cash ? .cash : .card, due: $1, given: $2)) })
        } else {
            VStack(spacing: 0) {
                CashGoods(receipt: { try await openReceipt($0) }) { add($0) }
                Divider()
                CashBonPanel(cart: $cart, serials: { sheet = .serials($0) }, edit: { sheet = .line(CashLineForm($0)) }, discount: { sheet = .discount($0) }, customer: { path.append(.customer) }, pay: { show(.pay($0 == .cash ? .cash : .card, due: $1, given: "")) }, abort: { Task { await abort() } }).frame(maxHeight: 340)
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
                Button(L("cash.free"), systemImage: "square.and.pencil") { sheet = .line(CashLineForm(unit: L("cash.line.piece"))) }
                Button(L("cash.discountAll"), systemImage: "percent") { sheet = .discount(CashDiscountTarget()) }.disabled(cart.lines.isEmpty)
                Button(L("cash.park"), systemImage: "tray.and.arrow.down") { Task { await park(nil) } }.disabled(cart.lines.isEmpty)
                Button(L("cash.parkedCount", model.parkedCash(at: registerId).count), systemImage: "tray.and.arrow.up") { path.append(.parked) }.disabled(!cart.lines.isEmpty)
                Divider()
                Button(L("cash.payInvoice"), systemImage: "doc.text") { path.append(.invoices) }
                Button(L("cash.receipts"), systemImage: "list.bullet.rectangle") { path.append(.receipts) }
                Button(L("cash.move"), systemImage: "arrow.left.arrow.right") { sheet = .move }
                Button(L("cash.close"), systemImage: "flag.checkered") { startClosing(register) }.disabled(!cart.lines.isEmpty)
                Divider()
            }
            Button(L("cash.last"), systemImage: "arrow.counterclockwise") { Task { await openLast() } }
            Button(L("cash.report"), systemImage: "chart.bar") { path.append(.report) }
            Button(L("cash.lock.settings"), systemImage: "lock.shield") { sheet = .lock }
            Button(L("cash.printer"), systemImage: "printer") { sheet = .printer }
            if (registers?.count ?? 0) > 1 { Button(L("cash.other"), systemImage: "arrow.triangle.swap") { registerId = "" }.disabled(!cart.lines.isEmpty) }
        } label: { Label(L("cash.menu"), systemImage: "ellipsis.circle") }
        .disabled(model.hasUnansweredCash)
    }

    @ViewBuilder private func present(_ item: Sheet) -> some View {
        switch item {
        case .serials(let product): CashSerialsView(product: product, chosen: cart.lines.first { $0.id == product.id }?.serials ?? []) { put(product, serials: $0) }
        case .move: CashMoveView { await book(.movement($0, amount: $1, note: $2, at: registerId)) }
        case .close(let shift): CashCloseView(register: registerId, shift: shift) { done in
            sheet = .paper(.shift(done.id))
            await load()
        }
        case .line(let form): CashLineView(form: form, cart: $cart)
        case .discount(let target): CashDiscountView(target: target, current: target.line == nil ? cart.discount : target.line?.reduction) { new in
            if let line = target.line { cart.discount(line.id, new) } else { cart.discount = new }
        }
        case .printer: PrinterView()
        case .lock: RegisterLockSettings()
        case .paper(let paper): CashPaperView(paper: paper)
        }
    }
    @ViewBuilder private func fill(_ window: Stage) -> some View {
        switch window {
        case .pay(let way, let due, let given): CashPayWindow(way: way, due: due, given: given, cancel: { closeWindow() }) { t in
            guard let order = CashOrder.sale(cart, at: registerId, by: t.method, given: t.tendered, card: t.cardPart) else { return }
            await book(order)
        }
        case .invoice(let invoice): CashPayWindow(way: .cash, due: invoice.open, invoice: invoice, cancel: { closeWindow() }) { t in
            guard let amount = t.due else { return }
            await book(.invoice(invoice.id, amount: amount, at: registerId, by: t.method, given: t.tendered, card: t.cardPart))
        }
        case .done(let receipt): CashDoneWindow(receipt: receipt, offersLink: register?.receiptDownload == true) { closeWindow() }
        }
    }
    /// Offene Blätter schließen erst; zwei Übergänge gleichzeitig verschluckt das System.
    private func show(_ new: Stage) {
        let hadSheet = sheet != nil
        sheet = nil
        if case .done(let receipt) = new { CustomerDisplay.shared.show(receipt) }
        guard hadSheet, window == nil else { window = Shown(stage: new); return }
        Task {
            try? await Task.sleep(for: .milliseconds(600))
            window = Shown(stage: new)
        }
    }
    private func closeWindow() {
        model.notice = nil
        window = nil
        CustomerDisplay.shared.next()
    }
    private func leave() { CustomerDisplay.shared.close(); dismiss() }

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
    private func lockNow() { if lock.canLock { lock.lock() } else { sheet = .lock } }
    private func parkOrOpen(_ gross: String?) { if cart.lines.isEmpty { path.append(.parked) } else { Task { await park(gross) } } }
    private func park(_ gross: String?) async {
        guard let shift = register?.shift, !cart.lines.isEmpty else { return }
        let old = cart
        cart = CashCart()
        await model.park(old, at: registerId, shift: shift.id, gross: gross)
    }
    private func resume(_ parked: ParkedCash) async {
        guard let shift = register?.shift, cart.lines.isEmpty else { return }
        cart = await model.resume(parked, shift: shift.id)
        path = []
        try? await model.api.startCashReceipt(cart.receipt, at: registerId)
    }
    private func discard(_ parked: ParkedCash) async {
        await model.dropParked(parked)
        if parked.shift == register?.shift?.id { try? await model.api.abortCashReceipt(parked.id, at: registerId) }
    }
    private func openReceipt(_ text: String) async throws -> Bool {
        guard let code = register?.code, let number = Cash.receiptNumber(text, register: code), let row = try await model.api.cashReceipt(number: number, code: code, at: registerId) else { return false }
        path.append(.receipt(row.id))
        return true
    }
    private func openLast() async {
        _ = await model.attempt { if let row = try await model.api.lastCashReceipt(registerId) { path = [.receipt(row.id)] } else { path = [.receipts] } }
    }
    private func abort() async {
        let old = cart.receipt
        cart = CashCart()
        try? await model.api.abortCashReceipt(old, at: registerId)
    }
    private func book(_ order: CashOrder) async {
        guard let receipt = await model.book(order) else {
            // Ohne Antwort zeigt die Kasse nur noch „Noch einmal senden“
            if model.hasUnansweredCash { sheet = nil; window = nil }
            return
        }
        finished(receipt)
    }
    private func finished(_ receipt: CashReceipt) {
        if receipt.kind == "sale" || receipt.id == cart.receipt { cart = CashCart() }
        path = []
        show(.done(receipt))
        Task { await model.sync() }
    }
}

/// Suchen, scannen oder aus den meistverkauften wählen
private struct CashGoods: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashProduct]?
    let receipt: @MainActor (String) async throws -> Bool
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
            if hits.isEmpty, try await receipt(text) { search = ""; return }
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
    let edit: @MainActor (CashCart.Line) -> Void
    let discount: @MainActor (CashDiscountTarget) -> Void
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
                    ForEach(Array(cart.lines.enumerated()), id: \.element.id) { index, line in row(line, gross: current?.gross(of: index), granted: current?.discount(of: index), worth: current?.worth(of: index)) }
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
                CashDiscountRow(cart: cart, granted: current?.discount)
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
    private func row(_ line: CashCart.Line, gross: String?, granted: String?, worth: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(line.title).font(.headline)
                Spacer()
                Text(gross.map(Format.euro) ?? "…").monospacedDigit()
            }
            .accessibilityElement(children: .combine)
            if !line.discountText(granted).isEmpty { Text(line.discountText(granted)).font(.subheadline).foregroundStyle(Theme.good) }
            HStack(spacing: 16) {
                if line.product.serial {
                    Button(line.serials.joined(separator: ", ")) { serials(line.product) }.font(.subheadline)
                } else {
                    Button { cart.step(line.id, by: -1) } label: { Image(systemName: "minus.circle").font(.title2) }.disabled(line.quantity == 1).accessibilityLabel(L("cash.less", line.title))
                    Text("\(line.quantity)").monospacedDigit().frame(minWidth: 24)
                    Button { cart.step(line.id, by: 1) } label: { Image(systemName: "plus.circle").font(.title2) }.accessibilityLabel(L("cash.more", line.title))
                    Text(line.product.unit).font(.subheadline).foregroundStyle(Color.secondary)
                }
                Spacer()
                Button { discount(CashDiscountTarget(line: line, worth: worth)) } label: { Image(systemName: "percent") }.accessibilityLabel(L("cash.discountLine") + ": " + line.title)
                Button { edit(line) } label: { Image(systemName: "pencil") }.accessibilityLabel(L("cash.line") + ": " + line.title)
                Button(role: .destructive) { cart.lines.removeAll { $0.id == line.id } } label: { Image(systemName: "trash") }.accessibilityLabel(L("sale.remove", line.title))
            }
            .buttonStyle(.borderless)
        }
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
    @State private var isScanning = false
    let register: ObjectID
    let code: String
    let open: @MainActor (ObjectID) -> Void
    var body: some View {
        List {
            if let found {
                ForEach(found) { r in
                    Button { open(r.id) } label: {
                        LabeledContent { Text(Format.euro(r.gross)).monospacedDigit() } label: {
                            Text("\(r.number) · \(L(r.status == "aborted" ? "cash.kind.aborted" : "cash.kind.\(r.kind)"))")
                            Text([Format.dateTime(r.finishedAt), r.method.map { L("cash.method.\($0)") } ?? "", r.partnerName, r.voided ? L("cash.voided") : ""].filter { !$0.isEmpty }.joined(separator: " · "))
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
        .onSubmit(of: .search) { let text = search; Task { await take(text) } }
        .toolbar { Button(L("scan.action"), systemImage: "qrcode.viewfinder") { isScanning = true } }
        .sheet(isPresented: $isScanning) {
            ScannerView { scanned in
                if case .number(let text) = scanned { Task { await take(text) } } else { model.notice = .key("scan.unknown") }
            }
        }
        .navigationTitle(L("cash.receipts"))
    }
    /// Der Strichcode vom Bon öffnet den Beleg sofort
    private func take(_ text: String) async {
        _ = await model.attempt {
            if let number = Cash.receiptNumber(text, register: code), let row = try await model.api.cashReceipt(number: number, code: code, at: register) { open(row.id) } else { search = text }
        }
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
    @State private var isMailing = false
    @State private var isReturning = false
    @State private var mailed: String?
    var body: some View {
        RemoteView(load: { try await model.api.cashReceipt(id) }) { receipt, _ in
            ScrollView {
                VStack(spacing: 24) {
                    BonPaper(paper: .receipt(id, copy: true))
                    VStack(spacing: 12) {
                        PrintButton(paper: .receipt(id, copy: true), title: L("cash.printAgain"), isLarge: true)
                        Button { isMailing = true } label: { BigLabel(title: L("cash.mail"), icon: "envelope") }
                        if receipt.returnable == true { Button { isReturning = true } label: { BigLabel(title: L("cash.return"), icon: "arrow.uturn.backward") } }
                        if receipt.voidable { Button(role: .destructive) { isVoiding = true } label: { BigLabel(title: L("cash.void"), icon: "xmark.circle") } }
                        if let mailed { Label(mailed, systemImage: "envelope").labelStyle(.compact).foregroundStyle(Color.secondary) }
                    }
                    .buttonStyle(.bordered).frame(maxWidth: 380)
                }
                .padding(20).frame(maxWidth: .infinity)
            }
            .background(Color(.systemGroupedBackground))
            .sheet(isPresented: $isMailing) { CashMailView(receipt: receipt) { mailed = $0 } }
            .sheet(isPresented: $isReturning) {
                CashReturnView(receipt: receipt, register: register) { result in
                    isReturning = false
                    guard let result else { return }
                    // Erst das eigene Blatt schließen, dann den Beleg zeigen
                    try? await Task.sleep(for: .milliseconds(600))
                    voided(result)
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

private struct CashPaperView: View {
    @Environment(\.dismiss) private var dismiss
    let paper: CashPaper
    var body: some View {
        ScrollView { VStack(spacing: 24) { BonPaper(paper: paper); PrintButton(paper: paper, title: L("cash.print"), isLarge: true).buttonStyle(.bordered).frame(maxWidth: 380) }.padding(20) }.background(Color(.systemGroupedBackground)).finished(L("cash.closedTitle"), button: L("cash.finish")) { dismiss() }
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
