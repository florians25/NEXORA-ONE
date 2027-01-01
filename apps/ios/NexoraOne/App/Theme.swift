import NexoraCore
import SwiftUI
import UIKit

/// Farben der App. Hell und dunkel sind einzeln gewählt; Schrift erreicht überall mindestens 4,5:1.
enum Theme {
    /// Rundung von Knöpfen, Feldern und weißen Karten
    static let corner: CGFloat = 12
    /// Große Glasflächen, Leisten und kleine Marken
    static let panelCorner: CGFloat = 18, barCorner: CGFloat = 16, chipCorner: CGFloat = 7
    /// Abstand schwebender Teile zum Rand und Größe der Knöpfe im Kopf
    static let gap: CGFloat = 16, button: CGFloat = 46

    /// Köpfe von Belegen und Summenfelder: dunkles Blau mit weißer Schrift, hell wie dunkel
    static let head = color(0x0C3474, dark: 0x0B2A5C)
    static let title = Color.white
    static let titleMuted = color(0xD3E4FA, dark: 0xC3D6F2)
    /// Ringe im dunkelblauen Kopf und ihr Mittelpunkt, der einzige Ort für Cyan
    static let ring = color(0x1F529F, dark: 0x1B4A8F)
    static let spark = color(0x38BDF8, dark: 0x38BDF8)
    /// Markierte Zeile
    static let marked = color(0xDCE7F8, dark: 0x1D3354)
    /// Gewählter Bereich in einer Glasleiste
    static let chosen = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 133 / 255, green: 178 / 255, blue: 1, alpha: 0.2) : UIColor(red: 19 / 255, green: 82 / 255, blue: 196 / 255, alpha: 0.14) })
    /// Summenfeld der Kasse, Ziffern weiß
    static let board = color(0x0C3474, dark: 0x133A78)
    static let boardMuted = color(0xC5D3EA, dark: 0xC5D3EA)
    static let boardBad = color(0xFFB4AE, dark: 0xFFC4BF)
    static let page = color(0xEEF2F6, dark: 0x0B121C)
    /// Liste unter der Karte auf „Heute“
    static let bright = color(0xF4F7FA, dark: 0x0B121C)
    static let panel = color(0xFFFFFF, dark: 0x17212E)
    /// Stille Flächen und der zweite Knopf einer Leiste
    static let strip = color(0xF4F7FA, dark: 0x1D2938)
    static let quiet = color(0xE2E6EB, dark: 0x2A3646)
    static let field = color(0xFFFFFF, dark: 0x111A25)
    static let line = color(0xDCE3EA, dark: 0x2A3646)
    /// Rand von Eingaben: deutlicher als die Trennlinien
    static let edge = color(0x8293A6, dark: 0x7D8DA1)
    static let alarm = color(0xFCEBEA, dark: 0x3A1A1C)
    static let ink = color(0x0B1B30, dark: 0xF0F4F9)
    /// Zweite Schrift auf Glas
    static let soft = color(0x22364F, dark: 0xD2DCE8)
    static let muted = color(0x4A5D73, dark: 0xA9B7C7)
    /// Fläche hinter der Kamera
    static let camera = color(0x16202C, dark: 0x0B1119)

    static let accent = color(0x1352C4, dark: 0x85B2FF)
    static let pin = color(0x1352C4, dark: 0x1F5FD0)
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
        HStack(spacing: 5) {
            Symbol(symbol, size: 15).foregroundStyle(color).accessibilityHidden(true)
            Text(text).font(.nx(.caption, .semibold)).foregroundStyle(color)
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
