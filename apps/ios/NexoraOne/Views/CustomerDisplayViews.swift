import CoreImage.CIFilterBuiltins
import NexoraCore
import SwiftUI

/// Inhalt des zweiten Bildschirms
struct CustomerScreen: View {
    private var display: CustomerDisplay { .shared }
    var body: some View { CustomerPage(company: display.company, content: display.content) }
}

/// Eine Seite für den Kunden, lesbar aus zwei Metern. Alle Größen folgen dem Bildschirm; immer dunkel auf hell.
struct CustomerPage: View {
    let company: String
    let content: CustomerDisplay.Content

    var body: some View {
        GeometryReader { space in
            let isTall = space.size.height > space.size.width
            let unit = isTall ? min(space.size.width / 640, space.size.height / 1100) : min(space.size.width / 1280, space.size.height / 720)
            Group {
                switch content {
                case .idle: Text(company).font(.nx(fixed: 72 * unit, .bold)).multilineTextAlignment(.center).minimumScaleFactor(0.4).frame(maxWidth: .infinity, maxHeight: .infinity)
                case .bon(let bon): sale(bon, unit: unit)
                case .paid(let receipt): paid(receipt, unit: unit, isTall: isTall)
                }
            }
            .padding(48 * unit)
        }
        .foregroundStyle(Theme.ink)
        .background(Color.white.ignoresSafeArea())
        .environment(\.colorScheme, .light)
    }

    private func sale(_ bon: CustomerBon, unit: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 20 * unit) {
            Text(company).font(.nx(fixed: 34 * unit, .semibold)).foregroundStyle(Theme.accent).lineLimit(1)
            // Die neueste Position steht unten und bleibt sichtbar
            ScrollView {
                VStack(spacing: 14 * unit) { ForEach(bon.lines) { line($0, unit: unit) } }
            }
            .defaultScrollAnchor(.bottom).scrollIndicators(.hidden)
            Rectangle().fill(Theme.ink).frame(height: 3 * unit)
            if let discount = bon.discount {
                HStack { Text(L("cash.discountSum")); Spacer(); Text("−" + Format.euro(discount)).monospacedDigit() }.font(.nx(fixed: 34 * unit)).foregroundStyle(Theme.good)
            }
            if let redeemed = bon.redeemed {
                HStack { Text(L("shop.voucher.redeemed")); Spacer(); Text("−" + Format.euro(redeemed)).monospacedDigit() }.font(.nx(fixed: 34 * unit))
            }
            HStack(alignment: .firstTextBaseline) {
                Text(L(bon.redeemed == nil ? "cash.sum" : "cash.due")).font(.nx(fixed: 48 * unit, .semibold))
                Spacer()
                Text(bon.gross.map(Format.euro) ?? "…").font(.nx(fixed: 96 * unit, .bold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.5)
            }
        }
    }
    private func line(_ line: CustomerBon.Line, unit: CGFloat) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 20 * unit) {
            Text("\(line.count) ×").monospacedDigit().foregroundStyle(Theme.muted)
            VStack(alignment: .leading, spacing: 2 * unit) {
                Text(line.isVoucher ? L("shop.voucher") : line.title).lineLimit(2)
                if let discount = line.discount { Text(L("cash.discountValue", Format.euro(discount))).font(.nx(fixed: 24 * unit)).foregroundStyle(Theme.good) }
            }
            Spacer(minLength: 0)
            Text(line.gross.map(Format.euro) ?? "…").monospacedDigit()
        }
        .font(.nx(fixed: 34 * unit))
    }

    private func paid(_ receipt: CustomerReceipt, unit: CGFloat, isTall: Bool) -> some View {
        let layout = isTall ? AnyLayout(VStackLayout(alignment: .leading, spacing: 40 * unit)) : AnyLayout(HStackLayout(spacing: 48 * unit))
        return layout {
            VStack(alignment: .leading, spacing: 24 * unit) {
                Text(company).font(.nx(fixed: 34 * unit, .semibold)).foregroundStyle(Theme.accent).lineLimit(2)
                Text(L("cash.thanks")).font(.nx(fixed: 52 * unit, .bold))
                amount(L(receipt.isVoucher ? "shop.voucher" : receipt.isPaidBack ? "cash.paidBack" : "cash.sum"), receipt.gross, size: receipt.change == nil ? 96 : 56, unit: unit)
                if let discount = receipt.discount { Text(L("cash.discountSum") + " −" + Format.euro(discount)).font(.nx(fixed: 28 * unit)).monospacedDigit().foregroundStyle(Theme.good) }
                if let change = receipt.change { amount(L("cash.change"), change, size: 112, unit: unit, color: Theme.good) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let link = receipt.link, let code = LinkCode(link) {
                VStack(spacing: 16 * unit) {
                    code.frame(width: 400 * unit, height: 400 * unit)
                    Text(L("cash.link.title")).font(.nx(fixed: 38 * unit, .bold))
                    Text(L("cash.link.hint")).font(.nx(fixed: 24 * unit)).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                }
                .frame(maxWidth: isTall ? .infinity : 460 * unit)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
    private func amount(_ title: String, _ value: String, size: CGFloat, unit: CGFloat, color: Color = Theme.ink) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.nx(fixed: 32 * unit)).foregroundStyle(Theme.muted)
            Text(Format.euro(value)).font(.nx(fixed: size * unit, .bold)).monospacedDigit().foregroundStyle(color).lineLimit(1).minimumScaleFactor(0.4)
        }
        .accessibilityElement(children: .combine)
    }
}

/// QR-Code einer Adresse, auf dem Gerät gezeichnet, mit heller Ruhezone
struct LinkCode: View {
    private let image: UIImage
    init?(_ text: String) {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage, let drawn = CIContext().createCGImage(output, from: output.extent) else { return nil }
        image = UIImage(cgImage: drawn)
    }
    var body: some View {
        Image(uiImage: image).interpolation(.none).resizable().scaledToFit().padding(12).background(Color.white, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityLabel(L("cash.link.title"))
    }
}
