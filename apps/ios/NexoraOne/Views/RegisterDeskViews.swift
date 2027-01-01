import NexoraCore
import SwiftUI

/// Summe des Bons; Preise, Rabatt und Steuer rechnet immer der Server.
@MainActor @Observable final class CashTotal {
    private(set) var problem: String?
    private var preview: CashPreview?
    private var previewed: JSONValue?

    func current(_ cart: CashCart) -> CashPreview? { previewed == cart.body ? preview : nil }
    func calculate(_ cart: CashCart, at register: ObjectID, with model: AppModel) async {
        problem = nil
        guard let body = cart.body else { (preview, previewed) = (nil, nil); CustomerDisplay.shared.show(cart, nil); return }
        // Ohne Seriennummern lehnt der Server ab; die Kasse zeigt, was fehlt
        if cart.needsSerials != nil { (preview, previewed) = (nil, nil); CustomerDisplay.shared.show(cart, nil); return }
        guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
        do {
            let new = try await model.api.cashPreview(body, at: register)
            if !Task.isCancelled { (preview, previewed) = (new, body); CustomerDisplay.shared.show(cart, new) }
        } catch { if !Task.isCancelled { (preview, previewed, problem) = (nil, nil, Notice(error).text); CustomerDisplay.shared.show(cart, nil) } }
    }
}

extension CashPreview.Line {
    /// Ware eines Kundenauftrags oder Anzahlung, wie der Server sie nennt
    var label: String { [quantity.map { Quantity.display($0) + " ×" } ?? "", name ?? ""].filter { !$0.isEmpty }.joined(separator: " ") }
}
extension CashCart {
    func pieces(_ preview: CashPreview?) -> Int { lines.reduce(0) { $0 + $1.count } + (voucherSales?.count ?? 0) + (isLocked ? max(1, preview?.others.count ?? 0) : 0) }
}

/// Was zum Bon gehört und vor dem Bezahlen zu beachten ist: Kaufzettel, Auftrag, fehlende Seriennummern, Gutscheine
struct CashHints: View {
    @Binding var cart: CashCart
    let current: CashPreview?
    let serials: @MainActor (CashCart.Line) -> Void

    private var changed: String? {
        guard let slip = cart.slip, let current, Quantity.decimal(slip.gross) != Quantity.decimal(current.gross) else { return nil }
        return L("shop.slip.differs", Format.euro(slip.gross), Format.euro(current.gross))
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let slip = cart.slip { fact(L("shop.slip.by", slip.number, slip.seller), icon: "doc.text") }
            if let order = cart.order { fact(L("shop.order.number", order.number) + " · " + order.partnerName, icon: "shippingbox") }
            if let deposit = cart.deposit { fact(L("shop.deposit.for", deposit.number) + " · " + deposit.partnerName, icon: "shippingbox") }
            if cart.pickup == true { fact(L("shop.pickup.make"), icon: "box.truck") }
            if let line = cart.needsSerials {
                HStack {
                    Label(L("shop.serialsMissing", line.title), icon: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait)
                    Spacer(minLength: 0)
                    Button(L("cash.serials")) { serials(line) }.actInline().accessibilityIdentifier("serials.missing")
                }
            }
            if let changed {
                Label(changed, icon: "exclamationmark.triangle").labelStyle(.compact).font(.nx(.headline)).foregroundStyle(Theme.wait)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.wait, lineWidth: 2) }.accessibilityIdentifier("slip.differs")
            }
            if cart.coupon != nil {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(current?.coupon.map { L("shop.coupon.of", $0.title) } ?? L("shop.coupon")).font(.nx(.headline))
                        if let problem = current?.coupon?.problem { Text(L("shop.coupon.p.\(problem)")).font(.nx(.caption)).foregroundStyle(Theme.wait) }
                    }
                    Spacer(minLength: 0)
                    if current?.coupon?.problem == nil { Text(current?.coupon.map { "−" + Format.euro($0.amount) } ?? "…").font(.nx(.headline)).monospacedDigit() }
                    Button { cart.coupon = nil } label: { Symbol("xmark") }.iconAct(.neutral).accessibilityLabel(L("sale.remove", L("shop.coupon")))
                }
                .accessibilityElement(children: .contain).accessibilityIdentifier("coupon")
            }
            if let codes = cart.vouchers, !codes.isEmpty {
                if let current { HStack { Text(L("cash.sum")); Spacer(); Text(Format.euro(current.total)).monospacedDigit() }.accessibilityElement(children: .combine) }
                ForEach(codes, id: \.self) { code in
                    RedeemedRow(hint: Cash.voucherHint(code), used: current?.redeemed?.first { $0.code == code }) { cart.vouchers = codes.filter { $0 != code } }
                }
            }
        }
        .font(.nx(.subheadline))
    }
    private func fact(_ text: String, icon: String) -> some View { Label(text, icon: icon).labelStyle(.compact).foregroundStyle(Theme.accent).lineLimit(2) }
}

/// Angerechneter Gutschein mit Betrag und was darauf bleibt
struct RedeemedRow: View {
    let hint: String
    let used: CashPreview.Redeemed?
    let remove: @MainActor () -> Void
    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 0) {
                Text(L("shop.voucher.number", hint)).font(.nx(.headline))
                if let used { Text(L("shop.voucher.left", Format.euro(used.left))).font(.nx(.caption)).foregroundStyle(Theme.muted) }
            }
            Spacer(minLength: 0)
            Text(used.map { "−" + Format.euro($0.amount) } ?? "…").font(.nx(.headline)).monospacedDigit()
            Button { remove() } label: { Symbol("xmark") }.iconAct(.neutral).accessibilityLabel(L("sale.remove", L("shop.voucher.number", hint)))
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("redeemed")
    }
}

/// Rabatt auf eine Position oder, ohne Position, auf den ganzen Bon
struct CashDiscountTarget {
    var line: CashCart.Line?
    /// Am Ziffernblock schon getippt
    var typed = ""
    var worth: String?
}

extension CashDiscount {
    var text: String { percent.map { Quantity.display($0) + " %" } ?? Format.euro(gross ?? "0") }
}
extension CashCart.Line {
    /// Vereinbarter Satz und was der Server für diese Zeile wirklich abzieht
    func discountText(_ granted: String?) -> String {
        let rate = reduction?.percent.map { L("cash.discount", Quantity.display($0)) } ?? ""
        guard let granted else { return rate }
        return rate.isEmpty ? L("cash.discountValue", Format.euro(granted)) : rate + " −" + Format.euro(granted)
    }
}

/// „Rabatt gesamt“ über der Summe; nennt auch den Rabatt auf den ganzen Bon
struct CashDiscountRow: View {
    let cart: CashCart
    let granted: String?
    var body: some View {
        if let granted = Cash.granted(granted) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("cash.discountSum"))
                    if let all = cart.discount { Text(L("cash.discountAll") + " " + all.text).font(.nx(.caption)).foregroundStyle(Theme.muted) }
                }
                Spacer()
                Text("−" + Format.euro(granted)).monospacedDigit()
            }
            .foregroundStyle(Theme.good)
            .accessibilityElement(children: .combine).accessibilityIdentifier("discount.sum")
        }
    }
}

/// Kasse auf dem iPad: links Suche, Warengruppen und Artikel, rechts Bon, Summe, Ziffern und Bezahlen, unten die Funktionen
struct RegisterDesk: View {
    struct Actions {
        let customer: @MainActor () -> Void, invoices: @MainActor () -> Void, receipts: @MainActor () -> Void
        let move: @MainActor () -> Void, close: @MainActor () -> Void, abort: @MainActor () -> Void
        /// Freie Position erfassen, markierte Zeile ändern
        let free: @MainActor () -> Void, edit: @MainActor (CashCart.Line) -> Void
        /// Parkt den Bon mit seiner Summe; ohne Bon öffnet es die geparkten
        let park: @MainActor (String?) -> Void, discount: @MainActor (CashDiscountTarget) -> Void, lock: @MainActor () -> Void
        let last: @MainActor () -> Void
        /// Öffnet Kaufzettel, Gutschein, Abholschein, Auftrag oder Beleg; false, wenn der Strichcode nichts davon ist
        let scan: @MainActor (String) async throws -> Bool
        let shop: @MainActor (ShopPlace) -> Void, serials: @MainActor (CashCart.Line) -> Void, pickup: @MainActor () -> Void
    }
    private struct TotalKey: Equatable { var body: JSONValue?; var attempt: Int }
    @Environment(AppModel.self) private var model
    @Binding var cart: CashCart
    let actions: Actions
    let register: ObjectID
    let parked: Int
    let add: @MainActor (CashProduct, Int) -> Void
    /// Zahlart, Summe und was am Ziffernblock schon als gegeben eingetippt ist
    let pay: @MainActor (CashMethod, CashPreview, String) -> Void
    @State private var total = CashTotal()
    @State private var pad = CashKeypad()
    @State private var marked: ObjectID?
    @State private var search = ""
    @State private var attempt = 0
    @State private var isAborting = false
    @State private var isScanning = false
    @State private var isKeyboardUp = false

    private var line: CashCart.Line? { cart.lines.first { $0.id == marked } ?? cart.lines.last }
    private var current: CashPreview? { total.current(cart) }
    private var needsCustomer: Bool { current?.needsCustomer == true && cart.partner == nil }

    var body: some View {
        GeometryReader { space in
            let isWide = space.size.width > 1100
            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    DeskGoods(search: $search, isKeyboardUp: isKeyboardUp, take: take, find: { text in Task { await find(text) } })
                    Theme.line.frame(width: 1)
                    VStack(spacing: 0) {
                        journal
                        Theme.line.frame(height: 1)
                        summary
                        VStack(spacing: 6) {
                            keys(height: min(58, max(42, space.size.height * 0.058)))
                            HStack(spacing: 6) { payKey(.card, icon: "creditcard"); payKey(.cash, icon: "banknote") }
                        }
                        .padding(8).background(Theme.strip)
                    }
                    .frame(width: isWide ? 440 : 360)
                }
                Theme.line.frame(height: 1)
                bar
            }
        }
        // Die Bildschirmtastatur legt sich darüber, statt die Tasten zusammenzuschieben
        .ignoresSafeArea(.keyboard, edges: .bottom)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { note in
            // Mit Scanner oder echter Tastatur bleibt nur eine schmale Leiste
            isKeyboardUp = ((note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.height ?? 0) > 120
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in isKeyboardUp = false }
        .onChange(of: cart.lines) { old, new in
            if let changed = new.first(where: { !old.contains($0) }) { marked = changed.id }
        }
        .task(id: TotalKey(body: cart.body, attempt: attempt)) { await total.calculate(cart, at: register, with: model) }
        .sheet(isPresented: $isScanning) {
            ScannerView { code in
                if case .number(let text) = code { Task { await find(text) } } else { model.notice = .key("scan.unknown") }
            }
        }
    }

    // Bon
    private var journal: some View {
        VStack(spacing: 0) {
            HStack {
                Text(L("cash.bon")).font(.nx(.headline))
                Spacer()
                Button(cart.partner?.name ?? L("sale.anonymous"), icon: "person.crop.circle") { actions.customer() }.actInline().lineLimit(1)
                if cart.partner != nil { Button { cart.partner = nil } label: { Symbol("xmark") }.iconAct(.neutral).accessibilityLabel(L("action.clear")) }
                if cart.hasGoods { Button { actions.pickup() } label: { Symbol("box.truck") }.iconAct(cart.pickup == true ? .primary : .neutral).accessibilityLabel(L("shop.pickup.make")).accessibilityIdentifier("cart.pickup") }
            }
            .padding(.horizontal, 16).frame(minHeight: 54)
            Theme.line.frame(height: 1)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 0) {
                        if cart.isEmpty { Text(L("cash.empty")).foregroundStyle(Theme.muted).padding(24) }
                        ForEach(Array(cart.lines.enumerated()), id: \.element.id) { index, item in row(item, gross: current?.gross(of: index), granted: current?.discount(of: index)) }
                        ForEach(Array((current?.others ?? []).enumerated()), id: \.offset) { _, item in extra(item.label, item.gross) }
                        ForEach(Array((cart.voucherSales ?? []).enumerated()), id: \.offset) { index, amount in extra(L("shop.voucher"), amount) { cart.voucherSales?.remove(at: index) } }
                    }
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: marked) { _, id in if let id { proxy.scrollTo(id) } }
            }
            .frame(maxHeight: .infinity)
        }
        .background(Theme.panel)
    }
    /// Zeile ohne Artikel der Kasse: Gutschein, Ware eines Auftrags, Anzahlung
    private func extra(_ title: String, _ amount: String, remove: (@MainActor () -> Void)? = nil) -> some View {
        HStack(spacing: 12) {
            Text(title).frame(maxWidth: .infinity, alignment: .leading)
            Text(Format.euro(amount)).monospacedDigit()
            if let remove { Button(role: .destructive) { remove() } label: { Symbol("trash") }.iconAct(.bad).accessibilityLabel(L("sale.remove", title)) }
        }
        .padding(.horizontal, 16).padding(.vertical, 10).overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
    }
    private func row(_ item: CashCart.Line, gross: String?, granted: String?) -> some View {
        let isMarked = item.id == line?.id
        let details = [item.amount != "1" ? L("cash.each", Format.euro(item.each)) : "", item.discountText(granted), item.serials.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: " · ")
        return Button { if isMarked { actions.edit(item) } else { marked = item.id } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(Quantity.display(item.amount)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6).frame(width: 32, alignment: .trailing)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title)
                    if !details.isEmpty { Text(details).font(.nx(.caption)) }
                }
                Spacer(minLength: 0)
                Text(gross.map(Format.euro) ?? "…").monospacedDigit()
            }
            .multilineTextAlignment(.leading)
            .padding(.leading, 4).padding(.trailing, 16).padding(.vertical, 10)
            .foregroundStyle(Theme.ink)
            .background(isMarked ? Theme.marked : Color.clear)
            .overlay(alignment: .leading) { if isMarked { Theme.accent.frame(width: 4) } }
            .overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isMarked ? .isSelected : [])
        .accessibilityHint(isMarked ? L("cash.line") : "")
        .accessibilityIdentifier("line.\(item.product.number)")
        .id(item.id)
    }
    @ViewBuilder private var summary: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let problem = total.problem {
                Label(problem, icon: "exclamationmark.circle").labelStyle(.compact).foregroundStyle(Theme.bad)
                Button(L("action.retry")) { attempt += 1 }.act()
            }
            if needsCustomer { Label(L("sale.needsCustomer"), icon: "person.crop.circle.badge.exclamationmark").labelStyle(.compact).foregroundStyle(Theme.wait) }
            HStack(alignment: .firstTextBaseline) {
                if pad.isEmpty {
                    Text(line?.title ?? " ").lineLimit(1)
                    Spacer()
                    if let line { Button(L("cash.lineShort"), icon: "pencil") { actions.edit(line) }.actInline().accessibilityIdentifier("line.edit") }
                    if let line, line.product.serial { Button(L("cash.serials")) { actions.serials(line) }.actInline() }
                } else {
                    Text(pad.times.map { L("cash.times", String($0)) } ?? L("cash.typed"))
                    Spacer()
                    Text(pad.entry).bold().monospacedDigit()
                }
            }
            .font(.nx(.title3)).frame(minHeight: 28)
            CashHints(cart: $cart, current: current, serials: actions.serials)
            CashDiscountRow(cart: cart, granted: current?.discount)
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Theme.panel)
        CashBoard(count: cart.pieces(current), current: current)
    }
    private func payKey(_ method: CashMethod, icon: String) -> some View {
        Button { start(method) } label: {
            Label(L("cash.method.\(method.rawValue)"), icon: icon).labelStyle(.compact).font(.nx(.title2, .semibold)).foregroundStyle(Color.white)
                .frame(maxWidth: .infinity, minHeight: 64).background(method == .cash ? Tone.good.fill : Tone.neutral.fill, in: .rect(cornerRadius: Theme.corner)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).disabled(current == nil || needsCustomer)
    }

    // Tasten
    private func keys(height: CGFloat) -> some View {
        let isLoose = line.map { !$0.product.serial && $0.exact == nil } == true
        return DeskKeypad(height: height, top: [
            DeskKey(id: "clear", text: "C", name: L("cash.key.clear"), press: { pad.clear() }),
            DeskKey(id: "times", text: "×", name: L("cash.key.times"), isOff: !pad.canMultiply, press: { pad.multiply() }),
            DeskKey(id: "void", text: L("cash.key.void"), name: line.map { L("sale.remove", $0.title) }, isOff: line == nil, tone: .bad, press: remove),
            DeskKey(id: "number", text: L("cash.key.number"), isOff: !pad.isNumber, tone: .scan, press: { let text = pad.entry; Task { await find(text) } }),
        ], side: [
            DeskKey(id: "scan", icon: "qrcode.viewfinder", name: L("scan.action"), tone: .scan, press: { isScanning = true }),
            DeskKey(id: "discount", text: "%", name: L("cash.key.discount"), isOff: line == nil || pad.discount == nil, tone: .scan, press: {
                if let line, let percent = pad.discount { cart.discount(line.id, percent.isEmpty ? nil : .percent(percent)); pad.clear() }
            }),
            DeskKey(id: "more", text: "+1", name: line.map { L("cash.more", $0.title) }, isOff: !isLoose, tone: .primary, press: { step(1) }),
            DeskKey(id: "less", text: "−1", name: line.map { L("cash.less", $0.title) }, isOff: !isLoose || line?.quantity == 1, tone: .primary, press: { step(-1) }),
        ]) { pad.press($0) }
    }
    private var bar: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) { shopKeys }
            Color.white.opacity(0.16).frame(height: 1)
            HStack(spacing: 0) { deskKeys }
        }
        .background { Theme.head.ignoresSafeArea(edges: .bottom) }
    }
    @ViewBuilder private var shopKeys: some View {
        BarKey(title: L("shop.info"), icon: "magnifyingglass", tone: .primary, press: { actions.shop(.articles) })
        BarKey(title: L("shop.slips"), icon: "doc.text", tone: .primary, press: { actions.shop(.slips) })
        BarKey(title: L("shop.orders"), icon: "shippingbox", tone: .primary, press: { actions.shop(.orders) })
        BarKey(title: L("shop.pickups"), icon: "box.truck", tone: .primary, press: { actions.shop(.pickups) })
        BarKey(title: L("shop.vouchers"), icon: "tag", tone: .primary, press: { actions.shop(.vouchers) })
        BarKey(title: L("cash.free"), icon: "square.and.pencil", tone: .primary, press: actions.free).disabled(cart.isLocked)
        BarKey(title: L("cash.discountLine"), icon: "percent", tone: .scan, press: { if let line { discount(line) } }).disabled(cart.lines.isEmpty)
        BarKey(title: L("cash.discountAll"), icon: "cart.badge.minus", tone: .scan, press: { discount(nil) }).disabled(cart.lines.isEmpty)
    }
    @ViewBuilder private var deskKeys: some View {
        BarKey(title: cart.isEmpty ? L("cash.parkedCount", parked) : L("cash.park"), icon: cart.isEmpty ? "tray.and.arrow.up" : "tray.and.arrow.down", tone: .scan, press: { pad.clear(); actions.park(current?.total) }).disabled(cart.isEmpty && parked == 0)
        BarKey(title: L("cash.receipts"), icon: "list.bullet.rectangle", tone: .paper, press: actions.receipts)
        BarKey(title: L("cash.last"), icon: "arrow.counterclockwise", tone: .paper, press: actions.last)
        BarKey(title: L("cash.payInvoice"), icon: "doc.text", tone: .paper, press: actions.invoices)
        BarKey(title: L("cash.moveShort"), icon: "arrow.left.arrow.right", tone: .primary, press: actions.move)
        BarKey(title: L("cash.close"), icon: "flag.checkered", tone: .neutral, press: actions.close).disabled(!cart.isEmpty)
        BarKey(title: L("cash.lock"), icon: "lock.fill", tone: .neutral, press: actions.lock)
        BarKey(title: L("cash.abort"), icon: "xmark", tone: .bad, press: { isAborting = true }).disabled(cart.isEmpty)
            .ask(L("cash.abortQuestion"), isPresented: $isAborting) {
                Button(L("cash.abort"), role: .destructive) { pad.clear(); actions.abort() }
            }
    }
    /// Was am Ziffernblock schon steht, wandert in das Rabatt-Blatt.
    private func discount(_ item: CashCart.Line?) {
        let place = item.flatMap { chosen in cart.lines.firstIndex { $0.id == chosen.id } }
        actions.discount(CashDiscountTarget(line: item, typed: pad.times == nil ? pad.entry : "", worth: current?.worth(of: place)))
        pad.clear()
    }

    // Ablauf
    private func start(_ method: CashMethod) {
        guard let current else { return }
        let given = method == .cash && pad.times == nil ? pad.entry : ""
        pad.clear()
        pay(method, current, given)
    }
    private func take(_ product: CashProduct) {
        add(product, pad.times ?? 1)
        pad.clear()
        search = ""
        if isKeyboardUp { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    }
    private func step(_ change: Int) { if let line { cart.step(line.id, by: change) } }
    private func remove() {
        guard let line else { return }
        if cart.lines.count == 1, (cart.voucherSales ?? []).isEmpty { isAborting = true } else { cart.lines.removeAll { $0.id == line.id }; marked = nil }
    }
    /// Genau dieser Artikel oder der einzige Treffer; bei mehreren entscheidet die Person.
    private func find(_ text: String) async {
        _ = await model.attempt {
            let hits = Cash.voucherCode(text) == nil ? try await model.api.cashProducts(text) : []
            if let hit = CashProduct.only(text, in: hits) { take(hit) }
            else if try await actions.scan(text) { pad.clear(); search = "" }
            else { pad.clear(); search = text }
        }
    }
}

/// Suche, Warengruppen als Tasten und darunter die Artikel als durchgehende Tafel
private struct DeskGoods: View {
    private struct Wanted: Equatable { var text: String; var group: ObjectID? }
    @Environment(AppModel.self) private var model
    @Binding var search: String
    let isKeyboardUp: Bool
    let take: @MainActor (CashProduct) -> Void
    let find: @MainActor (String) -> Void
    @State private var groups: [CashGroup] = []
    @State private var group: ObjectID?
    @State private var found: [CashProduct]?

    private var text: String { search.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        VStack(spacing: 0) {
            ScanSearchField(title: L("sale.search"), text: $search, staysReady: !isKeyboardUp) { code in
                if case .number(let text) = code { find(text) } else { model.notice = .key("scan.unknown") }
            }
            .padding(12)
            // Alle Gruppen auf einen Blick; erst sehr viele lassen sich blättern
            if groups.count > 14 { ScrollView { groupKeys }.frame(height: 156) } else { groupKeys }
            if text.isEmpty, let chosen = groups.first(where: { $0.contains(group) }), let under = chosen.children, under.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        groupKey(chosen.id, name: L("cash.subgroup.all")).frame(width: 120)
                        ForEach(under) { groupKey($0.id, name: $0.name).frame(width: 170) }
                    }
                    .padding(.horizontal, 12).padding(.bottom, 12)
                }
            }
            Theme.line.frame(height: 1)
            tiles
        }
        .background(Theme.panel)
        .task { groups = (try? await model.api.cashProductGroups()) ?? [] }
        .task(id: Wanted(text: text, group: group)) {
            if !text.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do {
                let new = try await model.api.cashProducts(text, group: text.isEmpty ? group : nil)
                if !Task.isCancelled { found = new }
            } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
    private var groupKeys: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 160), spacing: 6)], spacing: 6) {
            groupKey(nil, name: L("cash.often"))
            ForEach(groups) { groupKey($0.id, name: title($0), isOpen: $0.contains(group)) }
        }
        .padding(.horizontal, 12).padding(.bottom, 12)
    }
    private func title(_ group: CashGroup) -> String { group.id == CashGroup.none ? L("cash.ungrouped") : group.name }
    private var heading: String {
        guard text.isEmpty else { return L("scan.hits") }
        guard let chosen = groups.first(where: { $0.contains(group) }) else { return L("cash.often") }
        return chosen.children?.first { $0.id == group }?.name ?? title(chosen)
    }
    private var tiles: some View {
        ScrollView {
            Text(heading).font(.nx(.headline, .semibold)).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.top, 12)
            if let found {
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted).padding(24) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 156), spacing: 0)], spacing: 0) { ForEach(found) { tile($0) } }.overlay(alignment: .top) { Theme.line.frame(height: 1) }
            } else { ProgressView().accessibilityLabel(L("state.loading")).padding(24) }
        }
        .frame(maxHeight: .infinity).background(Theme.page)
    }
    private func groupKey(_ id: ObjectID?, name: String, isOpen: Bool = false) -> some View {
        let isChosen = text.isEmpty && (group == id || isOpen)
        return Button { search = ""; group = id } label: {
            Text(name).font(.nx(.subheadline, .semibold)).lineLimit(2).multilineTextAlignment(.center).minimumScaleFactor(0.8)
            .foregroundStyle(isChosen ? Color.white : Theme.ink)
            .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 46)
            .background(isChosen ? Tone.primary.fill : Theme.panel, in: .rect(cornerRadius: Theme.corner))
            .overlay { if !isChosen { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.edge, lineWidth: 1) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(name)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
        .accessibilityIdentifier("group.\(name)")
    }
    private func tile(_ product: CashProduct) -> some View {
        let isOut = product.available.flatMap(Quantity.decimal).map { $0 <= 0 } == true
        return Button { take(product) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(product.name).font(.nx(.subheadline, .semibold)).multilineTextAlignment(.leading).lineLimit(3)
                Spacer(minLength: 0)
                Text(isOut ? L("cash.outOfStock") : product.number).font(.nx(.caption)).foregroundStyle(isOut ? Theme.wait : Theme.muted)
                if let until = product.until { Text(L("shop.price.until", Format.day(iso: until))).font(.nx(.caption, .semibold)).foregroundStyle(Theme.accent).lineLimit(1).minimumScaleFactor(0.8) }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Spacer(minLength: 0)
                    if let regular = product.regular { RegularPrice(gross: regular) }
                    Text(Format.euro(product.gross)).font(.nx(.title3, .semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                }
            }
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 112, alignment: .leading)
            .background(Theme.panel)
            .overlay(alignment: .trailing) { Theme.line.frame(width: 1) }
            .overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityIdentifier("tile.\(product.number)")
    }
}

/// Summe in großen weißen Ziffern auf dunklem Blau
struct CashBoard: View {
    let count: Int
    let current: CashPreview?
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(current?.redeemed?.isEmpty == false ? L("cash.due") : count > 0 ? L("cash.sumCount", count) : L("cash.sum")).font(.nx(.headline)).foregroundStyle(Color.white)
                Text(current.map { L("cash.tax", Format.euro($0.tax)) } ?? " ").font(.nx(.caption)).foregroundStyle(Theme.boardMuted)
            }
            Spacer(minLength: 0)
            Text(current.map { Format.euro($0.payable) } ?? (count > 0 ? "…" : Format.euro("0"))).font(.nx(fixed: 40, .bold)).monospacedDigit().foregroundStyle(Color.white).lineLimit(1).minimumScaleFactor(0.5)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(Theme.board)
        .accessibilityElement(children: .combine)
    }
}

/// Taste mit Wirkung neben den Ziffern
struct DeskKey: Identifiable {
    let id: String
    var text = ""
    var icon: String?
    /// Vollständige Bezeichnung für die Sprachausgabe
    var name: String?
    var isOff = false
    var tone = Tone.neutral
    let press: @MainActor () -> Void
}

/// Ziffernblock mit Funktionstasten oben und rechts
struct DeskKeypad: View {
    private static let rows = [["7", "8", "9"], ["4", "5", "6"], ["1", "2", "3"], ["0", "00", ","]]
    var prefix = "key"
    let height: CGFloat
    var top: [DeskKey] = []
    var side: [DeskKey] = []
    let digit: @MainActor (String) -> Void

    var body: some View {
        VStack(spacing: 1) {
            if !top.isEmpty { HStack(spacing: 1) { ForEach(top) { function($0) } } }
            ForEach(Self.rows.indices, id: \.self) { index in
                HStack(spacing: 1) {
                    ForEach(Self.rows[index], id: \.self) { figure($0) }
                    if side.indices.contains(index) { function(side[index]) }
                }
            }
        }
        // Ein Block mit feinen Fugen statt einzelner Tasten
        .padding(1).background(Theme.edge.opacity(0.6)).clipShape(.rect(cornerRadius: Theme.corner))
    }
    private func figure(_ text: String) -> some View {
        Button { digit(text) } label: {
            Text(text).font(.nx(.title2, .semibold)).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, minHeight: height).background(Theme.panel).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(text == "," ? L("cash.key.comma") : text)
        .accessibilityIdentifier("\(prefix).\(text)")
    }
    private func function(_ key: DeskKey) -> some View {
        Button { key.press() } label: {
            Group { if let icon = key.icon { Symbol(icon) } else { Text(key.text).lineLimit(1).minimumScaleFactor(0.7) } }
                .font(.nx(.headline, .semibold)).foregroundStyle(key.isOff ? Theme.edge : key.tone.ink).frame(maxWidth: .infinity, minHeight: height).background(Theme.strip).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(dims: false)).disabled(key.isOff)
        .accessibilityLabel(key.name ?? key.text)
        .accessibilityIdentifier("\(prefix).\(key.id)")
    }
}

private struct BarKey: View {
    let title: String
    let icon: String
    let tone: Tone
    let press: @MainActor () -> Void
    var body: some View {
        Button { press() } label: {
            VStack(spacing: 3) { Symbol(icon, size: 20); Text(title).font(.nx(.caption, .semibold)).lineLimit(2).multilineTextAlignment(.center).minimumScaleFactor(0.8) }
                .foregroundStyle(Color.white).padding(.horizontal, 4).frame(maxWidth: .infinity, minHeight: 52).background(tone == .bad ? Tone.bad.fill : Color.clear).overlay(alignment: .trailing) { Color.white.opacity(0.16).frame(width: 1) }.contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(title)
    }
}

/// Flächige Taste: gedrückt dunkler, gesperrt blass
struct PressStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var dims = true
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.brightness(configuration.isPressed ? -0.12 : 0).opacity(isEnabled || !dims ? 1 : 0.4)
    }
}
