import NexoraCore
import SwiftUI

/// Registrierkasse in voller Größe: auf dem iPad die Theke mit Ziffernblock, schmal eine Liste mit Bon
struct RegisterView: View {
    private enum Place: Hashable { case customer, invoices, receipts, receipt(ObjectID), parked, report, shop(ShopPlace) }
    private enum Sheet: Identifiable {
        case line(CashLineForm), discount(CashDiscountTarget), move, close(CashShift), printer, lock, paper(CashPaper)
        /// Exemplare wählen; mit Zeile nur für diese
        case serials(CashProduct, line: ObjectID?)
        case voucherSale, pickup, slip(CashSlipForm)
        var id: String {
            switch self {
            case .serials(let x, let line): line ?? x.id
            case .line(let x): "line.\(x.line?.id ?? "new")"
            case .discount: "discount"
            case .move: "move"
            case .close: "close"
            case .printer: "printer"
            case .lock: "lock"
            case .paper(let x): "paper.\(x.hashValue)"
            case .voucherSale: "voucherSale"
            case .pickup: "pickup"
            case .slip: "slip"
            }
        }
    }
    /// Bezahlen und Ergebnis füllen den ganzen Bildschirm
    private enum Stage { case pay(CashTender.Way, CashPreview, given: String), invoice(CashInvoice), done(CashReceipt) }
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
    @State private var path: [Place] = []
    @State private var sheet: Sheet?
    @State private var window: Shown?
    @State private var isLeaving = false
    @State private var isBusy = false

    private var register: CashRegister? { registers?.first { $0.id == registerId } }

    var body: some View {
        NavigationStack(path: $path) {
            content
                .kitStyles()
                .screen(register?.title ?? L("cash.title"), leading: .none, titleLines: 1) {
                    // Am iPad liegt die Taste groß in der Leiste unten
                    if width != .regular, register?.shift != nil { Button(L("cash.lock"), icon: "lock.fill") { lockNow() } }
                    if let register { menu(register) }
                    Button(L("cash.leave")) { if cart.isEmpty { leave() } else { isLeaving = true } }.buttonStyle(HeaderButtonStyle(tone: .bad))
                }
                .navigationDestination(for: Place.self) { page in
                    switch page {
                    case .customer: PartnerPicker(selection: $cart.partner)
                    case .invoices: CashInvoicesView { show(.invoice($0)) }
                    case .receipts: CashReceiptsView(register: registerId, code: register?.code ?? "", purchases: { path.append(.shop(.purchases)) }) { path.append(.receipt($0)) }
                    case .receipt(let id): CashReceiptView(id: id, register: registerId) { show(.done($0)) }
                    case .parked: CashParkedView(register: registerId, resume: { p in Task { await resume(p) } }, discard: { p in Task { await discard(p) } })
                    case .report: CashReportView(register: registerId)
                    case .shop(let place): ShopPage(place: place, actions: shop)
                    }
                }
        }
        .environment(\.tabSpace, 0)
        .background(UseWatcher(lock: lock))
        .background(CustomerSceneRequest().accessibilityHidden(true))
        .onAppear { CustomerDisplay.shared.open() }
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidChangeNotification)) { _ in lock.used() }
        .onChange(of: cart) { lock.used() }
        .task { await load(); await lock.refresh() }
        .sheet(item: $sheet) { present($0) }
        .fullScreenCover(item: $window) { fill($0.stage) }
        .ask(L("cash.abortQuestion"), isPresented: $isLeaving) {
            Button(L("cash.parkAndLeave")) { Task { await park(nil); leave() } }
            Button(L("cash.abort"), role: .destructive) { Task { await abort(); leave() } }
        }
    }

    @ViewBuilder private var content: some View {
        if let failure, registers == nil {
            EmptyNote(L("state.notLoaded"), icon: "wifi.exclamationmark", text: failure) { Button(L("action.retry")) { Task { await load() } }.act() }
        } else if registers == nil { ProgressView().accessibilityLabel(L("state.loading")) }
        else if registers?.isEmpty == true { EmptyNote(L("cash.none"), icon: "eurosign.square", text: L("cash.noneHint")) }
        else if model.hasUnansweredCash {
            EmptyNote(L("cash.unanswered"), icon: "exclamationmark.arrow.triangle.2.circlepath", text: L("sale.unanswered")) {
                Button(L("sale.resend")) { Task { if let receipt = await model.repeatCash() { finished(receipt) } } }.prominent()
            }
        } else if let register {
            VStack(spacing: 0) {
                if register.isTraining { Label(L("cash.training"), icon: "graduationcap").labelStyle(.compact).font(.nx(.subheadline)).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal).padding(.vertical, 8).foregroundStyle(Theme.wait).background(Theme.wait.opacity(0.12)) }
                if register.shift == nil { closed(register) } else { desk(register) }
            }
        } else {
            Page { Card(L("cash.which")) { ForEach(registers ?? []) { r in Button(r.title) { registerId = r.id }.act() } } }
        }
    }

    private func closed(_ register: CashRegister) -> some View {
        EmptyNote(L("cash.closed"), icon: "lock", text: L("cash.closedHint")) {
            Button(L("cash.open")) {
                isBusy = true
                Task { _ = await model.attempt { replace(try await model.api.openCashRegister(register.id)) }; isBusy = false }
            }
            .prominent().controlSize(.large).disabled(isBusy)
        }
    }
    @ViewBuilder private func desk(_ register: CashRegister) -> some View {
        if width == .regular {
            RegisterDesk(cart: $cart, actions: RegisterDesk.Actions(
                customer: { path.append(.customer) }, invoices: { path.append(.invoices) }, receipts: { path.append(.receipts) },
                move: { sheet = .move }, close: { startClosing(register) }, abort: { Task { await abort() } },
                free: { sheet = .line(CashLineForm(unit: L("cash.line.piece"))) }, edit: { sheet = .line(CashLineForm($0)) },
                park: { gross in parkOrOpen(gross) }, discount: { sheet = .discount($0) }, lock: { lockNow() }, last: { Task { await openLast() } },
                scan: { try await scan($0) }, shop: { path.append(.shop($0)) }, serials: { sheet = .serials($0.product, line: $0.id) }, pickup: { sheet = .pickup }
            ), register: registerId, parked: model.parkedCash(at: registerId).count, add: { add($0, quantity: $1) }, pay: { show(.pay($0 == .cash ? .cash : .card, $1, given: $2)) })
        } else {
            CashPhone(cart: $cart, register: registerId, serials: { sheet = .serials($0.product, line: $0.id) }, pickup: { sheet = .pickup }, edit: { sheet = .line(CashLineForm($0)) }, discount: { sheet = .discount($0) }, customer: { path.append(.customer) }, pay: { show(.pay($0 == .cash ? .cash : .card, $1, given: "")) }, abort: { Task { await abort() } }) {
                CashGoods(scan: { try await scan($0) }) { add($0) }
            }
        }
    }
    private func startClosing(_ register: CashRegister) {
        guard let shift = register.shift else { return }
        Task { _ = await model.attempt { let now = try await model.api.cashShift(shift.id); sheet = .close(now) } }
    }

    private func menu(_ register: CashRegister) -> some View {
        ActionMenu(title: L("cash.menu")) {
            // Am iPad stehen diese Funktionen unten in der Leiste
            if register.shift != nil { Button(L("shop.title"), icon: "storefront") { path.append(.shop(.home)) } }
            if register.shift != nil, width != .regular {
                Button(L("cash.free"), icon: "square.and.pencil") { sheet = .line(CashLineForm(unit: L("cash.line.piece"))) }
                Button(L("cash.discountAll"), icon: "percent") { sheet = .discount(CashDiscountTarget()) }.disabled(cart.lines.isEmpty)
                Button(L("cash.park"), icon: "tray.and.arrow.down") { Task { await park(nil) } }.disabled(cart.isEmpty)
                Button(L("cash.parkedCount", model.parkedCash(at: registerId).count), icon: "tray.and.arrow.up") { path.append(.parked) }.disabled(!cart.isEmpty)
                Button(L("cash.payInvoice"), icon: "doc.text") { path.append(.invoices) }
                Button(L("cash.receipts"), icon: "list.bullet.rectangle") { path.append(.receipts) }
                Button(L("cash.move"), icon: "arrow.left.arrow.right") { sheet = .move }
                Button(L("cash.close"), icon: "flag.checkered") { startClosing(register) }.disabled(!cart.isEmpty)
            }
            if register.shift != nil { Button(L("shop.asSlip"), icon: "doc.text") { sheet = .slip(slipForm) }.disabled(!canBecomeSlip) }
            if register.shift == nil || width != .regular { Button(L("cash.last"), icon: "arrow.counterclockwise") { Task { await openLast() } } }
            Button(L("cash.report"), icon: "chart.bar") { path.append(.report) }
            Button(L("cash.lock.settings"), icon: "lock.shield") { sheet = .lock }
            Button(L("cash.printer"), icon: "printer") { sheet = .printer }
            if (registers?.count ?? 0) > 1 { Button(L("cash.other"), icon: "arrow.triangle.swap") { registerId = "" }.disabled(!cart.isEmpty) }
        } label: { Label(L("cash.menu"), icon: "ellipsis.circle") }
        .disabled(model.hasUnansweredCash)
    }

    @ViewBuilder private func present(_ item: Sheet) -> some View {
        switch item {
        case .serials(let product, let id):
            let line = cart.lines.first { $0.id == id ?? product.id }
            CashSerialsView(product: product, chosen: line?.serials ?? [], needed: line?.wanted) { if let id { cart.setSerials($0, of: id) } else { put(product, serials: $0) } }
        case .voucherSale: VoucherSaleView { sell($0) }
        case .pickup: PickupChoiceView(cart: cart) { (cart.pickup, cart.pickupNote) = ($0, $0 && !$1.isEmpty ? $1 : nil) }
        case .slip(let form): SlipEditor(form: form) { _ in Task { await abort() } }.roomySheet()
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
        case .paper(let paper): CashPaperView(paper: paper, title: L("cash.closedTitle"), print: L("cash.print"))
        }
    }
    @ViewBuilder private func fill(_ window: Stage) -> some View {
        switch window {
        case .pay(let way, let preview, let given): CashPayWindow(way: way, due: preview.payable, given: given, redeemed: preview.redeemed ?? [], isTraining: register?.isTraining == true, reprice: repricing, cancel: { closeWindow() }) { t, _ in
            // Ein Coupon, der nicht zählt, bleibt unbenutzt; der Server lehnte ihn sonst ab
            var sold = cart
            if preview.coupon?.problem != nil { sold.coupon = nil }
            guard let order = CashOrder.sale(sold, at: registerId, by: t.method, given: t.tendered, card: t.cardPart) else { return }
            await book(order)
        }
        case .invoice(let invoice): CashPayWindow(way: .cash, due: invoice.open, invoice: invoice, isTraining: register?.isTraining == true, cancel: { closeWindow() }) { t, paid in
            await book(.invoice(invoice.id, amount: paid.amount, at: registerId, by: t.method, given: t.tendered, card: t.cardPart, vouchers: paid.vouchers))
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
    /// Auftrag und Anzahlung werden allein kassiert
    private var takesGoods: Bool {
        if cart.isLocked { model.notice = .key("shop.oneKind") }
        return !cart.isLocked
    }
    private func add(_ product: CashProduct, quantity: Int = 1) {
        guard takesGoods else { return }
        if product.serial { sheet = .serials(product, line: nil) } else { put(product, quantity: quantity) }
    }
    private func put(_ product: CashProduct, serials: [String] = [], quantity: Int = 1) {
        let isFirst = cart.isEmpty
        cart.add(product, serials: serials, quantity: quantity)
        if isFirst { begin() }
    }
    /// Die TSE erfährt den Beginn mit der ersten Position; scheitert das, holt es der Abschluss nach.
    private func begin() {
        guard !cart.isEmpty else { return }
        Task { [cart, registerId] in try? await model.api.startCashReceipt(cart.receipt, at: registerId) }
    }

    // Ladenalltag
    private var shop: ShopActions {
        ShopActions(
            open: { place in if case .receipt(let id) = place { path.append(.receipt(id)) } else { path.append(.shop(place)) } },
            scan: { text in _ = await model.attempt { if try await !scan(text) { model.notice = .key("scan.unknown"); throw CancellationError() } } },
            desk: register?.shift == nil ? nil : ShopActions.Desk(
                add: { path = []; add($0) }, take: { slip in Task { await take(slip) } },
                redeem: redeeming, sell: { sheet = .voucherSale },
                collect: { order in start { $0.order = order } }, deposit: { deposit in start { $0.deposit = deposit } }
            )
        )
    }
    /// Öffnet, was zum Strichcode gehört; false, wenn es nichts ist, was die Kasse kennt
    private func scan(_ text: String) async throws -> Bool {
        let code = Cash.voucherCode(text), hit: CashHit
        do { hit = try await model.api.cashScan(text) } catch let error as ServerError where error.status == 404 && code == nil { return false }
        switch hit.type {
        case .receipt: path.append(.receipt(hit.id))
        case .slip:
            let slip = try await model.api.cashSlip(hit.id)
            if slip.status == .open, cart.isEmpty { try await load(slip) } else { path.append(.shop(.slip(hit.id))) }
        case .voucher:
            if let code, cart.hasGoods {
                // Der Grund steht schon in der Meldung und soll stehen bleiben
                if await !redeem(code) { throw CancellationError() }
            } else { path.append(.shop(.voucher(hit.id))) }
        case .coupon:
            if let coupon = Cash.couponCode(text), !cart.lines.isEmpty {
                if await !redeem(coupon) { throw CancellationError() }
            } else { path.append(.shop(.coupon(hit.id))) }
        default: path.append(.shop(ShopPlace(hit)))
        }
        return true
    }
    /// Auftrag, Anzahlung oder Kaufzettel beginnen einen eigenen Bon
    private func start(_ change: (inout CashCart) -> Void) {
        guard cart.isEmpty else { model.notice = .key("shop.cartFull"); return }
        var new = CashCart()
        change(&new)
        cart = new
        path = []
        begin()
    }
    private func take(_ slip: CashSlip) async {
        if cart.isEmpty { _ = await model.attempt { try await load(slip) } } else { model.notice = .key("shop.cartFull") }
    }
    private func load(_ slip: CashSlip) async throws {
        let new = try await model.api.cashCart(from: slip, isSale: true)
        // Inzwischen kann ein Artikel auf den Bon gekommen sein
        guard cart.isEmpty else { model.notice = .key("shop.cartFull"); throw CancellationError() }
        start { $0 = new }
    }
    private func sell(_ amounts: [String]) {
        guard takesGoods else { return }
        let isFirst = cart.isEmpty
        cart.voucherSales = (cart.voucherSales ?? []) + amounts
        path = []
        if isFirst { begin() }
    }
    /// Erst prüfen, dann anrechnen: Ein abgelehnter Gutschein sperrt den Bon nicht.
    private func redeem(_ text: String) async -> Bool {
        guard let code = Cash.voucherCode(text) ?? Cash.couponCode(text) else { model.notice = .key("shop.voucher.invalid"); return false }
        guard cart.hasGoods else { model.notice = .key("shop.voucher.needsGoods"); return false }
        let known = cart.vouchers ?? []
        guard !known.contains(code) else { model.notice = .key("shop.voucher.twice"); return false }
        return await reprice(known + [code]) != nil
    }
    /// Rechnet den Bon mit genau diesen Gutscheinen neu; nil und eine Meldung, wenn der Server sie ablehnt
    private func reprice(_ codes: [String]) async -> CashPreview? {
        let coupon = codes.first { Cash.voucherCode($0) == nil }, vouchers = codes.filter { Cash.voucherCode($0) != nil }
        guard coupon == nil || !cart.lines.isEmpty else { model.notice = .key("shop.coupon.onlyGoods"); return nil }
        var new = cart
        new.vouchers = vouchers.isEmpty ? nil : vouchers
        if let coupon { new.coupon = coupon }
        guard let body = new.body else { return nil }
        var preview: CashPreview?
        _ = await model.attempt { preview = try await model.api.cashPreview(body, at: registerId) }
        guard preview != nil, new.receipt == cart.receipt else { return nil }
        if coupon != nil, let problem = preview?.coupon?.problem { model.notice = .key("shop.coupon.p.\(problem)"); return nil }
        (cart.vouchers, cart.coupon) = (new.vouchers, new.coupon)
        return preview
    }
    private var redeeming: (@MainActor (String) async -> Bool)? {
        guard cart.hasGoods else { return nil }
        return { code in
            guard await redeem(code) else { return false }
            path = []
            return true
        }
    }
    /// Nur Ware lässt sich mit Gutscheinen bezahlen
    private var repricing: (@MainActor ([String]) async -> CashPreview?)? {
        guard cart.hasGoods else { return nil }
        return { await reprice($0) }
    }
    private var canBecomeSlip: Bool { !cart.lines.isEmpty && cart.slip == nil && (cart.voucherSales ?? []).isEmpty && (cart.vouchers ?? []).isEmpty }
    private var slipForm: CashSlipForm {
        var form = CashSlipForm()
        (form.cart, form.hasPickup, form.note) = (cart, cart.pickup == true, cart.pickupNote ?? "")
        return form
    }
    private func lockNow() { if lock.canLock { lock.lock() } else { sheet = .lock } }
    private func parkOrOpen(_ gross: String?) { if cart.isEmpty { path.append(.parked) } else { Task { await park(gross) } } }
    private func park(_ gross: String?) async {
        guard let shift = register?.shift, !cart.isEmpty else { return }
        let old = cart
        cart = CashCart()
        await model.park(old, at: registerId, shift: shift.id, gross: gross)
    }
    private func resume(_ parked: ParkedCash) async {
        guard let shift = register?.shift, cart.isEmpty else { return }
        cart = await model.resume(parked, shift: shift.id)
        path = []
        try? await model.api.startCashReceipt(cart.receipt, at: registerId)
    }
    private func discard(_ parked: ParkedCash) async {
        await model.dropParked(parked)
        if parked.shift == register?.shift?.id { try? await model.api.abortCashReceipt(parked.id, at: registerId) }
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
    /// Kaufzettel, Gutschein, Abholschein, Auftrag oder Beleg
    let scan: @MainActor (String) async throws -> Bool
    let add: @MainActor (CashProduct) -> Void

    var body: some View {
        Page {
            Card { ScanSearchField(title: L("sale.search"), text: $search, staysReady: true) { code in Task { await take(code) } } }
            Card(L(search.isEmpty ? "cash.often" : "scan.hits")) {
                if let found {
                    ForEach(found) { p in
                        Button { add(p); search = "" } label: { ProductRow(product: p) }.buttonStyle(RowStyle())
                    }
                    if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted) }
                } else { ProgressView().accessibilityLabel(L("state.loading")) }
            }
        }
        .findsProducts(search, found: $found)
    }
    /// Genau dieser Artikel oder der einzige Treffer; bei mehreren entscheidet die Person.
    private func take(_ code: ScannedCode) async {
        guard case .number(let text) = code else { model.notice = .key("scan.unknown"); return }
        _ = await model.attempt {
            if Cash.voucherCode(text) != nil { search = ""; _ = try await scan(text); return }
            let hits = try await model.api.cashProducts(text)
            if let exact = CashProduct.only(text, in: hits) { add(exact); search = "" }
            else if try await scan(text) { search = "" }
            else { (search, found) = (text, hits) }
        }
    }
}

/// Kasse auf dem iPhone: Artikel und Bon als zwei Bereiche in voller Höhe, Summe und Bezahlen immer unten
private struct CashPhone<Goods: View>: View {
    private enum Side: Hashable { case goods, bon }
    private struct PreviewKey: Equatable { var body: JSONValue?; var attempt: Int }
    @Environment(AppModel.self) private var model
    @Binding var cart: CashCart
    let register: ObjectID
    let serials: @MainActor (CashCart.Line) -> Void
    let pickup: @MainActor () -> Void
    let edit: @MainActor (CashCart.Line) -> Void
    let discount: @MainActor (CashDiscountTarget) -> Void
    let customer: @MainActor () -> Void
    let pay: @MainActor (CashMethod, CashPreview) -> Void
    let abort: @MainActor () -> Void
    @ViewBuilder let goods: Goods
    @State private var side = Side.goods
    @State private var total = CashTotal()
    @State private var attempt = 0
    @State private var isAborting = false

    private var current: CashPreview? { total.current(cart) }

    var body: some View {
        VStack(spacing: 0) {
            SectionTabs(selection: $side, tabs: [(.goods, L("hit.product")), (.bon, L("cash.bon"))], counts: [.bon: cart.pieces(current)])
            if side == .goods { goods } else { bon }
            Theme.line.frame(height: 1)
            VStack(alignment: .leading, spacing: 8) {
                if let problem = total.problem {
                    Label(problem, icon: "exclamationmark.circle").labelStyle(.compact).foregroundStyle(Theme.bad)
                    Button(L("action.retry")) { attempt += 1 }.act()
                }
                if needsCustomer { Label(L("sale.needsCustomer"), icon: "person.crop.circle.badge.exclamationmark").labelStyle(.compact).foregroundStyle(Theme.wait) }
                CashHints(cart: $cart, current: current, serials: serials)
                CashDiscountRow(cart: cart, granted: current?.discount)
                CashBoard(count: cart.pieces(current), current: current).clipShape(.rect(cornerRadius: Theme.corner))
                HStack(spacing: 8) {
                    ForEach([CashMethod.card, .cash], id: \.self) { method in
                        Button(L("cash.method.\(method.rawValue)"), icon: method == .cash ? "banknote" : "creditcard") { start(method) }.prominent(method == .cash ? .good : .neutral).controlSize(.large)
                    }
                }
                .disabled(current == nil || needsCustomer)
            }
            .font(.nx(.subheadline))
            .padding(12).background(Theme.panel)
        }
        .kitStyles()
        .task(id: PreviewKey(body: cart.body, attempt: attempt)) { await total.calculate(cart, at: register, with: model) }
    }

    private var bon: some View {
        Page {
            Card {
                if cart.isEmpty { Text(L("cash.empty")).foregroundStyle(Theme.muted) }
                ForEach(Array(cart.lines.enumerated()), id: \.element.id) { index, line in row(line, gross: current?.gross(of: index), granted: current?.discount(of: index), worth: current?.worth(of: index)) }
                ForEach(Array((current?.others ?? []).enumerated()), id: \.offset) { _, line in LabeledContent(line.label, value: Format.euro(line.gross)) }
                ForEach(Array((cart.voucherSales ?? []).enumerated()), id: \.offset) { index, amount in
                    HStack {
                        Text(L("shop.voucher")).font(.nx(.headline))
                        Spacer()
                        Text(Format.euro(amount)).monospacedDigit()
                        Button(role: .destructive) { cart.voucherSales?.remove(at: index) } label: { Symbol("trash") }.iconAct(.bad).accessibilityLabel(L("sale.remove", L("shop.voucher")))
                    }
                }
            } header: {
                HStack {
                    Text(L("cash.bon"))
                    Spacer()
                    Button(cart.partner?.name ?? L("sale.anonymous"), icon: "person.crop.circle") { customer() }.actInline()
                    if cart.partner != nil { Button { cart.partner = nil } label: { Symbol("xmark") }.iconAct(.neutral).accessibilityLabel(L("action.clear")) }
                }
            }
            if !cart.isEmpty {
                Card {
                    if cart.hasGoods { Button(L("shop.pickup.make"), icon: "box.truck") { pickup() }.act(.primary, cart.pickup == true ? .solid : .soft) }
                    Button(L("cash.abort"), role: .destructive) { isAborting = true }.act(.bad)
                        .ask(L("cash.abortQuestion"), isPresented: $isAborting) { Button(L("cash.abort"), role: .destructive) { abort() } }
                }
            }
        }
    }
    private var needsCustomer: Bool { current?.needsCustomer == true && cart.partner == nil }
    private func start(_ method: CashMethod) { if let current { pay(method, current) } }
    private func row(_ line: CashCart.Line, gross: String?, granted: String?, worth: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(line.title).font(.nx(.headline))
                Spacer()
                Text(gross.map(Format.euro) ?? "…").monospacedDigit()
            }
            .accessibilityElement(children: .combine)
            Text([line.product.number, line.product.unit].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
            if !line.discountText(granted).isEmpty { Text(line.discountText(granted)).font(.nx(.subheadline)).foregroundStyle(Theme.good) }
            HStack(spacing: 8) {
                if line.product.serial {
                    Button(line.serials.isEmpty ? L("cash.serials") : line.serials.joined(separator: ", ")) { serials(line) }.actInline()
                } else if line.exact != nil { Text(Quantity.display(line.amount) + " " + line.product.unit).monospacedDigit() } else {
                    Button { cart.step(line.id, by: -1) } label: { Symbol("minus") }.iconAct(.neutral).disabled(line.quantity == 1).accessibilityLabel(L("cash.less", line.title))
                    Text("\(line.quantity)").monospacedDigit().frame(minWidth: 24)
                    Button { cart.step(line.id, by: 1) } label: { Symbol("plus") }.iconAct().accessibilityLabel(L("cash.more", line.title))
                }
                Spacer()
                Button { discount(CashDiscountTarget(line: line, worth: worth)) } label: { Symbol("percent") }.iconAct(.scan).accessibilityLabel(L("cash.discountLine") + ": " + line.title)
                Button { edit(line) } label: { Symbol("pencil") }.iconAct().accessibilityLabel(L("cash.line") + ": " + line.title)
                Button(role: .destructive) { cart.lines.removeAll { $0.id == line.id } } label: { Symbol("trash") }.iconAct(.bad).accessibilityLabel(L("sale.remove", line.title))
            }
        }
    }
}

private struct CashSerialsView: View {
    @Environment(\.dismiss) private var dismiss
    @State var chosen: [String]
    let product: CashProduct
    /// So viele stehen auf dem Kaufzettel
    let needed: Int?
    let done: @MainActor ([String]) -> Void
    init(product: CashProduct, chosen: [String], needed: Int? = nil, done: @escaping @MainActor ([String]) -> Void) {
        (self.product, self.needed, self.done) = (product, needed, done)
        _chosen = State(initialValue: chosen)
    }
    @Environment(AppModel.self) private var model
    var body: some View {
        RemoteView(load: { try await model.api.cashSerials(product.id) }) { list, _ in
            Page {
                Card {
                    if list.isEmpty { Text(L("cash.outOfStock")).foregroundStyle(Theme.muted) }
                    ForEach(list, id: \.self) { serial in
                        Button { if chosen.contains(serial) { chosen.removeAll { $0 == serial } } else { chosen.append(serial) } } label: {
                            HStack { Text(serial).monospaced().foregroundStyle(Theme.ink); Spacer(); if chosen.contains(serial) { Symbol("checkmark").foregroundStyle(Theme.accent) } }
                        }.buttonStyle(RowStyle())
                        .accessibilityAddTraits(chosen.contains(serial) ? .isSelected : [])
                    }
                } header: { Text(product.name) } footer: { if let needed { Text(L("shop.serialsNeeded", String(chosen.count), String(needed))) } }
            }
        }
        .sheetActions(L("cash.serials"), confirm: L("cash.take"), isValid: !chosen.isEmpty && chosen.count <= needed ?? .max) { done(chosen); dismiss() }
    }
}

private struct CashInvoicesView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashInvoice]?
    let choose: @MainActor (CashInvoice) -> Void
    var body: some View {
        Page {
            if let found {
                Card {
                    ForEach(found) { invoice in
                        Button { choose(invoice) } label: {
                            ListLine(number: invoice.number, title: invoice.partnerName) { Text(Format.euro(invoice.open)).font(.nx(.headline)).monospacedDigit() }
                        }.buttonStyle(RowStyle())
                    }
                    if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .search($search, prompt: L("cash.searchInvoice"))
        .task(id: search) {
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            do { let new = try await model.api.cashInvoices(search); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
        .screen(L("cash.payInvoice"))
    }
}

private struct CashReceiptsView: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashReceiptRow]?
    @State private var isScanning = false
    let register: ObjectID
    let code: String
    /// Suche über die verkaufte Ware, wenn der Bon fehlt
    let purchases: @MainActor () -> Void
    let open: @MainActor (ObjectID) -> Void
    var body: some View {
        Page {
            Card { Button(L("shop.purchases"), icon: "magnifyingglass") { purchases() }.act().accessibilityIdentifier("receipts.purchases") }
            if let found {
                Card {
                    ForEach(found) { r in
                        Button { open(r.id) } label: {
                            ListLine(number: String(r.number), title: L(r.status == "aborted" ? "cash.kind.aborted" : "cash.kind.\(r.kind)"), detail: [Format.dateTime(r.finishedAt), r.method.map { L("cash.method.\($0)") } ?? "", r.partnerName].filter { !$0.isEmpty }.joined(separator: " · ")) {
                                if r.voided { StatusLabel(L("cash.voided"), symbol: "xmark.circle", color: Theme.bad) }
                                Text(Format.euro(r.gross)).font(.nx(.headline)).monospacedDigit()
                            }
                        }.buttonStyle(RowStyle())
                        .disabled(r.status == "aborted")
                    }
                    if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .search($search, prompt: L("cash.searchReceipt"))
        .task(id: search) {
            guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
            do { let new = try await model.api.cashReceipts(register, search: search); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
        .onSubmit { let text = search; Task { await take(text) } }
        .sheet(isPresented: $isScanning) {
            ScannerView { scanned in
                if case .number(let text) = scanned { Task { await take(text) } } else { model.notice = .key("scan.unknown") }
            }
        }
        .screen(L("cash.receipts")) { Button(L("scan.action"), icon: "qrcode.viewfinder") { isScanning = true } }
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
        RemoteView(title: L("op.receipt"), load: { try await model.api.cashReceipt(id) }) { receipt, _ in
            ScrollView {
                VStack(spacing: 24) {
                    BonPaper(paper: .receipt(id, copy: true))
                    VStack(spacing: 10) {
                        PrintButton(paper: .receipt(id, copy: true), title: L("cash.printAgain"), isLarge: true).prominent(.paper)
                        ReceiptPapers(receipt: receipt)
                        Button { isMailing = true } label: { BigLabel(title: L("cash.mail"), icon: "envelope") }.act()
                        if let home = receipt.registerId, home != register { Text(L("cash.otherRegister", receipt.registerCode ?? "")).foregroundStyle(Theme.muted) }
                        else {
                            if receipt.returnable == true { Button { isReturning = true } label: { BigLabel(title: L("cash.return"), icon: "arrow.uturn.backward") }.act(.neutral) }
                            if receipt.voidable { Button(role: .destructive) { isVoiding = true } label: { BigLabel(title: L("cash.void"), icon: "xmark.circle") }.act(.bad) }
                        }
                        if let mailed { Label(mailed, icon: "envelope").labelStyle(.compact).foregroundStyle(Theme.muted) }
                    }
                    .frame(maxWidth: 380)
                }
                .padding(20).frame(maxWidth: .infinity)
            }
            .kitStyles().background(Theme.page)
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
            .screen(L("cash.receipt", String(receipt.number)))
        }
        .sheet(isPresented: $isVoiding) {
            Page {
                Card { Field(L("cash.voidReason"), text: $reason, axis: .vertical); Toggle(L("cash.defective"), isOn: $isDefective) } footer: { Text(L("cash.voidHint")) }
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
        Page {
            Card(L("cash.moveType")) { Choice(L("cash.moveType"), selection: $type) { ForEach(CashMovement.allCases, id: \.self) { Text(L("cash.type.\($0.rawValue)")).tag($0) } }.choiceLook(.list) }
            Card { Field(L("cash.amount"), text: $amount).keyboardType(.decimalPad); Field(L("cash.note"), text: $note, axis: .vertical) } footer: { if type == .expense { Text(L("cash.expenseHint")) } }
        }
        .sheetActions(L("cash.move"), confirm: L("cash.book"), isValid: Cash.amount(amount) != nil) { if let value = Cash.amount(amount) { await book(type, value, note.trimmingCharacters(in: .whitespaces)) } }
    }
}

private struct CashCloseView: View {
    @Environment(AppModel.self) private var model
    @State private var typed = ""
    @State private var form = CashCountForm()
    /// Nach Scheinen und Münzen gezählt; das Protokoll steht dann auf dem Z-Bon
    @State private var isByPiece = false
    @State private var note = ""
    private var counted: String { isByPiece ? form.pieces.map { $0.isEmpty ? "" : Cash.counted($0) } ?? "" : typed }
    let register: ObjectID
    let shift: CashShift
    let done: @MainActor (CashShift) async -> Void
    var body: some View {
        let difference = Cash.difference(counted: counted, expected: shift.expected), differs = difference.flatMap(Quantity.decimal).map { $0 != 0 } == true
        Page {
            Card {
                LabeledContent(L("cash.revenue"), value: Format.euro(shift.summary.revenue))
                LabeledContent(L("cash.method.card"), value: Format.euro(shift.summary.card))
                LabeledContent(L("cash.expected"), value: Format.euro(shift.expected))
            }
            Card {
                Choice(L("cash.count"), selection: $isByPiece) { Text(L("cash.count.total")).tag(false); Text(L("cash.count.pieces")).tag(true) }.choiceLook(.tabs)
                if isByPiece {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) { ForEach(Cash.denominations, id: \.self) { piece($0) } }
                    LabeledContent(L("cash.counted")) { Text(form.total.map(Format.euro) ?? "–").font(.nx(.title2, .bold)).monospacedDigit() }.accessibilityIdentifier("count.total")
                } else { Field(L("cash.counted"), text: $typed).keyboardType(.decimalPad) }
            } footer: { Text(L(isByPiece ? "cash.count.hint" : "cash.countHint")) }
            if let difference {
                Card {
                    LabeledContent(L("cash.difference")) { Text(Format.euro(difference)).foregroundStyle(differs ? Theme.bad : Theme.ink) }
                    if differs { Field(L("cash.differenceNote"), text: $note, axis: .vertical) }
                } footer: { Text(L("cash.closeHint")) }
            }
        }
        .sheetActions(L("cash.close"), confirm: L("cash.closeNow"), isValid: difference != nil && (!differs || !note.trimmingCharacters(in: .whitespaces).isEmpty)) {
            guard let value = Cash.amount(counted, zero: true) else { return }
            var result: CashShift?
            _ = await model.attempt { result = try await model.api.closeCashRegister(register, counted: value, note: note.trimmingCharacters(in: .whitespaces), pieces: isByPiece ? form.pieces : nil) }
            if let result { await done(result) }
        }
    }
    private func piece(_ value: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Field(Cash.pieceName(value), text: Binding { form.entries[value] ?? "" } set: { form.entries[value] = $0 }).keyboardType(.numberPad).accessibilityIdentifier("count.\(value)")
            Text("= " + Format.euro(form.worth(of: value))).font(.nx(.caption)).monospacedDigit().foregroundStyle(Theme.muted)
        }
    }
}

/// Fertiges Papier zum Ansehen und Drucken
struct CashPaperView: View {
    @Environment(\.dismiss) private var dismiss
    let paper: CashPaper
    let title: String
    let print: String
    var body: some View {
        ScrollView { VStack(spacing: 24) { BonPaper(paper: paper); PrintButton(paper: paper, title: print, isLarge: true).prominent(.paper).frame(maxWidth: 380) }.padding(20).frame(maxWidth: .infinity) }.kitStyles().finished(title, button: L("cash.finish")) { dismiss() }
    }
}

extension View {
    /// Blatt nach dem Buchen: Es gibt nichts mehr abzubrechen.
    fileprivate func finished(_ title: String, button: String, action: @escaping @MainActor () -> Void) -> some View {
        NavigationStack {
            screen(title, leading: .none) { Button(button, action: action).buttonStyle(HeaderButtonStyle(tone: .good)) }
        }
        .environment(\.tabSpace, 0)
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
        Page {
            Card { Field(L("cash.printerAddress"), text: $address).keyboardType(.numbersAndPunctuation).autocorrectionDisabled().textInputAutocapitalization(.never); Toggle(L("cash.narrow"), isOn: $narrow) } footer: { Text(L("cash.printerHint")) }
            Card {
                Button(L("cash.printerTest"), icon: "printer") {
                    Task { do { try await BonPrinter.send(Data([0x1B, 0x40]) + Data("Nexora One\n\n\n\n".utf8) + Data([0x1D, 0x56, 0x42, 0x00]), to: address) } catch { model.notice = .key("cash.printerFailed") } }
                }.act(.paper)
                .disabled(BonPrinter.endpoint(address) == nil)
            }
        }
        .sheetActions(L("cash.printer"), isValid: address.isEmpty || BonPrinter.endpoint(address) != nil) { (printer, isNarrow) = (address.trimmingCharacters(in: .whitespaces), narrow); dismiss() }
        .onAppear { (address, narrow) = (printer, isNarrow) }
    }
}
