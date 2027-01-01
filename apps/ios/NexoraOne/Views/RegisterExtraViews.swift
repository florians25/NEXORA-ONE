import NexoraCore
import SwiftUI

/// Zeile des Bons ändern oder eine freie Position ohne Artikel erfassen. Die Summe rechnet danach wieder der Server.
struct CashLineView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var form: CashLineForm
    @Binding var cart: CashCart
    init(form: CashLineForm, cart: Binding<CashCart>) {
        _form = State(initialValue: form)
        _cart = cart
    }
    var body: some View {
        Page {
            Card { Field(L("cash.line.name"), text: $form.name, axis: .vertical).lineLimit(1...4) } footer: { if !form.isFree { Text(L("cash.line.nameHint")) } }
            Card {
                Field(L("cash.line.price"), text: $form.price).keyboardType(.decimalPad)
                if !form.hasSerials { Field(L("cash.line.quantity"), text: $form.quantity).keyboardType(.numberPad) }
                HStack(spacing: 12) {
                    Field(L("cash.line.discount"), text: $form.discount).keyboardType(.decimalPad)
                    Choice(L("cash.line.discount"), selection: $form.discountUnit) {
                        Text(verbatim: "%").accessibilityLabel(L("cash.discountPercent")).tag(CashDiscountForm.Unit.percent)
                        Text(verbatim: "€").accessibilityLabel(L("cash.discountEuro")).tag(CashDiscountForm.Unit.euro)
                    }
                    .choiceLook(.tabs).fixedSize()
                }
            }
            if form.isFree {
                Card {
                    Field(L("cash.line.unit"), text: $form.unit)
                    Choice(L("cash.line.tax"), selection: $form.taxClass) { ForEach(CashCart.TaxClass.allCases, id: \.self) { Text(L("cash.taxClass.\($0.rawValue)")).tag($0) } }
                } footer: { Text(L("cash.line.freeHint")) }
            }
        }
        .sheetActions(L(form.line == nil ? "cash.free" : "cash.line"), confirm: L("cash.take"), isValid: form.isReady) { form.save(to: &cart); dismiss() }
    }
}

/// Rabatt in großen Tasten: Prozent oder Euro, für eine Position oder den ganzen Bon
struct CashDiscountView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var form: CashDiscountForm
    let target: CashDiscountTarget
    let apply: @MainActor (CashDiscount?) -> Void

    init(target: CashDiscountTarget, current: CashDiscount?, apply: @escaping @MainActor (CashDiscount?) -> Void) {
        (self.target, self.apply) = (target, apply)
        _form = State(initialValue: CashDiscountForm(current, typed: target.typed, worth: target.worth))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    figure
                    HStack(spacing: 10) { unit(.percent, title: "%", name: L("cash.discountPercent")); unit(.euro, title: "€", name: L("cash.discountEuro")) }
                    HStack(spacing: 10) { ForEach(CashDiscountForm.quick, id: \.self) { quick($0) } }
                    DeskKeypad(prefix: "discount", height: 58, top: [
                        DeskKey(id: "clear", text: "C", name: L("cash.key.clear"), press: { form.clear() }),
                        DeskKey(id: "back", icon: "delete.left", name: L("cash.key.back"), press: { form.back() }),
                    ]) { form.press($0) }
                    .clipShape(.rect(cornerRadius: Theme.corner))
                    HStack(spacing: 10) {
                        Button { take(nil) } label: { BigLabel(title: L("cash.discountNone"), icon: "xmark").padding(.vertical, 6) }.act().accessibilityIdentifier("discount.none")
                        Button { confirm() } label: { BigLabel(title: L("cash.take"), icon: "checkmark").padding(.vertical, 6) }.prominent().disabled(form.value == nil).accessibilityIdentifier("discount.take")
                    }
                }
                .frame(maxWidth: 560).padding(20).frame(maxWidth: .infinity)
            }
            .kitStyles().scrollBounceBehavior(.basedOnSize)
            .hardwareKeys { key in
                switch key {
                case "return": confirm()
                case "delete": form.back()
                default: form.press(key)
                }
            }
            .screen(L(target.line == nil ? "cash.discountAll" : "cash.discountLine"), leading: .cancel)
        }
        .environment(\.tabSpace, 0)
        .roomySheet()
    }
    private var figure: some View {
        let text = (form.entry.isEmpty ? "0" : form.entry) + (form.unit == .percent ? " %" : " €")
        let hint = form.isTooHigh ? L("cash.discountHigh") : target.worth.map { L("cash.discountOf", Format.euro($0)) } ?? " "
        return VStack(spacing: 2) {
            Text(target.line?.title ?? L("cash.discountAllHint")).font(.nx(.headline)).foregroundStyle(Theme.muted).multilineTextAlignment(.center).lineLimit(2)
            Text(text).font(.nx(fixed: 72, .bold)).monospacedDigit().foregroundStyle(form.isTooHigh ? Theme.bad : Theme.ink).lineLimit(1).minimumScaleFactor(0.5).accessibilityIdentifier("discount.value")
            Text(hint).font(.nx(.subheadline)).foregroundStyle(form.isTooHigh ? Theme.bad : Theme.muted)
        }
    }
    private func quick(_ percent: String) -> some View {
        Button { take(.percent(percent)) } label: {
            Text("\(percent) %").font(.nx(.title3, .semibold)).monospacedDigit().foregroundStyle(Theme.ink).frame(maxWidth: .infinity, minHeight: 56)
                .background(Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay(RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(Theme.edge, lineWidth: 1)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).accessibilityIdentifier("discount.quick.\(percent)")
    }
    private func unit(_ unit: CashDiscountForm.Unit, title: String, name: String) -> some View {
        let isChosen = form.unit == unit
        return Button { form.unit = unit } label: {
            Text(title).font(.nx(.title, .semibold)).foregroundStyle(isChosen ? Color.white : Theme.ink).frame(maxWidth: .infinity, minHeight: 60)
                .background(isChosen ? Theme.fill : Theme.panel, in: .rect(cornerRadius: Theme.corner)).overlay(RoundedRectangle(cornerRadius: Theme.corner).strokeBorder(isChosen ? Theme.fill : Theme.edge, lineWidth: 1)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).accessibilityLabel(name).accessibilityAddTraits(isChosen ? .isSelected : []).accessibilityIdentifier("discount.\(unit.rawValue)")
    }
    private func confirm() { if let value = form.value { take(value) } }
    private func take(_ discount: CashDiscount?) { apply(discount); dismiss() }
}

extension CashCart {
    /// Inhalt in Worten für die Liste der geparkten Bons
    var contents: [String] {
        var out = lines.map { Quantity.display($0.amount) + " × " + $0.title }
        if let order { out.append(L("shop.order.number", order.number)) }
        if let deposit { out.append(L("shop.deposit.for", deposit.number)) }
        return out + (voucherSales ?? []).map { L("shop.voucher.worth", Format.euro($0)) }
    }
    var parkedTitle: String { partner?.name ?? order?.partnerName ?? deposit?.partnerName ?? contents.first ?? "" }
}

/// Zurückgelegte Verkäufe dieses Geräts
struct CashParkedView: View {
    @Environment(AppModel.self) private var model
    let register: ObjectID
    let resume: @MainActor (ParkedCash) -> Void
    let discard: @MainActor (ParkedCash) -> Void
    var body: some View {
        let parked = model.parkedCash(at: register)
        Page {
            Card {
                ForEach(parked) { p in
                    HStack(spacing: 10) {
                        Button { resume(p) } label: {
                            ListLine(number: Format.dateTime(p.at), title: p.cart.parkedTitle, detail: p.cart.contents.joined(separator: ", ")) { Text(p.gross.map(Format.euro) ?? "").font(.nx(.headline)).monospacedDigit() }
                        }.buttonStyle(RowStyle())
                        Button(role: .destructive) { discard(p) } label: { Symbol("trash") }.iconAct(.bad).accessibilityLabel(L("cash.parkedDiscard"))
                    }
                }
                if parked.isEmpty { Text(L("cash.parkedNone")).foregroundStyle(Theme.muted) }
            } footer: { Text(L("cash.parkedHint")) }
        }
        .screen(L("cash.parked"))
    }
}

/// Einzelne Positionen zurücknehmen; Betrag, Steuer und Lager bucht der Server
struct CashReturnView: View {
    @Environment(AppModel.self) private var model
    @State private var form: CashReturnForm
    let register: ObjectID
    let done: @MainActor (CashReceipt?) async -> Void

    init(receipt: CashReceipt, register: ObjectID, done: @escaping @MainActor (CashReceipt?) async -> Void) {
        (self.register, self.done) = (register, done)
        _form = State(initialValue: CashReturnForm(receipt))
    }
    var body: some View {
        Page {
            Card {
                ForEach(form.lines) { line in row(line) }
                Button(L("cash.return.all"), icon: "checklist") { form.takeAll() }.act()
            } header: { Text(L("cash.return.what")) }
            Card {
                Field(L("cash.voidReason"), text: $form.reason, axis: .vertical)
                Toggle(L("cash.defective"), isOn: $form.isDefective)
                Choice(L("cash.return.payment"), selection: $form.payment) { ForEach(CashRefund.allCases, id: \.self) { Text(L("cash.refund.\($0.rawValue)")).tag($0) } }.choiceLook(.tabs)
                LabeledContent(L("cash.return.about"), value: Format.euro(form.estimate)).font(.nx(.title2, .semibold))
            } footer: { Text(L(form.payment == .voucher ? "cash.return.voucherHint" : form.payment == .card ? "cash.return.cardHint" : "cash.return.hint")) }
        }
        .sheetActions(L("cash.return"), confirm: L("cash.return.book"), isValid: form.isReady) {
            guard let order = form.order(at: register) else { return }
            let result = await model.book(order)
            if result != nil || model.hasUnansweredCash { await done(result) }
        }
    }
    @ViewBuilder private func row(_ line: CashReceipt.Line) -> some View {
        let count = Quantity.display("\(form.count(line))")
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(line.name).font(.nx(.headline))
                    Text(L("cash.return.left", Quantity.display(line.left ?? "0"), line.unit)).font(.nx(.subheadline)).foregroundStyle(Theme.muted)
                }
                Spacer()
                if !form.hasSerials(line) {
                    HStack(spacing: 14) {
                        Button { form.step(line, by: -1) } label: { Symbol("minus") }.iconAct(.neutral).disabled(form.count(line) == 0).accessibilityLabel(L("cash.less", line.name))
                        Text(count).font(.nx(.title3, .semibold)).monospacedDigit().frame(minWidth: 32)
                        Button { form.step(line, by: 1) } label: { Symbol("plus") }.iconAct().disabled(form.isFull(line)).accessibilityLabel(L("cash.more", line.name))
                    }
                }
            }
            if form.hasSerials(line) {
                ForEach(line.serials ?? [], id: \.self) { serial in
                    let isChosen = form.serials[line.position]?.contains(serial) == true
                    Button { form.toggle(serial, of: line) } label: {
                        HStack { Symbol(isChosen ? "checkmark.circle.fill" : "circle").foregroundStyle(isChosen ? Theme.accent : Theme.muted); Text(serial).monospaced().foregroundStyle(Theme.ink); Spacer() }.contentShape(Rectangle())
                    }
                    .buttonStyle(RowStyle(showsArrow: false)).accessibilityAddTraits(isChosen ? .isSelected : [])
                }
            }
        }
        .padding(.vertical, 4)
    }
}

/// Umsatz eines Zeitraums, gerechnet vom Server
struct CashReportView: View {
    @Environment(AppModel.self) private var model
    @State private var period = CashPeriod.today
    let register: ObjectID
    var body: some View {
        VStack(spacing: 0) {
            Choice(L("cash.report"), selection: $period) { ForEach(CashPeriod.allCases, id: \.self) { Text(L("cash.period.\($0.rawValue)")).tag($0) } }.choiceLook(.tabs).padding(12)
            RemoteView(load: {
                let days = period.days(at: Date())
                return try await model.api.cashReport(register, from: days.from, to: days.to)
            }) { report, _ in CashReportPage(report: report, showsHours: period == .today || period == .yesterday) }
            .id(period)
        }
        .screen(L("cash.report"))
    }
}

private struct CashReportPage: View {
    let report: CashReport
    let showsHours: Bool
    var body: some View {
        Page {
            Card(L("cash.report")) {
                LabeledContent(L("cash.revenue")) { Text(Format.euro(report.revenue)).font(.nx(.title3, .semibold)).monospacedDigit() }
                fact(L("cash.report.sales"), String(report.sales)); fact(L("cash.report.average"), Format.euro(report.average))
                fact(L("cash.method.cash"), Format.euro(report.cash)); fact(L("cash.method.card"), Format.euro(report.card)); fact(L("cash.report.returns"), Format.euro(report.returns))
            }
            if report.sales == 0, report.products.isEmpty { Card { Text(L("cash.report.empty")).foregroundStyle(Theme.muted) } }
            if showsHours, !report.hours.isEmpty {
                let all = report.hours.map(\.gross)
                Card(L("cash.report.hours")) { ForEach(report.hours) { h in ShareBar(title: "\(h.hour)–\(h.hour + 1) " + L("cash.report.clock"), detail: "", value: h.gross, of: all) } }
            }
            if !showsHours, !report.days.isEmpty {
                let all = report.days.map(\.gross)
                Card(L("cash.report.days")) { ForEach(report.days) { d in ShareBar(title: Format.day(iso: d.day), detail: "", value: d.gross, of: all) } }
            }
            if !report.products.isEmpty {
                let all = report.products.map(\.gross)
                Card(L("cash.report.products")) { ForEach(report.products) { p in ShareBar(title: p.name, detail: "\(Quantity.display(p.quantity)) \(p.unit)", value: p.gross, of: all) } }
            }
            if !report.groups.isEmpty {
                let all = report.groups.map(\.gross)
                Card(L("cash.report.groups")) { ForEach(report.groups) { g in ShareBar(title: g.name.isEmpty ? L("cash.ungrouped") : g.name, detail: "", value: g.gross, of: all) } }
            }
            if let vouchers = report.vouchers, vouchers.count > 0 {
                Card(L("cash.report.vouchers")) { fact(L("cash.report.vouchersOpen", String(vouchers.count)), Format.euro(vouchers.balance)) }
            }
            if let sellers = report.sellers, !sellers.isEmpty {
                let all = sellers.map(\.gross)
                Card(L("cash.report.sellers")) { ForEach(sellers) { s in ShareBar(title: s.name, detail: "", value: s.gross, of: all) } }
            }
            if report.operators.count > 1 {
                let all = report.operators.map(\.gross)
                Card(L("cash.report.operators")) { ForEach(report.operators) { o in ShareBar(title: o.name, detail: "", value: o.gross, of: all) } }
            }
        }
    }
    private func fact(_ title: String, _ value: String) -> some View { LabeledContent(title) { Text(value).monospacedDigit() } }
}

/// Zahl mit Balken im Verhältnis zum größten Wert der Liste
private struct ShareBar: View {
    let title: String
    let detail: String
    let value: String
    let of: [String]
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                if !detail.isEmpty { Text(detail).font(.nx(.caption)).foregroundStyle(Theme.muted) }
                Spacer()
                Text(Format.euro(value)).monospacedDigit()
            }
            GeometryReader { space in
                Theme.fill.frame(width: max(2, space.size.width * CashReport.share(value, of: of)))
            }
            .frame(height: 5).accessibilityHidden(true)
        }
        .padding(.vertical, 2).accessibilityElement(children: .combine)
    }
}
