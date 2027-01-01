import NexoraCore
import SwiftUI

/// Seiten des Ladens; die Kasse und der Verkäuferplatz zeigen dieselben
enum ShopPlace: Hashable {
    case home, articles, article(ObjectID), slips, slip(ObjectID), orders, order(ObjectID), pickups, pickup(ObjectID), vouchers, voucher(ObjectID), receipt(ObjectID), purchases, prices, promotions, promotion(ObjectID), coupons, coupon(ObjectID)

    init(_ hit: CashHit) {
        self = switch hit.type {
        case .slip: .slip(hit.id)
        case .pickup: .pickup(hit.id)
        case .voucher: .voucher(hit.id)
        case .coupon: .coupon(hit.id)
        case .receipt: .receipt(hit.id)
        case .order: .order(hit.id)
        case .product: .article(hit.id)
        }
    }
}

/// Was die Seiten auslösen
struct ShopActions {
    /// Nur mit geöffneter Kasse: Hier wird kassiert
    struct Desk {
        let add: @MainActor (CashProduct) -> Void, take: @MainActor (CashSlip) -> Void
        /// nil ohne Ware auf dem Bon
        let redeem: (@MainActor (String) async -> Bool)?, sell: @MainActor () -> Void
        let collect: @MainActor (CashCart.Order) -> Void, deposit: @MainActor (CashCart.Deposit) -> Void
    }
    let open: @MainActor (ShopPlace) -> Void
    /// Scanner oder Eingabe; öffnet, was zum Code gehört
    let scan: @MainActor (String) async -> Void
    var desk: Desk?
}

/// Verkäuferplatz ohne eigene Kasse: beraten, Kaufzettel schreiben, bestellen, Ware ausgeben
struct ShopDesk: View {
    @Environment(AppModel.self) private var model
    @State private var path: [ShopPlace] = []

    var body: some View {
        let actions = ShopActions(open: { path.append($0) }, scan: { await scan($0) })
        NavigationStack(path: $path) {
            ShopPage(place: .home, actions: actions)
                .navigationDestination(for: ShopPlace.self) { ShopPage(place: $0, actions: actions) }
        }
        .environment(\.tabSpace, 0)
    }
    private func scan(_ text: String) async { _ = await model.attempt { path.append(ShopPlace(try await model.api.cashScan(text))) } }
}

struct ShopPage: View {
    let place: ShopPlace
    let actions: ShopActions
    var body: some View {
        switch place {
        case .home: ShopHome(actions: actions)
        case .articles: ShopArticles(actions: actions)
        case .article(let id): ShopArticle(id: id, actions: actions)
        case .slips: ShopSlips(actions: actions)
        case .slip(let id): ShopSlip(id: id, actions: actions)
        case .orders: ShopOrders(actions: actions)
        case .order(let id): ShopOrderPage(id: id, actions: actions)
        case .pickups: ShopPickups(actions: actions)
        case .pickup(let id): ShopPickup(id: id)
        case .vouchers: ShopVouchers(actions: actions)
        case .voucher(let id): ShopVoucher(id: id)
        case .receipt(let id): ShopReceipt(id: id)
        case .purchases: ShopPurchases(actions: actions)
        case .prices: ShopPrices()
        case .promotions: ShopPromotions(actions: actions)
        case .promotion(let id): ShopPromotion(id: id, actions: actions)
        case .coupons: ShopCoupons(actions: actions)
        case .coupon(let id): ShopCoupon(id: id)
        }
    }
}

private struct ShopHome: View {
    private enum Sheet: Int, Identifiable { case slip, order; var id: Int { rawValue } }
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var sheet: Sheet?
    let actions: ShopActions

    var body: some View {
        Page {
            ShopScan(text: $search, actions: actions)
            Card {
                row(L("shop.info"), icon: "magnifyingglass") { actions.open(.articles) }
                row(L("shop.slip.new"), icon: "square.and.pencil") { sheet = .slip }
                row(L("shop.order.new"), icon: "cart") { sheet = .order }
                if let desk = actions.desk { row(L("shop.voucher.sell"), icon: "tag") { desk.sell() } }
            }
            Card {
                row(L("shop.slips"), icon: "doc.text") { actions.open(.slips) }
                row(L("shop.orders"), icon: "shippingbox") { actions.open(.orders) }
                row(L("shop.pickups"), icon: "box.truck") { actions.open(.pickups) }
                row(L("shop.vouchers"), icon: "tag") { actions.open(.vouchers) }
                row(L("shop.purchases"), icon: "list.bullet.rectangle") { actions.open(.purchases) }
                row(L("shop.promotions"), icon: "calendar") { actions.open(.promotions) }
                row(L("shop.coupons"), icon: "tag") { actions.open(.coupons) }
                row(L("shop.prices"), icon: "percent") { actions.open(.prices) }
            }
        }
        .sheet(item: $sheet) { item in
            Group {
                switch item {
                case .slip: SlipEditor(form: CashSlipForm()) { actions.open(.slip($0.id)) }
                case .order: OrderEditor { actions.open(.order($0.id)) }
                }
            }
            .roomySheet()
        }
        .screen(L("shop.title"), leading: actions.desk == nil ? .none : .back) { if actions.desk == nil { Button(L("action.done")) { dismiss() }.buttonStyle(HeaderButtonStyle()) } }
    }
    private func row(_ title: String, icon: String, action: @escaping @MainActor () -> Void) -> some View {
        Button { action() } label: { Label(title, icon: icon).foregroundStyle(Theme.ink) }.buttonStyle(RowStyle())
    }
}

/// Ein Feld für alles, was im Laden einen Strichcode trägt
private struct ShopScan: View {
    @Environment(AppModel.self) private var model
    @Binding var text: String
    let actions: ShopActions
    var body: some View {
        Card {
            ScanSearchField(title: L("shop.scan"), text: $text, staysReady: true) { code in
                guard case .number(let found) = code else { model.notice = .key("scan.unknown"); return }
                text = ""
                Task { await actions.scan(found) }
            }
        } footer: { Text(L("shop.scanHint")) }
    }
}

/// Liste mit Suche; lädt beim Zurückkommen neu
private struct ShopList<Row: Identifiable & Sendable, Content: View>: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [Row]?
    let prompt: String
    let empty: String
    /// Steht da, solange noch nichts gesucht ist
    var hint: String?
    let load: @MainActor (String) async throws -> [Row]
    let open: @MainActor (Row) -> Void
    @ViewBuilder let line: (Row) -> Content

    var body: some View {
        Page {
            if let found {
                Card {
                    ForEach(found) { row in Button { open(row) } label: { line(row) }.buttonStyle(RowStyle()) }
                    if found.isEmpty { Text(search.trimmingCharacters(in: .whitespaces).count < 2 ? hint ?? empty : empty).foregroundStyle(Theme.muted) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .search($search, prompt: prompt)
        .task(id: search) {
            if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do { let new = try await load(search); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
}

// Artikelauskunft

private struct ShopArticles: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashProduct]?
    let actions: ShopActions
    var body: some View {
        Page {
            Card { ScanSearchField(title: L("sale.search"), text: $search, staysReady: true) { code in Task { await take(code) } } } footer: { Text(L("shop.info.hint")) }
            Card(L(search.isEmpty ? "cash.often" : "scan.hits")) {
                if let found {
                    ForEach(found) { p in Button { actions.open(.article(p.id)) } label: { ProductRow(product: p) }.buttonStyle(RowStyle()) }
                    if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted) }
                } else { ProgressView().accessibilityLabel(L("state.loading")) }
            }
        }
        .findsProducts(search, found: $found)
        .screen(L("shop.info"))
    }
    private func take(_ code: ScannedCode) async {
        switch code {
        case .product(let id):
            search = ""
            actions.open(.article(id))
        case .number(let text):
            _ = await model.attempt {
                let hits = try await model.api.cashProducts(text)
                if let hit = CashProduct.only(text, in: hits) { search = ""; actions.open(.article(hit.id)) }
                // Auch Ware, die nicht für die Kasse freigegeben ist
                else if hits.isEmpty { let hit = try await model.api.cashScan(text); search = ""; actions.open(ShopPlace(hit)) }
                else { (search, found) = (text, hits) }
            }
        default: model.notice = .key("scan.unknown")
        }
    }
}

/// Artikel mit Preis und Bestand
struct ProductRow: View {
    let product: CashProduct
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(product.name).foregroundStyle(Theme.ink)
                Text([product.number, stock].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                if let until = product.until { Text(L("shop.price.until", Format.day(iso: until))).font(.nx(.caption, .semibold)).foregroundStyle(Theme.accent) }
            }
            Spacer()
            if let regular = product.regular { RegularPrice(gross: regular) }
            Text(Format.euro(product.gross)).font(.nx(.headline)).monospacedDigit().foregroundStyle(Theme.ink)
        }
        .accessibilityElement(children: .combine)
    }
    private var stock: String {
        guard let amount = product.available else { return "" }
        return Quantity.decimal(amount).map { $0 > 0 } == true ? "\(Quantity.display(amount)) \(product.unit)" : L("cash.outOfStock")
    }
}

/// Normalpreis neben dem Aktionspreis
struct RegularPrice: View {
    let gross: String
    var body: some View { Text(Format.euro(gross)).strikethrough().font(.nx(.caption)).monospacedDigit().foregroundStyle(Theme.muted).accessibilityLabel(L("shop.price.regular", Format.euro(gross))) }
}

extension View {
    /// Artikel zum Suchtext; ohne Text die meistverkauften
    func findsProducts(_ search: String, found: Binding<[CashProduct]?>) -> some View { modifier(FoundProducts(search: search, found: found)) }
}
private struct FoundProducts: ViewModifier {
    @Environment(AppModel.self) private var model
    let search: String
    @Binding var found: [CashProduct]?
    func body(content: Content) -> some View {
        content.task(id: search) {
            if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do {
                let new = try await model.api.cashProducts(search.trimmingCharacters(in: .whitespaces))
                if !Task.isCancelled { found = new }
            } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
}

private struct ShopArticle: View {
    @Environment(AppModel.self) private var model
    @State private var isWriting = false
    @State private var isPricing = false
    let id: ObjectID
    let actions: ShopActions
    var body: some View {
        RemoteView(title: L("shop.info"), load: { try await model.api.cashProductInfo(id) }) { info, reload in
            let isOut = info.available.flatMap(Quantity.decimal).map { $0 <= 0 } == true, amount = { (text: String?) in Quantity.display(text ?? "0") + " " + info.unit }
            Page {
                Card {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(info.name).font(.nx(.title3, .semibold))
                        Text(Format.euro(info.gross)).font(.nx(fixed: 48, .bold)).monospacedDigit().accessibilityIdentifier("article.price")
                        if let until = info.until { Text([L("shop.price.until", Format.day(iso: until)), info.regular.map { L("shop.price.regular", Format.euro($0)) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.headline)).foregroundStyle(Theme.accent) }
                        if info.stocked { Text(isOut ? L("cash.outOfStock") : L("shop.info.available") + " " + amount(info.available)).font(.nx(.title3, .semibold)).foregroundStyle(isOut ? Theme.wait : Theme.accent) }
                        else { Text(L("shop.info.notStocked")).foregroundStyle(Theme.muted) }
                    }
                }
                if info.forShop, info.active {
                    Card {
                        if let desk = actions.desk { Button(L("shop.toBon"), icon: "cart") { desk.add(info.product) }.prominent().controlSize(.large) }
                        Button(L("shop.toSlip"), icon: "square.and.pencil") { isWriting = true }.act().controlSize(.large)
                        if model.maySetPrices { Button(L("shop.price.new"), icon: "percent") { isPricing = true }.act().controlSize(.large) }
                    }
                } else { Card { Text(L("shop.info.notForShop")).foregroundStyle(Theme.wait) } }
                if info.stocked {
                    Card {
                        ForEach(info.locations) { place in LabeledContent([place.code, place.name].filter { !$0.isEmpty }.joined(separator: " · ")) { Text(amount(place.quantity)).monospacedDigit().font(.nx(.headline)) } }
                        if info.locations.isEmpty { Text(L("cash.outOfStock")).foregroundStyle(Theme.muted) }
                        LabeledContent(L("shop.info.reserved")) { Text(amount(info.reserved)).monospacedDigit() }
                    } header: { Text(L("shop.info.locations")) }
                    Card {
                        LabeledContent(L("shop.info.onOrder")) { Text(amount(info.onOrder)).monospacedDigit() }
                        ForEach(Array(info.incoming.enumerated()), id: \.offset) { _, next in LabeledContent(next.expectedOn.map { Format.day(iso: $0) } ?? L("shop.info.noDate")) { Text(amount(next.quantity)).monospacedDigit() } }
                    } header: { Text(L("shop.info.incoming")) }
                }
                if let others = info.alternatives, !others.isEmpty {
                    Card(L("shop.info.alternatives")) { ForEach(others) { other in Button { actions.open(.article(other.id)) } label: { ProductRow(product: other.product) }.buttonStyle(RowStyle()) } }
                }
                if !info.components.isEmpty { Card(L("shop.info.components")) { ForEach(Array(info.components.enumerated()), id: \.offset) { _, part in LabeledContent(part.name, value: Quantity.display(part.quantity) + " " + part.unit) } } }
                Card {
                    LabeledContent(L("shop.info.number"), value: info.number)
                    if let plu = info.plu, !plu.isEmpty { LabeledContent(L("shop.info.plu"), value: plu) }
                    if !info.gtin.isEmpty { LabeledContent(L("shop.info.gtin"), value: info.gtin) }
                    if !info.manufacturer.isEmpty { LabeledContent(L("shop.info.manufacturer"), value: [info.manufacturer, info.manufacturerNumber].filter { !$0.isEmpty }.joined(separator: " · ")) }
                    if let months = info.warrantyMonths { LabeledContent(L("shop.info.warranty"), value: L("shop.info.months", String(months))) }
                    if !info.group.isEmpty { LabeledContent(L("shop.info.group"), value: info.group) }
                    if !info.description.isEmpty { Text(info.description).font(.nx(.subheadline)) }
                }
            }
            .sheet(isPresented: $isPricing) { PriceEditor(product: info.product) { Task { await reload() } }.roomySheet() }
            .sheet(isPresented: $isWriting) { SlipEditor(form: slip(info)) { actions.open(.slip($0.id)) }.roomySheet() }
            .screen(L("shop.info"))
        }
    }
    private func slip(_ info: CashProductInfo) -> CashSlipForm {
        var form = CashSlipForm()
        form.cart.add(info.product.withoutSerial)
        return form
    }
}

// Kaufzettel

private struct ShopSlips: View {
    @Environment(AppModel.self) private var model
    @State private var onlyOpen = true
    @State private var isWriting = false
    let actions: ShopActions
    var body: some View {
        VStack(spacing: 0) {
            Choice(L("shop.state"), selection: $onlyOpen) { Text(L("shop.slip.status.open")).tag(true); Text(L("shop.all")).tag(false) }.choiceLook(.tabs).padding(12)
            ShopList(prompt: L("shop.slip.find"), empty: L("shop.slip.none"), load: { try await model.api.cashSlips($0, status: onlyOpen ? .open : nil) }, open: { actions.open(.slip($0.id)) }) { slip in
                ListLine(number: slip.number, title: slip.customerName.isEmpty ? L("sale.anonymous") : slip.customerName, detail: [Format.dateTime(slip.createdAt), slip.seller].joined(separator: " · ")) {
                    if slip.status != .open { StatusLabel(slip.status) }
                    Text(Format.euro(slip.gross)).font(.nx(.headline)).monospacedDigit()
                }
            }
            .id(onlyOpen)
        }
        .kitStyles()
        .floatingAction(L("shop.slip.new"), icon: "square.and.pencil", isShown: true) { isWriting = true }
        .sheet(isPresented: $isWriting) { SlipEditor(form: CashSlipForm()) { actions.open(.slip($0.id)) }.roomySheet() }
        .screen(L("shop.slips"))
    }
}

extension StatusLabel {
    init(_ status: CashSlip.Status) {
        switch status {
        case .open: self.init(L("shop.slip.status.open"), symbol: "circle", color: Theme.accent)
        case .paid: self.init(L("shop.slip.status.paid"), symbol: "checkmark.circle", color: Theme.good)
        case .cancelled: self.init(L("shop.slip.status.cancelled"), symbol: "xmark.circle", color: Theme.muted)
        }
    }
    init(_ status: CashPickup.Status) {
        switch status {
        case .open: self.init(L("shop.pickup.status.open"), symbol: "circle", color: Theme.accent)
        case .done: self.init(L("shop.pickup.status.done"), symbol: "checkmark.circle", color: Theme.good)
        case .cancelled: self.init(L("shop.pickup.status.cancelled"), symbol: "xmark.circle", color: Theme.bad)
        }
    }
    init(_ status: CashVoucher.Status) {
        switch status {
        case .active: self.init(L("shop.voucher.status.active"), symbol: "checkmark.circle", color: Theme.good)
        case .empty: self.init(L("shop.voucher.status.empty"), symbol: "circle", color: Theme.muted)
        case .expired: self.init(L("shop.voucher.status.expired"), symbol: "xmark.circle", color: Theme.muted)
        case .blocked: self.init(L("shop.voucher.status.blocked"), symbol: "xmark.circle", color: Theme.bad)
        }
    }
    init(_ order: CashShopOrder) {
        if !order.goods { self.init(L("shop.order.service"), symbol: "circle", color: Theme.muted) }
        else if order.ready { self.init(L("shop.order.ready"), symbol: "checkmark.circle", color: Theme.good) }
        else { self.init(L("shop.order.waiting"), symbol: "clock", color: Theme.wait) }
    }
}

private struct ShopSlip: View {
    private struct Draft: Identifiable { let id = UUID(); let form: CashSlipForm }
    @Environment(AppModel.self) private var model
    @State private var draft: Draft?
    @State private var isCancelling = false
    @State private var isBusy = false
    let id: ObjectID
    let actions: ShopActions
    var body: some View {
        RemoteView(title: L("shop.slip"), load: { try await model.api.cashSlip(id) }) { slip, reload in
            Page {
                Card {
                    HStack { Text(Format.euro(slip.gross)).font(.nx(fixed: 44, .bold)).monospacedDigit(); Spacer(); StatusLabel(slip.status) }
                    LabeledContent(L("shop.customer"), value: slip.customerName.isEmpty ? L("sale.anonymous") : slip.customerName)
                    LabeledContent(L("shop.seller"), value: [slip.seller, Format.dateTime(slip.createdAt)].joined(separator: " · "))
                    if let receipt = slip.receipt { LabeledContent(L("shop.slip.paidWith"), value: receipt) }
                    if slip.pickup { Label(L("shop.pickup.make"), icon: "box.truck").labelStyle(.compact).foregroundStyle(Theme.accent) }
                    if !slip.note.isEmpty { LabeledContent(L("shop.pickup.note"), value: slip.note) }
                }
                if slip.status == .open {
                    Card {
                        if let desk = actions.desk { Button(L("shop.takePayment"), icon: "banknote") { desk.take(slip) }.prominent().controlSize(.large).accessibilityIdentifier("slip.pay") }
                        PrintButton(paper: .slip(slip.id), title: L("shop.slip.print")).act(.paper)
                        Button(L("shop.slip.edit"), icon: "pencil") {
                            isBusy = true
                            Task { _ = await model.attempt { draft = Draft(form: CashSlipForm(slip, cart: try await model.api.cashCart(from: slip, isSale: false))) }; isBusy = false }
                        }.act().disabled(isBusy)
                        Button(L("shop.slip.cancel"), icon: "trash", role: .destructive) { isCancelling = true }.act(.bad).disabled(isBusy)
                            .ask(L("shop.slip.cancelAsk", slip.number), isPresented: $isCancelling) {
                                Button(L("shop.slip.cancel"), role: .destructive) { Task { _ = await model.attempt { _ = try await model.api.cancel(slip) }; await reload() } }
                            }
                    } footer: { Text(L("shop.slip.hint")) }
                }
                Card(L("shop.goods")) {
                    ForEach(slip.items ?? []) { item in
                        let isShort = slip.status == .open && item.available.map { (Quantity.decimal($0) ?? 0) < (Quantity.decimal(item.quantity) ?? 0) } == true
                        ListLine(number: item.number, title: item.name, detail: [Quantity.display(item.quantity) + " " + item.unit, item.location.isEmpty ? "" : L("shop.at", item.location), item.serials.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: " · ")) {
                            Text(Format.euro(item.gross)).monospacedDigit()
                        } extra: {
                            if isShort { Text(L("shop.onlyLeft", Quantity.display(item.available ?? "0"))).font(.nx(.caption, .semibold)).foregroundStyle(Theme.wait) }
                        }
                    }
                }
            }
            .sheet(item: $draft) { draft in SlipEditor(form: draft.form) { _ in Task { await reload() } }.roomySheet() }
            .screen(L("shop.slip.number", slip.number))
        }
    }
}

/// Kaufzettel schreiben oder ändern; danach liegt er gleich zum Drucken bereit
struct SlipEditor: View {
    @Environment(AppModel.self) private var model
    @State private var form: CashSlipForm
    @State private var saved: CashSlip?
    let done: @MainActor (CashSlip) -> Void

    init(form: CashSlipForm, done: @escaping @MainActor (CashSlip) -> Void) {
        self.done = done
        _form = State(initialValue: form)
    }
    var body: some View {
        if let saved { CashPaperView(paper: .slip(saved.id), title: L("shop.slip.number", saved.number), print: L("shop.slip.print")) }
        else {
            Page {
                ShopBasket(cart: $form.cart)
                Card {
                    PushLink { PartnerPicker(selection: $form.cart.partner) } label: { LabeledContent(L("capture.choosePartner"), value: form.cart.partner?.name ?? L("capture.choose")) }
                    if form.cart.partner == nil { Field(L("shop.slip.name"), text: $form.customerName) } else { Button(L("shop.customer.none")) { form.cart.partner = nil }.act() }
                } header: { Text(L("shop.customer")) }
                Card {
                    Toggle(L("shop.pickup.make"), isOn: $form.hasPickup)
                    Field(L("cash.note"), text: $form.note, axis: .vertical)
                } footer: { Text(L("shop.pickup.hint")) }
            }
            .sheetActions(form.known == nil ? L("shop.slip.new") : L("shop.slip.edit"), isValid: form.isReady) {
                var new: CashSlip?
                _ = await model.attempt { new = try await model.api.save(form) }
                if let new { saved = new; done(new) }
            }
        }
    }
}

/// Warenkorb ohne Kasse: suchen, scannen, Menge, Preis und Rabatt; gerechnet wird auf dem Server
struct ShopBasket: View {
    private enum Sheet: Identifiable {
        case line(CashLineForm), discount(CashDiscountTarget)
        var id: String { switch self { case .line(let form): "line.\(form.line?.id ?? "new")"; case .discount(let target): "discount.\(target.line?.id ?? "all")" } }
    }
    private struct QuoteKey: Equatable { var goods: [String: JSONValue]; var attempt: Int }
    @Environment(AppModel.self) private var model
    @Binding var cart: CashCart
    @State private var search = ""
    @State private var found: [CashProduct]?
    @State private var quote: CashQuote?
    @State private var quoted: [String: JSONValue] = [:]
    @State private var problem: String?
    @State private var attempt = 0
    @State private var sheet: Sheet?

    private var current: CashQuote? { quoted == cart.goods ? quote : nil }

    var body: some View {
        let preview = current?.preview
        Card {
            ScanSearchField(title: L("sale.search"), text: $search, staysReady: true) { code in Task { await take(code) } }
            if !search.isEmpty, let found {
                ForEach(found.prefix(8)) { p in Button { add(p) } label: { ProductRow(product: p) }.buttonStyle(RowStyle(showsArrow: false)).accessibilityIdentifier("hit.\(p.number)") }
                if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted) }
            }
            Button(L("cash.free"), icon: "square.and.pencil") { sheet = .line(CashLineForm(unit: L("cash.line.piece"))) }.act()
        }
        .findsProducts(search, found: $found)
        .task(id: QuoteKey(goods: cart.goods, attempt: attempt)) { await calculate() }
        .sheet(item: $sheet) { item in
            switch item {
            case .line(let form): CashLineView(form: form, cart: $cart)
            case .discount(let target): CashDiscountView(target: target, current: target.line == nil ? cart.discount : target.line?.reduction) { new in
                if let line = target.line { cart.discount(line.id, new) } else { cart.discount = new }
            }
            }
        }
        Card {
            if cart.lines.isEmpty { Text(L("shop.slip.empty")).foregroundStyle(Theme.muted) }
            ForEach(Array(cart.lines.enumerated()), id: \.element.id) { index, line in row(line, at: index, preview: preview) }
            if !cart.lines.isEmpty {
                if let problem {
                    Label(problem, icon: "exclamationmark.circle").labelStyle(.compact).foregroundStyle(Theme.bad)
                    Button(L("action.retry")) { attempt += 1 }.act()
                }
                CashDiscountRow(cart: cart, granted: preview?.discount)
                LabeledContent(L("cash.sum")) { Text(preview.map { Format.euro($0.gross) } ?? "…").font(.nx(.title2, .bold)).monospacedDigit() }.accessibilityIdentifier("basket.sum")
                Button(L("cash.discountAll"), icon: "percent") { sheet = .discount(CashDiscountTarget()) }.act()
            }
        } header: { Text(L("shop.goods")) }
    }
    private func row(_ line: CashCart.Line, at index: Int, preview: CashPreview?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.title).font(.nx(.headline))
                    Text([line.product.number, L("cash.each", Format.euro(line.each)), line.discountText(preview?.discount(of: index))].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.caption)).foregroundStyle(Theme.muted)
                    if let short = current?.short(index) { Text(L("shop.onlyLeft", Quantity.display(short.available))).font(.nx(.caption, .semibold)).foregroundStyle(Theme.wait) }
                }
                Spacer()
                Text((preview?.gross(of: index)).map(Format.euro) ?? "…").monospacedDigit()
            }
            .accessibilityElement(children: .combine)
            HStack(spacing: 8) {
                if line.exact != nil || line.product.serial { Text(Quantity.display(line.amount) + " " + line.product.unit).monospacedDigit() }
                else { Nudge(title: line.title, value: String(line.quantity)) { cart.step(line.id, by: -1) } onPlus: { cart.step(line.id, by: 1) }.fixedSize() }
                Spacer()
                Button { sheet = .discount(CashDiscountTarget(line: line, worth: preview?.worth(of: index))) } label: { Symbol("percent") }.iconAct(.scan).accessibilityLabel(L("cash.discountLine") + ": " + line.title)
                Button { sheet = .line(CashLineForm(line)) } label: { Symbol("pencil") }.iconAct().accessibilityLabel(L("cash.line") + ": " + line.title)
                Button(role: .destructive) { cart.lines.removeAll { $0.id == line.id } } label: { Symbol("trash") }.iconAct(.bad).accessibilityLabel(L("sale.remove", line.title))
            }
        }
        .padding(.vertical, 4)
    }
    private func add(_ product: CashProduct) { cart.add(product.withoutSerial); search = "" }
    private func take(_ code: ScannedCode) async {
        guard case .number(let text) = code else { model.notice = .key("scan.unknown"); return }
        _ = await model.attempt {
            let hits = try await model.api.cashProducts(text)
            if let hit = CashProduct.only(text, in: hits) { add(hit) } else { (search, found) = (text, hits) }
        }
    }
    private func calculate() async {
        problem = nil
        guard !cart.lines.isEmpty else { quote = nil; return }
        guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
        let goods = cart.goods
        do {
            let new = try await model.api.cashQuote(cart)
            if !Task.isCancelled { (quote, quoted) = (new, goods) }
        } catch { if !Task.isCancelled { (quote, problem) = (nil, Notice(error).text) } }
    }
}

// Kundenbestellung

private struct ShopOrders: View {
    @Environment(AppModel.self) private var model
    @State private var isOrdering = false
    let actions: ShopActions
    var body: some View {
        ShopList(prompt: L("shop.order.find"), empty: L("shop.order.none"), load: { try await model.api.cashOrders($0) }, open: { actions.open(.order($0.id)) }) { order in
            ListLine(number: order.number, title: order.partnerName, detail: [Format.day(iso: order.date), order.phone].filter { !$0.isEmpty }.joined(separator: " · ")) {
                StatusLabel(order)
                Text(Format.euro(order.gross)).font(.nx(.headline)).monospacedDigit()
            }
        }
        .floatingAction(L("shop.order.new"), icon: "cart", isShown: true) { isOrdering = true }
        .sheet(isPresented: $isOrdering) { OrderEditor { actions.open(.order($0.id)) }.roomySheet() }
        .screen(L("shop.orders"))
    }
}

private struct ShopOrderPage: View {
    private enum Sheet: Int, Identifiable { case collect, deposit; var id: Int { rawValue } }
    @Environment(AppModel.self) private var model
    @State private var sheet: Sheet?
    let id: ObjectID
    let actions: ShopActions
    var body: some View {
        RemoteView(title: L("shop.orders"), load: { try await model.api.cashOrder(id) }) { order, _ in
            let advances = order.advances ?? [], isOwed = advances.contains { isPositive($0.open) }, hasReady = (order.items ?? []).contains { isPositive($0.ready) }
            Page {
                Card {
                    HStack { Text(Format.euro(order.gross)).font(.nx(fixed: 44, .bold)).monospacedDigit(); Spacer(); StatusLabel(order) }
                    LabeledContent(L("shop.customer"), value: [order.partnerName, order.phone].filter { !$0.isEmpty }.joined(separator: " · "))
                    LabeledContent(L("shop.order.date"), value: Format.day(iso: order.date))
                    if let wish = order.deliveryDate { LabeledContent(L("shop.order.wish"), value: Format.day(iso: wish)) }
                    ForEach(advances) { advance in
                        LabeledContent(L("shop.deposit.number", advance.number)) { Text("−" + Format.euro(advance.gross)).monospacedDigit() }
                    }
                }
                if isOwed { Card { Label(L("shop.deposit.first"), icon: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait) } }
                Card {
                    if actions.desk != nil {
                        Button(L("shop.order.collect"), icon: "tray.and.arrow.up") { sheet = .collect }.prominent().controlSize(.large).disabled(order.goods && !hasReady).accessibilityIdentifier("order.collect")
                        Button(L("shop.deposit"), icon: "banknote") { sheet = .deposit }.act().disabled(!isPositive(order.depositLimit)).accessibilityIdentifier("order.deposit")
                    }
                    PrintButton(paper: .order(order.id), title: L("shop.order.print")).act(.paper)
                } footer: { if actions.desk == nil { Text(L("shop.order.atRegister")) } }
                Card(L("shop.goods")) {
                    ForEach(order.items ?? []) { item in
                        ListLine(number: item.number, title: item.name, detail: [
                            L("shop.order.ordered", Quantity.display(item.quantity) + " " + item.unit),
                            isPositive(item.delivered) ? L("shop.order.delivered", Quantity.display(item.delivered)) : "",
                            isPositive(item.onOrder) ? L("shop.order.atSupplier", Quantity.display(item.onOrder)) : "",
                            item.expectedOn.map { L("shop.order.expected", Format.day(iso: $0)) } ?? "",
                        ].filter { !$0.isEmpty }.joined(separator: " · ")) {
                            if isPositive(item.open) { Text(L("shop.order.readyNow", Quantity.display(item.ready))).font(.nx(.subheadline, .semibold)).foregroundStyle(isPositive(item.ready) ? Theme.accent : Theme.muted) }
                        }
                    }
                }
            }
            .sheet(item: $sheet) { item in
                if let desk = actions.desk {
                    switch item {
                    case .collect: CollectOrderView(order: order, collect: desk.collect)
                    case .deposit: DepositView(order: order, take: desk.deposit)
                    }
                }
            }
            .screen(L("shop.order.number", order.number))
        }
    }
    private func isPositive(_ text: String) -> Bool { Quantity.decimal(text).map { $0 > 0 } == true }
}

/// Was der Kunde jetzt mitnimmt, bei Geräten mit Seriennummer
private struct CollectOrderView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var form: CashCollectForm
    let collect: @MainActor (CashCart.Order) -> Void
    init(order: CashShopOrder, collect: @escaping @MainActor (CashCart.Order) -> Void) {
        self.collect = collect
        _form = State(initialValue: CashCollectForm(order))
    }
    var body: some View {
        Page {
            Card {
                ForEach(form.items) { item in
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.name).font(.nx(.headline))
                                Text(L("shop.order.readyNow", Quantity.display(item.ready) + " " + item.unit)).font(.nx(.subheadline)).foregroundStyle(Theme.muted)
                            }
                            Spacer()
                            if item.serial { Text(Quantity.display("\(form.count(item))")).font(.nx(.title3, .semibold)).monospacedDigit() }
                            else { Nudge(title: item.name, value: Quantity.display("\(form.count(item))")) { form.step(item, by: -1) } onPlus: { form.step(item, by: 1) }.fixedSize() }
                        }
                        if item.serial, let product = item.productId { SerialChoice(product: product, chosen: form.serials[item.id] ?? []) { form.toggle($0, of: item) } }
                    }
                    .padding(.vertical, 4)
                }
                if form.items.isEmpty { Text(L("shop.order.onlyService")) }
            } footer: { if !form.items.isEmpty { Text(L("shop.order.collectHint")) } }
        }
        .sheetActions(L("shop.order.collect"), confirm: L("shop.takePayment"), isValid: form.isReady) { collect(form.cart); dismiss() }
    }
}

/// Vorrätige Exemplare eines Artikels zum Ankreuzen
private struct SerialChoice: View {
    @Environment(AppModel.self) private var model
    @State private var serials: [String]?
    let product: ObjectID
    let chosen: [String]
    let toggle: @MainActor (String) -> Void
    var body: some View {
        VStack(spacing: 0) {
            if let serials {
                ForEach(serials, id: \.self) { serial in
                    let isChosen = chosen.contains(serial)
                    Button { toggle(serial) } label: {
                        HStack { Symbol(isChosen ? "checkmark.circle.fill" : "circle").foregroundStyle(isChosen ? Theme.accent : Theme.muted); Text(serial).monospaced().foregroundStyle(Theme.ink); Spacer() }.contentShape(Rectangle())
                    }
                    .buttonStyle(RowStyle(showsArrow: false)).accessibilityAddTraits(isChosen ? .isSelected : [])
                }
                if serials.isEmpty { Text(L("cash.outOfStock")).foregroundStyle(Theme.muted) }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .task { _ = await model.attempt { serials = try await model.api.cashSerials(product) } }
    }
}

private struct DepositView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var amount = ""
    let order: CashShopOrder
    let take: @MainActor (CashCart.Deposit) -> Void
    var body: some View {
        Page {
            Card { Field(L("cash.amount"), text: $amount).keyboardType(.decimalPad) } footer: { Text(L("shop.deposit.hint", Format.euro(order.depositLimit))) }
        }
        .sheetActions(L("shop.deposit"), confirm: L("shop.takePayment"), isValid: order.deposit(amount) != nil) { if let deposit = order.deposit(amount) { take(deposit); dismiss() } }
    }
}

private struct OrderEditor: View {
    @Environment(AppModel.self) private var model
    @State private var form = CashOrderForm()
    @State private var known: [Partner] = []
    @State private var saved: CashShopOrder?
    let done: @MainActor (CashShopOrder) -> Void
    var body: some View {
        if let saved { CashPaperView(paper: .order(saved.id), title: L("shop.order.number", saved.number), print: L("shop.order.print")) }
        else {
            let mayCreate = model.workspace?.snapshot.may("partner.walkin") == true || model.workspace?.snapshot.may("partner.write") == true
            Page {
                ShopBasket(cart: $form.cart)
                Card {
                    if mayCreate { Choice(L("intake.who"), selection: $form.isNewCustomer) { Text(L("intake.known")).tag(false); Text(L("intake.new")).tag(true) }.choiceLook(.tabs) }
                    if !form.isNewCustomer { PushLink { PartnerPicker(selection: $form.cart.partner) } label: { LabeledContent(L("capture.choosePartner"), value: form.cart.partner?.name ?? L("capture.choose")) } }
                } header: { Text(L("shop.customer")) }
                if form.isNewCustomer { WalkInFields(walkIn: $form.walkIn, known: known) { form.cart.partner = $0; form.isNewCustomer = false } }
                Card {
                    Toggle(L("shop.order.hasDate"), isOn: $form.hasDate)
                    if form.hasDate { DateField(title: L("shop.order.wish"), selection: $form.date, earliest: Calendar.current.startOfDay(for: Date())) }
                    Field(L("shop.order.note"), text: $form.note, axis: .vertical)
                } footer: { Text(L("shop.order.hint")) }
            }
            .findsKnown(form.walkIn, isActive: form.isNewCustomer, known: $known)
            .sheetActions(L("shop.order.new"), confirm: L("shop.order.book"), isValid: form.isReady && (!form.isNewCustomer || known.isEmpty || form.walkIn.isSeparate)) {
                var new: CashShopOrder?
                _ = await model.attempt { new = try await model.api.create(form) }
                if let new { saved = new; done(new) }
            }
        }
    }
}

// Warenausgabe

private struct ShopPickups: View {
    @Environment(AppModel.self) private var model
    @State private var onlyOpen = true
    let actions: ShopActions
    var body: some View {
        VStack(spacing: 0) {
            Choice(L("shop.state"), selection: $onlyOpen) { Text(L("shop.pickup.status.open")).tag(true); Text(L("shop.all")).tag(false) }.choiceLook(.tabs).padding(12)
            ShopList(prompt: L("shop.pickup.find"), empty: L("shop.pickup.none"), load: { try await model.api.cashPickups($0, status: onlyOpen ? .open : nil) }, open: { actions.open(.pickup($0.id)) }) { pickup in
                ListLine(number: pickup.number, title: pickup.customerName.isEmpty ? L("sale.anonymous") : pickup.customerName, detail: [Format.dateTime(pickup.createdAt), pickup.receipt].joined(separator: " · ")) { StatusLabel(pickup.status) }
            }
            .id(onlyOpen)
        }
        .kitStyles()
        .screen(L("shop.pickups"))
    }
}

private struct ShopPickup: View {
    @Environment(AppModel.self) private var model
    @State private var person = ""
    @State private var note = ""
    @State private var isBusy = false
    let id: ObjectID
    var body: some View {
        RemoteView(title: L("shop.pickups"), load: { try await model.api.cashPickup(id) }) { pickup, reload in
            Page {
                if pickup.training { Card { Label(L("shop.pickup.training"), icon: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait) } }
                if pickup.status == .cancelled { Card { Label(L("shop.pickup.void"), icon: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.bad) } }
                Card {
                    HStack { Text(pickup.customerName.isEmpty ? L("sale.anonymous") : pickup.customerName).font(.nx(.title3, .semibold)); Spacer(); StatusLabel(pickup.status) }
                    LabeledContent(L("shop.pickup.paidWith"), value: [pickup.receipt, pickup.createdBy, Format.dateTime(pickup.createdAt)].joined(separator: " · "))
                    if !pickup.note.isEmpty { LabeledContent(L("shop.pickup.note"), value: pickup.note) }
                    if let at = pickup.doneAt { LabeledContent(L("shop.pickup.collectedBy"), value: [pickup.collectedBy, Format.dateTime(at), pickup.doneBy].filter { !$0.isEmpty }.joined(separator: " · ")) }
                }
                Card(L("shop.goods")) {
                    ForEach(pickup.items ?? []) { item in
                        ListLine(number: item.number, title: item.name, detail: [item.location.isEmpty ? "" : L("shop.at", item.location), item.serials.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: " · ")) {
                            Text(Quantity.display(item.quantity) + " " + item.unit).font(.nx(.title3, .bold)).monospacedDigit()
                        }
                    }
                }
                if pickup.status == .open {
                    Card {
                        Field(L("shop.pickup.collectedBy"), text: $person).textContentType(.name)
                        Field(L("cash.note"), text: $note, axis: .vertical)
                        Button(L("shop.pickup.handOut"), icon: "checkmark") {
                            isBusy = true
                            Task {
                                _ = await model.attempt { _ = try await model.api.handOut(pickup, to: person, note: note) }
                                // Hat jemand anderes schon ausgegeben, steht danach der neue Stand da
                                await reload()
                                isBusy = false
                            }
                        }
                        .prominent().controlSize(.large).disabled(isBusy || person.trimmingCharacters(in: .whitespaces).isEmpty).accessibilityIdentifier("pickup.handOut")
                    } footer: { Text(L("shop.pickup.personHint")) }
                }
                Card { PrintButton(paper: .pickup(pickup.id), title: L("shop.pickup.print")).act(.paper) }
            }
            .screen(L("shop.pickup.number", pickup.number))
        }
    }
}

// Gutscheine

private struct ShopVouchers: View {
    @Environment(AppModel.self) private var model
    @State private var code = ""
    @State private var isRedeeming = false
    let actions: ShopActions
    var body: some View {
        ShopList(prompt: L("shop.voucher.find"), empty: L("shop.voucher.none"), load: { try await model.api.cashVouchers($0) }, open: { actions.open(.voucher($0.id)) }) { voucher in
            ListLine(number: voucher.hint, title: L("shop.voucher.worth", Format.euro(voucher.amount)), detail: [Format.dateTime(voucher.createdAt), voucher.receipt].filter { !$0.isEmpty }.joined(separator: " · ")) {
                StatusLabel(voucher.status)
                Text(Format.euro(voucher.balance)).font(.nx(.headline)).monospacedDigit()
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                // Ohne Kasse und ohne Ware: nur das Guthaben prüfen
                VoucherCodeField(text: $code) { code in
                    _ = await model.attempt { let voucher = try await model.api.findCashVoucher(code); self.code = ""; actions.open(.voucher(voucher.id)) }
                }
                if let desk = actions.desk { Button(L("shop.voucher.sell"), icon: "tag") { desk.sell() }.prominent().accessibilityIdentifier("voucher.sell") }
                if actions.desk?.redeem != nil { Button(L("shop.voucher.redeem"), icon: "tag") { isRedeeming = true }.act().accessibilityIdentifier("voucher.redeem") }
            }
            .padding(12).background(Theme.panel).overlay(alignment: .bottom) { Theme.line.frame(height: 1) }
        }
        .kitStyles()
        .sheet(isPresented: $isRedeeming) { if let redeem = actions.desk?.redeem { VoucherRedeemView(redeem: redeem) } }
        .screen(L("shop.vouchers"))
    }
}

/// Gutscheincode scannen oder tippen; der Scanner schließt mit der Eingabetaste ab
struct VoucherCodeField: View {
    @Environment(AppModel.self) private var model
    @State private var isBusy = false
    @Binding var text: String
    let use: @MainActor (String) async -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            FieldTitle(L("shop.voucher.code"))
            ScanSearchField(title: L("shop.voucher.code"), text: $text, staysReady: true) { scanned in
                guard !isBusy else { return }
                guard case .number(let raw) = scanned, let code = Cash.voucherCode(raw) ?? Cash.couponCode(raw) else { model.notice = .key("shop.voucher.invalid"); return }
                isBusy = true
                Task { await use(code); isBusy = false }
            }
        }
    }
}

/// Gutschein anrechnen; erst wenn er gilt, schließt sich das Blatt
struct VoucherRedeemView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    let redeem: @MainActor (String) async -> Bool
    var body: some View {
        Page { Card { VoucherCodeField(text: $text) { await use($0) } } footer: { Text(L("shop.voucher.redeemHint")) } }
            .sheetActions(L("shop.voucher.redeem"), confirm: L("shop.voucher.redeemNow"), isValid: (Cash.voucherCode(text) ?? Cash.couponCode(text)) != nil) { if let code = Cash.voucherCode(text) ?? Cash.couponCode(text) { await use(code) } }
    }
    private func use(_ code: String) async { if await redeem(code) { dismiss() } }
}

private struct ShopVoucher: View {
    @Environment(AppModel.self) private var model
    @State private var isBlocking = false
    @State private var reason = ""
    let id: ObjectID
    var body: some View {
        RemoteView(title: L("shop.vouchers"), load: { try await model.api.cashVoucher(id) }) { voucher, reload in
            Page {
                if voucher.training { Card { Label(L("shop.voucher.training"), icon: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait) } }
                Card {
                    HStack {
                        VStack(alignment: .leading, spacing: 0) {
                            Text(L("shop.voucher.balance")).foregroundStyle(Theme.muted)
                            Text(Format.euro(voucher.balance)).font(.nx(fixed: 52, .bold)).monospacedDigit().accessibilityIdentifier("voucher.balance")
                        }
                        Spacer()
                        StatusLabel(voucher.status)
                    }
                    LabeledContent(L("shop.voucher.amount"), value: Format.euro(voucher.amount))
                    LabeledContent(L("shop.voucher.expires"), value: Format.day(iso: voucher.expiresOn))
                    LabeledContent(L("shop.voucher.origin"), value: L(voucher.origin == "refund" ? "shop.voucher.refund" : "shop.voucher.sold") + " · " + voucher.receipt)
                    if !voucher.note.isEmpty { LabeledContent(L("cash.note"), value: voucher.note) }
                }
                Card {
                    PrintButton(paper: .voucher(voucher.id), title: L("shop.voucher.reprint")).act(.paper)
                    if model.workspace?.snapshot.may("cash.manage") == true { Button(L(voucher.blocked ? "shop.voucher.unblock" : "shop.voucher.block"), icon: "lock") { reason = voucher.note; isBlocking = true }.act(voucher.blocked ? .primary : .bad) }
                }
                Card(L("shop.voucher.entries")) {
                    ForEach(Array((voucher.entries ?? []).enumerated()), id: \.offset) { _, entry in
                        ListLine(number: entry.receipt, title: L("cash.kind.\(entry.kind)"), detail: [Format.dateTime(entry.at), entry.operator].joined(separator: " · ")) { Text(Format.euro(entry.amount)).monospacedDigit() }
                    }
                }
            }
            .sheet(isPresented: $isBlocking) {
                Page { Card { Field(L("cash.note"), text: $reason, axis: .vertical) } footer: { Text(L(voucher.blocked ? "shop.voucher.unblockHint" : "shop.voucher.blockHint")) } }
                    .sheetActions(L(voucher.blocked ? "shop.voucher.unblock" : "shop.voucher.block"), confirm: L(voucher.blocked ? "shop.voucher.unblock" : "shop.voucher.block")) {
                        if await model.attempt({ _ = try await model.api.setBlocked(voucher, !voucher.blocked, note: reason) }) { isBlocking = false }
                        await reload()
                    }
            }
            .screen(L("shop.voucher.number", voucher.hint))
        }
    }
}

/// Neue Gutscheine auf den Bon; gedruckt werden sie nach dem Bezahlen
struct VoucherSaleView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var amount = ""
    @State private var count = 1
    let take: @MainActor ([String]) -> Void
    var body: some View {
        Page {
            Card {
                Field(L("shop.voucher.amount"), text: $amount).keyboardType(.decimalPad)
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 8)], spacing: 8) {
                    ForEach([10, 20, 25, 50, 100], id: \.self) { value in
                        Button { amount = String(value) } label: { Text(verbatim: "\(value) €").monospacedDigit() }.actInline(.neutral).controlSize(.large).accessibilityIdentifier("voucher.\(value)")
                    }
                }
                LabeledContent(L("shop.voucher.count")) { Nudge(title: L("shop.voucher.count"), value: String(count)) { count = max(1, count - 1) } onPlus: { count = min(20, count + 1) }.fixedSize() }
            } footer: { Text(L("shop.voucher.sellHint")) }
        }
        .sheetActions(L("shop.voucher.sell"), confirm: L("cash.take"), isValid: Cash.amount(amount) != nil) { if let value = Cash.amount(amount) { take(Array(repeating: value, count: count)); dismiss() } }
    }
}

// Kaufnachweis

/// Kunde ohne Bon: über Seriennummer, Artikel, Name, Datum oder Betrag zum Beleg
private struct ShopPurchases: View {
    @Environment(AppModel.self) private var model
    let actions: ShopActions
    var body: some View {
        let today = Cash.day(Date())
        ShopList(prompt: L("shop.purchases.find"), empty: L("shop.purchases.none"), hint: L("shop.purchases.hint"), load: { try await model.api.cashPurchases($0) }, open: { actions.open(.receipt($0.receiptId)) }) { bought in
            ListLine(number: bought.receipt, title: bought.name, detail: [Format.dateTime(bought.at), Quantity.display(bought.quantity) + " " + bought.unit, bought.customer, bought.serials.joined(separator: ", ")].filter { !$0.isEmpty }.joined(separator: " · ")) {
                if bought.training { StatusLabel(L("shop.purchases.training"), symbol: "circle", color: Theme.wait) }
                if bought.voided { StatusLabel(L("cash.voided"), symbol: "xmark.circle", color: Theme.bad) }
                else if Quantity.decimal(bought.left) == 0 { StatusLabel(L("shop.purchases.returned"), symbol: "arrow.uturn.backward", color: Theme.muted) }
                Text(Format.euro(bought.gross)).font(.nx(.headline)).monospacedDigit()
            } extra: {
                if let until = bought.warrantyUntil {
                    let isValid = bought.isUnderWarranty(on: today) == true
                    Text(L(isValid ? "shop.warranty.until" : "shop.warranty.ended", Format.day(iso: until))).font(.nx(.subheadline, .semibold)).foregroundStyle(isValid ? Theme.good : Theme.muted)
                }
            }
        }
        .screen(L("shop.purchases"))
    }
}

// Ladenpreise und Aktionen

extension AppModel {
    /// Anlegen und Beenden; der Server prüft es noch einmal
    var maySetPrices: Bool { workspace?.snapshot.may("sales.write") == true }
}

private struct ShopPromotions: View {
    @State private var status = CashPromotion.Status.active
    let actions: ShopActions
    var body: some View {
        VStack(spacing: 0) {
            Choice(L("shop.state"), selection: $status) { ForEach(CashPromotion.Status.allCases, id: \.self) { Text(L("shop.promo.status.\($0.rawValue)")).tag($0) } }.choiceLook(.tabs).padding(12)
            PromotionList(status: status, actions: actions).id(status)
        }
        .kitStyles()
        .screen(L("shop.promotions"))
    }
}

private struct PromotionList: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashPromotion]?
    let status: CashPromotion.Status
    let actions: ShopActions
    var body: some View {
        Page {
            if let found {
                Card {
                    ForEach(found) { promotion in
                        Button { actions.open(.promotion(promotion.id)) } label: {
                            ListLine(number: L("shop.price.period", Format.day(iso: promotion.validFrom), Format.day(iso: promotion.validTo)), title: promotion.title, detail: promotion.note) { Text(L("shop.promo.count", String(promotion.count))).monospacedDigit() }
                        }
                        .buttonStyle(RowStyle())
                    }
                    if found.isEmpty { Text(L("shop.promo.none")).foregroundStyle(Theme.muted) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
            Card { PushLink { DocumentView(title: L("shop.scanList")) { try await model.api.cashScanList() } } label: { Label(L("shop.scanList"), icon: "barcode") } } footer: { Text(L("shop.scanListHint")) }
        }
        .search($search, prompt: L("shop.promo.find"))
        .task(id: search) {
            if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do { let new = try await model.api.cashPromotions(search, status: status); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
}

private struct ShopCoupons: View {
    @State private var status = CashCoupon.Status.active
    let actions: ShopActions
    var body: some View {
        VStack(spacing: 0) {
            Choice(L("shop.state"), selection: $status) { ForEach(CashCoupon.Status.allCases, id: \.self) { Text(L("shop.coupon.status.\($0.rawValue)")).tag($0) } }.choiceLook(.tabs).padding(12)
            CouponList(status: status, actions: actions).id(status)
        }
        .kitStyles()
        .screen(L("shop.coupons"))
    }
}

/// Coupons am Bon oder als einzelner Zettel; gilt je Kasse
private struct CouponPlacing: View {
    @Environment(AppModel.self) private var model
    @State private var registers: [CashRegister] = []
    var body: some View {
        // Ein leerer Stapel statt einer Gruppe, sonst liefe der Abruf nie an
        VStack(spacing: 0) {
            if !registers.isEmpty {
                Card {
                    ForEach(registers) { register in
                        Choice(L("shop.coupon.placing", register.code), selection: Binding(get: { register.couponCut == true }, set: { place($0, at: register) })) {
                            Text(L("shop.coupon.onReceipt")).tag(false)
                            Text(L("shop.coupon.apart")).tag(true)
                        }
                    }
                }
            }
        }
        .task {
            guard model.workspace?.snapshot.may("cash.manage") == true else { return }
            do { registers = try await model.api.cashRegisters() } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
    private func place(_ apart: Bool, at register: CashRegister) {
        Task {
            _ = await model.attempt {
                _ = try await model.api.printCoupons(apart: apart, at: register)
                registers = try await model.api.cashRegisters()
            }
        }
    }
}

private struct CouponList: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashCoupon]?
    let status: CashCoupon.Status
    let actions: ShopActions
    var body: some View {
        Page {
            if let found {
                Card {
                    ForEach(found) { coupon in
                        Button { actions.open(.coupon(coupon.id)) } label: {
                            ListLine(number: L("shop.coupon.kind.\(coupon.kind.rawValue)"), title: coupon.title, detail: coupon.kind == .coupon ? L("shop.coupon.counts", String(coupon.printed), String(coupon.used)) : coupon.text) { Text(coupon.worth).monospacedDigit() }
                        }
                        .buttonStyle(RowStyle())
                    }
                    if found.isEmpty { Text(L("shop.coupon.none")).foregroundStyle(Theme.muted) }
                }
                CouponPlacing()
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .search($search, prompt: L("shop.coupon.find"))
        .task(id: search) {
            if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            do { let new = try await model.api.cashCoupons(search, status: status); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } }
        }
    }
}

extension CashCoupon {
    /// „10 %“ oder „5,00 €“; ein Werbetext hat keinen Wert
    fileprivate var worth: String { percent.map { Quantity.display($0) + " %" } ?? amount.map { Format.euro($0) } ?? "" }
    fileprivate var validity: String { validTo.map { L("shop.coupon.until", Format.day(iso: $0)) } ?? validDays.map { L("shop.coupon.days", String($0)) } ?? "" }
}

/// Ein Coupon oder Werbetext zum Nachsehen; einzelne Coupons gibt es hier gleich auf Papier
private struct ShopCoupon: View {
    @Environment(AppModel.self) private var model
    @State private var paper: CashPaper?
    let id: ObjectID
    var body: some View {
        RemoteView(title: L("shop.coupons"), load: { try await model.api.cashCoupon(id) }) { (coupon: CashCoupon, reload) in
            Page {
                Card {
                    LabeledContent(L("shop.state"), value: L("shop.coupon.status.\(coupon.state.rawValue)"))
                    if coupon.kind == .coupon {
                        LabeledContent(L("shop.coupon.value"), value: coupon.worth)
                        if let minimum = Cash.granted(coupon.minimum) { LabeledContent(L("shop.coupon.minimum"), value: Format.euro(minimum)) }
                        if !coupon.group.isEmpty { LabeledContent(L("shop.coupon.scope"), value: coupon.group) }
                        if coupon.excludesReduced { Text(L("shop.coupon.excludes")).font(.nx(.subheadline)) }
                        if let code = coupon.code { LabeledContent(L("shop.voucher.code"), value: code) }
                        LabeledContent(L("shop.coupon.validity"), value: coupon.validity)
                    }
                    if let from = coupon.printFrom, let to = coupon.printTo { LabeledContent(L("shop.coupon.onBons"), value: L("shop.price.period", Format.day(iso: from), Format.day(iso: to))) }
                    if !coupon.text.isEmpty { Text(coupon.text).font(.nx(.subheadline)) }
                } header: { Text(coupon.title) }
                if coupon.kind == .coupon {
                    Card(L("shop.coupon.result")) {
                        LabeledContent(L("shop.coupon.printed"), value: String(coupon.printed))
                        LabeledContent(L("shop.coupon.used"), value: String(coupon.used))
                        LabeledContent(L("shop.coupon.granted")) { Text(Format.euro(coupon.granted)).monospacedDigit() }
                        LabeledContent(L("shop.coupon.revenue")) { Text(Format.euro(coupon.revenue)).monospacedDigit() }
                    }
                    if coupon.status == .active, model.workspace?.snapshot.may("cash.manage") == true {
                        Card { Button(L("shop.coupon.print"), icon: "printer") { Task { await print(coupon); await reload() } }.act(.paper) } footer: { Text(L("shop.coupon.printHint")) }
                    }
                }
            }
            .sheet(item: $paper) { paper in NavigationStack { CashPaperView(paper: paper, title: L("shop.coupon"), print: L("cash.print")) } }
            .screen(coupon.title)
        }
    }
    private func print(_ coupon: CashCoupon) async { _ = await model.attempt { paper = try await model.api.handOut(coupon) } }
}

/// Eine Aktion zum Nachsehen; angelegt und freigegeben wird sie am Rechner
private struct ShopPromotion: View {
    private struct Loaded: Sendable { var promotion: CashPromotion; var report: CashPromotionReport? }
    @Environment(AppModel.self) private var model
    let id: ObjectID
    let actions: ShopActions
    var body: some View {
        RemoteView(title: L("shop.promotions"), load: {
            let promotion = try await model.api.cashPromotion(id), hasSales = promotion.status == .active || promotion.status == .ended
            return Loaded(promotion: promotion, report: hasSales ? try await model.api.cashPromotionReport(id) : nil)
        }) { (loaded: Loaded, _) in
            let promotion = loaded.promotion
            Page {
                Card {
                    LabeledContent(L("shop.state"), value: L("shop.promo.status.\(promotion.status.rawValue)"))
                    LabeledContent(L("shop.promo.period"), value: L("shop.price.period", Format.day(iso: promotion.validFrom), Format.day(iso: promotion.validTo)))
                    if !promotion.note.isEmpty { Text(promotion.note).font(.nx(.subheadline)) }
                } header: { Text(promotion.title) }
                Card(L("shop.promo.items")) {
                    ForEach(promotion.items ?? []) { item in
                        Button { actions.open(.article(item.productId)) } label: {
                            ListLine(number: item.plu.isEmpty ? item.number : L("shop.promo.plu", item.plu, item.number), title: item.name, detail: item.available.map { L("shop.promo.available", Quantity.display($0), item.unit) } ?? "") {
                                if item.regular != item.gross { RegularPrice(gross: item.regular) }
                                Text(Format.euro(item.gross)).font(.nx(.title3, .bold)).monospacedDigit()
                            }
                        }
                        .buttonStyle(RowStyle())
                    }
                    if promotion.items?.isEmpty != false { Text(L("shop.promo.empty")).foregroundStyle(Theme.muted) }
                }
                if let report = loaded.report {
                    Card {
                        LabeledContent(L("shop.promo.revenue")) { Text(Format.euro(report.totals.revenue)).monospacedDigit() }
                        LabeledContent(L("shop.promo.sold")) { Text(Quantity.display(report.totals.quantity)).monospacedDigit() }
                        LabeledContent(L("shop.promo.receipts"), value: String(report.receipts))
                        LabeledContent(L("shop.promo.saved")) { Text(Format.euro(report.totals.saved)).monospacedDigit() }
                        if let margin = report.totals.margin { LabeledContent(L("shop.promo.margin")) { Text(Format.euro(margin)).monospacedDigit() } }
                        ForEach(report.rows) { row in
                            ListLine(number: row.number, title: row.name, detail: L("shop.promo.sales", Quantity.display(row.quantity), Quantity.display(row.before))) { Text(Format.euro(row.revenue)).monospacedDigit() }
                        }
                    } header: { Text(L("shop.promo.report")) } footer: { Text(L("shop.promo.reportHint", Format.day(iso: report.beforeFrom), Format.day(iso: report.beforeTo))) }
                }
                Card {
                    if loaded.report != nil { PushLink { DocumentView(title: L("shop.promo.report")) { try await model.api.cashPromotionPaper(id) } } label: { Label(L("shop.promo.reportPdf"), icon: "doc.text") } }
                    PushLink { DocumentView(title: L("shop.scanList")) { try await model.api.cashScanList(promotion: id) } } label: { Label(L("shop.scanList"), icon: "barcode") }
                }
            }
            .screen(promotion.title)
        }
    }
}

private struct ShopPrices: View {
    @Environment(AppModel.self) private var model
    @State private var status = CashPrice.Status.active
    @State private var isAdding = false
    /// Nach dem Anlegen und Beenden neu laden
    @State private var visit = 0
    var body: some View {
        VStack(spacing: 0) {
            Choice(L("shop.state"), selection: $status) { ForEach(CashPrice.Status.allCases, id: \.self) { Text(L("shop.price.status.\($0.rawValue)")).tag($0) } }.choiceLook(.tabs).padding(12)
            PriceList(status: status).id("\(status.rawValue).\(visit)")
        }
        .kitStyles()
        .floatingAction(L("shop.price.new"), icon: "percent", isShown: model.maySetPrices) { isAdding = true }
        .sheet(isPresented: $isAdding) { PriceEditor(product: nil) { visit += 1 }.roomySheet() }
        .screen(L("shop.prices"))
    }
}

private struct PriceList: View {
    @Environment(AppModel.self) private var model
    @State private var search = ""
    @State private var found: [CashPrice]?
    @State private var ending: CashPrice?
    @State private var isBusy = false
    let status: CashPrice.Status
    var body: some View {
        Page {
            if let found {
                Card {
                    ForEach(found) { price in
                        VStack(alignment: .leading, spacing: 8) {
                            ListLine(number: price.number, title: price.name, detail: [period(price), price.note, price.createdBy].filter { !$0.isEmpty }.joined(separator: " · ")) {
                                if price.regular != price.gross { RegularPrice(gross: price.regular) }
                                Text(Format.euro(price.gross)).font(.nx(.title3, .bold)).monospacedDigit()
                            }
                            if model.maySetPrices, price.status != .ended { Button(L("shop.price.end"), icon: "flag.checkered") { ending = price }.actInline(.bad).disabled(isBusy).accessibilityLabel(L("shop.price.end") + ": " + price.name) }
                        }
                        .padding(.vertical, 4)
                    }
                    if found.isEmpty { Text(L("shop.price.none")).foregroundStyle(Theme.muted) }
                }
            } else { ProgressView().accessibilityLabel(L("state.loading")) }
        }
        .search($search, prompt: L("shop.price.find"))
        .task(id: search) {
            if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return } }
            await load()
        }
        .ask(ending.map { L($0.status == .planned ? "shop.price.dropAsk" : "shop.price.endAsk", $0.name) } ?? "", isPresented: Binding { ending != nil } set: { if !$0 { ending = nil } }) {
            if let price = ending { Button(L("shop.price.end"), role: .destructive) { end(price) } }
        }
    }
    private func period(_ price: CashPrice) -> String {
        price.validTo.map { L("shop.price.period", Format.day(iso: price.validFrom), Format.day(iso: $0)) } ?? L("shop.price.from", Format.day(iso: price.validFrom))
    }
    private func load() async { do { let new = try await model.api.cashPrices(search, status: status); if !Task.isCancelled { found = new } } catch { if !Task.isCancelled { model.notice = Notice(error) } } }
    private func end(_ price: CashPrice) {
        isBusy = true
        Task {
            _ = await model.attempt { try await model.api.end(price) }
            await load()
            isBusy = false
        }
    }
}

/// Neuer Ladenpreis mit Steuer; mit letztem Tag ist es eine Aktion
private struct PriceEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var form: CashPriceForm
    @State private var search = ""
    @State private var found: [CashProduct]?
    let done: @MainActor () -> Void
    init(product: CashProduct?, done: @escaping @MainActor () -> Void) {
        self.done = done
        _form = State(initialValue: CashPriceForm(product))
    }
    var body: some View {
        Page {
            if let product = form.product {
                Card { ProductRow(product: product); Button(L("shop.price.otherProduct")) { form.product = nil }.act() }
                Card {
                    Field(L("shop.price.gross"), text: $form.gross).keyboardType(.decimalPad)
                    DateField(title: L("shop.price.firstDay"), selection: $form.from, earliest: Calendar.current.startOfDay(for: Date()))
                    Toggle(L("shop.price.hasEnd"), isOn: $form.hasEnd)
                    if form.hasEnd { DateField(title: L("shop.price.lastDay"), selection: $form.to, earliest: Calendar.current.startOfDay(for: form.from)) }
                    Field(L("cash.note"), text: $form.note, axis: .vertical)
                } footer: { Text(L(form.hasEnd ? "shop.price.offerHint" : "shop.price.lastingHint")) }
            } else {
                Card { ScanSearchField(title: L("sale.search"), text: $search, staysReady: true) { code in Task { await take(code) } } }
                Card(L(search.isEmpty ? "cash.often" : "scan.hits")) {
                    if let found {
                        ForEach(found) { p in Button { form.product = p } label: { ProductRow(product: p) }.buttonStyle(RowStyle()) }
                        if found.isEmpty { Text(L("counter.nothing")).foregroundStyle(Theme.muted) }
                    } else { ProgressView().accessibilityLabel(L("state.loading")) }
                }
            }
        }
        .findsProducts(search, found: $found)
        .onChange(of: form.from) { if form.to < form.from { form.to = form.from } }
        .sheetActions(L("shop.price.new"), isValid: form.isReady) {
            if await model.attempt({ _ = try await model.api.create(form) }) { done(); dismiss() }
        }
    }
    private func take(_ code: ScannedCode) async {
        guard case .number(let text) = code else { model.notice = .key("scan.unknown"); return }
        _ = await model.attempt {
            let hits = try await model.api.cashProducts(text)
            if let hit = CashProduct.only(text, in: hits) { form.product = hit } else { (search, found) = (text, hits) }
        }
    }
}

/// Zweitschrift am Verkäuferplatz; Storno und Rückgabe gehen nur an der Kasse
private struct ShopReceipt: View {
    let id: ObjectID
    var body: some View {
        ScrollView {
            VStack(spacing: 24) { BonPaper(paper: .receipt(id, copy: true)); PrintButton(paper: .receipt(id, copy: true), title: L("cash.printAgain"), isLarge: true).prominent(.paper).frame(maxWidth: 380) }.padding(20).frame(maxWidth: .infinity)
        }
        .kitStyles().background(Theme.page)
        .screen(L("op.receipt"))
    }
}

/// Die Ware gibt das Lager heraus; der Abholschein entsteht mit dem Bezahlen
struct PickupChoiceView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var isOn: Bool
    @State private var note: String
    let take: @MainActor (Bool, String) -> Void
    init(cart: CashCart, take: @escaping @MainActor (Bool, String) -> Void) {
        self.take = take
        // Wer das Blatt öffnet, will den Abholschein
        _isOn = State(initialValue: cart.pickup ?? true)
        _note = State(initialValue: cart.pickupNote ?? "")
    }
    var body: some View {
        Page {
            Card {
                Toggle(L("shop.pickup.make"), isOn: $isOn)
                if isOn { Field(L("shop.pickup.note"), text: $note, axis: .vertical) }
            } footer: { Text(L("shop.pickup.hint")) }
        }
        .sheetActions(L("shop.pickup.make"), confirm: L("cash.take"), isValid: note.count <= 500) { take(isOn, note.trimmingCharacters(in: .whitespacesAndNewlines)); dismiss() }
    }
}
