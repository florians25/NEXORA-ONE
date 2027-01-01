import NexoraCore
import SwiftUI

/// Der Bon, gezeichnet aus denselben Zeilen, aus denen auch der Druck entsteht. Papier bleibt weiß, auch im dunklen Aussehen.
struct BonPaper: View {
    @Environment(AppModel.self) private var model
    @State private var bon: CashBon?
    @State private var isFailed = false
    let paper: CashPaper

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let bon {
                ForEach(Array(bon.lines.enumerated()), id: \.offset) { _, line in BonLine(line: line) }
            } else if isFailed {
                Button(L("action.retry")) { Task { await load() } }.act().frame(maxWidth: .infinity, minHeight: 160)
            } else { ProgressView().accessibilityLabel(L("state.loading")).frame(maxWidth: .infinity, minHeight: 160) }
        }
        .padding(.horizontal, 22).padding(.vertical, 26)
        .frame(maxWidth: 380)
        .foregroundStyle(Color.black)
        .background(Color.white)
        .environment(\.colorScheme, .light)
        .clipShape(RoundedRectangle(cornerRadius: 4))
        .shadow(color: Color.black.opacity(0.18), radius: 10, y: 4)
        .frame(maxWidth: .infinity)
        .task { await load() }
    }
    private func load() async {
        isFailed = false
        let done = await model.attempt { bon = try await model.api.cashBon(paper) }
        isFailed = !done && bon == nil
    }
}

private struct CutLine: Shape {
    func path(in rect: CGRect) -> Path { Path { $0.move(to: CGPoint(x: rect.minX, y: rect.midY)); $0.addLine(to: CGPoint(x: rect.maxX, y: rect.midY)) } }
}

private struct BonLine: View {
    let line: CashBon.Line

    var body: some View {
        if line.rule == true { rule }
        else if line.cut == true { CutLine().stroke(Color.black.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [6, 5])).frame(height: 1).padding(.horizontal, -22).padding(.vertical, 18).accessibilityHidden(true) }
        else if line.space == true { Color.clear.frame(height: 8) }
        else if let data = line.logoData, let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFit().frame(maxWidth: 220, maxHeight: 72).frame(maxWidth: .infinity).accessibilityHidden(true)
        }
        else if let barcode = line.barcode { BarcodeView(barcode: barcode).padding(.top, 4) }
        else if let qr = line.qr {
            VStack(spacing: 6) {
                QRView(qr: qr)
                if let caption = line.caption, !caption.isEmpty { Text(caption).font(.nx(.caption2)).multilineTextAlignment(.center) }
            }
            .frame(maxWidth: .infinity).padding(.top, 6)
            .accessibilityElement().accessibilityLabel(line.caption ?? L("cash.bon.qr"))
        }
        else if let cells = line.cells {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                ForEach(Array(cells.enumerated()), id: \.offset) { index, text in Text(text).frame(maxWidth: .infinity, alignment: index == 0 ? .leading : .trailing) }
            }
            .font(.nx(.caption, line.bold == true ? .bold : .regular)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
            .accessibilityElement(children: .combine)
        }
        else if line.text != nil || line.right != nil { words }
    }
    private var rule: some View {
        VStack(spacing: 2) {
            Rectangle().frame(height: 1)
            if line.double == true { Rectangle().frame(height: 1) }
        }
        .foregroundStyle(Color.black.opacity(line.double == true ? 0.85 : 0.35)).padding(.vertical, 4).accessibilityHidden(true)
    }
    private var words: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if line.center == true { Spacer(minLength: 0) }
            Text(line.text ?? "").multilineTextAlignment(line.center == true ? .center : .leading).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let right = line.right { Text(right).monospacedDigit().lineLimit(1).layoutPriority(1) }
        }
        .font(.nx(line.big == true ? .title3 : .footnote, line.big == true || line.bold == true ? .bold : .regular))
        .accessibilityElement(children: .combine)
    }
}

/// Striche und Lücken in den Breiten des Servers, mit der vorgeschriebenen Ruhezone links und rechts
private struct BarcodeView: View {
    let barcode: CashBon.Barcode
    var body: some View {
        let widths = barcode.widths, total = widths.reduce(0, +) + 20
        VStack(spacing: 4) {
            Canvas { context, size in
                guard total > 20 else { return }
                let unit = size.width / CGFloat(total)
                var left = unit * 10, bars = Path()
                for (index, width) in widths.enumerated() {
                    let step = CGFloat(width) * unit
                    if index.isMultiple(of: 2) { bars.addRect(CGRect(x: left, y: 0, width: step, height: size.height)) }
                    left += step
                }
                context.fill(bars, with: .color(.black))
            }
            .frame(width: min(300, CGFloat(total) * 2), height: 54)
            Text(barcode.text).font(.nx(.caption)).monospaced()
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement().accessibilityLabel(L("cash.bon.barcode", barcode.text))
    }
}

private struct QRView: View {
    let qr: CashBon.QR
    var body: some View {
        let modules = qr.modules, count = qr.size
        Canvas { context, size in
            guard count > 0 else { return }
            let unit = size.width / CGFloat(count)
            var dark = Path()
            for module in modules { dark.addRect(CGRect(x: CGFloat(module.x) * unit, y: CGFloat(module.y) * unit, width: unit, height: unit)) }
            // Ohne Kantenglättung bleiben zwischen den Feldern keine hellen Fugen
            context.fill(dark, with: .color(.black), style: FillStyle(antialiased: false))
        }
        .frame(width: count > 45 ? 176 : 124, height: count > 45 ? 176 : 124)
    }
}

/// Druckt über den Bondrucker im Netz oder den Druckdialog des Systems
struct PrintButton: View {
    @Environment(AppModel.self) private var model
    @AppStorage("cash.printer") private var printer = ""
    @AppStorage("cash.narrow") private var isNarrow = false
    @State private var isPrinting = false
    let paper: CashPaper
    let title: String
    var opensDrawer = false
    /// Große Fläche für die Bezahlansicht
    var isLarge = false

    var body: some View {
        Button {
            isPrinting = true
            Task { await print(); isPrinting = false }
        } label: {
            if isLarge { BigLabel(title: title, icon: "printer", isBusy: isPrinting) } else { Label(title, icon: "printer").font(.nx(.title3)) }
        }
        .disabled(isPrinting)
    }
    private func print() async {
        do {
            if printer.isEmpty { BonPrinter.airPrint(try await model.api.cashBonPDF(paper), title: title) }
            else { try await BonPrinter.send(try await model.api.cashBonRaw(paper, narrow: isNarrow, drawer: opensDrawer), to: printer) }
        } catch is BonPrinter.Failure { model.notice = .key("cash.printerFailed") } catch { model.notice = Notice(error) }
    }
}

struct BigLabel: View {
    let title: String
    let icon: String
    var isBusy = false
    var body: some View {
        HStack(spacing: 10) {
            if isBusy { ProgressView() } else { Symbol(icon) }
            Text(title).lineLimit(2).minimumScaleFactor(0.8)
        }
        .font(.nx(.title3, .semibold)).frame(maxWidth: .infinity, minHeight: 48)
    }
}

/// Bon als PDF per E-Mail. Der Server sendet je Vorgang nur einmal und sagt, ob wirklich etwas hinausging.
struct CashMailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var recipient: String
    @State private var asksAnyway = false
    /// Bleibt über Wiederholungen gleich, damit die Nachricht nach einem Abbruch nicht zweimal hinausgeht
    @State private var operation = UUID()
    let receipt: CashReceipt
    let sent: @MainActor (String) -> Void

    init(receipt: CashReceipt, sent: @escaping @MainActor (String) -> Void) {
        (self.receipt, self.sent) = (receipt, sent)
        _recipient = State(initialValue: receipt.email ?? "")
    }
    var body: some View {
        Page {
            Card { Field(L("report.mailTo"), text: $recipient).keyboardType(.emailAddress).textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled() } footer: { Text(L("cash.mailHint", receipt.code)) }
        }
        .sheetActions(L("cash.mail"), confirm: L("action.send"), isValid: recipient.contains("@")) { await send() }
        .ask(L("report.mailReturned"), isPresented: $asksAnyway) {
            Button(L("report.mailAnyway")) { Task { await send(anyway: true) } }
        }
    }
    private func send(anyway: Bool = false) async {
        var state: ReportMails.State?
        _ = await model.attempt {
            do { state = try await model.api.mailCashReceipt(receipt.id, to: recipient, operation: operation, evenIfUndeliverable: anyway) }
            catch let error as ServerError where error.isUndeliverableAddress { asksAnyway = true }
        }
        guard let state else { return }
        sent(L("report.mail.\(state.rawValue)", recipient, Format.time(Date())))
        dismiss()
    }
}
