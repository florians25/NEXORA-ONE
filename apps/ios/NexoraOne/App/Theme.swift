import NexoraCore
import SwiftUI
import UIKit

/// Farben der App. Hell und dunkel sind einzeln gewählt; Schrift erreicht überall mindestens 4,5:1.
enum Theme {
    /// Rundung von Karten, Feldern und Knöpfen
    static let corner: CGFloat = 5
    /// Kopfzeile und Leisten der App
    static let head = color(0x12294A, dark: 0x0F1D33)
    static let accentLine = color(0x3D8BE0, dark: 0x2F6FBA)
    static let page = color(0xE9EDF2, dark: 0x0A111C)
    static let panel = color(0xFFFFFF, dark: 0x141E2D)
    static let strip = color(0xF1F4F8, dark: 0x1B2738)
    static let field = color(0xFFFFFF, dark: 0x0F1826)
    static let line = color(0xD3DAE4, dark: 0x2B394F)
    /// Rand von Eingaben: deutlicher als die Trennlinien
    static let edge = color(0x7D8CA3, dark: 0x64758F)
    static let alarm = color(0xFCEBEA, dark: 0x3A1A1C)
    static let ink = color(0x10192A, dark: 0xEEF2F8)
    static let muted = color(0x4E5D74, dark: 0xA9B7CB)

    static let accent = color(0x1B5FAF, dark: 0x84B9F3)
    static let fill = Tone.primary.fill
    static let blue = color(0x257DE0, dark: 0x338CED)
    static let deep = color(0x0E3D7E, dark: 0xCCE3FD)
    static let good = color(0x177245, dark: 0x5BCB8C)
    static let bad = color(0xB3261E, dark: 0xF28B85)
    static let wait = color(0x8A4F00, dark: 0xF5B041)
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
        case .cancelled: self.init(L("order.status.cancelled"), symbol: "xmark.circle", color: Theme.muted)
        }
    }

    var body: some View {
        Label(text, icon: symbol).labelStyle(.compact).environment(\.symbolSize, 14).font(.nx(.caption, .semibold)).foregroundStyle(color)
            .padding(.horizontal, 7).padding(.vertical, 3).background(color.opacity(0.1), in: .rect(cornerRadius: 3)).overlay { RoundedRectangle(cornerRadius: 3).strokeBorder(color.opacity(0.45), lineWidth: 1) }
    }
}

struct PriorityLabel: View {
    let priority: Int
    var body: some View {
        Label(L("priority.\(min(max(priority, 1), 4))"), icon: priority <= 1 ? "exclamationmark.2" : priority == 2 ? "exclamationmark" : "minus")
            .labelStyle(.compact).font(.nx(.caption)).foregroundStyle(priority <= 1 ? Theme.bad : Theme.muted)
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
