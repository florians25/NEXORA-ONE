import NexoraCore
import SwiftUI

/// Bezahlen in voller Größe: links Betrag und Rückgeld in großen Ziffern, rechts Scheine und Ziffernblock
struct CashPayWindow: View {
    private enum Entry { case amount, given, card }
    @Environment(\.horizontalSizeClass) private var width
    @State private var tender: CashTender
    @State private var amount: String
    @State private var entry: Entry
    /// Die erste Ziffer ersetzt, was schon dasteht
    @State private var isFresh = true
    @State private var isBooking = false
    let due: String
    let invoice: CashInvoice?
    let cancel: @MainActor () -> Void
    let book: @MainActor (CashTender) async -> Void

    init(way: CashTender.Way, due: String, given: String = "", invoice: CashInvoice? = nil, cancel: @escaping @MainActor () -> Void, book: @escaping @MainActor (CashTender) async -> Void) {
        (self.due, self.invoice, self.cancel, self.book) = (due, invoice, cancel, book)
        _tender = State(initialValue: CashTender(way: way, due: due, given: given))
        _amount = State(initialValue: Cash.typed(due))
        _entry = State(initialValue: way == .card && invoice != nil ? .amount : .given)
    }

    private var isWide: Bool { width == .regular }
    private var canConfirm: Bool { tender.isReady && !isBooking }

    var body: some View {
        NavigationStack {
            GeometryReader { space in
                if isWide {
                    HStack(spacing: 0) {
                        ScrollView { figures.padding(32).frame(maxWidth: .infinity, minHeight: space.size.height, alignment: .top) }
                        Divider()
                        ScrollView { keys(height: min(96, max(56, (space.size.height - 330) / 5))).padding(24) }
                            .scrollBounceBehavior(.basedOnSize)
                            .frame(width: min(520, space.size.width * 0.46)).background(Color(.secondarySystemBackground))
                    }
                } else {
                    ScrollView { VStack(spacing: 20) { figures; keys(height: 54) }.padding(16) }
                }
            }
            .hardwareKeys { key in
                switch key {
                case "return": confirm()
                case "delete": back()
                default: press(key)
                }
            }
            .navigationTitle(L(invoice == nil ? "cash.pay" : "cash.payInvoice"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("action.cancel")) { cancel() }.disabled(isBooking) } }
            .noticeBanner()
        }
        .interactiveDismissDisabled()
    }

    // Links: Beträge
    private var figures: some View {
        VStack(alignment: .leading, spacing: isWide ? 28 : 16) {
            if let invoice { Text([invoice.number, invoice.partnerName].filter { !$0.isEmpty }.joined(separator: " · ")).font(.title3).foregroundStyle(Color.secondary) }
            HStack(spacing: 10) { ForEach(CashTender.Way.allCases, id: \.self) { way($0) } }
            if invoice == nil {
                figure(L("cash.due"), Format.euro(due), size: isWide ? 76 : 44)
            } else {
                field(.amount, title: L("cash.amount"), value: amount, hint: L("cash.openAmount") + " " + Format.euro(due))
            }
            switch tender.way {
            case .cash:
                field(.given, title: L("cash.given"), value: tender.given, hint: L("cash.givenHint"))
                result
            case .split:
                field(.given, title: L("cash.given"), value: tender.given, hint: "")
                field(.card, title: L("cash.onCard"), value: tender.card.isEmpty ? tender.cardPart.map(Cash.typed) ?? "" : tender.card, hint: L("cash.splitHint"))
                result
            case .card:
                Label(L("cash.cardHint"), systemImage: "creditcard").font(.title3).foregroundStyle(Color.secondary)
            }
        }
    }
    @ViewBuilder private var result: some View {
        if let missing = tender.missing {
            figure(L("cash.missing"), Format.euro(missing), size: isWide ? 64 : 38, color: Theme.bad)
        } else {
            figure(L("cash.change"), tender.change.map(Format.euro) ?? "–", size: isWide ? 104 : 56, color: tender.change == nil || tender.given.isEmpty ? Color.secondary : Theme.good).accessibilityIdentifier("pay.change")
        }
    }
    private func figure(_ title: String, _ value: String, size: CGFloat, color: Color = .primary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(isWide ? .title2 : .headline).foregroundStyle(Color.secondary)
            Text(value).font(.system(size: size, weight: .bold)).monospacedDigit().foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.4)
        }
        .accessibilityElement(children: .combine)
    }
    private func field(_ kind: Entry, title: String, value: String, hint: String) -> some View {
        let isActive = entry == kind
        return Button { (entry, isFresh) = (kind, true) } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(title).font(isWide ? .title2 : .headline).foregroundStyle(Color.secondary)
                    Spacer()
                    Text(value.isEmpty ? "–" : value + " €").font(.system(size: isWide ? 48 : 32, weight: .semibold)).monospacedDigit().foregroundStyle(Color.primary).lineLimit(1).minimumScaleFactor(0.5)
                }
                if !hint.isEmpty { Text(hint).font(.footnote).foregroundStyle(Color.secondary).multilineTextAlignment(.leading) }
            }
            .padding(16)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(isActive ? Theme.accent : Color.clear, lineWidth: 3))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isActive ? .isSelected : [])
    }
    private func way(_ way: CashTender.Way) -> some View {
        let isChosen = tender.way == way, icon = way == .cash ? "banknote" : way == .card ? "creditcard" : "square.split.2x1"
        return Button { choose(way) } label: {
            VStack(spacing: 6) { Image(systemName: icon).font(.title2); Text(L("cash.method.\(way.rawValue)")).font(.headline).lineLimit(1).minimumScaleFactor(0.7) }
                .foregroundStyle(isChosen ? Color.white : Color.primary).frame(maxWidth: .infinity, minHeight: isWide ? 84 : 64)
                .background(isChosen ? Theme.fill : Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).accessibilityAddTraits(isChosen ? .isSelected : []).accessibilityIdentifier("way.\(way.rawValue)")
    }

    // Rechts: Scheine, Ziffern, Buchen
    private func keys(height: CGFloat) -> some View {
        VStack(spacing: 16) {
            if tender.way != .card {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                    ForEach([5, 10, 20, 50, 100, 200], id: \.self) { note in
                        Button { add(note) } label: {
                            Text("\(note) €").font(.title3.bold()).monospacedDigit().foregroundStyle(Color.primary).frame(maxWidth: .infinity, minHeight: isWide ? 60 : 48)
                                .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 10)).overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.good.opacity(0.6), lineWidth: 1.5)).contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle()).accessibilityLabel(L("cash.note.add", String(note))).accessibilityIdentifier("note.\(note)")
                    }
                }
            }
            if tender.way != .card || invoice != nil {
                DeskKeypad(prefix: "pay", height: height, top: [
                    DeskKey(id: "clear", text: "C", name: L("cash.key.clear"), press: { set(""); isFresh = true }),
                    DeskKey(id: "back", icon: "delete.left", name: L("cash.key.back"), press: back),
                    DeskKey(id: "exact", text: L("cash.exact"), isOff: tender.way != .cash || tender.due == nil, press: { if let due = tender.due { tender.given = Cash.typed(due); isFresh = true } }),
                ]) { press($0) }
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            Button { confirm() } label: {
                BigLabel(title: L(tender.way == .card ? "cash.cardDone" : "cash.book"), icon: "checkmark", isBusy: isBooking).foregroundStyle(Color.white).padding(.vertical, isWide ? 14 : 8)
                    .background(Theme.color(0x0E6027, dark: 0x0E6027), in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
            }
            .buttonStyle(PressStyle()).disabled(!canConfirm).accessibilityIdentifier("pay.confirm")
        }
    }

    // Eingabe
    private var text: String { switch entry { case .amount: amount; case .given: tender.given; case .card: tender.card } }
    private func set(_ new: String) {
        switch entry {
        case .amount: amount = new; tender.due = owed(new)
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
        guard tender.way != .card || invoice != nil else { return }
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
    private func choose(_ way: CashTender.Way) {
        tender.way = way
        tender.card = ""
        (entry, isFresh) = (way == .card && invoice != nil ? .amount : .given, true)
    }
    private func confirm() {
        guard canConfirm else { return }
        isBooking = true
        Task { await book(tender); isBooking = false }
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
        return L(receipt.kind == "return" || receipt.kind == "void" ? "cash.paidBack" : "cash.sum")
    }
    /// Beim Zurückgeben ist der Bon negativ; genannt wird, was der Kunde bekommt
    private var amount: String { Format.euro(hasChange ? receipt.change ?? "0" : receipt.kind == "return" || receipt.kind == "void" ? String(receipt.gross.drop { $0 == "-" }) : receipt.gross) }

    var body: some View {
        NavigationStack {
            Group {
                if isWide {
                    HStack(spacing: 0) {
                        ScrollView { VStack(alignment: .leading, spacing: 32) { summary; customer; actions }.padding(40).frame(maxWidth: .infinity, alignment: .leading) }
                        Divider()
                        ScrollView { BonPaper(paper: .receipt(receipt.id, copy: false)).padding(28) }.frame(width: 440).background(Color(.secondarySystemBackground))
                    }
                } else {
                    ScrollView { VStack(alignment: .leading, spacing: 20) { summary; customer; actions; BonPaper(paper: .receipt(receipt.id, copy: false)) }.padding(16) }
                }
            }
            .navigationTitle(L("cash.receipt", String(receipt.number)))
            .navigationBarTitleDisplayMode(.inline)
            .noticeBanner()
        }
        .interactiveDismissDisabled()
        .sheet(isPresented: $isMailing) { CashMailView(receipt: receipt) { mailed = $0 } }
        .fullScreenCover(isPresented: $isShowing) {
            if let forCustomer {
                CustomerPage(company: CustomerDisplay.shared.company, content: .paid(forCustomer))
                    .overlay(alignment: .topTrailing) { Button(L("action.done")) { isShowing = false }.buttonStyle(.bordered).controlSize(.large).padding(20).accessibilityIdentifier("customer.close") }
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
                        Text(L("cash.link.title")).font(.title2.bold())
                        Text(L("cash.link.hint")).font(.subheadline).foregroundStyle(Color.secondary)
                    }
                    Button { isShowing = true } label: { Label(L("cash.showCustomer"), systemImage: "person.fill.viewfinder").font(.title3).padding(.vertical, 8) }.buttonStyle(.bordered).accessibilityIdentifier("done.customer")
                }
            }
        }
    }
    private var summary: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(headline).font(isWide ? .largeTitle : .title2).foregroundStyle(Color.secondary)
            Text(amount).font(.system(size: isWide ? 132 : 64, weight: .bold)).monospacedDigit().foregroundStyle(hasChange ? Theme.good : Color.primary).lineLimit(1).minimumScaleFactor(0.35).accessibilityIdentifier("done.amount")
            if hasChange { Text(L("cash.sum") + " " + Format.euro(receipt.gross)).font(.title2).monospacedDigit() }
            if let discount = forCustomer?.discount { Text(L("cash.discountSum") + " −" + Format.euro(discount)).font(.title3).monospacedDigit().foregroundStyle(Theme.good) }
            ForEach(Array(receipt.parts.enumerated()), id: \.offset) { _, part in Text(L("cash.method.\(part.method)") + " " + Format.euro(part.amount)).font(.title3).monospacedDigit().foregroundStyle(Color.secondary) }
            if receipt.training { Label(L("cash.trainingBon"), systemImage: "graduationcap").labelStyle(.compact).foregroundStyle(Theme.wait) }
            if receipt.isUnsigned { Label(L("cash.unsigned"), systemImage: "exclamationmark.triangle").labelStyle(.compact).foregroundStyle(Theme.wait) }
            if let mailed { Label(mailed, systemImage: "envelope").labelStyle(.compact).foregroundStyle(Color.secondary) }
        }
    }
    private var actions: some View {
        VStack(spacing: 14) {
            HStack(spacing: 14) {
                PrintButton(paper: .receipt(receipt.id, copy: false), title: L("cash.print"), opensDrawer: true, isLarge: true)
                if receipt.kind != "opening" { Button { isMailing = true } label: { BigLabel(title: L("cash.mail"), icon: "envelope") } }
            }
            .buttonStyle(.bordered)
            Button { next() } label: { BigLabel(title: L("cash.next"), icon: "arrow.right").padding(.vertical, isWide ? 12 : 4) }.prominent().keyboardShortcut(.defaultAction).accessibilityIdentifier("done.next")
        }
    }
}
