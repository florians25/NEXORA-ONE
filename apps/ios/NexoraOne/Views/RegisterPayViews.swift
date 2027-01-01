import NexoraCore
import SwiftUI

/// Bezahlen in voller Größe: links Betrag und Rückgeld in großen Ziffern, rechts Scheine und Ziffernblock
struct CashPayWindow: View {
    private enum Entry { case amount, given, card }
    /// Womit eine Rechnung bezahlt wird: ihr Anteil und die Gutscheine dafür
    struct Paid { var amount: String; var vouchers: [String] }
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var width
    @State private var tender: CashTender
    @State private var amount: String
    @State private var entry: Entry
    /// Die erste Ziffer ersetzt, was schon dasteht
    @State private var isFresh = true
    @State private var isBooking = false
    /// Ohne Gutscheine; mit ihnen nennt `tender` den Rest
    @State private var redeemed: [CashPreview.Redeemed]
    @State private var isRedeeming = false
    @State private var isPricing = false
    /// Offener Betrag der Rechnung oder Zahlbetrag des Bons beim Öffnen
    let due: String
    let invoice: CashInvoice?
    let isTraining: Bool
    /// Rechnet den Bon mit diesen Gutscheinen neu; nil ohne Ware, denn Gutscheine bezahlen keine Gutscheine
    let reprice: (@MainActor ([String]) async -> CashPreview?)?
    let cancel: @MainActor () -> Void
    let book: @MainActor (CashTender, Paid) async -> Void

    init(way: CashTender.Way, due: String, given: String = "", redeemed: [CashPreview.Redeemed] = [], invoice: CashInvoice? = nil, isTraining: Bool = false, reprice: (@MainActor ([String]) async -> CashPreview?)? = nil, cancel: @escaping @MainActor () -> Void, book: @escaping @MainActor (CashTender, Paid) async -> Void) {
        (self.due, self.invoice, self.isTraining, self.reprice, self.cancel, self.book) = (due, invoice, isTraining, reprice, cancel, book)
        _redeemed = State(initialValue: redeemed)
        _tender = State(initialValue: CashTender(way: way, due: due, given: given))
        _amount = State(initialValue: Cash.typed(due))
        _entry = State(initialValue: way == .card && invoice != nil ? .amount : .given)
    }

    private var isWide: Bool { width == .regular }
    private var canConfirm: Bool { tender.isReady && !isBooking && !isPricing }
    private var takesVouchers: Bool { invoice != nil || reprice != nil }

    var body: some View {
        NavigationStack {
            GeometryReader { space in
                if isWide {
                    HStack(spacing: 0) {
                        ScrollView { figures.padding(32).frame(maxWidth: .infinity, minHeight: space.size.height, alignment: .top) }
                        Theme.line.frame(width: 1)
                        ScrollView { keys(height: min(96, max(56, (space.size.height - 400) / 5))).padding(24) }
                            .scrollBounceBehavior(.basedOnSize)
                            .frame(width: min(520, space.size.width * 0.46)).background(Theme.strip)
                    }
                } else {
                    // Buchen bleibt stehen, auch wenn der Ziffernblock auf kleinen Geräten über den Rand reicht
                    VStack(spacing: 0) {
                        ScrollView { VStack(spacing: 12) { figures; keys(height: 46) }.padding(12) }.scrollBounceBehavior(.basedOnSize)
                        Theme.line.frame(height: 1)
                        confirmKey.padding(12).background(Theme.panel)
                    }
                }
            }
            .hardwareKeys { key in
                switch key {
                case "return": confirm()
                case "delete": back()
                default: press(key)
                }
            }
            .kitStyles()
            .screen(L(invoice == nil ? "cash.pay" : "cash.payInvoice"), leading: .close { if !isBooking { cancel() } })

        }
        .environment(\.tabSpace, 0)
        .interactiveDismissDisabled()
        // Eigenes Blatt: Was der Scanner tippt, darf nie als „Gegeben“ ankommen
        .sheet(isPresented: $isRedeeming) { VoucherRedeemView { await redeem($0) } }
    }

    // Links: Beträge
    private var figures: some View {
        VStack(alignment: .leading, spacing: isWide ? 28 : 12) {
            if let invoice { Text([invoice.number, invoice.partnerName].filter { !$0.isEmpty }.joined(separator: " · ")).font(.nx(.title3)).foregroundStyle(Theme.muted) }
            board
            if let change = tender.change, tender.way != .card, !tender.given.isEmpty { ChangePieces(amount: change, isWide: isWide) }
            if takesVouchers { vouchers }
            if tender.isSettled { Label(L("cash.settledHint"), icon: "checkmark.circle").font(.nx(.title3)).foregroundStyle(Theme.muted) }
            else { HStack(spacing: 8) { ForEach(CashTender.Way.allCases, id: \.self) { way($0) } } }
            if invoice != nil { field(.amount, title: L("cash.amount"), value: amount, hint: L("cash.openAmount") + " " + Format.euro(due)) }
            if !tender.isSettled { inputs }
        }
    }
    @ViewBuilder private var inputs: some View {
        switch tender.way {
        case .cash: field(.given, title: L("cash.given"), value: tender.given, hint: L("cash.givenHint"))
        case .split:
            field(.given, title: L("cash.given"), value: tender.given, hint: "")
            field(.card, title: L("cash.onCard"), value: tender.card.isEmpty ? tender.cardPart.map(Cash.typed) ?? "" : tender.card, hint: L("cash.splitHint"))
        case .card: Label(L("cash.cardHint"), icon: "creditcard").font(.nx(.title3)).foregroundStyle(Theme.muted)
        }
    }
    /// Angerechnete Gutscheine und das Feld für den nächsten
    private var vouchers: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(redeemed, id: \.code) { used in
                RedeemedRow(hint: used.hint, used: used) { Task { await apply(redeemed.map(\.code).filter { $0 != used.code }) } }.disabled(isPricing || isBooking)
            }
            if !tender.isSettled { Button(L("shop.voucher.redeem"), icon: "tag") { isRedeeming = true }.act().controlSize(.large).accessibilityIdentifier("pay.voucher") }
            if isPricing { ProgressView().accessibilityLabel(L("state.loading")) }
        }
    }
    /// Zu zahlen und, sobald bar im Spiel ist, was zurückgeht oder noch fehlt
    private var board: some View {
        let layout = isWide ? AnyLayout(VStackLayout(alignment: .leading, spacing: 20)) : AnyLayout(HStackLayout(alignment: .bottom, spacing: 12))
        return layout {
            figure(L("cash.due"), Format.euro(tender.due ?? due), size: isWide ? 64 : 34)
            if tender.way != .card, !tender.isSettled {
                if isWide { Theme.boardMuted.opacity(0.4).frame(height: 1) } else { Spacer(minLength: 0) }
                if let missing = tender.missing { figure(L("cash.missing"), Format.euro(missing), size: isWide ? 104 : 44, color: Theme.boardBad) }
                else {
                    let isKnown = tender.change != nil && !tender.given.isEmpty
                    figure(L("cash.change"), tender.change.map(Format.euro) ?? "–", size: isWide ? 104 : 44, color: isKnown ? Color.white : Theme.boardMuted).accessibilityIdentifier("pay.change")
                }
            }
        }
        .padding(.horizontal, isWide ? 28 : 16).padding(.vertical, isWide ? 28 : 10).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.board, in: .rect(cornerRadius: Theme.corner))
    }
    private func figure(_ title: String, _ value: String, size: CGFloat, color: Color = Color.white) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.nx(isWide ? .title2 : .headline)).foregroundStyle(Theme.boardMuted)
            Text(value).font(.nx(fixed: size, .bold)).monospacedDigit().foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.4)
        }
        .accessibilityElement(children: .combine)
    }
    private func field(_ kind: Entry, title: String, value: String, hint: String) -> some View {
        let isActive = entry == kind
        return Button { (entry, isFresh) = (kind, true) } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(title).font(.nx(isWide ? .title2 : .headline)).foregroundStyle(Theme.muted)
                    Spacer()
                    Text(value.isEmpty ? "–" : value + " €").font(.nx(fixed: isWide ? 48 : 32, .semibold)).monospacedDigit().foregroundStyle(Theme.ink).lineLimit(1).minimumScaleFactor(0.5)
                }
                if !hint.isEmpty { Text(hint).font(.nx(.footnote)).foregroundStyle(Theme.muted).multilineTextAlignment(.leading) }
            }
            .padding(.horizontal, 16).padding(.vertical, isWide ? 16 : 8)
            .background(Theme.field, in: .rect(cornerRadius: Theme.corner))
            .overlay(RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(isActive ? Theme.accent : Theme.edge, lineWidth: isActive ? 2 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isActive ? .isSelected : [])
    }
    private func way(_ way: CashTender.Way) -> some View {
        let isChosen = tender.way == way, icon = way == .cash ? "banknote" : way == .card ? "creditcard" : "square.split.2x1"
        let layout = isWide ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 6))
        return Button { choose(way) } label: {
            layout { Symbol(icon, size: 24); Text(L("cash.method.\(way.rawValue)")).font(.nx(.headline)).lineLimit(1).minimumScaleFactor(0.7) }
                .foregroundStyle(isChosen ? Color.white : Theme.ink).frame(maxWidth: .infinity, minHeight: isWide ? 84 : 48)
                .background(isChosen ? Theme.fill : Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay(RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(isChosen ? Theme.fill : Theme.edge, lineWidth: 1)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).accessibilityAddTraits(isChosen ? .isSelected : []).accessibilityIdentifier("way.\(way.rawValue)")
    }

    // Rechts: Scheine, Ziffern, Buchen
    private func keys(height: CGFloat) -> some View {
        VStack(spacing: isWide ? 16 : 12) {
            if tender.way == .cash, let due = tender.due, !tender.isSettled {
                // Womit Kunden meistens bezahlen: ein Druck setzt „Gegeben“
                HStack(spacing: 8) {
                    ForEach(Cash.suggestions(for: due).prefix(isWide ? 5 : 4), id: \.self) { amount in
                        Button { give(amount) } label: {
                            Text(Cash.typed(amount)).font(.nx(.headline, .semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6).foregroundStyle(Theme.accent).frame(maxWidth: .infinity, minHeight: isWide ? 56 : 44)
                                .background(Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.accent, lineWidth: 1) }.contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle()).accessibilityLabel(L("cash.given") + " " + Format.euro(amount)).accessibilityIdentifier("give.\(amount)")
                    }
                }
            }
            if tender.way != .card, !tender.isSettled {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                    ForEach([5, 10, 20, 50, 100, 200], id: \.self) { note in
                        Button { add(note) } label: {
                            Text("\(note) €").font(.nx(.title3, .semibold)).monospacedDigit().foregroundStyle(Theme.ink).frame(maxWidth: .infinity, minHeight: isWide ? 60 : 44)
                                .background(Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.edge, lineWidth: 1) }.contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle()).accessibilityLabel(L("cash.note.add", String(note))).accessibilityIdentifier("note.\(note)")
                    }
                }
            }
            if (tender.way != .card && !tender.isSettled) || invoice != nil {
                DeskKeypad(prefix: "pay", height: height, top: [
                    DeskKey(id: "clear", text: "C", name: L("cash.key.clear"), press: { set(""); isFresh = true }),
                    DeskKey(id: "back", icon: "delete.left", name: L("cash.key.back"), press: back),
                    DeskKey(id: "exact", text: L("cash.exact"), isOff: tender.way != .cash || tender.due == nil, press: { if let due = tender.due { tender.given = Cash.typed(due); isFresh = true } }),
                ]) { press($0) }
            }
            if isWide { confirmKey }
        }
    }

    private var confirmKey: some View {
        Button { confirm() } label: {
            BigLabel(title: L(tender.isSettled ? "cash.settle" : tender.way == .card ? "cash.cardDone" : "cash.book"), icon: "checkmark", isBusy: isBooking).foregroundStyle(Color.white).padding(.vertical, isWide ? 14 : 8)
                .background(Tone.good.fill, in: .rect(cornerRadius: Theme.corner)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).disabled(!canConfirm).accessibilityIdentifier("pay.confirm")
    }

    // Eingabe
    private var text: String { switch entry { case .amount: amount; case .given: tender.given; case .card: tender.card } }
    private func set(_ new: String) {
        switch entry {
        case .amount: amount = new; settleInvoice()
        case .given: tender.given = new
        case .card: tender.card = new
        }
    }
    /// Bei Rechnungen ist auch ein Teilbetrag möglich, aber nie mehr als offen
    private func owed(_ typed: String) -> String? {
        guard let text = Cash.amount(typed), let value = Quantity.decimal(text), let open = Quantity.decimal(due), value <= open else { return nil }
        return text
    }
    private func press(_ key: String) {
        guard tender.way != .card || invoice != nil, !tender.isSettled || entry == .amount else { return }
        var pad = CashKeypad(entry: isFresh ? "" : text)
        pad.press(key)
        set(pad.entry)
        isFresh = false
    }
    private func back() {
        var pad = CashKeypad(entry: text)
        pad.back()
        set(pad.entry)
        isFresh = false
    }
    private func add(_ note: Int) {
        tender.given = Cash.adding(note: note, to: tender.given)
        (entry, isFresh) = (.given, true)
    }
    private func give(_ amount: String) {
        tender.given = Cash.typed(amount)
        (entry, isFresh) = (.given, true)
    }
    /// Bei einer Rechnung genügt das Guthaben; verrechnet wird wie auf dem Server, in der Reihenfolge der Eingabe.
    private func settleInvoice() {
        guard let amount = owed(amount) else { tender.due = nil; return }
        let plan = Cash.redeem(redeemed.map { ($0.code, $0.balance) }, due: amount)
        (redeemed, tender.due) = (plan.used, plan.due)
    }
    private func redeem(_ code: String) async -> Bool {
        guard !redeemed.contains(where: { $0.code == code }) else { model.notice = .key("shop.voucher.twice"); return false }
        guard invoice != nil else { return await apply(redeemed.map(\.code) + [code]) }
        return await model.attempt {
            let voucher = try await model.api.findCashVoucher(code)
            // Der Abbruch lässt die Meldung stehen
            guard voucher.status == .active else { model.notice = .key("shop.voucher.spent"); throw CancellationError() }
            guard voucher.training == isTraining else { model.notice = .key("shop.voucher.wrongMode"); throw CancellationError() }
            redeemed.append(CashPreview.Redeemed(code: code, balance: voucher.balance, amount: "0", left: voucher.balance))
            renew()
            settleInvoice()
        }
    }
    /// Genau diese Gutscheine gelten; der Zahlbetrag kommt neu vom Server
    @discardableResult private func apply(_ codes: [String]) async -> Bool {
        guard let reprice else {
            redeemed.removeAll { !codes.contains($0.code) }
            renew()
            settleInvoice()
            return true
        }
        isPricing = true
        defer { isPricing = false }
        guard let preview = await reprice(codes) else { return false }
        redeemed = preview.redeemed ?? []
        renew()
        tender.due = preview.payable
        return true
    }
    /// Mit dem Zahlbetrag beginnt „Gegeben“ von vorn
    private func renew() { (tender.given, tender.card, isFresh) = ("", "", true) }
    private func choose(_ way: CashTender.Way) {
        tender.way = way
        tender.card = ""
        (entry, isFresh) = (way == .card && invoice != nil ? .amount : .given, true)
    }
    private func confirm() {
        guard canConfirm else { return }
        isBooking = true
        let paid = Paid(amount: owed(amount) ?? due, vouchers: redeemed.map(\.code))
        Task { await book(tender, paid); isBooking = false }
    }
}

/// Rückgeld in Scheinen und Münzen, damit niemand im Kopf rechnet
struct ChangePieces: View {
    let amount: String
    let isWide: Bool
    var body: some View {
        let pieces = Cash.changePieces(amount)
        if !pieces.isEmpty {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: isWide ? 128 : 96), spacing: 8)], alignment: .leading, spacing: 8) {
                ForEach(pieces) { piece in
                    HStack(spacing: 6) {
                        Text(verbatim: "\(piece.count) ×").foregroundStyle(Theme.muted)
                        Text(Cash.pieceName(piece.value)).fontWeight(.semibold).foregroundStyle(Theme.ink)
                    }
                    .font(.nx(isWide ? .title2 : .headline)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                    .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: isWide ? 52 : 40, alignment: .leading)
                    .background(Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay { RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.edge, lineWidth: 1) }
                    .accessibilityElement(children: .combine)
                }
            }
            .accessibilityElement(children: .contain).accessibilityLabel(L("cash.pieces")).accessibilityIdentifier("change.pieces")
        }
    }
}
extension Cash {
    static func pieceName(_ cent: Int) -> String { cent >= 100 ? "\(cent / 100) €" : "\(cent) ct" }
}

/// Was zum Beleg noch auf Papier gehört: Geschenkbon, Gutscheine, Abholschein
struct ReceiptPapers: View {
    let receipt: CashReceipt
    var body: some View {
        ForEach(receipt.soldVouchers) { voucher in PrintButton(paper: .voucher(voucher.id), title: L("shop.voucher.print", voucher.hint, Format.euro(voucher.amount)), isLarge: true).prominent(.paper).accessibilityIdentifier("print.voucher") }
        if let pickup = receipt.pickup, pickup.status != "cancelled" { PrintButton(paper: .pickup(pickup.id), title: L("shop.pickup.print"), isLarge: true).prominent(.paper).accessibilityIdentifier("print.pickup") }
        if receipt.kind == "sale", receipt.lines?.contains(where: { $0.businessCase == nil || $0.businessCase == "Umsatz" }) == true { PrintButton(paper: .gift(receipt.id), title: L("cash.gift"), isLarge: true).act().accessibilityIdentifier("print.gift") }
    }
}

/// Nach dem Buchen: das Rückgeld so groß, dass man es im Vorbeigehen liest, daneben Druck, E-Mail und der nächste Verkauf
struct CashDoneWindow: View {
    @Environment(\.horizontalSizeClass) private var width
    @State private var isMailing = false
    @State private var mailed: String?
    @State private var link: String?
    @State private var isShowing = false
    let receipt: CashReceipt
    /// Die Kasse bietet den Bon zum Herunterladen an
    let offersLink: Bool
    let next: @MainActor () -> Void
    @Environment(AppModel.self) private var model

    private var isWide: Bool { width == .regular }
    private var forCustomer: CustomerReceipt? { CustomerReceipt(receipt, link: link) }
    private var hasChange: Bool { receipt.change.flatMap(Quantity.decimal).map { $0 > 0 } == true }
    private var headline: String {
        if hasChange { return L("cash.change") }
        if refund != nil { return L("shop.voucher") }
        return L(receipt.kind == "return" || receipt.kind == "void" ? "cash.paidBack" : "cash.sum")
    }
    /// Rückgabe als Gutschein: Geld fließt keines
    private var refund: CashReceipt.Voucher? { receipt.kind == "return" ? receipt.soldVouchers.first : nil }
    /// Beim Zurückgeben ist der Bon negativ; genannt wird, was der Kunde bekommt
    private var amount: String {
        if let refund { return Format.euro(refund.amount) }
        if hasChange, let change = receipt.change { return Format.euro(change) }
        return Format.euro(receipt.kind == "return" || receipt.kind == "void" ? String(receipt.gross.drop { $0 == "-" }) : receipt.gross)
    }

    var body: some View {
        NavigationStack {
            Group {
                if isWide {
                    HStack(spacing: 0) {
                        ScrollView { VStack(alignment: .leading, spacing: 32) { summary; customer; actions }.padding(40).frame(maxWidth: .infinity, alignment: .leading) }
                        Theme.line.frame(width: 1)
                        ScrollView { BonPaper(paper: .receipt(receipt.id, copy: false)).padding(28) }.frame(width: 440).background(Theme.strip)
                    }
                } else {
                    ScrollView { VStack(alignment: .leading, spacing: 20) { summary; customer; actions; BonPaper(paper: .receipt(receipt.id, copy: false)) }.padding(16) }
                }
            }
            .kitStyles()
            .screen(L("cash.receipt", String(receipt.number)), leading: .none)
        }
        .environment(\.tabSpace, 0)
        .interactiveDismissDisabled()
        .sheet(isPresented: $isMailing) { CashMailView(receipt: receipt) { mailed = $0 } }
        .fullScreenCover(isPresented: $isShowing) {
            if let forCustomer {
                CustomerPage(company: CustomerDisplay.shared.company, content: .paid(forCustomer))
                    .overlay(alignment: .topTrailing) { Button(L("action.done")) { isShowing = false }.act().controlSize(.large).padding(20).accessibilityIdentifier("customer.close") }
            }
        }
        // Ohne Link fehlt nur der QR-Code; der Verkauf ist längst gebucht.
        .task {
            guard offersLink, forCustomer != nil, link == nil, let found = try? await model.api.cashReceiptLink(receipt.id), !Task.isCancelled else { return }
            link = found.url
            CustomerDisplay.shared.show(link: found.url)
        }
    }
    @ViewBuilder private var customer: some View {
        if forCustomer != nil {
            HStack(alignment: .center, spacing: 20) {
                if let link, let code = LinkCode(link) { code.frame(width: isWide ? 200 : 150, height: isWide ? 200 : 150) }
                VStack(alignment: .leading, spacing: 10) {
                    if link != nil {
                        Text(L("cash.link.title")).font(.nx(.title2, .semibold))
                        Text(L("cash.link.hint")).font(.nx(.subheadline)).foregroundStyle(Theme.muted)
                    }
                    Button { isShowing = true } label: { Label(L("cash.showCustomer"), icon: "person.fill.viewfinder") }.act(.scan).controlSize(.large).accessibilityIdentifier("done.customer")
                }
            }
        }
    }
    private var summary: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(headline).font(.nx(isWide ? .title2 : .headline)).foregroundStyle(Theme.boardMuted)
                Text(amount).font(.nx(fixed: isWide ? 124 : 60, .bold)).monospacedDigit().foregroundStyle(hasChange ? Color.white : Color.white).lineLimit(1).minimumScaleFactor(0.35).accessibilityIdentifier("done.amount")
                if hasChange { Text(L("cash.sum") + " " + Format.euro(receipt.gross)).font(.nx(.title3)).monospacedDigit().foregroundStyle(Color.white) }
                if let discount = forCustomer?.discount { Text(L("cash.discountSum") + " −" + Format.euro(discount)).font(.nx(.headline)).monospacedDigit().foregroundStyle(Theme.boardMuted) }
            }
            .padding(isWide ? 28 : 16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.board, in: .rect(cornerRadius: Theme.corner))
            if hasChange, let change = receipt.change { ChangePieces(amount: change, isWide: isWide) }
            ForEach(receipt.usedVouchers) { used in Text(L("shop.voucher.usedLeft", used.hint, Format.euro(used.balance))).font(.nx(.title3)).monospacedDigit().foregroundStyle(Theme.muted) }
            ForEach(receipt.soldVouchers) { sold in Text(L("shop.voucher.issued", sold.hint, Format.euro(sold.amount), Format.day(iso: sold.expiresOn))).font(.nx(.title3)).foregroundStyle(Theme.ink) }
            if let pickup = receipt.pickup { Label(L("shop.pickup.issued", pickup.number), icon: "box.truck").font(.nx(.title3)).foregroundStyle(Theme.ink) }
            ForEach(Array(receipt.parts.enumerated()), id: \.offset) { _, part in Text(L("cash.method.\(part.method)") + " " + Format.euro(part.amount)).font(.nx(.title3)).monospacedDigit().foregroundStyle(Theme.muted) }
            if receipt.training { Label(L("cash.trainingBon"), icon: "graduationcap").labelStyle(.compact).foregroundStyle(Theme.wait) }
            if receipt.isUnsigned { Label(L("cash.unsigned"), icon: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait) }
            if let mailed { Label(mailed, icon: "envelope").labelStyle(.compact).foregroundStyle(Theme.muted) }
        }
    }
    private var actions: some View {
        VStack(spacing: 14) {
            HStack(spacing: 14) {
                PrintButton(paper: .receipt(receipt.id, copy: false), title: L("cash.print"), opensDrawer: true, isLarge: true).prominent(.paper)
                if receipt.kind != "opening" { Button { isMailing = true } label: { BigLabel(title: L("cash.mail"), icon: "envelope") }.act() }
            }
            ReceiptPapers(receipt: receipt)
            Button { next() } label: { BigLabel(title: L("cash.next"), icon: "arrow.right").padding(.vertical, isWide ? 12 : 4) }.prominent().keyboardShortcut(.defaultAction).accessibilityIdentifier("done.next")
        }
    }
}
