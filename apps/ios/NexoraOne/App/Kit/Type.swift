import SwiftUI

extension Font {
    /// Schrift des Systems in den Größen des Entwurfs: 22, 20, 17, 15, 13 und 11 Punkt. Wächst mit der eingestellten Schriftgröße.
    static func nx(_ style: Font.TextStyle, _ weight: Font.Weight? = nil) -> Font {
        let size: Font.TextStyle = switch style {
        case .body, .callout: .subheadline
        case .caption: .footnote
        default: style
        }
        return .system(size, weight: weight ?? (style == .headline ? .semibold : .regular))
    }
    /// Feste Größe für Tasten und Anzeigen der Kasse
    static func nx(fixed size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
}

/// Große Überschrift in einer Größe, die es unter den Stilen des Systems nicht gibt; wächst trotzdem mit.
private struct BigTitle: ViewModifier {
    @ScaledMetric private var size: CGFloat
    init(_ size: CGFloat) { _size = ScaledMetric(wrappedValue: size, relativeTo: .title) }
    func body(content: Content) -> some View { content.font(.system(size: size, weight: .bold)).tracking(-size * 0.028).fixedSize(horizontal: false, vertical: true) }
}
extension View { func bigTitle(_ size: CGFloat) -> some View { modifier(BigTitle(size)) } }
