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

/// Kasse auf dem iPad: links Suche, Warengruppen und Artikel, rechts Bon, Summe, Ziffern und Bezahlen, unten die Funktionen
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
            .padding(.horizontal, 16).frame(minHeight: 54)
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
            .foregroundStyle(Theme.ink)
            .background(isMarked ? Theme.head : Color.clear)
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
                    if let line, line.product.serial { Button(L("cash.serials")) { add(line.product, 1) }.actInline() }
                } else {
                    Text(pad.times.map { L("cash.times", String($0)) } ?? L("cash.typed"))
                    Spacer()
                    Text(pad.entry).bold().monospacedDigit()
                }
            }
            .font(.nx(.title3)).frame(minHeight: 28)
            CashDiscountRow(cart: cart, granted: current?.discount)
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Theme.panel)
        CashBoard(count: cart.lines.reduce(0) { $0 + $1.count }, current: current)
    }
    private func payKey(_ method: CashMethod, icon: String) -> some View {
        Button { start(method) } label: {
            Label(L("cash.method.\(method.rawValue)"), icon: icon).labelStyle(.compact).font(.nx(.title2, .semibold)).foregroundStyle(Color.white)
                .frame(maxWidth: .infinity, minHeight: 64).background(method == .cash ? Tone.good.fill : Tone.primary.fill, in: .rect(cornerRadius: Theme.corner)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).disabled(current == nil || needsCustomer)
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
            DeskKey(id: "discount", text: "%", name: L("cash.key.discount"), isOff: line == nil || pad.discount == nil, tone: .scan, press: {
                if let line, let percent = pad.discount { cart.discount(line.id, percent.isEmpty ? nil : .percent(percent)); pad.clear() }
            }),
            DeskKey(id: "more", text: "+1", name: line.map { L("cash.more", $0.title) }, isOff: !isLoose, tone: .primary, press: { step(1) }),
            DeskKey(id: "less", text: "−1", name: line.map { L("cash.less", $0.title) }, isOff: !isLoose || line?.quantity == 1, tone: .primary, press: { step(-1) }),
        ]) { pad.press($0) }
    }
    private var bar: some View {
        HStack(spacing: 5) {
            BarKey(title: L("cash.free"), icon: "square.and.pencil", tone: .primary, press: actions.free)
            BarKey(title: L("cash.discountLine"), icon: "percent", tone: .scan, press: { if let line { discount(line) } }).disabled(cart.lines.isEmpty)
            BarKey(title: L("cash.discountAll"), icon: "cart.badge.minus", tone: .scan, press: { discount(nil) }).disabled(cart.lines.isEmpty)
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
        .padding(6).background(Theme.panel)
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

/// Suche, Warengruppen als Tasten und darunter die Artikel mit dem Farbstreifen ihrer Gruppe
private struct DeskGoods: View {
    private struct Wanted: Equatable { var text: String; var group: ObjectID? }
    private static let tones = [
        Theme.color(0x1557D0, dark: 0x85B2FF), Theme.color(0x0A8FB8, dark: 0x5CCBEA), Theme.color(0x5B5FD6, dark: 0xA6B0FF),
        Theme.color(0x4A90E2, dark: 0x9CC7FF), Theme.color(0x0E7C86, dark: 0x5FD3D8), Theme.color(0x5E7FB0, dark: 0xB3C6E6),
    ]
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
            ForEach(groups) { groupKey($0.id, name: title($0)) }
        }
        .padding(.horizontal, 12).padding(.bottom, 12)
    }
    private func title(_ group: CashGroup) -> String { group.id == CashGroup.none ? L("cash.ungrouped") : group.name }
    private var heading: String {
        guard text.isEmpty else { return L("scan.hits") }
        guard let chosen = groups.first(where: { $0.id == group }) else { return L("cash.often") }
        return title(chosen)
    }
    private var tiles: some View {
        ScrollView {
            Text(heading).font(.nx(.headline, .semibold)).foregroundStyle(Theme.title).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.top, 12)
            if let found {
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted).padding(24) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 148), spacing: 6)], spacing: 6) { ForEach(found) { tile($0) } }.padding(.horizontal, 12).padding(.bottom, 12)
            } else { ProgressView().accessibilityLabel(L("state.loading")).padding(24) }
        }
        .frame(maxHeight: .infinity).background(Theme.page)
    }
    private func tone(_ id: ObjectID?) -> Color {
        guard let id, id != CashGroup.none, let place = groups.firstIndex(where: { $0.id == id }) else { return Theme.edge }
        return Self.tones[place % Self.tones.count]
    }
    private func groupKey(_ id: ObjectID?, name: String) -> some View {
        let isChosen = text.isEmpty && group == id
        return Button { search = ""; group = id } label: {
            HStack(spacing: 8) {
                Capsule().fill(isChosen ? Color.white : tone(id)).frame(width: 4, height: 20)
                Text(name).font(.nx(.subheadline, .semibold)).lineLimit(2).multilineTextAlignment(.leading).minimumScaleFactor(0.8)
                Spacer(minLength: 0)
            }
            .foregroundStyle(isChosen ? Color.white : Theme.ink)
            .padding(.horizontal, 10).frame(maxWidth: .infinity, minHeight: 46)
            .background(isChosen ? Tone.primary.fill : Theme.strip, in: .rect(cornerRadius: Theme.corner))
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
                Text(Format.euro(product.gross)).font(.nx(.title3, .semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity, alignment: .trailing)
            }
            .foregroundStyle(Theme.ink)
            .padding(.leading, 14).padding(.trailing, 10).padding(.vertical, 10).frame(maxWidth: .infinity, minHeight: 112, alignment: .leading)
            .background(Theme.panel)
            .overlay(alignment: .leading) { tone(product.groupId).frame(width: 4) }
            .clipShape(.rect(cornerRadius: Theme.corner))
            .overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.line, lineWidth: 1).allowsHitTesting(false) }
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
                Text(count > 0 ? L("cash.sumCount", count) : L("cash.sum")).font(.nx(.headline)).foregroundStyle(Color.white)
                Text(current.map { L("cash.tax", Format.euro($0.tax)) } ?? " ").font(.nx(.caption)).foregroundStyle(Theme.boardMuted)
            }
            Spacer(minLength: 0)
            Text(current.map { Format.euro($0.gross) } ?? (count > 0 ? "…" : Format.euro("0"))).font(.nx(fixed: 40, .bold)).monospacedDigit().foregroundStyle(Color.white).lineLimit(1).minimumScaleFactor(0.5)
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
        VStack(spacing: 6) {
            if !top.isEmpty { HStack(spacing: 6) { ForEach(top) { function($0) } } }
            ForEach(Self.rows.indices, id: \.self) { index in
                HStack(spacing: 6) {
                    ForEach(Self.rows[index], id: \.self) { figure($0) }
                    if side.indices.contains(index) { function(side[index]) }
                }
            }
        }
    }
    private func figure(_ text: String) -> some View {
        Button { digit(text) } label: {
            Text(text).font(.nx(.title2, .semibold)).foregroundStyle(Theme.ink).frame(maxWidth: .infinity, minHeight: height).background(Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.line, lineWidth: 1) }.contentShape(Rectangle())
        }
        .buttonStyle(PressStyle())
        .accessibilityLabel(text == "," ? L("cash.key.comma") : text)
        .accessibilityIdentifier("\(prefix).\(text)")
    }
    private func function(_ key: DeskKey) -> some View {
        Button { key.press() } label: {
            Group { if let icon = key.icon { Symbol(icon) } else { Text(key.text).lineLimit(1).minimumScaleFactor(0.7) } }
                .font(.nx(.headline, .semibold)).foregroundStyle(key.tone == .neutral ? Theme.ink : key.tone.ink).frame(maxWidth: .infinity, minHeight: height).background(key.tone == .neutral ? Theme.marked : key.tone.ink.opacity(0.14), in: .rect(cornerRadius: Theme.corner)).contentShape(Rectangle())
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
                .foregroundStyle(tone == .neutral ? Theme.ink : tone.ink).padding(.horizontal, 4).frame(maxWidth: .infinity, minHeight: 60).background(tone == .neutral ? Theme.marked.opacity(0.6) : tone.ink.opacity(0.1), in: .rect(cornerRadius: Theme.corner)).contentShape(Rectangle())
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
