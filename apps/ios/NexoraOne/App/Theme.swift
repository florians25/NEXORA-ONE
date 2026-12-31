import NexoraCore
import SwiftUI
import UIKit

/// Farben der App. Hell und dunkel sind einzeln gewählt; Schrift erreicht überall mindestens 4,5:1.
enum Theme {
    /// Rundung von Karten, Feldern und Knöpfen
    static let corner: CGFloat = 8
    /// Kopfzeile und Navigation mit ihrer Schrift
    static let head = color(0xDCE8FC, dark: 0x13213A)
    static let title = color(0x0D2F70, dark: 0xDCE8FF)
    static let marked = color(0xBCD3FA, dark: 0x25437A)
    /// Summenfeld der Kasse: dunkles Blau mit weißen Ziffern, hell wie dunkel
    static let board = color(0x0D2F70, dark: 0x1B3F86)
    static let boardMuted = color(0xC3D6FA, dark: 0xCFDEFB)
    static let boardGood = color(0x8CEBB4, dark: 0xA2F2C4)
    static let boardBad = color(0xFFB4AE, dark: 0xFFC4BF)
    static let page = color(0xEEF3FB, dark: 0x0A101C)
    static let panel = color(0xFFFFFF, dark: 0x121B2B)
    /// Leisten und stille Flächen
    static let strip = color(0xE8F0FC, dark: 0x1A2740)
    static let field = color(0xFFFFFF, dark: 0x0D1524)
    static let line = color(0xD2DEF0, dark: 0x263652)
    /// Rand von Eingaben: deutlicher als die Trennlinien
    static let edge = color(0x7589AB, dark: 0x5F779E)
    static let alarm = color(0xFCEBEA, dark: 0x3A1A1C)
    static let ink = color(0x10213F, dark: 0xEDF3FF)
    static let muted = color(0x4A5D7E, dark: 0xA3B5D3)

    static let accent = color(0x1557D0, dark: 0x85B2FF)
    static let fill = Tone.primary.fill
    static let good = color(0x0F7A43, dark: 0x4FCF8A)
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

/// Status immer mit Text, nie allein über Farbe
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
        // Punkt in Statusfarbe vor dem Text
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true)
            Text(text).font(.nx(.caption, .semibold)).foregroundStyle(Theme.ink)
        }
    }
}

struct PriorityLabel: View {
    let priority: Int
    var body: some View {
        Text(L("priority.\(min(max(priority, 1), 4))")).font(.nx(.caption, priority <= 2 ? .semibold : .regular)).foregroundStyle(priority <= 1 ? Theme.bad : priority == 2 ? Theme.wait : Theme.muted)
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
