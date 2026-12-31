import SwiftUI

/// Symbol aus der eigenen Sammlung (`Icons.xcassets`, erzeugt von scripts/icons.mjs); wächst mit der Schriftgröße.
struct Symbol: View {
    @ScaledMetric(relativeTo: .body) private var scale = 1.0
    @Environment(\.symbolSize) private var inherited
    private let name: String, size: CGFloat?
    init(_ name: String, size: CGFloat? = nil) { (self.name, self.size) = (name, size) }
    var body: some View {
        let side = (size ?? inherited) * scale
        Image(decorative: name).renderingMode(.template).resizable().scaledToFit().frame(width: side, height: side)
    }
}

extension EnvironmentValues { @Entry var symbolSize: CGFloat = 20 }

extension Label where Title == Text, Icon == Symbol {
    init(_ title: String, icon: String) { self.init { Text(title) } icon: { Symbol(icon) } }
}

/// Symbol und Text beieinander, etwa in Knöpfen und Statusanzeigen
struct CompactLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View { HStack(spacing: 6) { configuration.icon.accessibilityHidden(true); configuration.title } }
}
extension LabelStyle where Self == CompactLabelStyle { static var compact: CompactLabelStyle { CompactLabelStyle() } }

/// Nur das Symbol. Der Text bleibt unsichtbar im Knopf: Mit `.iconOnly` hielte VoiceOver ihn für ein Bild.
struct HeaderLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.icon.accessibilityHidden(true).background { configuration.title.font(.nx(fixed: 1, .regular)).foregroundStyle(Color.clear).lineLimit(1) }
    }
}

/// Symbol in einer festen Spalte, damit die Texte einer Liste untereinander beginnen
struct RowLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 12) { configuration.icon.frame(width: 24).foregroundStyle(Theme.accent).accessibilityHidden(true); configuration.title }
    }
}
