import NexoraCore
import SwiftUI

/// Summe des Bons; Preise, Rabatt und Steuer rechnet immer der Server.
@MainActor @Observable final class CashTotal {
    private(set) var problem: String?
    private var preview: CashPreview?
    private var previewed: JSONValue?

    func current(_ cart: CashCart) -> CashPreview? { previewed == cart.body ? preview : nil }
    func calculate(_ cart: CashCart, with model: AppModel) async {
        problem = nil
        guard let body = cart.body else { (preview, previewed) = (nil, nil); CustomerDisplay.shared.show(cart, nil); return }
        guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
        do {
            let new = try await model.api.cashPreview(body)
            if !Task.isCancelled { (preview, previewed) = (new, body); CustomerDisplay.shared.show(cart, new) }
        } catch { if !Task.isCancelled { (preview, previewed, problem) = (nil, nil, Notice(error).text); CustomerDisplay.shared.show(cart, nil) } }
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

/// Kasse auf dem iPad, aufgebaut wie an der Ladentheke: Bon mit Ziffernblock, Warengruppen, Artikeltasten, unten die Funktionen
struct RegisterDesk: View {
    struct Actions {
        let customer: @MainActor () -> Void, invoices: @MainActor () -> Void, receipts: @MainActor () -> Void
        let move: @MainActor () -> Void, close: @MainActor () -> Void, abort: @MainActor () -> Void
        /// Freie Position erfassen, markierte Zeile ändern
        let free: @MainActor () -> Void, edit: @MainActor (CashCart.Line) -> Void
        /// Parkt den Bon mit seiner Summe; ohne Bon öffnet es die geparkten
        let park: @MainActor (String?) -> Void, discount: @MainActor (CashDiscountTarget) -> Void, lock: @MainActor () -> Void
        /// Öffnet den Beleg zu einem Strichcode vom Bon; false, wenn es keiner ist
        let receipt: @MainActor (String) async throws -> Bool
    }
    private struct TotalKey: Equatable { var body: JSONValue?; var attempt: Int }
    @Environment(AppModel.self) private var model
    @Binding var cart: CashCart
    let actions: Actions
    let parked: Int
    let add: @MainActor (CashProduct, Int) -> Void
    /// Zahlart, Summe und was am Ziffernblock schon als gegeben eingetippt ist
    let pay: @MainActor (CashMethod, String, String) -> Void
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
                    VStack(spacing: 0) {
                        journal
                        Theme.line.frame(height: 1)
                        summary
                        keys(height: min(72, max(46, space.size.height * 0.075)))
                    }
                    .frame(width: isWide ? 400 : 320)
                    Theme.line.frame(width: 1)
                    DeskGoods(search: $search, isKeyboardUp: isKeyboardUp, isWide: isWide, canPay: current != nil && !needsCustomer, take: take, find: { text in Task { await find(text) } }, pay: start)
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
        .task(id: TotalKey(body: cart.body, attempt: attempt)) { await total.calculate(cart, with: model) }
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
            }
            .padding(.horizontal, 16).frame(minHeight: 44)
            Theme.line.frame(height: 1)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 0) {
                        if cart.lines.isEmpty { Text(L("cash.empty")).foregroundStyle(Theme.muted).padding(24) }
                        ForEach(Array(cart.lines.enumerated()), id: \.element.id) { index, item in row(item, gross: current?.gross(of: index), granted: current?.discount(of: index)) }
                    }
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: marked) { _, id in if let id { proxy.scrollTo(id) } }
            }
            .frame(maxHeight: .infinity)
        }
        .background(Theme.panel)
    }
    private func row(_ item: CashCart.Line, gross: String?, granted: String?) -> some View {
        let isMarked = item.id == line?.id
        let details = [item.count > 1 ? L("cash.each", Format.euro(item.each)) : "", item.discountText(granted), item.serials.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: " · ")
        return Button { if isMarked { actions.edit(item) } else { marked = item.id } } label: {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text("\(item.count)").monospacedDigit().frame(width: 32, alignment: .trailing)
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.title)
                    if !details.isEmpty { Text(details).font(.nx(.caption)) }
                }
                Spacer(minLength: 0)
                Text(gross.map(Format.euro) ?? "…").monospacedDigit()
            }
            .multilineTextAlignment(.leading)
            .padding(.leading, 4).padding(.trailing, 16).padding(.vertical, 10)
            .foregroundStyle(isMarked ? Color.white : Theme.ink)
            .background(isMarked ? Tone.neutral.fill : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isMarked ? .isSelected : [])
        .accessibilityHint(isMarked ? L("cash.line") : "")
        .accessibilityIdentifier("line.\(item.product.number)")
        .id(item.id)
    }
    private var summary: some View {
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
                    if let line, line.product.serial { Button(L("cash.serials")) { add(line.product, 1) }.actInline() }
                } else {
                    Text(pad.times.map { L("cash.times", String($0)) } ?? L("cash.typed"))
                    Spacer()
                    Text(pad.entry).bold().monospacedDigit()
                }
            }
            .font(.nx(.title3)).frame(minHeight: 28)
            CashDiscountRow(cart: cart, granted: current?.discount)
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(L("cash.sum")).font(.nx(.title3))
                    Text(current.map { L("cash.tax", Format.euro($0.tax)) } ?? " ").font(.nx(.caption)).foregroundStyle(Theme.muted)
                }
                Spacer()
                Text(Format.euro(current?.gross ?? "0")).font(.nx(.largeTitle, .bold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            }
            .accessibilityElement(children: .combine)
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Theme.panel)
    }

    // Tasten
    private func keys(height: CGFloat) -> some View {
        let isLoose = line.map { !$0.product.serial } == true
        return DeskKeypad(height: height, top: [
            DeskKey(id: "clear", text: "C", name: L("cash.key.clear"), press: { pad.clear() }),
            DeskKey(id: "times", text: "×", name: L("cash.key.times"), isOff: !pad.canMultiply, press: { pad.multiply() }),
            DeskKey(id: "void", text: L("cash.key.void"), name: line.map { L("sale.remove", $0.title) }, isOff: line == nil, tone: .bad, press: remove),
            DeskKey(id: "number", text: L("cash.key.number"), isOff: !pad.isNumber, tone: .scan, press: { let text = pad.entry; Task { await find(text) } }),
        ], side: [
            DeskKey(id: "scan", icon: "qrcode.viewfinder", name: L("scan.action"), tone: .scan, press: { isScanning = true }),
            DeskKey(id: "discount", text: "%", name: L("cash.key.discount"), isOff: line == nil || pad.discount == nil, tone: .wait, press: {
                if let line, let percent = pad.discount { cart.discount(line.id, percent.isEmpty ? nil : .percent(percent)); pad.clear() }
            }),
            DeskKey(id: "more", text: "+1", name: line.map { L("cash.more", $0.title) }, isOff: !isLoose, tone: .primary, press: { step(1) }),
            DeskKey(id: "less", text: "−1", name: line.map { L("cash.less", $0.title) }, isOff: !isLoose || line?.quantity == 1, tone: .primary, press: { step(-1) }),
        ]) { pad.press($0) }
    }
    private var bar: some View {
        HStack(spacing: 5) {
            BarKey(title: L("cash.free"), icon: "square.and.pencil", tone: .primary, press: actions.free)
            BarKey(title: L("cash.discountLine"), icon: "percent", tone: .wait, press: { if let line { discount(line) } }).disabled(cart.lines.isEmpty)
            BarKey(title: L("cash.discountAll"), icon: "cart.badge.minus", tone: .wait, press: { discount(nil) }).disabled(cart.lines.isEmpty)
            BarKey(title: cart.lines.isEmpty ? L("cash.parkedCount", parked) : L("cash.park"), icon: cart.lines.isEmpty ? "tray.and.arrow.up" : "tray.and.arrow.down", tone: .scan, press: { pad.clear(); actions.park(current?.gross) }).disabled(cart.lines.isEmpty && parked == 0)
            BarKey(title: L("cash.receipts"), icon: "list.bullet.rectangle", tone: .paper, press: actions.receipts)
            BarKey(title: L("cash.payInvoice"), icon: "doc.text", tone: .paper, press: actions.invoices)
            BarKey(title: L("cash.moveShort"), icon: "arrow.left.arrow.right", tone: .primary, press: actions.move)
            BarKey(title: L("cash.close"), icon: "flag.checkered", tone: .neutral, press: actions.close).disabled(!cart.lines.isEmpty)
            BarKey(title: L("cash.lock"), icon: "lock.fill", tone: .neutral, press: actions.lock)
            BarKey(title: L("cash.abort"), icon: "xmark", tone: .bad, press: { isAborting = true }).disabled(cart.lines.isEmpty)
                .ask(L("cash.abortQuestion"), isPresented: $isAborting) {
                    Button(L("cash.abort"), role: .destructive) { pad.clear(); actions.abort() }
                }
        }
        .padding(6).background(Theme.strip)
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
        pay(method, current.gross, given)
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
        if cart.lines.count == 1 { isAborting = true } else { cart.lines.removeAll { $0.id == line.id }; marked = nil }
    }
    /// Genau dieser Artikel oder der einzige Treffer; bei mehreren entscheidet die Person.
    private func find(_ text: String) async {
        _ = await model.attempt {
            let hits = try await model.api.cashProducts(text)
            if hits.isEmpty, try await actions.receipt(text) { pad.clear(); search = ""; return }
            if let hit = CashProduct.only(text, in: hits) { take(hit) } else { pad.clear(); search = text }
        }
    }
}

/// Warengruppen in der Mitte, rechts die Artikeltasten in der Farbe ihrer Gruppe, darunter Karte und Bar
private struct DeskGoods: View {
    private struct Wanted: Equatable { var text: String; var group: ObjectID? }
    private static let tones: [(fill: Color, edge: Color)] = [
        (Theme.color(0xD0E2FF, dark: 0x0043CE), Theme.color(0x78A9FF, dark: 0x4589FF)), (Theme.color(0x9EF0F0, dark: 0x005D5D), Theme.color(0x08BDBA, dark: 0x009D9A)),
        (Theme.color(0xE8DAFF, dark: 0x6929C4), Theme.color(0xBE95FF, dark: 0xA56EFF)), (Theme.color(0xBAE6FF, dark: 0x00539A), Theme.color(0x33B1FF, dark: 0x1192E8)),
        (Theme.color(0xFFD6E8, dark: 0x9F1853), Theme.color(0xFF7EB6, dark: 0xEE5396)), (Theme.color(0xA7F0BA, dark: 0x0E6027), Theme.color(0x42BE65, dark: 0x24A148)),
    ]
    private static let plain = (fill: Theme.color(0xE0E0E0, dark: 0x525252), edge: Theme.color(0xA8A8A8, dark: 0x8D8D8D))
    @Environment(AppModel.self) private var model
    @Binding var search: String
    let isKeyboardUp: Bool
    let isWide: Bool
    let canPay: Bool
    let take: @MainActor (CashProduct) -> Void
    let find: @MainActor (String) -> Void
    let pay: @MainActor (CashMethod) -> Void
    @State private var groups: [CashGroup] = []
    @State private var group: ObjectID?
    @State private var found: [CashProduct]?

    private var text: String { search.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        HStack(spacing: 0) {
            ScrollView {
                VStack(spacing: 4) {
                    groupKey(nil, name: L("cash.often"))
                    ForEach(groups) { groupKey($0.id, name: title($0)) }
                }
                .padding(6)
            }
            .frame(width: isWide ? 180 : 136).background(Theme.strip)
            VStack(spacing: 0) {
                ScanSearchField(title: L("sale.search"), text: $search, staysReady: !isKeyboardUp) { code in
                    if case .number(let text) = code { find(text) } else { model.notice = .key("scan.unknown") }
                }
                .padding(.horizontal, 16)
                Theme.line.frame(height: 1)
                tiles
                HStack(spacing: 5) { payKey(.card, icon: "creditcard"); payKey(.cash, icon: "banknote") }
            }
        }
        .task { groups = (try? await model.api.cashProductGroups()) ?? [] }
        .task(id: Wanted(text: text, group: group)) {
            if !text.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do {
                let new = try await model.api.cashProducts(text, group: text.isEmpty ? group : nil)
                if !Task.isCancelled { found = new }
            } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
    private func title(_ group: CashGroup) -> String { group.id == CashGroup.none ? L("cash.ungrouped") : group.name }
    private var heading: String {
        guard text.isEmpty else { return L("scan.hits") }
        guard let chosen = groups.first(where: { $0.id == group }) else { return L("cash.often") }
        return title(chosen)
    }
    private var tiles: some View {
        ScrollView {
            Text(heading).font(.nx(.title3)).padding(.top, 10)
            if let found {
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted).padding(24) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 148), spacing: 6)], spacing: 6) { ForEach(found) { tile($0) } }.padding(.horizontal, 12).padding(.bottom, 12)
            } else { ProgressView().accessibilityLabel(L("state.loading")).padding(24) }
        }
        .frame(maxHeight: .infinity)
    }
    private func tone(_ id: ObjectID?) -> (fill: Color, edge: Color) {
        guard let id, id != CashGroup.none, let place = groups.firstIndex(where: { $0.id == id }) else { return Self.plain }
        return Self.tones[place % Self.tones.count]
    }
    private func groupKey(_ id: ObjectID?, name: String) -> some View {
        let isChosen = text.isEmpty && group == id
        return Button { search = ""; group = id } label: {
            Text(name).font(.nx(.subheadline, isChosen ? .bold : .medium)).multilineTextAlignment(.leading)
                .padding(10).frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                .background(isChosen ? tone(id).fill : Theme.panel)
                .overlay(alignment: .bottom) { tone(id).edge.frame(height: 4) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isChosen ? .isSelected : [])
        .accessibilityIdentifier("group.\(name)")
    }
    private func tile(_ product: CashProduct) -> some View {
        let isOut = product.available.flatMap(Quantity.decimal).map { $0 <= 0 } == true
        return Button { take(product) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(product.name).font(.nx(.body)).multilineTextAlignment(.leading).lineLimit(3)
                Spacer(minLength: 0)
                Text(isOut ? L("cash.outOfStock") : product.number).font(.nx(.caption))
                Text(Format.euro(product.gross)).font(.nx(.headline)).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing)
            }
            .foregroundStyle(Theme.ink)
            .padding(12).frame(maxWidth: .infinity, minHeight: 116, alignment: .leading)
            .background(tone(product.groupId).fill)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityIdentifier("tile.\(product.number)")
    }
    private func payKey(_ method: CashMethod, icon: String) -> some View {
        Button { pay(method) } label: {
            Label(L("cash.method.\(method.rawValue)"), icon: icon).font(.nx(.title2, .semibold)).foregroundStyle(Color.white)
                .frame(maxWidth: .infinity, minHeight: 72).background(method == .cash ? Tone.good.fill : Tone.primary.fill).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).disabled(!canPay)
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
        .background(Theme.edge)
    }
    private func figure(_ text: String) -> some View {
        Button { digit(text) } label: {
            Text(text).font(.nx(.title2, .semibold)).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, minHeight: height).background(Theme.strip).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(text == "," ? L("cash.key.comma") : text)
        .accessibilityIdentifier("\(prefix).\(text)")
    }
    private func function(_ key: DeskKey) -> some View {
        Button { key.press() } label: {
            Group { if let icon = key.icon { Symbol(icon) } else { Text(key.text).lineLimit(1).minimumScaleFactor(0.7) } }
                .font(.nx(.headline)).foregroundStyle(Color.white).frame(maxWidth: .infinity, minHeight: height).background(key.tone.fill).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).disabled(key.isOff)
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
            VStack(spacing: 4) { Symbol(icon, size: 22); Text(title).font(.nx(.caption, .semibold)).lineLimit(2).multilineTextAlignment(.center).minimumScaleFactor(0.8) }
                .foregroundStyle(Color.white).padding(.horizontal, 4).frame(maxWidth: .infinity, minHeight: 64).background(tone.fill, in: .rect(cornerRadius: Theme.corner)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(title)
    }
}

/// Flächige Taste: gedrückt dunkler, gesperrt blass
struct PressStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.brightness(configuration.isPressed ? -0.12 : 0).opacity(isEnabled ? 1 : 0.4)
    }
}
