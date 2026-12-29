import NexoraCore
import SwiftUI
import UIKit

/// Farben der Marke, wie in der Weboberfläche
enum Theme {
    static let accent = color(0x1B64BE, dark: 0x84B9F3)
    /// Fläche hinter weißer Schrift, in beiden Darstellungen dunkel genug
    static let fill = color(0x1B64BE, dark: 0x1B64BE)
    static let blue = color(0x257DE0, dark: 0x338CED)
    static let deep = color(0x0E3D7E, dark: 0xCCE3FD)
    static let good = color(0x08741A, dark: 0x4CD06A)
    static let bad = color(0xC93535, dark: 0xEF6262)
    static let wait = color(0x8A5A00, dark: 0xFBB315)
    static let cover = color(0x0B1220, dark: 0x0B1220)

    static func color(_ light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(value >> 16 & 0xFF) / 255, green: CGFloat(value >> 8 & 0xFF) / 255, blue: CGFloat(value & 0xFF) / 255, alpha: 1)
        })
    }
}

/// Zeichen der Marke: ein N aus einem Zug mit Punkt in der Mitte
struct LogoView: View {
    let size: CGFloat
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.22, style: .continuous).fill(Color(red: 11 / 255, green: 18 / 255, blue: 32 / 255))
            LogoShape().stroke(Color(red: 56 / 255, green: 189 / 255, blue: 248 / 255), style: StrokeStyle(lineWidth: size * 0.08, lineCap: .round, lineJoin: .round))
            Circle().fill(.white).frame(width: size * 0.13, height: size * 0.13)
        }
        .frame(width: size, height: size)
        .accessibilityElement()
        .accessibilityLabel("Nexora One")
        .accessibilityAddTraits(.isImage)
    }
}

private struct LogoShape: Shape {
    func path(in rect: CGRect) -> Path {
        let left = rect.minX + rect.width * 0.27, right = rect.minX + rect.width * 0.73, top = rect.minY + rect.height * 0.25, bottom = rect.minY + rect.height * 0.75
        var path = Path()
        path.move(to: CGPoint(x: left, y: bottom))
        path.addLine(to: CGPoint(x: left, y: top))
        path.addLine(to: CGPoint(x: right, y: bottom))
        path.addLine(to: CGPoint(x: right, y: top))
        return path
    }
}

/// In Listen rückt das System Symbole in eine breite Spalte und färbt sie um, auch in Knöpfen. Hier stehen Symbol und Text beieinander.
struct CompactLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View { HStack(spacing: 5) { configuration.icon.accessibilityHidden(true); configuration.title } }
}
extension LabelStyle where Self == CompactLabelStyle { static var compact: CompactLabelStyle { CompactLabelStyle() } }

/// Beschriftung eines Menüs in einer Liste: Die ganze Zeile nimmt den Tipper an, nicht nur das Wort
struct MenuRow: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View { Text(text).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()) }
}

/// Status immer als Symbol und Text, nie allein über Farbe
struct StatusLabel: View {
    let text: String
    let symbol: String
    let color: Color

    init(_ text: String, symbol: String, color: Color) { (self.text, self.symbol, self.color) = (text, symbol, color) }
    init(order status: OrderStatus) {
        switch status {
        case .new: self.init(L("order.status.new"), symbol: "circle", color: Theme.accent)
        case .scheduled: self.init(L("order.status.scheduled"), symbol: "calendar", color: Theme.accent)
        case .inProgress: self.init(L("order.status.in_progress"), symbol: "wrench.adjustable", color: Theme.accent)
        case .onHold: self.init(L("order.status.on_hold"), symbol: "pause.circle", color: Theme.wait)
        case .completed: self.init(L("order.status.completed"), symbol: "checkmark.circle", color: Theme.good)
        case .closed: self.init(L("order.status.closed"), symbol: "checkmark.seal", color: Theme.good)
        case .cancelled: self.init(L("order.status.cancelled"), symbol: "xmark.circle", color: .secondary)
        }
    }

    var body: some View { Label(text, systemImage: symbol).labelStyle(.compact).font(.caption.weight(.semibold)).foregroundStyle(color) }
}

struct PriorityLabel: View {
    let priority: Int
    var body: some View {
        Label(L("priority.\(min(max(priority, 1), 4))"), systemImage: priority <= 1 ? "exclamationmark.2" : priority == 2 ? "exclamationmark" : "minus")
            .labelStyle(.compact).font(.caption).foregroundStyle(priority <= 1 ? Theme.bad : .secondary)
    }
}

extension Notice {
    var text: String {
        switch self {
        case .key(let key): L(key)
        case .count(let key, let n): L(key, n)
        case .server(let text): text
        }
    }
}

/// Meldungen als Streifen; erscheint auch in geöffneten Blättern.
private struct NoticeBanner: ViewModifier {
    @Environment(AppModel.self) private var model
    func body(content: Content) -> some View {
        content.safeAreaInset(edge: .top, spacing: 0) {
            if let notice = model.notice {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Image(systemName: "exclamationmark.circle").foregroundStyle(Theme.bad).accessibilityHidden(true)
                    Text(notice.text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                    Button { model.notice = nil } label: { Image(systemName: "xmark").padding(8).contentShape(Rectangle()) }
                        .accessibilityLabel(L("action.dismiss"))
                }
                .padding(.horizontal).padding(.vertical, 8)
                // Rote Schrift wäre auf durchscheinendem Grund nicht überall lesbar
                .foregroundStyle(.primary)
                .glassPanel()
                .onAppear { UIAccessibility.post(notification: .announcement, argument: notice.text) }
            }
        }
    }
}

/// Eingabe, deren Bezeichnung auch nach dem Ausfüllen sichtbar bleibt
struct Field: View {
    let title: String
    @Binding var text: String
    let axis: Axis
    init(_ title: String, text: Binding<String>, axis: Axis = .horizontal) {
        self.title = title
        _text = text
        self.axis = axis
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if !text.isEmpty { Text(title).font(.caption).foregroundStyle(.secondary).lineLimit(nil).accessibilityHidden(true) }
            TextField(title, text: $text, axis: axis)
        }
    }
}

extension View {
    func prominent() -> some View { buttonStyle(.borderedProminent).tint(Theme.fill) }
    func noticeBanner() -> some View { modifier(NoticeBanner()) }

    /// Blatt mit Abbrechen und Sichern
    func sheetActions(_ title: String, confirm: String = L("action.save"), isBusy: Bool = false, isValid: Bool = true, action: @escaping @MainActor () async -> Void) -> some View { modifier(SheetActions(title: title, confirm: confirm, isBusy: isBusy, isValid: isValid, action: action)) }
}

private struct SheetActions: ViewModifier {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var model
    @State private var isRunning = false
    let title: String
    let confirm: String
    let isBusy: Bool
    let isValid: Bool
    let action: @MainActor () async -> Void

    func body(content: Content) -> some View {
        NavigationStack {
            content
                // Lange Formulare: Blättern gibt den Platz der Tastatur frei
                .scrollDismissesKeyboard(.immediately)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L("action.cancel")) { model.notice = nil; dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(confirm) {
                            isRunning = true
                            Task { await action(); isRunning = false }
                        }
                        .disabled(isRunning || isBusy || !isValid).confirmStyle()
                    }
                }
                .noticeBanner()
        }
        .interactiveDismissDisabled(isRunning)
    }
}

enum Format {
    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }
    static func dateTime(_ date: Date) -> String { date.formatted(date: .abbreviated, time: .shortened) }
    static func day(_ date: Date) -> String { date.formatted(.dateTime.weekday(.wide).day().month(.wide)) }
    /// Kalendertag des Servers (JJJJ-MM-TT) ohne Umrechnung in eine Zeitzone
    static func day(iso: String) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let parts = iso.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return iso }
        var style = Date.FormatStyle(date: .numeric, time: .omitted)
        style.timeZone = .gmt
        return date.formatted(style)
    }
    /// Betrag der Schnittstelle, ohne Umweg über Gleitkommazahlen
    static func euro(_ text: String) -> String { Quantity.decimal(text).map { $0.formatted(.currency(code: "EUR")) } ?? text }
    static func ago(_ date: Date) -> String { date.formatted(.relative(presentation: .named)) }
}
