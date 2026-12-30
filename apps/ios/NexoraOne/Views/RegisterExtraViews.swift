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
        Form {
            Section { Field(L("cash.line.name"), text: $form.name, axis: .vertical).lineLimit(1...4) } footer: { if !form.isFree { Text(L("cash.line.nameHint")) } }
            Section {
                Field(L("cash.line.price"), text: $form.price).keyboardType(.decimalPad)
                if !form.hasSerials { Field(L("cash.line.quantity"), text: $form.quantity).keyboardType(.numberPad) }
                HStack(spacing: 12) {
                    Field(L("cash.line.discount"), text: $form.discount).keyboardType(.decimalPad)
                    Picker(L("cash.line.discount"), selection: $form.discountUnit) {
                        Text(verbatim: "%").accessibilityLabel(L("cash.discountPercent")).tag(CashDiscountForm.Unit.percent)
                        Text(verbatim: "€").accessibilityLabel(L("cash.discountEuro")).tag(CashDiscountForm.Unit.euro)
                    }
                    .pickerStyle(.segmented).fixedSize()
                }
            }
            if form.isFree {
                Section {
                    Field(L("cash.line.unit"), text: $form.unit)
                    Picker(L("cash.line.tax"), selection: $form.taxClass) { ForEach(CashCart.TaxClass.allCases, id: \.self) { Text(L("cash.taxClass.\($0.rawValue)")).tag($0) } }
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
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    HStack(spacing: 12) {
                        Button { take(nil) } label: { BigLabel(title: L("cash.discountNone"), icon: "xmark").padding(.vertical, 6) }.buttonStyle(.bordered).accessibilityIdentifier("discount.none")
                        Button { confirm() } label: { BigLabel(title: L("cash.take"), icon: "checkmark").padding(.vertical, 6) }.prominent().disabled(form.value == nil).accessibilityIdentifier("discount.take")
                    }
                }
                .frame(maxWidth: 560).padding(20).frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .hardwareKeys { key in
                switch key {
                case "return": confirm()
                case "delete": form.back()
                default: form.press(key)
                }
            }
            .navigationTitle(L(target.line == nil ? "cash.discountAll" : "cash.discountLine"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("action.cancel")) { dismiss() } } }
        }
        .roomySheet()
    }
    private var figure: some View {
        let text = (form.entry.isEmpty ? "0" : form.entry) + (form.unit == .percent ? " %" : " €")
        let hint = form.isTooHigh ? L("cash.discountHigh") : target.worth.map { L("cash.discountOf", Format.euro($0)) } ?? " "
        return VStack(spacing: 2) {
            Text(target.line?.title ?? L("cash.discountAllHint")).font(.headline).foregroundStyle(Color.secondary).multilineTextAlignment(.center).lineLimit(2)
            Text(text).font(.system(size: 72, weight: .bold)).monospacedDigit().foregroundStyle(form.isTooHigh ? Theme.bad : Color.primary).lineLimit(1).minimumScaleFactor(0.5).accessibilityIdentifier("discount.value")
            Text(hint).font(.subheadline).foregroundStyle(form.isTooHigh ? Theme.bad : Color.secondary)
        }
    }
    private func quick(_ percent: String) -> some View {
        Button { take(.percent(percent)) } label: {
            Text("\(percent) %").font(.title3.bold()).monospacedDigit().foregroundStyle(Color.primary).frame(maxWidth: .infinity, minHeight: 56)
                .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10)).overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.good.opacity(0.6), lineWidth: 1.5)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).accessibilityIdentifier("discount.quick.\(percent)")
    }
    private func unit(_ unit: CashDiscountForm.Unit, title: String, name: String) -> some View {
        let isChosen = form.unit == unit
        return Button { form.unit = unit } label: {
            Text(title).font(.title.bold()).foregroundStyle(isChosen ? Color.white : Color.primary).frame(maxWidth: .infinity, minHeight: 60)
                .background(isChosen ? Theme.fill : Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12)).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle()).accessibilityLabel(name).accessibilityAddTraits(isChosen ? .isSelected : []).accessibilityIdentifier("discount.\(unit.rawValue)")
    }
    private func confirm() { if let value = form.value { take(value) } }
    private func take(_ discount: CashDiscount?) { apply(discount); dismiss() }
}

/// Zurückgelegte Verkäufe dieses Geräts
struct CashParkedView: View {
    @Environment(AppModel.self) private var model
    let register: ObjectID
    let resume: @MainActor (ParkedCash) -> Void
    let discard: @MainActor (ParkedCash) -> Void
    var body: some View {
        let parked = model.parkedCash(at: register)
        List {
            Section {
                ForEach(parked) { p in
                    Button { resume(p) } label: {
                        LabeledContent { Text(p.gross.map(Format.euro) ?? "").font(.title3).monospacedDigit() } label: {
                            Text(p.cart.partner?.name ?? p.cart.lines.first?.title ?? "").font(.headline)
                            Text([Format.dateTime(p.at), p.cart.lines.map { "\($0.count) × \($0.title)" }.joined(separator: ", ")].joined(separator: " · ")).lineLimit(2)
                        }
                        .foregroundStyle(Color.primary).padding(.vertical, 6)
                    }
                    .swipeActions { Button(L("cash.parkedDiscard"), systemImage: "trash", role: .destructive) { discard(p) } }
                }
                if parked.isEmpty { Text(L("cash.parkedNone")).foregroundStyle(Color.secondary) }
            } footer: { Text(L("cash.parkedHint")) }
        }
        .navigationTitle(L("cash.parked"))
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
        Form {
            Section {
                ForEach(form.lines) { line in row(line) }
                Button(L("cash.return.all"), systemImage: "checklist") { form.takeAll() }
            } header: { Text(L("cash.return.what")) }
            Section {
                Field(L("cash.voidReason"), text: $form.reason, axis: .vertical)
                Toggle(L("cash.defective"), isOn: $form.isDefective)
                Picker(L("cash.return.payment"), selection: $form.payment) { ForEach(CashMethod.allCases, id: \.self) { Text(L("cash.method.\($0.rawValue)")).tag($0) } }.pickerStyle(.segmented)
                LabeledContent(L("cash.return.about"), value: Format.euro(form.estimate)).font(.title2.bold())
            } footer: { Text(L(form.payment == .card ? "cash.return.cardHint" : "cash.return.hint")) }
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
                    Text(line.name).font(.headline)
                    Text(L("cash.return.left", Quantity.display(line.left ?? "0"), line.unit)).font(.subheadline).foregroundStyle(Color.secondary)
                }
                Spacer()
                if !form.hasSerials(line) {
                    HStack(spacing: 14) {
                        Button { form.step(line, by: -1) } label: { Image(systemName: "minus.circle").font(.title) }.disabled(form.count(line) == 0).accessibilityLabel(L("cash.less", line.name))
                        Text(count).font(.title3.bold()).monospacedDigit().frame(minWidth: 32)
                        Button { form.step(line, by: 1) } label: { Image(systemName: "plus.circle").font(.title) }.disabled(form.isFull(line)).accessibilityLabel(L("cash.more", line.name))
                    }
                    .buttonStyle(.borderless)
                }
            }
            if form.hasSerials(line) {
                ForEach(line.serials ?? [], id: \.self) { serial in
                    let isChosen = form.serials[line.position]?.contains(serial) == true
                    Button { form.toggle(serial, of: line) } label: {
                        HStack { Image(systemName: isChosen ? "checkmark.circle.fill" : "circle").foregroundStyle(isChosen ? Theme.accent : Color.secondary); Text(serial).monospaced().foregroundStyle(Color.primary); Spacer() }.contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless).accessibilityAddTraits(isChosen ? .isSelected : [])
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
            Picker(L("cash.report"), selection: $period) { ForEach(CashPeriod.allCases, id: \.self) { Text(L("cash.period.\($0.rawValue)")).tag($0) } }.pickerStyle(.segmented).padding()
            RemoteView(load: {
                let days = period.days(at: Date())
                return try await model.api.cashReport(register, from: days.from, to: days.to)
            }) { report, _ in CashReportPage(report: report, showsHours: period == .today || period == .yesterday) }
            .id(period)
        }
        .navigationTitle(L("cash.report"))
    }
}

private struct CashReportPage: View {
    let report: CashReport
    let showsHours: Bool
    var body: some View {
        List {
            Section {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
                    tile(L("cash.revenue"), Format.euro(report.revenue)); tile(L("cash.report.sales"), String(report.sales)); tile(L("cash.report.average"), Format.euro(report.average))
                    tile(L("cash.method.cash"), Format.euro(report.cash)); tile(L("cash.method.card"), Format.euro(report.card)); tile(L("cash.report.returns"), Format.euro(report.returns))
                }
                .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
            }
            if report.sales == 0, report.products.isEmpty { Text(L("cash.report.empty")).foregroundStyle(Color.secondary) }
            if showsHours, !report.hours.isEmpty {
                let all = report.hours.map(\.gross)
                Section(L("cash.report.hours")) { ForEach(report.hours) { h in ShareBar(title: "\(h.hour)–\(h.hour + 1) " + L("cash.report.clock"), detail: "", value: h.gross, of: all) } }
            }
            if !showsHours, !report.days.isEmpty {
                let all = report.days.map(\.gross)
                Section(L("cash.report.days")) { ForEach(report.days) { d in ShareBar(title: Format.day(iso: d.day), detail: "", value: d.gross, of: all) } }
            }
            if !report.products.isEmpty {
                let all = report.products.map(\.gross)
                Section(L("cash.report.products")) { ForEach(report.products) { p in ShareBar(title: p.name, detail: "\(Quantity.display(p.quantity)) \(p.unit)", value: p.gross, of: all) } }
            }
            if !report.groups.isEmpty {
                let all = report.groups.map(\.gross)
                Section(L("cash.report.groups")) { ForEach(report.groups) { g in ShareBar(title: g.name.isEmpty ? L("cash.ungrouped") : g.name, detail: "", value: g.gross, of: all) } }
            }
            if report.operators.count > 1 {
                let all = report.operators.map(\.gross)
                Section(L("cash.report.operators")) { ForEach(report.operators) { o in ShareBar(title: o.name, detail: "", value: o.gross, of: all) } }
            }
        }
    }
    private func tile(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.subheadline).foregroundStyle(Color.secondary)
            Text(value).font(.title.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading).background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 12)).accessibilityElement(children: .combine)
    }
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
                if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(Color.secondary) }
                Spacer()
                Text(Format.euro(value)).monospacedDigit()
            }
            GeometryReader { space in
                RoundedRectangle(cornerRadius: 3).fill(Theme.accent).frame(width: max(2, space.size.width * CashReport.share(value, of: of)))
            }
            .frame(height: 6).accessibilityHidden(true)
        }
        .padding(.vertical, 2).accessibilityElement(children: .combine)
    }
}
